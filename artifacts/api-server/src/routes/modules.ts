/**
 * Módulos que faltavam nos menus (correções frente B):
 * - GET /admin/financial/revenue: Faturamento (indicadores do período,
 *   comparativo com o período anterior equivalente, fatias por
 *   categoria/serviço/profissional/forma de pagamento). Reusa a
 *   semântica de lib/financial.ts (competência × caixa).
 * - GET /admin/financial/expenses-overview: Despesas (pagas no período,
 *   a pagar, vencidas, vencendo, por categoria, próximas contas).
 *   Lista/cadastro/baixa/estorno seguem em /admin/financial/transactions.
 * - GET /admin/security/*: Segurança (sessões ativas com revogação,
 *   tentativas de login, auditoria, contas por papel, canais).
 *   Troca de senha segue em POST /auth/change-password.
 * - GET /products: vitrine da cliente (só ativos, sem custo/fornecedor/
 *   código interno; disponibilidade real do estoque).
 * Admin-only onde indicado: cliente/profissional recebem 403.
 */
import { Router } from 'express';
import { z } from 'zod';
import {
  appointmentsTable,
  auditLogsTable,
  db,
  financialTransactionsTable,
  productsTable,
  professionalsTable,
  servicesTable,
  sessionsTable,
  usersTable,
} from '@workspace/db';
import {
  and, asc, count, desc, eq, gt, gte, ilike, inArray, isNull, lt, ne, or, sql, type SQL,
} from 'drizzle-orm';
import { logAudit } from '../lib/audit.js';
import { isAuthConfigured } from '../lib/auth.js';
import { getChannelsStatus } from '../lib/channels.js';
import { todayKey } from '../lib/dates.js';
import { asyncHandler, notFound } from '../lib/errors.js';
import {
  FATURAMENTO_CATEGORIES,
  computeCharts,
  computeSummary,
  periodView,
  resolvePeriod,
  toSlices,
  type ResolvedPeriod,
} from '../lib/financial.js';
import { clientIp } from '../lib/session.js';
import { parseIdParam, parseQuery } from '../lib/validation.js';
import { authUser, requireAdmin, requireAuth } from '../middlewares/auth.js';

export const modulesRouter = Router();

const periodQuery = z.object({
  period: z.string().trim().max(20).optional(),
  from: z.string().trim().max(10).optional(),
  to: z.string().trim().max(10).optional(),
});

