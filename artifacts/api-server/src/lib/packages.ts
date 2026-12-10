/**
 * Pacotes de serviços (Fase 8 complementar — pedido do Alex: "só a mão
 * ou só o pé ou os dois, quantidade de vezes no mês e os valores").
 *
 * Semântica financeira (sem dupla contagem):
 * - Pagamento é PRESENCIAL: a receita do pacote é registrada UMA vez
 *   na contratação (categoria 'Pacotes', pendente/recebível, entra no
 *   faturamento por competência na venda e no caixa só na baixa).
 *   Sem gateway nem promessa online: aguardando_pagamento até o admin
 *   baixar o recebimento presencial no financeiro (ativa) ou ativar
 *   manualmente (sem duplicar receita; lançamento segue p/ baixa).
 * - Atendimento coberto NÃO lança receita avulsa nova na conclusão e
 *   o preço do agendamento nasce 0 (snapshot original em
 *   discountDetails). Comissão usa o valor ALOCADO por sessão
 *   (preço do pacote / total de sessões do período, arredondado) como
 *   base — relatório de receita por serviço/profissional não soma o
 *   alocado de novo (a receita já entrou na venda do pacote).
 * - Estorno da receita do pacote cancela o pacote contratado.
 *
 * Validade/saldo:
 * - mes_civil: saldo por mês civil America/Sao_Paulo (period_key
 *   YYYY-MM do início do atendimento); virada de mês renova o saldo
 *   sem apagar histórico. validityDays opcional limita a vigência
 *   total desde a ativação; sem ele, renova todo mês até cancelar.
 * - dias_corridos: total de sessões em validityDays desde a ATIVAÇÃO
 *   (baixa integral), period_key 'total'.
 * - Falta com taxa NÃO debita pacote por padrão (noShowConsumesSession
 *   nasce false; só debita se admin ligar explicitamente no pacote).
 * - Vencido/sem saldo/aguardando pagamento nunca bloqueia o
 *   agendamento: cai no avulso com aviso (packageNotice).
 *
 * Vínculo x débito (correção do Alex): agendar só VINCULA pacote
 * vigente com disponibilidade (usage 'reservada', reserva lógica) —
 * saldo oficial NÃO muda. A reserva conta na disponibilidade de
 * novos agendamentos (a mesma última sessão não é prometida duas
 * vezes), sem debitar. CONCLUIR debita exatamente 1 sessão
 * (idempotente, usage única por agendamento). Cancelamento em
 * qualquer momento não debita e libera a reserva. No-show debita na
 * marcação se a regra do pacote mandar, senão libera. Remarcação
 * mantém o vínculo sem debitar/duplicar.
 * Conclusão sem saldo/vencido (ex.: outra conclusão debitou antes,
 * pacote venceu p/ a data do atendimento ou foi cancelado): NÃO
 * debita negativo nem trava — conclui como avulso/recebível pelo
 * preço original snapshot, sinalizado em packageDebit na resposta
 * do status. Sem vínculo no agendamento, conclusão é avulso mesmo
 * que um pacote seja contratado depois (vínculo nasce no agendar).
 */
import {
  clientPackagesTable,
  clientsTable,
  financialTransactionsTable,
  packageItemsTable,
  packageTemplatesTable,
  packageUsagesTable,
  servicesTable,
  type ClientPackageStatus,
  type PackageItemSnapshot,
  type PackageValidityKind,
} from '@workspace/db';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { DbExecutor } from './availability.js';
import { localDateOnly } from './availability.js';
import { todayKey } from './dates.js';
import { notFound, unprocessable } from './errors.js';
import { CATEGORY_PACOTES } from './financial.js';

export type PackageTemplateRow = typeof packageTemplatesTable.$inferSelect;
export type PackageItemRow = typeof packageItemsTable.$inferSelect;
export type ClientPackageRow = typeof clientPackagesTable.$inferSelect;
export type PackageUsageRow = typeof packageUsagesTable.$inferSelect;

export function periodKeyFor(kind: PackageValidityKind, date: Date): string {
  return kind === 'mes_civil' ? localDateOnly(date).slice(0, 7) : 'total';
}

