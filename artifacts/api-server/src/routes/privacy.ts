/**
 * Rotas LGPD da própria conta (Fase 8) — contrato para o frontend:
 *
 * POST /api/me/data-export { password } (step-up)
 *   Autenticada (qualquer papel). Baixa JSON completo dos próprios dados
 *   (Content-Disposition: attachment). Sem hash/token/chaves push, sem
 *   dados de terceiros. Acesso auditado (`lgpd.data_export`).
 *
 * POST /api/me/account/delete  { password, confirmation: "EXCLUIR MINHA CONTA" }
 *   Autenticada; só a PRÓPRIA conta (não existe parâmetro de id — admin
 *   não apaga outra pessoa por aqui). Exige senha atual + confirmação
 *   textual exata. Anonimiza conforme lib/privacy.ts, revoga sessões e
 *   impede login. Admin única ativa recebe 409. Resposta: resumo com
 *   contagens do que foi cancelado/revogado. Auditado (`lgpd.account_delete`).
 */
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { db, usersTable } from '@workspace/db';
import { eq } from 'drizzle-orm';
import { verifyPassword } from '../lib/auth.js';
import { logAudit } from '../lib/audit.js';
import { asyncHandler, badRequest, unauthorized } from '../lib/errors.js';
import { deleteOwnAccount, exportOwnData } from '../lib/privacy.js';
import { clientIp } from '../lib/session.js';
import { parseBody } from '../lib/validation.js';
import { authUser, requireAuth } from '../middlewares/auth.js';

export const privacyRouter = Router();

const sensitiveLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Muitas tentativas. Aguarde alguns minutos e tente de novo.' },
});

async function ownUserRow(userId: number) {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  if (!user) throw unauthorized();
  return user;
}

privacyRouter.post(
  '/me/data-export',
  requireAuth,
  sensitiveLimiter,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(z.object({ password: z.string().min(1, 'Informe sua senha.') }), req);
    const user = await ownUserRow(me.id);
    if (!(await verifyPassword(body.password, user.passwordHash))) {
      throw badRequest('Senha incorreta. Exportação não gerada.');
    }
    const data = await exportOwnData(user);
    await logAudit({
      userId: me.id,
      action: 'lgpd.data_export',
      entity: 'users',
      entityId: me.id,
      ip: clientIp(req),
    });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="meus-dados-meu-salao-${new Date().toISOString().slice(0, 10)}.json"`,
    );
    res.send(JSON.stringify(data, null, 2));
  }),
);

const deleteAccountSchema = z.object({
  password: z.string({ message: 'Informe a sua senha.' }).min(1).max(128),
  confirmation: z.literal('EXCLUIR MINHA CONTA', {
    message: 'Digite exatamente EXCLUIR MINHA CONTA para confirmar.',
  }),
});

privacyRouter.post(
  '/me/account/delete',
  requireAuth,
  sensitiveLimiter,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(deleteAccountSchema, req);
    const user = await ownUserRow(me.id);
    if (!(await verifyPassword(body.password, user.passwordHash))) {
      throw badRequest('Senha incorreta. A conta não foi excluída.');
    }
    const summary = await deleteOwnAccount(user);
    await logAudit({
      userId: me.id,
      action: 'lgpd.account_delete',
      entity: 'users',
      entityId: me.id,
      metadata: { ...summary },
      ip: clientIp(req),
    });
    res.json({
      ok: true,
      message:
        'Conta excluída e dados pessoais anonimizados. Registros financeiros e documentos assinados foram preservados sem o seu cadastro, conforme a política de retenção.',
      summary,
    });
  }),
);