function addDays(dateOnly: string, days: number): string {
  const [y, m, d] = dateOnly.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

/** Período anterior equivalente (mesma duração, imediatamente antes). */
function previousPeriod(period: ResolvedPeriod): ResolvedPeriod {
  if (period.key === 'mes') return resolvePeriod({ period: 'mes_anterior' });
  if (period.key === 'hoje') return resolvePeriod({ period: 'ontem' });
  const length = daysBetween(period.from, period.to);
  const to = addDays(period.from, -1);
  const from = addDays(to, -(length - 1));
  return resolvePeriod({ period: 'custom', from, to });
}

function changePercent(current: number, previous: number): number | null {
  if (previous === 0) return current === 0 ? 0 : null;
  return Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
}

async function completedStats(period: ResolvedPeriod) {
  const rows = await db
    .select({
      clientId: appointmentsTable.clientId,
      serviceId: appointmentsTable.serviceId,
      professionalId: appointmentsTable.professionalId,
      priceCents: appointmentsTable.priceCents,
      discountCents: appointmentsTable.discountCents,
    })
    .from(appointmentsTable)
    .where(
      and(
        eq(appointmentsTable.status, 'concluido'),
        gte(appointmentsTable.completedAt, period.start),
        lt(appointmentsTable.completedAt, period.end),
      ),
    );
  const serviceRevenueCents = rows.reduce(
    (sum, r) => sum + Math.max(0, (r.priceCents ?? 0) - r.discountCents),
    0,
  );
  return {
    rows,
    appointments: rows.length,
    uniqueClients: new Set(rows.map((r) => r.clientId)).size,
    serviceRevenueCents,
    ticketMedioCents: rows.length ? Math.round(serviceRevenueCents / rows.length) : 0,
  };
}

// ---------------------------------------------------------------------------
// Faturamento
// ---------------------------------------------------------------------------

modulesRouter.get(
  '/admin/financial/revenue',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const query = parseQuery(periodQuery, req);
    const period = resolvePeriod(query);
    const previous = previousPeriod(period);
    const [summary, previousSummary, charts, stats, previousStats, categoryRows] =
      await Promise.all([
        computeSummary(period),
        computeSummary(previous),
        computeCharts(period),
        completedStats(period),
        completedStats(previous),
        db
          .select({
            category: financialTransactionsTable.category,
            amountCents: financialTransactionsTable.amountCents,
          })
          .from(financialTransactionsTable)
          .where(
            and(
              eq(financialTransactionsTable.kind, 'receita'),
              inArray(financialTransactionsTable.category, [...FATURAMENTO_CATEGORIES]),
              ne(financialTransactionsTable.status, 'estornado'),
              eq(financialTransactionsTable.isReversal, false),
              gte(financialTransactionsTable.createdAt, period.start),
              lt(financialTransactionsTable.createdAt, period.end),
            ),
          ),
      ]);

    const byCategory = new Map<string, number>();
    for (const row of categoryRows) {
      const key = row.category ?? 'Sem categoria';
      byCategory.set(key, (byCategory.get(key) ?? 0) + row.amountCents);
    }

    // Rankings com contagem de atendimentos (serviço/profissional).
    const [serviceRows, professionalRows] = await Promise.all([
      db.select({ id: servicesTable.id, name: servicesTable.name }).from(servicesTable),
      db
        .select({ id: professionalsTable.id, name: professionalsTable.name })
        .from(professionalsTable),
    ]);
    const serviceName = new Map(serviceRows.map((r) => [r.id, r.name]));
    const professionalName = new Map(professionalRows.map((r) => [r.id, r.name]));
    const ranking = (keyOf: (r: (typeof stats.rows)[number]) => string) => {
      const map = new Map<string, { label: string; valueCents: number; appointments: number }>();
      for (const row of stats.rows) {
        const label = keyOf(row);
        const entry = map.get(label) ?? { label, valueCents: 0, appointments: 0 };
        entry.valueCents += Math.max(0, (row.priceCents ?? 0) - row.discountCents);
        entry.appointments += 1;
        map.set(label, entry);
      }
      return [...map.values()].sort((a, b) => b.valueCents - a.valueCents);
    };

    const compare = (current: number, prev: number) => ({
      currentCents: current,
      previousCents: prev,
      changeCents: current - prev,
      changePercent: changePercent(current, prev),
    });

    res.json({
      period: periodView(period),
      previousPeriod: periodView(previous),
      summary,
      indicators: {
        faturamentoBrutoCents: summary.faturamentoBrutoCents,
        receitasRecebidasCents: summary.receitasRecebidasCents,
        contasAReceberCents: summary.contasAReceberCents,
        descontosCents: summary.descontosCents,
        appointments: stats.appointments,
        uniqueClients: stats.uniqueClients,
        ticketMedioCents: stats.ticketMedioCents,
        serviceRevenueCents: stats.serviceRevenueCents,
      },
      comparison: {
        faturamentoBruto: compare(summary.faturamentoBrutoCents, previousSummary.faturamentoBrutoCents),
        receitasRecebidas: compare(summary.receitasRecebidasCents, previousSummary.receitasRecebidasCents),
        despesasPagas: compare(summary.despesasCents, previousSummary.despesasCents),
        resultadoOperacional: compare(summary.resultadoOperacionalCents, previousSummary.resultadoOperacionalCents),
        appointments: {
          current: stats.appointments,
          previous: previousStats.appointments,
          changePercent: changePercent(stats.appointments, previousStats.appointments),
        },
        ticketMedio: compare(stats.ticketMedioCents, previousStats.ticketMedioCents),
      },
      charts: {
        faturamentoPorCategoria: toSlices(byCategory),
        receitaPorServico: charts.receitaPorServico,
        receitaPorProfissional: charts.receitaPorProfissional,
        formasPagamento: charts.formasPagamento,
        evolucao: charts.evolucao,
      },
      rankingServicos: ranking((r) => serviceName.get(r.serviceId) ?? 'Serviço'),
      rankingProfissionais: ranking(
        (r) => professionalName.get(r.professionalId) ?? 'Profissional',
      ),
    });
  }),
);

// ---------------------------------------------------------------------------
// Despesas
// ---------------------------------------------------------------------------