/** Status exibido: 'vencido' é calculado de expires_at. */
export function computedPackageStatus(
  clientPackage: ClientPackageRow,
  now: Date = new Date(),
): ClientPackageStatus {
  if (
    clientPackage.status === 'ativo' &&
    clientPackage.expiresAt != null &&
    clientPackage.expiresAt.getTime() <= now.getTime()
  ) {
    return 'vencido';
  }
  return clientPackage.status;
}

export function totalSessionsPerPeriod(items: PackageItemSnapshot[]): number {
  return items.reduce((sum, item) => sum + item.sessionsPerPeriod, 0);
}

/** Valor alocado por sessão (comissão/relatório, sem nova receita). */
export function allocatedCentsPerSession(clientPackage: ClientPackageRow): number {
  const total = totalSessionsPerPeriod(clientPackage.itemsSnapshot);
  if (total <= 0) return 0;
  return Math.round(clientPackage.priceCents / total);
}

function expiresAtFor(
  validityDays: number | null,
  activatedAt: Date,
): Date | null {
  if (validityDays == null) return null;
  return new Date(activatedAt.getTime() + validityDays * 86_400_000);
}

// ---------------------------------------------------------------------------
// Serialização
// ---------------------------------------------------------------------------

export function serializePackageTemplate(
  template: PackageTemplateRow,
  items: Array<PackageItemRow & { serviceName?: string | null }>,
  extra: { soldCount?: number } = {},
) {
  return {
    id: template.id,
    name: template.name,
    description: template.description,
    photoUrl: template.photoUrl,
    priceCents: template.priceCents,
    validityKind: template.validityKind,
    validityDays: template.validityDays,
    isActive: template.isActive,
    noShowConsumesSession: template.noShowConsumesSession,
    items: items.map((item) => ({
      serviceId: item.serviceId,
      serviceName: item.serviceName ?? null,
      sessionsPerPeriod: item.sessionsPerPeriod,
    })),
    totalSessionsPerPeriod: items.reduce(
      (sum, item) => sum + item.sessionsPerPeriod,
      0,
    ),
    ...(extra.soldCount !== undefined ? { soldCount: extra.soldCount } : {}),
    createdAt: template.createdAt,
    updatedAt: template.updatedAt,
  };
}

export async function loadTemplateItems(
  executor: DbExecutor,
  packageIds: number[],
): Promise<Map<number, Array<PackageItemRow & { serviceName: string | null }>>> {
  const map = new Map<number, Array<PackageItemRow & { serviceName: string | null }>>();
  if (packageIds.length === 0) return map;
  const items = await executor
    .select()
    .from(packageItemsTable)
    .where(inArray(packageItemsTable.packageId, packageIds))
    .orderBy(asc(packageItemsTable.id));
  const serviceIds = [...new Set(items.map((i) => i.serviceId))];
  const services = serviceIds.length
    ? await executor
        .select({ id: servicesTable.id, name: servicesTable.name })
        .from(servicesTable)
        .where(inArray(servicesTable.id, serviceIds))
    : [];
  const serviceName = new Map(services.map((s) => [s.id, s.name]));
  for (const item of items) {
    const list = map.get(item.packageId) ?? [];
    list.push({ ...item, serviceName: serviceName.get(item.serviceId) ?? null });
    map.set(item.packageId, list);
  }
  return map;
}

