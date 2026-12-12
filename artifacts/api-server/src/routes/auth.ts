/** Rotas /api/auth — cadastro, login, sessão, senha e recuperação. */
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import {
  clientsTable,
  db,
  passwordResetsTable,
  professionalsTable,
  sessionsTable,
  usersTable,
} from '@workspace/db';
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import {
  hashPassword,
  isAuthConfigured,
  randomToken,
  sha256Hex,
  verifyPassword,
} from '../lib/auth.js';
import { logAudit } from '../lib/audit.js';
import {
  asyncHandler,
  badRequest,
  conflict,
  forbidden,
  isUniqueViolation,
  serviceUnavailable,
  tooManyRequests,
  unauthorized,
} from '../lib/errors.js';
import {
  LINK_RESEND_COOLDOWN_MS,
  approveLinkByCode,
  approveLinkByToken,
  createLinkRequest,
  markLinkEmailSent,
  pendingLinkRequest,
  rotateLinkSecrets,
  sendLinkVerificationEmail,
  type LinkSecrets,
} from '../lib/client-link.js';
import { appBaseUrl, isEmailConfigured, sendEmail } from '../lib/mailer.js';
import { publicUser } from '../lib/serialize.js';
import { AUTH_NOT_CONFIGURED_MESSAGE, clientIp, createSession } from '../lib/session.js';
import {
  birthDateSchema,
  emailSchema,
  imageUrlSchema,
  nameSchema,
  optionalPhoneSchema,
  parseBody,
  passwordSchema,
} from '../lib/validation.js';
import { authUser, requireAuth } from '../middlewares/auth.js';

export const authRouter = Router();

const rateLimitMessage = { message: 'Muitas tentativas. Aguarde alguns minutos e tente de novo.' };
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: rateLimitMessage,
});
// Segunda trava do login: por conta (e-mail), só falhas contam. O limite
// por IP sozinho não segura força bruta distribuída contra uma conta.
const loginAccountLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => {
    const email = (req.body as { email?: unknown } | undefined)?.email;
    return typeof email === 'string' ? `login:${email.trim().toLowerCase()}` : 'login:sem-email';
  },
  message: rateLimitMessage,
});
const registerLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: rateLimitMessage,
});
const passwordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: rateLimitMessage,
});
// Confirmação de vínculo por código: limite próprio (o de senha é
// apertado demais para digitar código + reenviar). A trava real do
// código é por pedido: 5 tentativas e ele é invalidado.
const linkConfirmLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: rateLimitMessage,
});
const linkResendLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: rateLimitMessage,
});
// Esqueci-minha-senha: limite POR CONTA (e-mail), além do por IP —
// sem isso, IPs rotativos fazem email bombing e invalidam o link
// legítimo da vítima a cada pedido novo (auditoria 2026-12-12, M2).
const forgotAccountLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 3,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const email = (req.body as { email?: unknown } | undefined)?.email;
    return typeof email === 'string'
      ? `forgot:${email.trim().toLowerCase()}`
      : 'forgot:sem-email';
  },
  message: rateLimitMessage,
});

function ensureAuthConfigured(): void {
  if (!isAuthConfigured()) throw serviceUnavailable(AUTH_NOT_CONFIGURED_MESSAGE);
}

// Hash fictício para equalizar o tempo de login de e-mail inexistente.
let dummyHashPromise: Promise<string> | null = null;
function dummyHash(): Promise<string> {
  dummyHashPromise ??= hashPassword(randomToken());
  return dummyHashPromise;
}

const registerSchema = z.object({
  name: nameSchema,
  email: emailSchema,
  password: passwordSchema,
  phone: optionalPhoneSchema,
  whatsapp: optionalPhoneSchema,
  birthDate: birthDateSchema,
});