modulesRouter.get(
  '/admin/financial/expenses-overview',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const query = parseQuery(periodQuery, req);
    const period = resolvePeriod(query);
    const previous = previousPeriod(period);
    const today = todayKey();
    const in7 = addDays(today, 7);
    const in30 = addDays(today, 30);
    const [summary, previousSummary, charts, pending, topRows] = await Promise.all([
      computeSummary(period),
      computeSummary(previous),
      computeCharts(period),
      db
        .select()
        .from(financialTransactionsTable)
        .where(
          and(
            eq(financialTransactionsTable.kind, 'despesa'),
            eq(financialTransactionsTable.status, 'pendente'),
          ),
        )
        .orderBy(asc(financialTransactionsTable.dueDate), asc(financialTransactionsTable.id)),
      db
        .select()
        .from(financialTransactionsTable)
        .where(
          and(
            eq(financialTransactionsTable.kind, 'despesa'),
            ne(financialTransactionsTable.status, 'estornado'),
            eq(financialTransactionsTable.isReversal, false),
            gte(financialTransactionsTable.createdAt, period.start),
            lt(financialTransactionsTable.createdAt, period.end),
          ),
        )
        .orderBy(desc(financialTransactionsTable.amountCents))
        .limit(5),
    ]);

    const remaining = (r: (typeof pending)[number]) =>
      Math.max(0, r.amountCents - r.paidAmountCents);
    const dueOf = (r: (typeof pending)[number]) =>
      r.dueDate ? String(r.dueDate).slice(0, 10) : null;
    const sumWhere = (fn: (due: string | null) => boolean) =>
      pending.filter((r) => fn(dueOf(r))).reduce((sum, r) => sum + remaining(r), 0);
    const countWhere = (fn: (due: string | null) => boolean) =>
      pending.filter((r) => fn(dueOf(r))).length;

    const serialize = (r: (typeof pending)[number]) => ({
      id: r.id,
      category: r.category,
      description: r.description,
      amountCents: r.amountCents,
      paidAmountCents: r.paidAmountCents,
      remainingCents: remaining(r),
      status: r.status,
      dueDate: dueOf(r),
      overdue: r.status === 'pendente' && dueOf(r) != null && (dueOf(r) as string) < today,
      paymentMethod: r.paymentMethod,
      createdAt: r.createdAt,
    });

    res.json({
      period: periodView(period),
      previousPeriod: periodView(previous),
      indicators: {
        despesasPagasCents: summary.despesasCents,
        despesasPagasAnteriorCents: previousSummary.despesasCents,
        changePercent: changePercent(summary.despesasCents, previousSummary.despesasCents),
        contasAPagarCents: summary.contasAPagarCents,
        vencidasCents: sumWhere((due) => due != null && due < today),
        vencidasCount: countWhere((due) => due != null && due < today),
        vencendo7DiasCents: sumWhere((due) => due != null && due >= today && due <= in7),
        vencendo7DiasCount: countWhere((due) => due != null && due >= today && due <= in7),
        vencendo30DiasCents: sumWhere((due) => due != null && due >= today && due <= in30),
        vencendo30DiasCount: countWhere((due) => due != null && due >= today && due <= in30),
        semVencimentoCents: sumWhere((due) => due == null),
        pendentesCount: pending.length,
      },
      despesasPorCategoria: charts.despesasPorCategoria,
      evolucao: charts.evolucao,
      proximasContas: pending.slice(0, 10).map(serialize),
      maioresDespesas: topRows.map(serialize),
    });
  }),
);

// ---------------------------------------------------------------------------
// Segurança (admin)
// ---------------------------------------------------------------------------

function serializeSession(
  row: typeof sessionsTable.$inferSelect,
  user: { name: string; email: string; role: string } | undefined,
  currentTokenHash: string | undefined,
) {
  return {
    id: row.id,
    userId: row.userId,
    userName: user?.name ?? null,
    userEmail: user?.email ?? null,
    userRole: user?.role ?? null,
    userAgent: row.userAgent,
    ip: row.ip,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    active: row.revokedAt == null && row.expiresAt.getTime() > Date.now(),
    current: currentTokenHash != null && row.tokenHash === currentTokenHash,
  };
}

async function sessionsWithUsers(rows: Array<typeof sessionsTable.$inferSelect>) {
  const userIds = [...new Set(rows.map((r) => r.userId))];
  const users = userIds.length
    ? await db
        .select({
          id: usersTable.id,
          name: usersTable.name,
          email: usersTable.email,
          role: usersTable.role,
        })
        .from(usersTable)
        .where(inArray(usersTable.id, userIds))
    : [];
  return new Map(users.map((u) => [u.id, u]));
}

