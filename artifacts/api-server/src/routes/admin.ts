/** Rotas /api/admin — dashboard (agregados reais), usuários, clientes e agenda. */
import { Router } from 'express';
import { z } from 'zod';
import {
  appointmentsTable,
  clientsTable,
  db,
  financialPaymentsTable,
  financialTransactionsTable,
  messageQueueTable,
  productsTable,
  professionalsTable,
  servicesTable,
  sessionsTable,
  usersTable,
} from '@workspace/db';
import { and, asc, count, desc, eq, gte, isNull, lt, type SQL } from 'drizzle-orm';
import { logAudit } from '../lib/audit.js';
import { cashEffect, computeSummary, resolvePeriod } from '../lib/financial.js';
import { currentMonthKey, dayKey, monthKey, salonDayRange, todayKey, toDateOnly } from '../lib/dates.js';
import { asyncHandler, badRequest, conflict, notFound } from '../lib/errors.js';
import { clientIp } from '../lib/session.js';
import { dateOnlySchema, parseBody, parseIdParam, parseQuery } from '../lib/validation.js';
import { authUser, requireAdmin } from '../middlewares/auth.js';
import { enrichAppointments } from './shared.js';

export const adminRouter = Router();
adminRouter.use('/admin', ...requireAdmin);

// ---------------------------------------------------------------------------
// Agenda (todos, com filtros)
// ---------------------------------------------------------------------------

const appointmentStatusSchema = z.enum([
  'aguardando_confirmacao',
  'confirmado',
  'em_andamento',
  'concluido',
  'cancelado',
  'nao_compareceu',
]);

const adminAppointmentsQuery = z.object({
  date: dateOnlySchema.optional(),
  professionalId: z
    .string()
    .regex(/^\d+$/, 'Profissional inválida.')
    .transform(Number)
    .optional(),
  status: appointmentStatusSchema.optional(),
});

adminRouter.get(
  '/admin/appointments',
  asyncHandler(async (req, res) => {
    const query = parseQuery(adminAppointmentsQuery, req);
    const conditions: SQL[] = [];
    if (query.date) {
      const { start, end } = salonDayRange(query.date);
      conditions.push(gte(appointmentsTable.startsAt, start), lt(appointmentsTable.startsAt, end));
    }
    if (query.professionalId !== undefined) {
      conditions.push(eq(appointmentsTable.professionalId, query.professionalId));
    }
    if (query.status) {
      conditions.push(eq(appointmentsTable.status, query.status));
    }
    const rows = await db
      .select()
      .from(appointmentsTable)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(asc(appointmentsTable.startsAt));
    res.json(await enrichAppointments(rows));
  }),
);

// ---------------------------------------------------------------------------
// Dashboard — agregados reais do banco (zeros honestos, nada inventado)
// ---------------------------------------------------------------------------

