/**
 * Sessões: JWT HS256 + linha em `sessions` guardando só o sha256 do token.
 * Isso permite revogar (logout, troca de senha, reset) de verdade.
 */
import type { Request } from 'express';
import { db, sessionsTable, usersTable } from '@workspace/db';
import { eq } from 'drizzle-orm';
import { sha256Hex, signJwt } from './auth.js';
import { serviceUnavailable } from './errors.js';
import type { UserRow } from './serialize.js';

export const AUTH_NOT_CONFIGURED_MESSAGE =
  'Autenticação não configurada no servidor. Defina AUTH_JWT_SECRET (mínimo 32 caracteres).';

export function clientIp(req: Request): string | null {
  return req.ip ?? req.socket.remoteAddress ?? null;
}

/** Cria sessão e retorna o token. Lança 503 se AUTH_JWT_SECRET não estiver válido. */
export async function createSession(req: Request, user: UserRow): Promise<string> {
  const signed = signJwt(user.id, user.role);
  if (!signed) throw serviceUnavailable(AUTH_NOT_CONFIGURED_MESSAGE);
  await db.insert(sessionsTable).values({
    userId: user.id,
    tokenHash: sha256Hex(signed.token),
    userAgent: req.get('user-agent')?.slice(0, 512) ?? null,
    ip: clientIp(req),
    expiresAt: signed.expiresAt,
  });
  await db
    .update(usersTable)
    .set({ lastLoginAt: new Date() })
    .where(eq(usersTable.id, user.id));
  return signed.token;
}
