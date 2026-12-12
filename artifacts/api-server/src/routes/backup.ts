/**
 * Backup/restauração (Fase 8) — contrato para o frontend (somente admin):
 *
 * POST /api/admin/backup { password } (step-up)
 *   Baixa o backup completo versionado (JSON, attachment) com manifesto
 *   (contagens + checksum SHA-256 por tabela e total). Sem hash de
 *   senha/sessões/tokens/push — ver lib/backup.ts. Auditado.
 *
 * POST /api/admin/backup/restore
 *   Body: { backup: <objeto do arquivo>, confirmation: "RESTAURAR",
 *           password: <senha atual do admin> }
 *   Restaura SOMENTE em banco novo/vazio (recusa 409 se houver dados
 *   reais — nunca por cima da produção), com checksum conferido e tudo
 *   em uma transação. A conta do admin que restaura (mesmo e-mail)
 *   mantém a senha; as demais precisam redefinir. Auditado.
 *   Procedimento completo: docs/BACKUP-E-RECUPERACAO.md.
 */
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { db, usersTable } from '@workspace/db';
import { eq } from 'drizzle-orm';
import { verifyPassword } from '../lib/auth.js';
import { logAudit } from '../lib/audit.js';
import { createBackup, decryptBackup, encryptBackup, restoreBackup, verifyBackup } from '../lib/backup.js';
import { asyncHandler, badRequest, unauthorized } from '../lib/errors.js';
import { clientIp } from '../lib/session.js';
import { parseBody } from '../lib/validation.js';
import { authUser, requireAdmin } from '../middlewares/auth.js';

export const backupRouter = Router();

const backupLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Muitas tentativas. Aguarde alguns minutos e tente de novo.' },
});

const exportSchema = z.object({ password: z.string().min(1, 'Informe sua senha.') });

backupRouter.post(
  '/admin/backup',
  ...requireAdmin,
  backupLimiter,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(exportSchema, req);
    const [admin] = await db.select().from(usersTable).where(eq(usersTable.id, me.id)).limit(1);
    if (!admin || !(await verifyPassword(body.password, admin.passwordHash))) {
      throw badRequest('Senha incorreta. Backup não gerado.');
    }
    const backup = await createBackup();
    // Arquivo baixado sai criptografado com a senha do admin (M4):
    // vazamento do arquivo não entrega dado pessoal em texto puro.
    const encrypted = encryptBackup(backup, body.password);
    await logAudit({
      userId: me.id,
      action: 'backup.export',
      entity: 'backup',
      metadata: { totalRows: backup.manifest.totalRows, sha256: backup.manifest.sha256 },
      ip: clientIp(req),
    });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="meu-salao-backup-${backup.generatedAt.slice(0, 10)}.json"`,
    );
    res.send(JSON.stringify(encrypted));
  }),
);

const restoreSchema = z.object({
  backup: z.record(z.string(), z.unknown(), { message: 'Envie o objeto do backup.' }),
  confirmation: z.literal('RESTAURAR', {
    message: 'Digite exatamente RESTAURAR para confirmar.',
  }),
  password: z.string({ message: 'Informe a sua senha.' }).min(1).max(128),
});

backupRouter.post(
  '/admin/backup/restore',
  ...requireAdmin,
  backupLimiter,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(restoreSchema, req);
    const [admin] = await db.select().from(usersTable).where(eq(usersTable.id, me.id)).limit(1);
    if (!admin) throw unauthorized();
    if (!(await verifyPassword(body.password, admin.passwordHash))) {
      throw badRequest('Senha incorreta. Nada foi restaurado.');
    }
    const backup = verifyBackup(decryptBackup(body.backup, body.password));
    const result = await restoreBackup(backup, {
      id: admin.id,
      email: admin.email,
      passwordHash: admin.passwordHash,
    });
    // Auditoria gravada DEPOIS (a tabela restaurada não a contém). O
    // userId é o do admin restaurado quando o e-mail coincide; senão o
    // registro fica sem ator para não violar a FK.
    const [restoredAdmin] = await db
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(eq(usersTable.email, admin.email))
      .limit(1);
    await logAudit({
      userId: restoredAdmin?.id ?? null,
      action: 'backup.restore',
      entity: 'backup',
      metadata: {
        totalRows: result.totalRows,
        passwordsKept: result.passwordsKept,
        passwordsResetRequired: result.passwordsResetRequired,
        backupGeneratedAt: backup.generatedAt,
      },
      ip: clientIp(req),
    });
    res.json({
      ok: true,
      message:
        'Backup restaurado. Faça login de novo; as demais contas precisam redefinir a senha e reativar o push.',
      ...result,
    });
  }),
);