adminRouter.get(
  '/admin/dashboard',
  asyncHandler(async (_req, res) => {
    const now = new Date();
    const today = todayKey();
    const month = currentMonthKey();

    const [
      transactions,
      payments,
      appointments,
      clients,
      products,
      messages,
      services,
      professionals,
      summaryHoje,
      summaryMes,
    ] = await Promise.all([
      // Performance: projeções enxutas + filtros no banco (antes o dashboard
      // carregava as tabelas INTEIRAS — inclusive foto base64 de clientes e
      // snapshots JSON dos agendamentos — a cada abertura).
      db
        .select({
          kind: financialTransactionsTable.kind,
          status: financialTransactionsTable.status,
          amountCents: financialTransactionsTable.amountCents,
          paidAmountCents: financialTransactionsTable.paidAmountCents,
          dueDate: financialTransactionsTable.dueDate,
        })
        .from(financialTransactionsTable)
        .where(eq(financialTransactionsTable.status, 'pendente')),
      db
        .select({
          amountCents: financialPaymentsTable.amountCents,
          paidAt: financialPaymentsTable.paidAt,
          kind: financialTransactionsTable.kind,
          isReversal: financialTransactionsTable.isReversal,
        })
        .from(financialPaymentsTable)
        .innerJoin(
          financialTransactionsTable,
          eq(financialPaymentsTable.transactionId, financialTransactionsTable.id),
        )
        // Só o mês corrente alimenta os cards (hoje/mês).
        .where(
          and(
            gte(financialPaymentsTable.paidAt, salonDayRange(`${month}-01`).start),
            lt(
              financialPaymentsTable.paidAt,
              salonDayRange(
                month.slice(5) === '12'
                  ? `${Number(month.slice(0, 4)) + 1}-01-01`
                  : `${month.slice(0, 4)}-${String(Number(month.slice(5)) + 1).padStart(2, '0')}-01`,
              ).start,
            ),
          ),
        ),
      db
        .select({
          id: appointmentsTable.id,
          clientId: appointmentsTable.clientId,
          professionalId: appointmentsTable.professionalId,
          serviceId: appointmentsTable.serviceId,
          startsAt: appointmentsTable.startsAt,
          endsAt: appointmentsTable.endsAt,
          status: appointmentsTable.status,
          priceCents: appointmentsTable.priceCents,
          discountCents: appointmentsTable.discountCents,
          completedAt: appointmentsTable.completedAt,
          updatedAt: appointmentsTable.updatedAt,
        })
        .from(appointmentsTable),
      db
        .select({
          id: clientsTable.id,
          name: clientsTable.name,
          birthDate: clientsTable.birthDate,
          phone: clientsTable.phone,
          whatsapp: clientsTable.whatsapp,
          isActive: clientsTable.isActive,
          createdAt: clientsTable.createdAt,
        })
        .from(clientsTable),
      db
        .select({
          id: productsTable.id,
          name: productsTable.name,
          stockQuantity: productsTable.stockQuantity,
          minStock: productsTable.minStock,
        })
        .from(productsTable)
        .where(eq(productsTable.isActive, true)),
      db
        .select({ status: messageQueueTable.status, total: count() })
        .from(messageQueueTable)
        .groupBy(messageQueueTable.status),
      db.select({ id: servicesTable.id, name: servicesTable.name }).from(servicesTable),
      db
        .select({ id: professionalsTable.id, name: professionalsTable.name })
        .from(professionalsTable),
      computeSummary(resolvePeriod({ period: 'hoje' })),
      computeSummary(resolvePeriod({ period: 'mes' })),
    ]);

    // Caixa real (Fase 6): só baixas contam — pendente nunca entra, baixa
    // parcial conta no dia dela e estorno líquido reduz o tipo original.
    let revenueTodayCents = 0;
    let revenueMonthCents = 0;
    let expensesMonthCents = 0;
    for (const payment of payments) {
      const effect = cashEffect(payment);
      if (effect.kind === 'receita') {
        if (dayKey(payment.paidAt) === today) revenueTodayCents += effect.cents;
        if (monthKey(payment.paidAt) === month) revenueMonthCents += effect.cents;
      } else if (monthKey(payment.paidAt) === month) {
        expensesMonthCents += effect.cents;
      }
    }

    let appointmentsToday = 0;
    let appointmentsUpcoming = 0;
    let cancellationsMonth = 0;
    const completedByService = new Map<number, number>();
    // Mês atual (conclusão): serviços mais realizados, profissionais em
    // destaque por receita e clientes recorrentes (voltaram neste mês).
    const monthServices = new Map<number, { count: number; receitaCents: number }>();
    const monthProfessionals = new Map<number, { count: number; receitaCents: number }>();
    const completedThisMonthClients = new Set<number>();
    const completedBeforeMonthClients = new Set<number>();
    for (const appointment of appointments) {
      if (dayKey(appointment.startsAt) === today && appointment.status !== 'cancelado') {
        appointmentsToday += 1;
      }
      if (
        appointment.startsAt.getTime() > now.getTime() &&
        (appointment.status === 'aguardando_confirmacao' ||
          appointment.status === 'confirmado')
      ) {
        appointmentsUpcoming += 1;
      }
      if (appointment.status === 'cancelado' && monthKey(appointment.updatedAt) === month) {
        cancellationsMonth += 1;
      }
      if (appointment.status === 'concluido') {
        completedByService.set(
          appointment.serviceId,
          (completedByService.get(appointment.serviceId) ?? 0) + 1,
        );
        const completedAt = appointment.completedAt ?? appointment.updatedAt;
        const value = Math.max(0, (appointment.priceCents ?? 0) - appointment.discountCents);
        if (monthKey(completedAt) === month) {
          completedThisMonthClients.add(appointment.clientId);
          const svc = monthServices.get(appointment.serviceId) ?? { count: 0, receitaCents: 0 };
          svc.count += 1;
          svc.receitaCents += value;
          monthServices.set(appointment.serviceId, svc);
          const prof = monthProfessionals.get(appointment.professionalId) ?? {
            count: 0,
            receitaCents: 0,
          };
          prof.count += 1;
          prof.receitaCents += value;
          monthProfessionals.set(appointment.professionalId, prof);
        } else if (monthKey(completedAt) < month) {
          completedBeforeMonthClients.add(appointment.clientId);
        }
      }
    }
    const clientesRecorrentesMes = [...completedThisMonthClients].filter((clientId) =>
      completedBeforeMonthClients.has(clientId),
    ).length;

    const serviceName = new Map(services.map((s) => [s.id, s.name]));
    const professionalName = new Map(professionals.map((p) => [p.id, p.name]));
    const topServices = [...completedByService.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([serviceId, total]) => ({
        serviceId,
        serviceName: serviceName.get(serviceId) ?? null,
        count: total,
      }));
    const servicosMaisRealizados = [...monthServices.entries()]
      .sort((a, b) => b[1].count - a[1].count || b[1].receitaCents - a[1].receitaCents)
      .slice(0, 5)
      .map(([serviceId, values]) => ({
        serviceId,
        serviceName: serviceName.get(serviceId) ?? null,
        count: values.count,
        receitaCents: values.receitaCents,
      }));
    const profissionaisDestaque = [...monthProfessionals.entries()]
      .sort((a, b) => b[1].receitaCents - a[1].receitaCents)
      .slice(0, 5)
      .map(([professionalId, values]) => ({
        professionalId,
        professionalName: professionalName.get(professionalId) ?? null,
        atendimentos: values.count,
        receitaCents: values.receitaCents,
      }));

    const clientName = new Map(clients.map((c) => [c.id, c.name]));
    const proximosAtendimentos = appointments
      .filter(
        (a) =>
          a.endsAt.getTime() > now.getTime() &&
          (a.status === 'aguardando_confirmacao' ||
            a.status === 'confirmado' ||
            a.status === 'em_andamento'),
      )
      .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
      .slice(0, 5)
      .map((a) => ({
        id: a.id,
        startsAt: a.startsAt.toISOString(),
        endsAt: a.endsAt.toISOString(),
        status: a.status,
        clientId: a.clientId,
        clientName: clientName.get(a.clientId) ?? null,
        professionalId: a.professionalId,
        professionalName: professionalName.get(a.professionalId) ?? null,
        serviceId: a.serviceId,
        serviceName: serviceName.get(a.serviceId) ?? null,
        priceCents: a.priceCents,
      }));

    // Contas pendentes: posição atual (saldo restante), vencidas = quantidade
    // de lançamentos pendentes com vencimento anterior a hoje (SP).
    let receberCents = 0;
    let pagarCents = 0;
    let pendingCount = 0;
    let vencidas = 0;
    let vencidasReceberCents = 0;
    let vencidasPagarCents = 0;
    for (const tx of transactions) {
      if (tx.status !== 'pendente') continue;
      pendingCount += 1;
      const remaining = Math.max(0, tx.amountCents - tx.paidAmountCents);
      if (tx.kind === 'receita') receberCents += remaining;
      else pagarCents += remaining;
      const due = toDateOnly(tx.dueDate);
      if (due != null && due < today) {
        vencidas += 1;
        if (tx.kind === 'receita') vencidasReceberCents += remaining;
        else vencidasPagarCents += remaining;
      }
    }

    const todayMonthDay = today.slice(5); // 'MM-DD'
    const birthdayView = (client: (typeof clients)[number]) => ({
      id: client.id,
      name: client.name,
      birthDate: toDateOnly(client.birthDate),
      phone: client.phone,
      whatsapp: client.whatsapp,
    });
    const birthdaysToday = clients
      .filter((client) => client.isActive && toDateOnly(client.birthDate)?.slice(5) === todayMonthDay)
      .map(birthdayView);
    // Próximos 7 dias (amanhã até +7), com a data da próxima ocorrência.
    const aniversariantesProximos7Dias: Array<
      ReturnType<typeof birthdayView> & { date: string; daysUntil: number }
    > = [];
    for (const client of clients) {
      const birth = toDateOnly(client.birthDate);
      if (!client.isActive || !birth) continue;
      const [, bm, bd] = birth.split('-').map(Number) as [number, number, number];
      const [ty] = today.split('-').map(Number) as [number];
      for (const year of [ty, ty + 1]) {
        const occurrence = new Date(Date.UTC(year, bm - 1, bd));
        const occurrenceKey = occurrence.toISOString().slice(0, 10);
        const daysUntil = Math.round(
          (Date.parse(`${occurrenceKey}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) /
            86_400_000,
        );
        if (daysUntil >= 1 && daysUntil <= 7) {
          aniversariantesProximos7Dias.push({
            ...birthdayView(client),
            date: occurrenceKey,
            daysUntil,
          });
          break;
        }
      }
    }
    aniversariantesProximos7Dias.sort((a, b) => a.daysUntil - b.daysUntil);

    const messageCount = (statuses: string[]) =>
      messages
        .filter((row) => statuses.includes(row.status))
        .reduce((sum, row) => sum + row.total, 0);
    const lowStockProducts = products
      .filter((product) => product.stockQuantity <= product.minStock)
      .map((product) => ({
        id: product.id,
        name: product.name,
        stockQuantity: product.stockQuantity,
        minStock: product.minStock,
      }));
    const newClientsMonth = clients.filter((c) => monthKey(c.createdAt) === month).length;
    const failedMessages = messageCount(['falha']);

    res.json({
      // Chaves pré-existentes (compatibilidade com o frontend atual).
      revenueTodayCents,
      revenueMonthCents,
      expensesMonthCents,
      profitMonthCents: revenueMonthCents - expensesMonthCents,
      appointmentsToday,
      appointmentsUpcoming,
      cancellationsMonth,
      newClientsMonth,
      totalClients: clients.length,
      lowStockProducts,
      birthdaysToday,
      pendingMessages: messageCount(['pendente', 'programada']),
      failedMessages,
      topServices,
      // Fase 6 (financeiro): faturamento é competência; despesas/lucro do
      // mês seguem a semântica do summary (lib/financial.ts).
      faturamentoHojeCents: summaryHoje.faturamentoBrutoCents,
      faturamentoMesCents: summaryMes.faturamentoBrutoCents,
      despesasMesCents: summaryMes.despesasCents,
      lucroMesCents: summaryMes.lucroBrutoCents,
      agendamentosHoje: appointmentsToday,
      cancelamentosMes: cancellationsMonth,
      clientesNovasMes: newClientsMonth,
      clientesRecorrentesMes,
      proximosAtendimentos,
      servicosMaisRealizados,
      profissionaisDestaque,
      estoqueBaixo: lowStockProducts,
      aniversariantesHoje: birthdaysToday,
      aniversariantesProximos7Dias,
      contasPendentes: {
        count: pendingCount,
        totalCents: receberCents + pagarCents,
        receberCents,
        pagarCents,
        vencidas,
        vencidasReceberCents,
        vencidasPagarCents,
      },
      mensagensComFalha: failedMessages,
    });
  }),
);

// ---------------------------------------------------------------------------
// Usuários e papéis
// ---------------------------------------------------------------------------

adminRouter.get(
  '/admin/users',
  asyncHandler(async (_req, res) => {
    const rows = await db
      .select({
        id: usersTable.id,
        name: usersTable.name,
        email: usersTable.email,
        role: usersTable.role,
        isActive: usersTable.isActive,
        createdAt: usersTable.createdAt,
      })
      .from(usersTable)
      .orderBy(asc(usersTable.name));
    res.json(rows);
  }),
);

const roleSchema = z.object({
  role: z.enum(['admin', 'client', 'professional'], {
    message: 'Papel inválido.',
  }),
});

adminRouter.patch(
  '/admin/users/:id/role',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const { role } = parseBody(roleSchema, req);
    const [target] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, id))
      .limit(1);
    if (!target) throw notFound('Usuário não encontrado.');

    if (target.role === 'admin' && role !== 'admin') {
      const [admins] = await db
        .select({ total: count() })
        .from(usersTable)
        .where(and(eq(usersTable.role, 'admin'), eq(usersTable.isActive, true)));
      if ((admins?.total ?? 0) <= 1) {
        throw conflict('Não é possível rebaixar o último administrador.');
      }
    }

    const [updated] = await db
      .update(usersTable)
      .set({ role })
      .where(eq(usersTable.id, id))
      .returning();
    if (!updated) throw notFound('Usuário não encontrado.');
    const rank = { client: 1, professional: 2, admin: 3 } as const;
    if (rank[role] < rank[target.role]) {
      // Rebaixamento revoga sessões; promoção mantém (papel é relido).
      await db.update(sessionsTable).set({ revokedAt: new Date() })
        .where(and(eq(sessionsTable.userId, id), isNull(sessionsTable.revokedAt)));
    }
    await logAudit({
      userId: me.id,
      action: 'user.role_change',
      entity: 'users',
      entityId: id,
      metadata: { from: target.role, to: role },
      ip: clientIp(req),
    });
    res.json({
      id: updated.id,
      name: updated.name,
      email: updated.email,
      role: updated.role,
      isActive: updated.isActive,
      createdAt: updated.createdAt,
    });
  }),
);

// Desativar/reativar conta (corta acesso e revoga sessões na hora).
adminRouter.patch(
  '/admin/users/:id/active',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const { isActive } = parseBody(z.object({ isActive: z.boolean() }), req);
    if (id === me.id && !isActive) throw badRequest('Você não pode desativar a própria conta.');
    const [target] = await db.select().from(usersTable).where(eq(usersTable.id, id)).limit(1);
    if (!target) throw notFound('Usuário não encontrado.');
    if (!isActive && target.role === 'admin' && target.isActive) {
      const [admins] = await db.select({ total: count() }).from(usersTable)
        .where(and(eq(usersTable.role, 'admin'), eq(usersTable.isActive, true)));
      if ((admins?.total ?? 0) <= 1) throw conflict('Não é possível desativar o último administrador.');
    }
    const [updated] = await db.update(usersTable).set({ isActive })
      .where(eq(usersTable.id, id)).returning();
    if (!updated) throw notFound('Usuário não encontrado.');
    if (!isActive) {
      await db.update(sessionsTable).set({ revokedAt: new Date() })
        .where(and(eq(sessionsTable.userId, id), isNull(sessionsTable.revokedAt)));
    }
    await logAudit({
      userId: me.id,
      action: isActive ? 'user.activate' : 'user.deactivate',
      entity: 'users', entityId: id, ip: clientIp(req),
    });
    res.json({ id: updated.id, isActive: updated.isActive });
  }),
);

// ---------------------------------------------------------------------------
// Clientes cadastradas (com busca)
// ---------------------------------------------------------------------------

const clientsQuery = z.object({
  q: z.string().trim().max(120).optional(),
});

adminRouter.get(
  '/admin/clients',
  asyncHandler(async (req, res) => {
    const { q } = parseQuery(clientsQuery, req);
    const rows = await db
      .select()
      .from(clientsTable)
      .orderBy(desc(clientsTable.createdAt));
    const term = q?.toLowerCase();
    const filtered = term
      ? rows.filter((client) =>
          [client.name, client.email, client.phone, client.whatsapp]
            .filter((value): value is string => Boolean(value))
            .some((value) => value.toLowerCase().includes(term)),
        )
      : rows;
    res.json(
      filtered.map((client) => ({ ...client, birthDate: toDateOnly(client.birthDate) })),
    );
  }),
);