export function serializeClientPackage(
  clientPackage: ClientPackageRow,
  usages: PackageUsageRow[],
  options: {
    now?: Date;
    clientName?: string | null;
    transaction?: {
      id: number;
      status: string;
      amountCents: number;
      paidAmountCents: number;
    } | null;
  } = {},
) {
  const now = options.now ?? new Date();
  const currentPeriod = periodKeyFor(clientPackage.validityKind, now);
  const items = clientPackage.itemsSnapshot.map((item) => {
    const used = usages.filter(
      (usage) =>
        usage.serviceId === item.serviceId &&
        usage.status === 'consumida' &&
        usage.periodKey === currentPeriod,
    ).length;
    const reserved = usages.filter(
      (usage) =>
        usage.serviceId === item.serviceId &&
        usage.status === 'reservada' &&
        usage.periodKey === currentPeriod,
    ).length;
    return {
      serviceId: item.serviceId,
      serviceName: item.serviceName,
      sessionsPerPeriod: item.sessionsPerPeriod,
      used,
      reserved,
      // Saldo oficial (só conclusão debita) e disponibilidade p/
      // novos agendamentos (desconta reservas lógicas futuras).
      remaining: Math.max(0, item.sessionsPerPeriod - used),
      available: Math.max(0, item.sessionsPerPeriod - used - reserved),
    };
  });
  return {
    id: clientPackage.id,
    clientId: clientPackage.clientId,
    ...(options.clientName !== undefined
      ? { clientName: options.clientName }
      : {}),
    packageId: clientPackage.packageId,
    packageName: clientPackage.packageName,
    priceCents: clientPackage.priceCents,
    validityKind: clientPackage.validityKind,
    validityDays: clientPackage.validityDays,
    status: computedPackageStatus(clientPackage, now),
    // Pagamento sempre presencial no salão (sem gateway/online).
    paymentMethod: 'presencial' as const,
    noShowConsumesSession: clientPackage.noShowConsumesSession,
    allocatedCentsPerSession: allocatedCentsPerSession(clientPackage),
    financialTransactionId: clientPackage.financialTransactionId,
    ...(options.transaction !== undefined
      ? { financialTransaction: options.transaction }
      : {}),
    purchasedAt: clientPackage.purchasedAt,
    activatedAt: clientPackage.activatedAt,
    expiresAt: clientPackage.expiresAt,
    currentPeriod,
    items,
    usages: usages
      .slice()
      .sort((a, b) => b.id - a.id)
      .map((usage) => ({
        id: usage.id,
        appointmentId: usage.appointmentId,
        serviceId: usage.serviceId,
        periodKey: usage.periodKey,
        status: usage.status,
        allocatedCents: usage.allocatedCents,
        consumedAt: usage.consumedAt,
        releasedAt: usage.releasedAt,
        releaseReason: usage.releaseReason,
        createdAt: usage.createdAt,
      })),
    createdAt: clientPackage.createdAt,
    updatedAt: clientPackage.updatedAt,
  };
}

export async function loadUsagesByClientPackage(
  executor: DbExecutor,
  clientPackageIds: number[],
): Promise<Map<number, PackageUsageRow[]>> {
  const map = new Map<number, PackageUsageRow[]>();
  if (clientPackageIds.length === 0) return map;
  const usages = await executor
    .select()
    .from(packageUsagesTable)
    .where(inArray(packageUsagesTable.clientPackageId, clientPackageIds))
    .orderBy(desc(packageUsagesTable.id));
  for (const usage of usages) {
    const list = map.get(usage.clientPackageId) ?? [];
    list.push(usage);
    map.set(usage.clientPackageId, list);
  }
  return map;
}

// ---------------------------------------------------------------------------
// Contratação / ativação / estorno
// ---------------------------------------------------------------------------

/**
 * Contrata um pacote: snapshot dos termos + receita única pendente
 * (categoria Pacotes). Preço zero ativa na hora, sem lançamento
 * (financeiro exige valor > 0). Roda na transação do chamador.
 */