modulesRouter.get(
  '/admin/security/overview',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const now = new Date();
    const dayAgo = new Date(now.getTime() - 86_400_000);
    const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
    const [activeSessions, users, failedDay, failedWeek, loginsWeek, recentAudit] =
      await Promise.all([
        db
          .select({ total: count() })
          .from(sessionsTable)
          .where(and(isNull(sessionsTable.revokedAt), gt(sessionsTable.expiresAt, now))),
        db
          .select({ role: usersTable.role, isActive: usersTable.isActive })
          .from(usersTable),
        db
          .select({ total: count() })
          .from(auditLogsTable)
          .where(
            and(
              eq(auditLogsTable.action, 'auth.login_failed'),
              gte(auditLogsTable.createdAt, dayAgo),
            ),
          ),
        db
          .select({ total: count() })
          .from(auditLogsTable)
          .where(
            and(
              eq(auditLogsTable.action, 'auth.login_failed'),
              gte(auditLogsTable.createdAt, weekAgo),
            ),
          ),
        db
          .select({ total: count() })
          .from(auditLogsTable)
          .where(
            and(eq(auditLogsTable.action, 'auth.login'), gte(auditLogsTable.createdAt, weekAgo)),
          ),
        db
          .select()
          .from(auditLogsTable)
          .orderBy(desc(auditLogsTable.createdAt), desc(auditLogsTable.id))
          .limit(10),
      ]);
    const byRole = { admin: 0, professional: 0, client: 0, inactive: 0 };
    for (const user of users) {
      if (!user.isActive) byRole.inactive += 1;
      else if (user.role in byRole) byRole[user.role as keyof typeof byRole] += 1;
    }
    const auditUsers = await sessionsWithUsers(
      recentAudit
        .filter((r) => r.userId != null)
        .map((r) => ({ userId: r.userId as number }) as typeof sessionsTable.$inferSelect),
    );
    void req;
    res.json({
      authConfigured: isAuthConfigured(),
      activeSessions: activeSessions[0]?.total ?? 0,
      usersByRole: byRole,
      totalUsers: users.length,
      failedLogins24h: failedDay[0]?.total ?? 0,
      failedLogins7d: failedWeek[0]?.total ?? 0,
      logins7d: loginsWeek[0]?.total ?? 0,
      channels: getChannelsStatus(),
      recentAudit: recentAudit.map((row) => ({
        id: row.id,
        action: row.action,
        entity: row.entity,
        entityId: row.entityId,
        userName: row.userId != null ? (auditUsers.get(row.userId)?.name ?? null) : null,
        ip: row.ip,
        createdAt: row.createdAt,
      })),
    });
  }),
);

modulesRouter.get(
  '/admin/security/sessions',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const query = parseQuery(
      z.object({
        active: z.enum(['true', 'false', 'all']).default('true'),
        limit: z.coerce.number().int().min(1).max(200).default(100),
      }),
      req,
    );
    const conditions: SQL[] = [];
    if (query.active === 'true') {
      conditions.push(isNull(sessionsTable.revokedAt), gt(sessionsTable.expiresAt, new Date()));
    } else if (query.active === 'false') {
      const condition = or(
        sql`${sessionsTable.revokedAt} IS NOT NULL`,
        lt(sessionsTable.expiresAt, new Date()),
      );
      if (condition) conditions.push(condition);
    }
    const rows = await db
      .select()
      .from(sessionsTable)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(sessionsTable.createdAt), desc(sessionsTable.id))
      .limit(query.limit);
    const users = await sessionsWithUsers(rows);
    res.json(
      rows.map((row) => serializeSession(row, users.get(row.userId), req.authSessionTokenHash)),
    );
  }),
);

modulesRouter.post(
  '/admin/security/sessions/:id/revoke',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const [session] = await db
      .select()
      .from(sessionsTable)
      .where(eq(sessionsTable.id, id))
      .limit(1);
    if (!session) throw notFound('Sessão não encontrada.');
    if (session.revokedAt == null) {
      await db
        .update(sessionsTable)
        .set({ revokedAt: new Date() })
        .where(eq(sessionsTable.id, id));
      await logAudit({
        userId: me.id,
        action: 'security.session_revoke',
        entity: 'sessions',
        entityId: id,
        metadata: { targetUserId: session.userId },
        ip: clientIp(req),
      });
    }
    res.json({ ok: true, revoked: true });
  }),
);

