/** Erro HTTP com mensagem segura para exibir ao cliente (em português). */
export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = 'ApiError';
  }
}

export const badRequest = (message: string) => new ApiError(400, message);
export const unauthorized = (message = 'Sessão inválida ou expirada. Faça login novamente.') =>
  new ApiError(401, message);
export const forbidden = (message = 'Você não tem permissão para esta ação.') =>
  new ApiError(403, message);
export const notFound = (message = 'Recurso não encontrado.') => new ApiError(404, message);
export const conflict = (message: string) => new ApiError(409, message);
export const unprocessable = (message: string) => new ApiError(422, message);
export const serviceUnavailable = (message: string) => new ApiError(503, message);

/** Wrapper para handlers async: encaminha rejeições ao error handler. */
import type { NextFunction, Request, RequestHandler, Response } from 'express';

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    fn(req, res, next).catch(next);
  };
}

/** true se o erro (ou sua causa) é violação de unicidade do PostgreSQL (23505). */
export function isUniqueViolation(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current != null; depth++) {
    if (typeof current === 'object' && 'code' in current) {
      if ((current as { code?: unknown }).code === '23505') return true;
    }
    current =
      typeof current === 'object' && 'cause' in current
        ? (current as { cause?: unknown }).cause
        : null;
  }
  return false;
}
