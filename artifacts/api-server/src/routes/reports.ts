/**
 * Relatório por profissional (Fase 8) — admin vê todas; profissional, só ela:
 * GET /api/admin/reports/professionals?period=hoje|ontem|7d|30d|mes|
 *     mes_anterior|ano|custom&from=AAAA-MM-DD&to=AAAA-MM-DD
 * GET /api/admin/reports/professionals/:id?period=...
 * Semântica em lib/reports.ts. O endpoint antigo
 * /admin/professionals/:id/performance continua intacto.
 */
import { Router } from 'express';
import { z } from 'zod';
import { resolvePeriod } from '../lib/financial.js';
import { asyncHandler, forbidden, notFound } from '../lib/errors.js';
import { professionalReportDetail, professionalsReport } from '../lib/reports.js';
import { parseIdParam, parseQuery } from '../lib/validation.js';
import { authUser, requireAdmin, requireAdminOrProfessional } from '../middlewares/auth.js';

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
  ...requireAdminOrProfessional,
  asyncHandler(async (req, res) => {
    const period = resolvePeriod(parseQuery(periodQuery, req));
    const id = parseIdParam(req);
    // Profissional só vê o relatório dela.
    if (authUser(req).role === 'professional' && req.linkedProfessional?.id !== id) {
      throw forbidden('Você só pode ver o seu próprio relatório.');
    }
    const detail = await professionalReportDetail(period, id);
    if (!detail) throw notFound('Profissional não encontrada.');
    res.json(detail);
  }),
);
