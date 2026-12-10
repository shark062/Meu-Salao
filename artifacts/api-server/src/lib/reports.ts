/**
 * Relatório por profissional (Fase 8, pedido do Alex).
 *
 * Semântica (consistente para somar profissionais = empresa):
 * - Atendimentos/cancelados/no-show/faturamento/ticket/clientes únicas:
 *   appointments.startsAt dentro do período (America/Sao_Paulo via
 *   resolvePeriod). Concluído = status 'concluido'. Faturamento =
 *   soma max(0, priceCents - discountCents) dos concluídos; preço null
 *   conta o atendimento, entra 0 no faturamento e é exposto em
 *   appointmentsWithoutPrice. Ticket = faturamento/concluídos (round),
 *   0 sem concluídos. Clientes únicas por profissional = distinct
 *   clientId dos concluídos dela; na empresa é o distinct GLOBAL (a
 *   mesma cliente atendida por duas profissionais conta 1 na empresa e
 *   1 em cada uma — por isso únicas não somam, o resto soma).
 * - Comissões: commissions.createdAt dentro do período;
 *   generatedCents = paidCents + pendingCents pelos status ATUAIS dessas
 *   comissões (cancelada não entra em nenhuma). Soma das profissionais =
 *   empresa nas três.
 * - Todas as profissionais (ativas e inativas) aparecem, com zeros.
 * - charts.paymentMethods (detalhe): baixas reais (financial_payments)
 *   de transações de receita ligadas aos atendimentos concluídos dela
 *   no período, com cashEffect (estorno subtrai no método da baixa
 *   compensatória). Sinal + restante são transações distintas do mesmo
 *   atendimento e somam o total uma vez — sem dupla contagem. Sem
 *   baixa, fatias vazias (nada inventado). count = nº de baixas com
 *   efeito positivo naquele método.
 * - topServices.percent = participação no nº de concluídos (1 casa);
 *   charts.services.percent = participação no faturamento (maior resto,
 *   soma 100,0), via toSlices da Fase 6.
 */
import {
  appointmentsTable,
  commissionsTable,
  db,
  financialPaymentsTable,
  financialTransactionsTable,
  professionalsTable,
  servicesTable,
  usersTable,
} from '@workspace/db';
import { and, asc, eq, gte, inArray, lt } from 'drizzle-orm';
import {
  PAYMENT_METHOD_LABELS,
  cashEffect,
  toSlices,
  type ResolvedPeriod,
} from './financial.js';
import type { PaymentMethod } from '@workspace/db';

export interface ProfessionalReportItem {
  professionalId: number;
  professionalName: string;
  isActive: boolean;
  completedAppointments: number;
  uniqueClients: number;
  cancelledAppointments: number;
  noShowAppointments: number;
  revenueCents: number;
  appointmentsWithoutPrice: number;
  averageTicketCents: number;
  commissions: { generatedCents: number; paidCents: number; pendingCents: number };
}

export function periodContract(period: ResolvedPeriod) {
  return { key: period.key, from: period.from, to: period.to, label: period.label };
}

function emptyItem(
  professionalId: number,
  professionalName: string,
  isActive: boolean,
): ProfessionalReportItem & { clientIds: Set<number> } {
  return {
    professionalId,
    professionalName,
    isActive,
    completedAppointments: 0,
    uniqueClients: 0,
    cancelledAppointments: 0,
    noShowAppointments: 0,
    revenueCents: 0,
    appointmentsWithoutPrice: 0,
    averageTicketCents: 0,
    commissions: { generatedCents: 0, paidCents: 0, pendingCents: 0 },
    clientIds: new Set(),
  };
}