export async function purchasePackage(
  executor: DbExecutor,
  input: { clientId: number; packageId: number; createdBy: number },
): Promise<ClientPackageRow> {
  const [[client], [template]] = await Promise.all([
    executor
      .select()
      .from(clientsTable)
      .where(eq(clientsTable.id, input.clientId))
      .limit(1),
    executor
      .select()
      .from(packageTemplatesTable)
      .where(eq(packageTemplatesTable.id, input.packageId))
      .limit(1),
  ]);
  if (!client) throw notFound('Cliente não encontrada.');
  if (!client.isActive) throw unprocessable('Esta cliente está inativa no cadastro.');
  if (!template) throw notFound('Pacote não encontrado.');
  if (!template.isActive) {
    throw unprocessable('Este pacote não está disponível para contratação.');
  }
  const itemsMap = await loadTemplateItems(executor, [template.id]);
  const items = itemsMap.get(template.id) ?? [];
  if (items.length === 0) {
    throw unprocessable('Pacote sem serviços configurados. Fale com o salão.');
  }
  const itemsSnapshot: PackageItemSnapshot[] = items.map((item) => ({
    serviceId: item.serviceId,
    serviceName: item.serviceName,
    sessionsPerPeriod: item.sessionsPerPeriod,
  }));

  const now = new Date();
  let financialTransactionId: number | null = null;
  if (template.priceCents > 0) {
    const [transaction] = await executor
      .insert(financialTransactionsTable)
      .values({
        kind: 'receita',
        category: CATEGORY_PACOTES,
        description: `Pacote: ${template.name} — ${client.name}`,
        amountCents: template.priceCents,
        status: 'pendente',
        dueDate: todayKey(),
        clientId: client.id,
        createdBy: input.createdBy,
      })
      .returning({ id: financialTransactionsTable.id });
    financialTransactionId = transaction?.id ?? null;
  }
  const free = template.priceCents === 0;
  const [created] = await executor
    .insert(clientPackagesTable)
    .values({
      clientId: client.id,
      packageId: template.id,
      packageName: template.name,
      priceCents: template.priceCents,
      validityKind: template.validityKind,
      validityDays: template.validityDays,
      itemsSnapshot,
      noShowConsumesSession: template.noShowConsumesSession,
        status: free ? 'ativo' : 'aguardando_pagamento',
      financialTransactionId,
      purchasedAt: now,
      activatedAt: free ? now : null,
      expiresAt: free ? expiresAtFor(template.validityDays, now) : null,
    })
    .returning();
  if (!created) throw new Error('insert client_packages sem retorno');
  return created;
}

/**
 * Baixa integral da receita do pacote ativa a contratação (chamado na
 * transação do settle financeiro). Idempotente.
 */
export async function activatePackageForTransaction(
  executor: DbExecutor,
  transactionId: number,
  paidAt: Date,
): Promise<void> {
  const [clientPackage] = await executor
    .select()
    .from(clientPackagesTable)
    .where(eq(clientPackagesTable.financialTransactionId, transactionId))
    .limit(1);
  if (!clientPackage || clientPackage.status !== 'aguardando_pagamento') return;
  await executor
    .update(clientPackagesTable)
    .set({
      status: 'ativo',
      activatedAt: paidAt,
      expiresAt: expiresAtFor(clientPackage.validityDays, paidAt),
    })
    .where(eq(clientPackagesTable.id, clientPackage.id));
}

/**
 * Ativação manual do admin (pagamento presencial confirmado fora do
 * fluxo de baixa): ativa sem duplicar receita — o lançamento segue
 * pendente p/ baixa no financeiro. Idempotente se já ativo.
 */
export async function activateClientPackageManually(
  executor: DbExecutor,
  clientPackageId: number,
  now: Date = new Date(),
): Promise<ClientPackageRow> {
  const [clientPackage] = await executor
    .select()
    .from(clientPackagesTable)
    .where(eq(clientPackagesTable.id, clientPackageId))
    .for('update')
    .limit(1);
  if (!clientPackage) throw notFound('Pacote contratado não encontrado.');
  if (clientPackage.status === 'cancelado') {
    throw unprocessable('Pacote cancelado não pode ser ativado.');
  }
  if (clientPackage.status === 'ativo') {
    if (computedPackageStatus(clientPackage, now) === 'vencido') {
      throw unprocessable('Pacote vencido: contrate um novo pacote.');
    }
    return clientPackage;
  }
  const [updated] = await executor
    .update(clientPackagesTable)
    .set({
      status: 'ativo',
      activatedAt: now,
      expiresAt: expiresAtFor(clientPackage.validityDays, now),
    })
    .where(eq(clientPackagesTable.id, clientPackageId))
    .returning();
  return updated!;
}

/** Estorno da receita do pacote cancela a contratação. */
export async function cancelPackageForTransaction(
  executor: DbExecutor,
  transactionId: number,
): Promise<void> {
  await executor
    .update(clientPackagesTable)
    .set({ status: 'cancelado' })
    .where(
      and(
        eq(clientPackagesTable.financialTransactionId, transactionId),
        inArray(clientPackagesTable.status, ['aguardando_pagamento', 'ativo']),
      ),
    );
}

// ---------------------------------------------------------------------------
// Consumo no agendamento
// ---------------------------------------------------------------------------