authRouter.post(
  '/register',
  registerLimiter,
  asyncHandler(async (req, res) => {
    ensureAuthConfigured();
    const body = parseBody(registerSchema, req);
    const [existing] = await db
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(eq(usersTable.email, body.email))
      .limit(1);
    if (existing) throw conflict('Este e-mail já está cadastrado. Faça login.');

    const passwordHash = await hashPassword(body.password);
    let user;
    let pendingLinkClientId: number | null = null;
    let linkSecrets: LinkSecrets | null = null;
    try {
      user = await db.transaction(async (tx) => {
        const [created] = await tx
          .insert(usersTable)
          .values({
            name: body.name,
            email: body.email,
            passwordHash,
            // Cadastro público nasce SEMPRE cliente; nenhum campo do
            // corpo (role etc.) muda isso — promoção é só pelo admin.
            role: 'client',
            phone: body.phone ?? null,
            whatsapp: body.whatsapp ?? null,
            birthDate: body.birthDate ?? null,
          })
          .returning();
        if (!created) throw new Error('insert users sem retorno');
        // A conta nasce com a PRÓPRIA ficha nova. Se já existir ficha
        // pré-cadastrada sem conta com o mesmo e-mail, ela NÃO é
        // herdada automaticamente (auditoria 2026-12-12, A1: e-mail
        // não verificado não é credencial — quem soubesse o e-mail
        // herdaria histórico e anamnese). Fica um pedido de vínculo
        // pendente: só funde após verificação de posse do e-mail
        // (token enviado para ele) ou confirmação do admin.
        await tx.insert(clientsTable).values({
          userId: created.id,
          name: body.name,
          email: body.email,
          phone: body.phone ?? null,
          whatsapp: body.whatsapp ?? null,
          birthDate: body.birthDate ?? null,
        });
        const candidates = await tx
          .select({ id: clientsTable.id })
          .from(clientsTable)
          .where(
            and(
              isNull(clientsTable.userId),
              sql`lower(${clientsTable.email}) = ${body.email}`,
            ),
          )
          .orderBy(asc(clientsTable.id))
          .limit(2);
        if (candidates.length === 1) {
          pendingLinkClientId = candidates[0]!.id;
          linkSecrets = await createLinkRequest(tx, created.id, pendingLinkClientId);
        }
        return created;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('Este e-mail já está cadastrado. Faça login.');
      throw err;
    }

    // Código + link de verificação vão PARA o e-mail da ficha: só quem
    // tem acesso à caixa de entrada conclui o vínculo (automático,
    // sem aprovação manual). O envio é aguardado para a resposta ser
    // honesta: linkVerificationSent só é true se o SMTP aceitou.
    // Sem SMTP configurado, nada é simulado — o pedido fica pendente
    // e o app avisa a cliente (reenvio quando o e-mail for conectado,
    // ou confirmação do admin como alternativa).
    let linkVerificationSent = false;
    const linkEmailConfigured = isEmailConfigured();
    if (linkSecrets && pendingLinkClientId != null) {
      const result = await sendLinkVerificationEmail({
        name: body.name,
        email: body.email,
        secrets: linkSecrets,
      });
      linkVerificationSent = result.sent;
      if (result.sent) {
        const pending = await pendingLinkRequest(user.id);
        if (pending) await markLinkEmailSent(pending.id);
      }
    }

    const token = await createSession(req, user);
    await logAudit({
      userId: user.id,
      action: 'auth.register',
      entity: 'users',
      entityId: user.id,
      metadata: pendingLinkClientId ? { pendingLinkClientId, linkVerificationSent } : undefined,
      ip: clientIp(req),
    });
    res.status(201).json({
      token,
      user: publicUser(user),
      pendingClientLink: pendingLinkClientId != null,
      linkVerificationSent,
      linkEmailConfigured,
    });
  }),
);

const verifyLinkSchema = z.object({
  token: z.string({ message: 'Link inválido.' }).min(10).max(512),
  email: emailSchema,
  password: z.string({ message: 'Informe a senha.' }).min(1).max(128),
});

// Conclui o vínculo conta ↔ ficha pré-cadastrada: exige o token
// enviado ao e-mail da ficha E a senha da conta criada com esse
// e-mail. Sem os dois, nada é vinculado (auditoria 2026-12-12, A1).
authRouter.post(
  '/verify-client-link',
  passwordLimiter,
  asyncHandler(async (req, res) => {
    ensureAuthConfigured();
    const body = parseBody(verifyLinkSchema, req);
    const [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.email, body.email))
      .limit(1);
    const passwordOk = await verifyPassword(
      body.password,
      user?.passwordHash ?? (await dummyHash()),
    );
    if (!user || !passwordOk || !user.isActive) {
      throw unauthorized('E-mail ou senha incorretos.');
    }
    const { clientId } = await approveLinkByToken(body.token, user.id);
    await logAudit({
      userId: user.id,
      action: 'auth.client_link_verified',
      entity: 'clients',
      entityId: clientId,
      ip: clientIp(req),
    });
    res.json({ ok: true, clientId });
  }),
);

// Estado do vínculo pendente da conta logada — o app mostra o aviso
// com campo de código (confirmação automática) ou, sem SMTP, explica
// que o envio automático ainda não está configurado.
authRouter.get(
  '/client-link/status',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const pending = await pendingLinkRequest(me.id);
    res.json({
      pending: pending != null,
      emailConfigured: isEmailConfigured(),
      codeExpiresAt: pending?.codeExpiresAt?.toISOString() ?? null,
      canResendAt: pending?.codeSentAt
        ? new Date(pending.codeSentAt.getTime() + LINK_RESEND_COOLDOWN_MS).toISOString()
        : null,
    });
  }),
);

