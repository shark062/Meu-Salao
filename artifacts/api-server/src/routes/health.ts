/** Health checks: liveness (sempre 200) e readiness (consulta o banco). */
import { Router } from 'express';
import { db } from '@workspace/db';
import { sql } from 'drizzle-orm';
import { asyncHandler } from '../lib/errors.js';

export const healthRouter = Router();

healthRouter.get('/healthz', (_req, res) => {
  res.json({ status: 'ok' });
});

healthRouter.get(
  '/health',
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