/** Revoga todas as OUTRAS sessões da própria conta admin. */
modulesRouter.post(
  '/admin/security/sessions/revoke-others',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const revoked = await db
      .update(sessionsTable)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(sessionsTable.userId, me.id),
          isNull(sessionsTable.revokedAt),
          ne(sessionsTable.tokenHash, req.authSessionTokenHash ?? ''),
        ),
      )
      .returning({ id: sessionsTable.id });
    await logAudit({
      userId: me.id,
      action: 'security.sessions_revoke_others',
      entity: 'sessions',
      metadata: { revoked: revoked.length },
      ip: clientIp(req),
    });
    res.json({ ok: true, revoked: revoked.length });
  }),
);

const auditQuery = z.object({
  action: z.string().trim().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

async function auditPage(actions: string[] | null, query: z.infer<typeof auditQuery>) {
  const conditions: SQL[] = [];
  if (actions?.length) conditions.push(inArray(auditLogsTable.action, actions));
  else if (query.action) conditions.push(eq(auditLogsTable.action, query.action));
  const where = conditions.length ? and(...conditions) : undefined;
  const [rows, totalRows] = await Promise.all([
    db
      .select()
      .from(auditLogsTable)
      .where(where)
      .orderBy(desc(auditLogsTable.createdAt), desc(auditLogsTable.id))
      .limit(query.limit)
      .offset(query.offset),
    db.select({ total: count() }).from(auditLogsTable).where(where),
  ]);
  const userIds = [
    ...new Set(rows.map((r) => r.userId).filter((id): id is number => id != null)),
  ];
  const users = userIds.length
    ? await db
        .select({ id: usersTable.id, name: usersTable.name, email: usersTable.email })
        .from(usersTable)
        .where(inArray(usersTable.id, userIds))
    : [];
  const userById = new Map(users.map((u) => [u.id, u]));
  return {
    total: totalRows[0]?.total ?? 0,
    items: rows.map((row) => ({
      id: row.id,
      action: row.action,
      entity: row.entity,
      entityId: row.entityId,
      metadata: row.metadata,
      ip: row.ip,
      userId: row.userId,
      userName: row.userId != null ? (userById.get(row.userId)?.name ?? null) : null,
      userEmail: row.userId != null ? (userById.get(row.userId)?.email ?? null) : null,
      createdAt: row.createdAt,
    })),
  };
}

modulesRouter.get(
  '/admin/security/audit',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    res.json(await auditPage(null, parseQuery(auditQuery, req)));
  }),
);

modulesRouter.get(
  '/admin/security/login-attempts',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    res.json(
      await auditPage(
        ['auth.login', 'auth.login_failed', 'auth.change_password_failed'],
        parseQuery(auditQuery, req),
      ),
    );
  }),
);

// ---------------------------------------------------------------------------
// Vitrine de produtos (cliente/profissional/admin logados)
// ---------------------------------------------------------------------------

modulesRouter.get(
  '/products',
  requireAuth,
  asyncHandler(async (req, res) => {
    const query = parseQuery(
      z.object({
        q: z.string().trim().max(120).optional(),
        category: z.string().trim().max(80).optional(),
      }),
      req,
    );
    const conditions: SQL[] = [eq(productsTable.isActive, true)];
    if (query.category) conditions.push(eq(productsTable.category, query.category));
    if (query.q) {
      const term = `%${query.q.replace(/[%_\\]/g, '\\$&')}%`;
      const condition = or(
        ilike(productsTable.name, term),
        ilike(productsTable.category, term),
        ilike(productsTable.description, term),
      );
      if (condition) conditions.push(condition);
    }
    const rows = await db
      .select()
      .from(productsTable)
      .where(and(...conditions))
      .orderBy(asc(productsTable.name), asc(productsTable.id))
      .limit(200);
    // Sem custo, fornecedor, código interno ou estoque mínimo: só vitrine.
    res.json(
      rows.map((row) => ({
        id: row.id,
        name: row.name,
        imageUrl: row.imageUrl,
        description: row.description,
        category: row.category,
        priceCents: row.priceCents,
        available: row.stockQuantity > 0,
        stockQuantity: row.stockQuantity,
      })),
    );
  }),
);