const confirmLinkCodeSchema = z.object({
  code: z
    .string({ message: 'Informe o código de 6 dígitos.' })
    .trim()
    .regex(/^\d{6}$/, 'Informe o código de 6 dígitos enviado ao seu e-mail.'),
});

// Confirmação automática: cliente logada digita o código recebido no
// e-mail da ficha e o vínculo fecha sozinho.
authRouter.post(
  '/client-link/confirm',
  requireAuth,
  linkConfirmLimiter,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(confirmLinkCodeSchema, req);
    const { clientId } = await approveLinkByCode(me.id, body.code);
    await logAudit({
      userId: me.id,
      action: 'auth.client_link_verified',
      entity: 'clients',
      entityId: clientId,
      metadata: { method: 'code' },
      ip: clientIp(req),
    });
    res.json({ ok: true, clientId });
  }),
);

// Reenvio do código/link para o e-mail da conta (que é o da ficha).
// Rotaciona os segredos: código/link anteriores deixam de valer.
authRouter.post(
  '/client-link/resend',
  requireAuth,
  linkResendLimiter,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const pending = await pendingLinkRequest(me.id);
    if (!pending) {
      throw badRequest('Nenhum vínculo aguardando confirmação nesta conta.');
    }
    if (!isEmailConfigured()) {
      // Honesto: sem SMTP não há envio; o pedido continua pendente.
      res.json({ ok: true, sent: false, emailConfigured: false });
      return;
    }
    if (
      pending.codeSentAt &&
      Date.now() - pending.codeSentAt.getTime() < LINK_RESEND_COOLDOWN_MS
    ) {
      throw tooManyRequests(
        'Código enviado há pouco. Aguarde um minuto antes de pedir outro.',
      );
    }
    const secrets = await rotateLinkSecrets(pending.id);
    const result = await sendLinkVerificationEmail({
      name: me.name,
      email: me.email,
      secrets,
    });
    if (result.sent) await markLinkEmailSent(pending.id);
    await logAudit({
      userId: me.id,
      action: 'auth.client_link_resend',
      entity: 'clients',
      entityId: pending.clientId,
      metadata: { sent: result.sent },
      ip: clientIp(req),
    });
    res.json({ ok: true, sent: result.sent, emailConfigured: true });
  }),
);

const loginSchema = z.object({
  email: emailSchema,
  password: z.string({ message: 'Informe a senha.' }).min(1, 'Informe a senha.').max(128),
});

