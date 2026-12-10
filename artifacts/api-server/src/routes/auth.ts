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
import { and, eq, isNull, ne } from 'drizzle-orm';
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
  unauthorized,
} from '../lib/errors.js';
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
    try {
      user = await db.transaction(async (tx) => {
        const [created] = await tx
          .insert(usersTable)
          .values({
            name: body.name,
            email: body.email,
            passwordHash,
            role: 'client',
            phone: body.phone ?? null,
            whatsapp: body.whatsapp ?? null,
            birthDate: body.birthDate ?? null,
          })
          .returning();
        if (!created) throw new Error('insert users sem retorno');
        await tx.insert(clientsTable).values({
          userId: created.id,
          name: body.name,
          email: body.email,
          phone: body.phone ?? null,
          whatsapp: body.whatsapp ?? null,
          birthDate: body.birthDate ?? null,
        });
        return created;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('Este e-mail já está cadastrado. Faça login.');
      throw err;
    }

    const token = await createSession(req, user);
    await logAudit({
      userId: user.id,
      action: 'auth.register',
      entity: 'users',
      entityId: user.id,
      ip: clientIp(req),
    });
    res.status(201).json({ token, user: publicUser(user) });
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
    if (!user || !passwordOk) throw unauthorized('E-mail ou senha incorretos.');
    if (!user.isActive) throw forbidden('Conta inativa. Fale com o salão.');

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
      throw badRequest('Senha atual incorreta.');
    }
    await db
      .update(usersTable)
      .set({ passwordHash: await hashPassword(body.newPassword) })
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
        .set({ passwordHash: newPasswordHash })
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
