/** Health checks: liveness (sempre 200) e readiness (consulta o banco). */
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { db } from '@workspace/db';
import { sql } from 'drizzle-orm';
import { asyncHandler } from '../lib/errors.js';

export const healthRouter = Router();

healthRouter.get('/healthz', (_req, res) => {
  res.json({ status: 'ok' });
});

// /health consulta o banco: limite por IP para não virar vetor de
// carga anônimo (auditoria 2026-12-12, M7). /healthz (liveness do
// keep-alive) continua leve e sem consulta.
const healthLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 'erro', message: 'Muitas requisições. Aguarde um minuto.' },
});

healthRouter.get(
  '/health',
  healthLimiter,
  asyncHandler(async (_req, res) => {
    try {
      await Promise.race([
        db.execute(sql`SELECT 1`),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('timeout')), 3_000),
        ),
      ]);
      res.json({ status: 'ok', database: 'ok' });
    } catch {
      res.status(503).json({ status: 'erro', database: 'erro' });
    }
  }),
);