authRouter.post(
  '/login',
  loginLimiter,
  loginAccountLimiter,
  asyncHandler(async (req, res) => {
    ensureAuthConfigured();
    const body = parseBody(loginSchema, req);
    const [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.email, body.email))
      .limit(1);
    const passwordOk = await verifyPassword(
      body.password,
      user?.passwordHash ?? (await dummyHash()),
    );
    if (!user || !passwordOk) {
      // Tentativa falha registrada p/ a tela de Segurança (admin).
      await logAudit({
        userId: user?.id ?? null,
        action: 'auth.login_failed',
        entity: 'users',
        entityId: user?.id ?? null,
        metadata: { email: body.email, reason: user ? 'senha_incorreta' : 'email_nao_cadastrado' },
        ip: clientIp(req),
      });
      throw unauthorized('E-mail ou senha incorretos.');
    }
    if (!user.isActive) {
      await logAudit({
        userId: user.id,
        action: 'auth.login_failed',
        entity: 'users',
        entityId: user.id,
        metadata: { email: body.email, reason: 'conta_inativa' },
        ip: clientIp(req),
      });
      throw forbidden('Conta inativa. Fale com o salão.');
    }

    const token = await createSession(req, user);
    await logAudit({
      userId: user.id,
      action: 'auth.login',
      entity: 'users',
      entityId: user.id,
      ip: clientIp(req),
    });
    res.json({ token, user: publicUser(user) });
  }),
);

authRouter.post(
  '/logout',
  requireAuth,
  asyncHandler(async (req, res) => {
    await db
      .update(sessionsTable)
      .set({ revokedAt: new Date() })
      .where(eq(sessionsTable.tokenHash, req.authSessionTokenHash ?? ''));
    res.json({ ok: true });
  }),
);

authRouter.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json({ user: authUser(req) });
  }),
);

const updateMeSchema = z
  .object({
    name: nameSchema.optional(),
    phone: optionalPhoneSchema,
    whatsapp: optionalPhoneSchema,
    birthDate: birthDateSchema,
    avatarUrl: imageUrlSchema,
  })
  .refine((value) => Object.keys(value).length > 0, 'Nada para atualizar.');

authRouter.patch(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(updateMeSchema, req);
    const [updated] = await db
      .update(usersTable)
      .set(body)
      .where(eq(usersTable.id, me.id))
      .returning();
    if (!updated) throw unauthorized();

    if (body.avatarUrl !== undefined) {
      await db
        .update(professionalsTable)
        .set({ photoUrl: body.avatarUrl })
        .where(eq(professionalsTable.userId, me.id));
    }
    // Sincroniza a cliente vinculada (quando existir).
    const clientPatch: Record<string, unknown> = {};
    if (body.name !== undefined) clientPatch.name = body.name;
    if (body.phone !== undefined) clientPatch.phone = body.phone;
    if (body.whatsapp !== undefined) clientPatch.whatsapp = body.whatsapp;
    if (body.birthDate !== undefined) clientPatch.birthDate = body.birthDate;
    if (Object.keys(clientPatch).length > 0) {
      await db.update(clientsTable).set(clientPatch).where(eq(clientsTable.userId, me.id));
    }
    res.json({ user: publicUser(updated) });
  }),
);

const changePasswordSchema = z.object({
  currentPassword: z.string({ message: 'Informe a senha atual.' }).min(1).max(128),
  newPassword: passwordSchema,
});

authRouter.post(
  '/change-password',
  requireAuth,
  passwordLimiter,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(changePasswordSchema, req);
    const [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, me.id))
      .limit(1);
    if (!user) throw unauthorized();
    if (!(await verifyPassword(body.currentPassword, user.passwordHash))) {
      await logAudit({
        userId: me.id,
        action: 'auth.change_password_failed',
        entity: 'users',
        entityId: me.id,
        ip: clientIp(req),
      });
      throw badRequest('Senha atual incorreta.');
    }
    await db
      .update(usersTable)
      .set({
        passwordHash: await hashPassword(body.newPassword),
        // Troca feita: a senha temporária do admin deixa de valer.
        mustChangePassword: false,
      })
      .where(eq(usersTable.id, me.id));
    // Revoga as outras sessões; a atual continua válida.
    await db
      .update(sessionsTable)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(sessionsTable.userId, me.id),
          isNull(sessionsTable.revokedAt),
          ne(sessionsTable.tokenHash, req.authSessionTokenHash ?? ''),
        ),
      );
    await logAudit({
      userId: me.id,
      action: 'auth.change_password',
      entity: 'users',
      entityId: me.id,
      ip: clientIp(req),
    });
    res.json({ ok: true });
  }),
);