async function loadReport(period: ResolvedPeriod) {
  const [professionals, appointments, commissionRows] = await Promise.all([
    db.select().from(professionalsTable).orderBy(asc(professionalsTable.name), asc(professionalsTable.id)),
    db
      .select()
      .from(appointmentsTable)
      .where(
        and(
          gte(appointmentsTable.startsAt, period.start),
          lt(appointmentsTable.startsAt, period.end),
        ),
      ),
    db
      .select()
      .from(commissionsTable)
      .where(
        and(
          gte(commissionsTable.createdAt, period.start),
          lt(commissionsTable.createdAt, period.end),
        ),
      ),
  ]);

  const byId = new Map<number, ReturnType<typeof emptyItem>>();
  for (const professional of professionals) {
    byId.set(professional.id, emptyItem(professional.id, professional.name, professional.isActive));
  }
  const companyClients = new Set<number>();

  for (const appointment of appointments) {
    const item = byId.get(appointment.professionalId);
    if (!item) continue;
    if (appointment.status === 'concluido') {
      item.completedAppointments++;
      item.clientIds.add(appointment.clientId);
      companyClients.add(appointment.clientId);
      if (appointment.priceCents == null) item.appointmentsWithoutPrice++;
      else item.revenueCents += Math.max(0, appointment.priceCents - appointment.discountCents);
    } else if (appointment.status === 'cancelado') {
      item.cancelledAppointments++;
    } else if (appointment.status === 'nao_compareceu') {
      item.noShowAppointments++;
    }
  }
  for (const commission of commissionRows) {
    const item = byId.get(commission.professionalId);
    if (!item || commission.status === 'cancelado') continue;
    if (commission.status === 'pago') item.commissions.paidCents += commission.amountCents;
    else if (commission.status === 'pendente') item.commissions.pendingCents += commission.amountCents;
  }

  const items: ProfessionalReportItem[] = [...byId.values()].map(({ clientIds, ...item }) => ({
    ...item,
    uniqueClients: clientIds.size,
    averageTicketCents:
      item.completedAppointments > 0
        ? Math.round(item.revenueCents / item.completedAppointments)
        : 0,
    commissions: {
      ...item.commissions,
      generatedCents: item.commissions.paidCents + item.commissions.pendingCents,
    },
  }));

  const sum = (pick: (item: ProfessionalReportItem) => number) =>
    items.reduce((total, item) => total + pick(item), 0);
  const company = {
    completedAppointments: sum((i) => i.completedAppointments),
    uniqueClients: companyClients.size,
    cancelledAppointments: sum((i) => i.cancelledAppointments),
    noShowAppointments: sum((i) => i.noShowAppointments),
    revenueCents: sum((i) => i.revenueCents),
    appointmentsWithoutPrice: sum((i) => i.appointmentsWithoutPrice),
    averageTicketCents: 0,
    commissions: {
      generatedCents: sum((i) => i.commissions.generatedCents),
      paidCents: sum((i) => i.commissions.paidCents),
      pendingCents: sum((i) => i.commissions.pendingCents),
    },
  };
  company.averageTicketCents =
    company.completedAppointments > 0
      ? Math.round(company.revenueCents / company.completedAppointments)
      : 0;

  return { professionals, appointments, items, company };
}

function ranking(
  items: ProfessionalReportItem[],
  pick: (item: ProfessionalReportItem) => number,
): number[] {
  return [...items]
    .sort(
      (a, b) =>
        pick(b) - pick(a) ||
        a.professionalName.localeCompare(b.professionalName, 'pt-BR') ||
        a.professionalId - b.professionalId,
    )
    .map((item) => item.professionalId);
}

export async function professionalsReport(period: ResolvedPeriod) {
  const { items, company } = await loadReport(period);
  return {
    period: periodContract(period),
    company,
    professionals: items,
    rankings: {
      byCompletedAppointments: ranking(items, (i) => i.completedAppointments),
      byRevenueCents: ranking(items, (i) => i.revenueCents),
      byCommissionsGeneratedCents: ranking(items, (i) => i.commissions.generatedCents),
    },
  };
}

