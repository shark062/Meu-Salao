/**
 * Relatório por profissional (Fase 8) — somente admin:
 * GET /api/admin/reports/professionals?period=hoje|ontem|7d|30d|mes|
 *     mes_anterior|ano|custom&from=AAAA-MM-DD&to=AAAA-MM-DD
 * GET /api/admin/reports/professionals/:id?period=...
 * Semântica em lib/reports.ts. O endpoint antigo
 * /admin/professionals/:id/performance continua intacto.
 */
import { Router } from 'express';
import { z } from 'zod';
import { resolvePeriod } from '../lib/financial.js';
import { asyncHandler, notFound } from '../lib/errors.js';
import { professionalReportDetail, professionalsReport } from '../lib/reports.js';
import { parseIdParam, parseQuery } from '../lib/validation.js';
import { requireAdmin } from '../middlewares/auth.js';

export const reportsRouter = Router();

const periodQuery = z.object({
  period: z.string().trim().max(20).optional(),
  from: z.string().trim().max(10).optional(),
  to: z.string().trim().max(10).optional(),
});

reportsRouter.get(
  '/admin/reports/professionals',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const period = resolvePeriod(parseQuery(periodQuery, req));
    res.json(await professionalsReport(period));
  }),
);

reportsRouter.get(
  '/admin/reports/professionals/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const period = resolvePeriod(parseQuery(periodQuery, req));
    const detail = await professionalReportDetail(period, parseIdParam(req));
    if (!detail) throw notFound('Profissional não encontrada.');
    res.json(detail);
  }),
);