const forgotSchema = z.object({ email: emailSchema });

authRouter.post(
  '/forgot-password',
  passwordLimiter,
  forgotAccountLimiter,
  asyncHandler(async (req, res) => {
    const body = parseBody(forgotSchema, req);
    const emailConfigured = isEmailConfigured();
    const [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.email, body.email))
      .limit(1);

    // Resposta sempre igual (não revela se o e-mail existe).
    if (user && user.isActive) {
      const token = randomToken();
      // Invalida pedidos anteriores ainda não usados.
      await db
        .update(passwordResetsTable)
        .set({ usedAt: new Date() })
        .where(
          and(eq(passwordResetsTable.userId, user.id), isNull(passwordResetsTable.usedAt)),
        );
      await db.insert(passwordResetsTable).values({
        userId: user.id,
        tokenHash: sha256Hex(token),
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      });
      if (emailConfigured) {
        const base = appBaseUrl();
        const link = base
          ? `${base}/redefinir-senha?token=${encodeURIComponent(token)}`
          : `/redefinir-senha?token=${encodeURIComponent(token)}`;
        // Envio assíncrono: resposta não espera o SMTP (anti-timing).
        void sendEmail(
          user.email,
          'Redefinição de senha — Erides Souza Estúdio',
          [
            `Olá, ${user.name}.`,
            '',
            'Recebemos um pedido para redefinir a sua senha do Erides Souza Estúdio.',
            `Acesse o link abaixo em até 1 hora para criar uma nova senha:`,
            link,
            '',
            'Se não foi você, ignore este e-mail — sua senha continua a mesma.',
          ].join('\n'),
        );
      } else {
        // Sem SMTP: nenhum envio é simulado; só o log estruturado.
        console.log(
          JSON.stringify({
            level: 'warn',
            event: 'auth.forgot_password.email_not_configured',
            userId: user.id,
          }),
        );
      }
      await logAudit({
        userId: user.id,
        action: 'auth.forgot_password',
        entity: 'users',
        entityId: user.id,
        metadata: { emailConfigured },
        ip: clientIp(req),
      });
    }
    res.json({ ok: true, emailConfigured });
  }),
);

const resetSchema = z.object({
  token: z.string({ message: 'Token inválido.' }).min(10).max(512),
  newPassword: passwordSchema,
});

authRouter.post(
  '/reset-password',
  passwordLimiter,
  asyncHandler(async (req, res) => {
    const body = parseBody(resetSchema, req);
    const [reset] = await db
      .select()
      .from(passwordResetsTable)
      .where(eq(passwordResetsTable.tokenHash, sha256Hex(body.token)))
      .limit(1);
    if (!reset || reset.usedAt != null || reset.expiresAt.getTime() <= Date.now()) {
      throw badRequest('Link de redefinição inválido ou expirado. Peça um novo.');
    }
    const newPasswordHash = await hashPassword(body.newPassword);
    await db.transaction(async (tx) => {
      // Reivindica o token atomicamente (uso único mesmo sob concorrência):
      // só quem marcar used_at primeiro troca a senha.
      const [claimed] = await tx
        .update(passwordResetsTable)
        .set({ usedAt: new Date() })
        .where(
          and(eq(passwordResetsTable.id, reset.id), isNull(passwordResetsTable.usedAt)),
        )
        .returning({ id: passwordResetsTable.id });
      if (!claimed) {
        throw badRequest('Link de redefinição inválido ou expirado. Peça um novo.');
      }
      await tx
        .update(usersTable)
        .set({ passwordHash: newPasswordHash, mustChangePassword: false })
        .where(eq(usersTable.id, reset.userId));
      await tx
        .update(sessionsTable)
        .set({ revokedAt: new Date() })
        .where(
          and(eq(sessionsTable.userId, reset.userId), isNull(sessionsTable.revokedAt)),
        );
    });
    await logAudit({
      userId: reset.userId,
      action: 'auth.reset_password',
      entity: 'users',
      entityId: reset.userId,
      ip: clientIp(req),
    });
    res.json({ ok: true });
  }),
);