export interface PackageLinkPlan {
  clientPackageId: number;
  packageName: string;
  allocatedCents: number;
  periodKey: string;
  /** Disponibilidade (oficial − reservas) antes deste vínculo. */
  remainingBefore: number;
  /** Disponibilidade depois da reserva lógica deste agendamento. */
  availableAfterReservation: number;
  /** Saldo oficial (inalterado pelo agendamento; só conclusão debita). */
  officialRemaining: number;
}

export interface PackageNotice {
  code: 'sem_saldo' | 'vencido' | 'aguardando_pagamento';
  message: string;
  clientPackageId: number;
  packageName: string;
}

/**
 * Decide (com lock) se o agendamento VINCULA pacote da PRÓPRIA
 * cliente (reserva lógica, sem debitar). Disponibilidade desconta
 * sessões já debitadas E reservas de outros agendamentos no período.
 * Não grava usage ainda (precisa do appointmentId): o chamador grava
 * com recordPackageReservation na mesma transação, locks segurados.
 * Sem disponibilidade/vencido/aguardando: plan=null + notice (cai no
 * avulso, nunca bloqueia). Sem pacote cobrindo o serviço: null/null.
 */
export async function planPackageLink(
  executor: DbExecutor,
  input: { clientId: number; serviceId: number; startsAt: Date },
): Promise<{ plan: PackageLinkPlan | null; notice: PackageNotice | null }> {
  const packages = await executor
    .select()
    .from(clientPackagesTable)
    .where(eq(clientPackagesTable.clientId, input.clientId))
    .orderBy(asc(clientPackagesTable.id))
    .for('update');
  const covering = packages.filter(
    (cp) =>
      cp.status !== 'cancelado' &&
      cp.itemsSnapshot.some((item) => item.serviceId === input.serviceId),
  );
  if (covering.length === 0) return { plan: null, notice: null };

  const usagesByPackage = await loadUsagesByClientPackage(
    executor,
    covering.map((cp) => cp.id),
  );
  const usable: Array<{
    cp: ClientPackageRow;
    available: number;
    officialRemaining: number;
    periodKey: string;
  }> = [];
  let notice: PackageNotice | null = null;
  const noticePriority = { sem_saldo: 3, vencido: 2, aguardando_pagamento: 1 };

  for (const cp of covering) {
    const item = cp.itemsSnapshot.find((i) => i.serviceId === input.serviceId)!;
    const periodKey = periodKeyFor(cp.validityKind, input.startsAt);
    const periodUsages = (usagesByPackage.get(cp.id) ?? []).filter(
      (usage) =>
        usage.serviceId === input.serviceId && usage.periodKey === periodKey,
    );
    const used = periodUsages.filter((u) => u.status === 'consumida').length;
    const reserved = periodUsages.filter(
      (u) => u.status === 'reservada',
    ).length;
    const officialRemaining = item.sessionsPerPeriod - used;
    const remaining = officialRemaining - reserved;
    const expiredForAppointment =
      cp.expiresAt != null && input.startsAt.getTime() >= cp.expiresAt.getTime();
    if (cp.status === 'ativo' && !expiredForAppointment && remaining > 0) {
      usable.push({ cp, available: remaining, officialRemaining, periodKey });
      continue;
    }
    const candidate: PackageNotice =
      cp.status === 'aguardando_pagamento'
        ? {
            code: 'aguardando_pagamento',
            message: `Pacote "${cp.packageName}" aguardando pagamento: este horário será cobrado avulso.`,
            clientPackageId: cp.id,
            packageName: cp.packageName,
          }
        : expiredForAppointment
          ? {
              code: 'vencido',
              message: `Pacote "${cp.packageName}" vencido para esta data: este horário será cobrado avulso.`,
              clientPackageId: cp.id,
              packageName: cp.packageName,
            }
          : {
              code: 'sem_saldo',
              message: `Sem sessões disponíveis do pacote "${cp.packageName}" para este serviço no período (saldo usado/reservado): este horário será cobrado avulso.`,
              clientPackageId: cp.id,
              packageName: cp.packageName,
            };
    if (
      !notice ||
      noticePriority[candidate.code] > noticePriority[notice.code]
    ) {
      notice = candidate;
    }
  }

  if (usable.length === 0) return { plan: null, notice };
  usable.sort((a, b) => {
    const aExp = a.cp.expiresAt?.getTime() ?? Number.POSITIVE_INFINITY;
    const bExp = b.cp.expiresAt?.getTime() ?? Number.POSITIVE_INFINITY;
    return aExp - bExp || a.cp.id - b.cp.id;
  });
  const chosen = usable[0]!;
  return {
    plan: {
      clientPackageId: chosen.cp.id,
      packageName: chosen.cp.packageName,
      allocatedCents: allocatedCentsPerSession(chosen.cp),
      periodKey: chosen.periodKey,
      remainingBefore: chosen.available,
      availableAfterReservation: chosen.available - 1,
      officialRemaining: chosen.officialRemaining,
    },
    notice: null,
  };
}

