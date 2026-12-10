/** Autenticação (Bearer JWT + sessão revogável) e autorização por papel. */
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import {
  db,
  professionalsTable,
  sessionsTable,
  usersTable,
  type UserRole,
} from '@workspace/db';
import { and, eq } from 'drizzle-orm';
import { isAuthConfigured, sha256Hex, verifyJwt } from '../lib/auth.js';
import { asyncHandler, forbidden, serviceUnavailable, unauthorized } from '../lib/errors.js';
import { publicUser, type PublicUser } from '../lib/serialize.js';
import { AUTH_NOT_CONFIGURED_MESSAGE } from '../lib/session.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      authUser?: PublicUser;
      authSessionTokenHash?: string;
      linkedProfessional?: ProfessionalRow;
    }
  }
}

export const requireAuth: RequestHandler = asyncHandler(
  async (req: Request, _res: Response, next: NextFunction) => {
    if (!isAuthConfigured()) throw serviceUnavailable(AUTH_NOT_CONFIGURED_MESSAGE);
    const header = req.get('authorization') ?? '';
    const match = header.match(/^Bearer\s+(.+)$/i);
    if (!match?.[1]) throw unauthorized();
    const token = match[1].trim();
    const payload = verifyJwt(token);
    if (!payload) throw unauthorized();

    const tokenHash = sha256Hex(token);
    const [session] = await db
      .select()
      .from(sessionsTable)
      .where(eq(sessionsTable.tokenHash, tokenHash))
      .limit(1);
    if (
      !session ||
      session.userId !== payload.sub ||
      session.revokedAt != null ||
      session.expiresAt.getTime() <= Date.now()
    ) {
      throw unauthorized();
    }

    const [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, payload.sub))
      .limit(1);
    if (!user) throw unauthorized();
    if (!user.isActive) throw forbidden('Conta inativa. Fale com o salão.');

    req.authUser = publicUser(user);
    req.authSessionTokenHash = tokenHash;
    next();
  },
);

/** Deve vir depois de requireAuth. */
export function requireRole(...roles: UserRole[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.authUser) return next(unauthorized());
    if (!roles.includes(req.authUser.role)) return next(forbidden());
    next();
  };
}

export const requireAdmin: RequestHandler[] = [requireAuth, requireRole('admin')];

export type ProfessionalRow = typeof professionalsTable.$inferSelect;

/** Profissional ATIVA vinculada à conta, ou null. */
export async function linkedActiveProfessional(
  userId: number,
): Promise<ProfessionalRow | null> {
  const [professional] = await db
    .select()
    .from(professionalsTable)
    .where(
      and(
        eq(professionalsTable.userId, userId),
        eq(professionalsTable.isActive, true),
      ),
    )
    .limit(1);
  return professional ?? null;
}

/**
 * Equipe autorizada (Fase 8 complementar): admin OU profissional com
 * vínculo ativo (professionals.user_id = conta e is_active). Cliente
 * comum recebe 403; profissional sem vínculo ativo também. A
 * profissional vinculada fica em req.linkedProfessional.
 */
export const requireAdminOrProfessional: RequestHandler[] = [
  requireAuth,
  asyncHandler(async (req: Request, _res: Response, next: NextFunction) => {
    const user = authUser(req);
    if (user.role === 'admin') return next();
    if (user.role !== 'professional') throw forbidden();
    const professional = await linkedActiveProfessional(user.id);
    if (!professional) {
      throw forbidden(
        'Sua conta de profissional não está vinculada a um cadastro ativo do salão.',
      );
    }
    req.linkedProfessional = professional;
    next();
  }),
];

/** Usuário autenticado (garantido após requireAuth). */
export function authUser(req: Request): PublicUser {
  if (!req.authUser) throw unauthorized();
  return req.authUser;
}