export async function professionalReportDetail(period: ResolvedPeriod, professionalId: number) {
  const { professionals, appointments, items } = await loadReport(period);
  const professional = professionals.find((p) => p.id === professionalId);
  if (!professional) return null;
  const summary = items.find((i) => i.professionalId === professionalId) as ProfessionalReportItem;
  const completed = appointments.filter(
    (a) => a.professionalId === professionalId && a.status === 'concluido',
  );

  const byService = new Map<number, { count: number; revenueCents: number }>();
  for (const appointment of completed) {
    const entry = byService.get(appointment.serviceId) ?? { count: 0, revenueCents: 0 };
    entry.count++;
    if (appointment.priceCents != null) {
      entry.revenueCents += Math.max(0, appointment.priceCents - appointment.discountCents);
    }
    byService.set(appointment.serviceId, entry);
  }
  const serviceRows = byService.size
    ? await db
        .select({ id: servicesTable.id, name: servicesTable.name })
        .from(servicesTable)
        .where(inArray(servicesTable.id, [...byService.keys()]))
    : [];
  const serviceName = new Map(serviceRows.map((s) => [s.id, s.name]));

  const topServices = [...byService.entries()]
    .map(([serviceId, entry]) => ({
      serviceId,
      serviceName: serviceName.get(serviceId) ?? null,
      count: entry.count,
      revenueCents: entry.revenueCents,
      // Participação no nº de atendimentos concluídos dela no período.
      percent:
        completed.length > 0
          ? Math.round((entry.count / completed.length) * 1000) / 10
          : 0,
    }))
    .sort((a, b) => b.count - a.count || b.revenueCents - a.revenueCents)
    .slice(0, 10);

  const serviceSlices = toSlices(
    new Map(
      [...byService.entries()].map(([serviceId, entry]) => [
        serviceName.get(serviceId) ?? `Serviço ${serviceId}`,
        entry.revenueCents,
      ]),
    ),
  ).map((slice) => {
    const entry = [...byService.entries()].find(
      ([serviceId]) => (serviceName.get(serviceId) ?? `Serviço ${serviceId}`) === slice.label,
    );
    return { ...slice, count: entry?.[1].count ?? 0 };
  });

  // Formas de pagamento: baixas reais das receitas dos concluídos dela.
  const completedIds = completed.map((a) => a.id);
  const paymentRows = completedIds.length
    ? await db
        .select({
          amountCents: financialPaymentsTable.amountCents,
          paymentMethod: financialPaymentsTable.paymentMethod,
          paidAt: financialPaymentsTable.paidAt,
          kind: financialTransactionsTable.kind,
          category: financialTransactionsTable.category,
          isReversal: financialTransactionsTable.isReversal,
        })
        .from(financialPaymentsTable)
        .innerJoin(
          financialTransactionsTable,
          eq(financialPaymentsTable.transactionId, financialTransactionsTable.id),
        )
        .where(inArray(financialTransactionsTable.appointmentId, completedIds))
    : [];
  const methodTotals = new Map<PaymentMethod, number>();
  const methodCounts = new Map<PaymentMethod, number>();
  for (const row of paymentRows) {
    const effect = cashEffect(row);
    if (effect.kind !== 'receita') continue;
    methodTotals.set(row.paymentMethod, (methodTotals.get(row.paymentMethod) ?? 0) + effect.cents);
    if (effect.cents > 0) {
      methodCounts.set(row.paymentMethod, (methodCounts.get(row.paymentMethod) ?? 0) + 1);
    }
  }
  const paymentSlices = toSlices(
    new Map(
      [...methodTotals.entries()].map(([method, cents]) => [
        PAYMENT_METHOD_LABELS[method],
        cents,
      ]),
    ),
  ).map((slice) => {
    const method = (Object.keys(PAYMENT_METHOD_LABELS) as PaymentMethod[]).find(
      (m) => PAYMENT_METHOD_LABELS[m] === slice.label,
    ) as PaymentMethod;
    return {
      label: slice.label,
      method,
      valueCents: slice.valueCents,
      count: methodCounts.get(method) ?? 0,
      percent: slice.percent,
    };
  });

  return {
    period: periodContract(period),
    professional: {
      id: professional.id,
      name: professional.name,
      isActive: professional.isActive,
      photoUrl:
        professional.photoUrl ??
        (professional.userId != null
          ? ((
              await db
                .select({ avatarUrl: usersTable.avatarUrl })
                .from(usersTable)
                .where(eq(usersTable.id, professional.userId))
                .limit(1)
            )[0]?.avatarUrl ?? null)
          : null),
    },
    summary,
    topServices,
    charts: { services: serviceSlices, paymentMethods: paymentSlices },
  };
}