export async function recordPackageReservation(
  executor: DbExecutor,
  plan: PackageLinkPlan,
  appointmentId: number,
  serviceId: number,
): Promise<PackageUsageRow> {
  const [usage] = await executor
    .insert(packageUsagesTable)
    .values({
      clientPackageId: plan.clientPackageId,
      appointmentId,
      serviceId,
      periodKey: plan.periodKey,
      status: 'reservada',
      allocatedCents: plan.allocatedCents,
    })
    .returning();
  if (!usage) throw new Error('insert package_usages sem retorno');
  return usage;
}

export async function activeUsageForAppointment(
  executor: DbExecutor,
  appointmentId: number,
): Promise<PackageUsageRow | null> {
  const [usage] = await executor
    .select()
    .from(packageUsagesTable)
    .where(
      and(
        eq(packageUsagesTable.appointmentId, appointmentId),
        inArray(packageUsagesTable.status, ['reservada', 'consumida']),
      ),
    )
    .limit(1);
  return usage ?? null;
}

export async function releasePackageUsage(
  executor: DbExecutor,
  appointmentId: number,
  reason: string,
): Promise<boolean> {
  const released = await executor
    .update(packageUsagesTable)
    .set({ status: 'liberada', releasedAt: new Date(), releaseReason: reason })
    .where(
      and(
        eq(packageUsagesTable.appointmentId, appointmentId),
        eq(packageUsagesTable.status, 'reservada'),
      ),
    )
    .returning({ id: packageUsagesTable.id });
  return released.length > 0;
}

export interface PackageDebitResult {
  result: 'debitada' | 'ja_debitada' | 'avulso' | 'liberada' | 'sem_vinculo';
  reason: string | null;
  clientPackageId: number | null;
  packageName: string | null;
  usageId: number | null;
  allocatedCents: number | null;
  financialTransactionId: number | null;
}

/**
 * Debita a sessão vinculada (conclusão ou no-show que consome).
 * Idempotente: usage já 'consumida' não debita de novo. Sem saldo
 * oficial no período, pacote vencido p/ a data do atendimento ou
 * cancelado: libera a reserva e retorna 'avulso' (conclusão vira
 * recebível avulso sinalizado; nunca saldo negativo, nunca trava).
 * Validade é julgada pela data do atendimento (startsAt), não pelo
 * dia em que o admin marca a conclusão.
 */
export async function debitPackageUsage(
  executor: DbExecutor,
  appointment: { id: number; startsAt: Date; serviceId: number },
  outcome: 'concluido' | 'nao_compareceu',
): Promise<PackageDebitResult> {
  const usage = await activeUsageForAppointment(executor, appointment.id);
  if (!usage) {
    return {
      result: 'sem_vinculo',
      reason: null,
      clientPackageId: null,
      packageName: null,
      usageId: null,
      allocatedCents: null,
      financialTransactionId: null,
    };
  }
  const [clientPackage] = await executor
    .select()
    .from(clientPackagesTable)
    .where(eq(clientPackagesTable.id, usage.clientPackageId))
    .for('update')
    .limit(1);
  const base: PackageDebitResult = {
    result: 'avulso',
    reason: null,
    clientPackageId: usage.clientPackageId,
    packageName: clientPackage?.packageName ?? null,
    usageId: usage.id,
    allocatedCents: usage.allocatedCents,
    financialTransactionId: clientPackage?.financialTransactionId ?? null,
  };
  if (usage.status === 'consumida') {
    return { ...base, result: 'ja_debitada' };
  }
  const item = clientPackage?.itemsSnapshot.find(
    (i) => i.serviceId === usage.serviceId,
  );
  const expiredForAppointment =
    clientPackage?.expiresAt != null &&
    appointment.startsAt.getTime() >= clientPackage.expiresAt.getTime();
  let failReason: string | null = null;
  if (!clientPackage || clientPackage.status !== 'ativo') {
    failReason = 'pacote_nao_ativo_na_conclusao';
  } else if (expiredForAppointment) {
    failReason = 'pacote_vencido_na_conclusao';
  } else if (!item) {
    failReason = 'servico_fora_do_pacote';
  } else {
    const usages = await executor
      .select()
      .from(packageUsagesTable)
      .where(
        and(
          eq(packageUsagesTable.clientPackageId, clientPackage.id),
          eq(packageUsagesTable.serviceId, usage.serviceId),
          eq(packageUsagesTable.periodKey, usage.periodKey),
          eq(packageUsagesTable.status, 'consumida'),
        ),
      );
    if (usages.length >= item.sessionsPerPeriod) {
      failReason = 'sem_saldo_na_conclusao';
    }
  }
  if (failReason) {
    await releasePackageUsage(executor, appointment.id, failReason);
    return { ...base, result: 'avulso', reason: failReason };
  }
  await executor
    .update(packageUsagesTable)
    .set({ status: 'consumida', consumedAt: new Date() })
    .where(eq(packageUsagesTable.id, usage.id));
  return {
    ...base,
    result: 'debitada',
    reason: outcome === 'nao_compareceu' ? 'no_show' : null,
  };
}

/**
 * Cancelamento (qualquer momento): não debita, libera a reserva.
 * No-show: debita uma vez se a regra do pacote mandar; senão libera.
 */
export async function handlePackageUsageOutcome(
  executor: DbExecutor,
  appointment: { id: number; startsAt: Date; serviceId: number },
  outcome: 'cancelado' | 'nao_compareceu',
): Promise<PackageDebitResult> {
  const usage = await activeUsageForAppointment(executor, appointment.id);
  if (!usage) {
    return {
      result: 'sem_vinculo',
      reason: null,
      clientPackageId: null,
      packageName: null,
      usageId: null,
      allocatedCents: null,
      financialTransactionId: null,
    };
  }
  if (outcome === 'cancelado') {
    const released = await releasePackageUsage(
      executor,
      appointment.id,
      'cancelamento_sem_debito',
    );
    return {
      result: released ? 'liberada' : 'ja_debitada',
      reason: 'cancelamento_sem_debito',
      clientPackageId: usage.clientPackageId,
      packageName: null,
      usageId: usage.id,
      allocatedCents: usage.allocatedCents,
      financialTransactionId: null,
    };
  }
  const [clientPackage] = await executor
    .select()
    .from(clientPackagesTable)
    .where(eq(clientPackagesTable.id, usage.clientPackageId))
    .limit(1);
  if (clientPackage && !clientPackage.noShowConsumesSession) {
    await releasePackageUsage(
      executor,
      appointment.id,
      'nao_compareceu_sem_debito',
    );
    return {
      result: 'liberada',
      reason: 'nao_compareceu_sem_debito',
      clientPackageId: usage.clientPackageId,
      packageName: clientPackage.packageName,
      usageId: usage.id,
      allocatedCents: usage.allocatedCents,
      financialTransactionId: clientPackage.financialTransactionId,
    };
  }
  return debitPackageUsage(executor, appointment, 'nao_compareceu');
}

/** Remarcação mantém o vínculo sem debitar; period_key acompanha a nova data. */
export async function movePackageUsagePeriod(
  executor: DbExecutor,
  appointmentId: number,
  newStartsAt: Date,
): Promise<void> {
  const usage = await activeUsageForAppointment(executor, appointmentId);
  if (!usage || usage.status !== 'reservada') return;
  const [clientPackage] = await executor
    .select()
    .from(clientPackagesTable)
    .where(eq(clientPackagesTable.id, usage.clientPackageId))
    .limit(1);
  if (!clientPackage) return;
  const periodKey = periodKeyFor(clientPackage.validityKind, newStartsAt);
  if (periodKey !== usage.periodKey) {
    await executor
      .update(packageUsagesTable)
      .set({ periodKey })
      .where(eq(packageUsagesTable.id, usage.id));
  }
}
