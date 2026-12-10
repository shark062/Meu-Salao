/**
 * Taxa de falta/cancelamento tardio (Fase 8 complementar — pedido do
 * Alex: quem marca e não dá satisfação, ou não avisa com antecedência
 * e não vai, paga valor simbólico configurado pelo admin; a informação
 * aparece no ato do agendamento).
 *
 * Regras:
 * - Política configurável pelo admin em salon_settings (PUT
 *   /api/admin/settings, campo noShowFee): taxa fixa em centavos OU
 *   percentual do serviço, antecedência mínima em horas, eventos
 *   cobertos (no_show/late_cancel/late_reschedule), desligável.
 *   PADRÃO SEGURO: desligada/zero até o admin definir — sem política
 *   configurada, nenhuma cobrança é inventada. (A política prévia do
 *   salão era só antecedência p/ cancelar/remarcar online, sem taxa.)
 * - Snapshot no agendamento no ato da reserva (cliente ou admin):
 *   valor calculado p/ aquele serviço, antecedência, eventos e texto.
 *   Mudança posterior da política NÃO altera agendamento já feito;
 *   agendamento antigo sem snapshot nunca é cobrado retroativamente.
 * - Disparo idempotente: unique appointment+motivo. Cancelar/remarcar
 *   dentro da janela tardia ou marcar no-show lança UMA conta a
 *   receber (categoria 'Taxas', vencimento em 7 dias, pagamento
 *   presencial com baixa normal no financeiro). Repetir status/retry
 *   não duplica. Notificação interna p/ cliente e admins; nenhuma
 *   mensagem externa é simulada.
 * - Cancelamento/remarcação cedo (>= antecedência) sem taxa. Taxa
 *   desligada/zero não lança nada.
 * - Isenção só pelo admin, com motivo obrigatório e auditoria: o
 *   recebível é estornado de forma rastreável (compensatória), nunca
 *   excluído em silêncio. Se já houve baixa (parcial/total), o estorno
 *   compensa o valor baixado no caixa e a devolução presencial à
 *   cliente é manual do salão.
 * - Pacote: falta/cancelamento tardio com taxa NÃO debita sessão do
 *   pacote por padrão (saldo só na conclusão); débito na falta só se
 *   o admin ligar explicitamente noShowConsumesSession no pacote.
 */
import {
  appointmentFeesTable,
  clientsTable,
  financialTransactionsTable,
  salonSettingsTable,
  type CancellationPolicySnapshot,
  type NoShowFeeEvent,
  type NoShowFeeKind,
} from '@workspace/db';
import { and, eq } from 'drizzle-orm';
import type { AppointmentRow, DbExecutor } from './availability.js';
import { dayKey } from './dates.js';
import { CATEGORY_TAXAS, formatBRL, insertPayment } from './financial.js';
import { formatAppointmentWhen, notifyAdmins, notifyClient } from './notify.js';

export { CATEGORY_TAXAS };
export const FEE_DUE_DAYS = 7;

export interface NoShowFeePolicy {
  enabled: boolean;
  kind: NoShowFeeKind;
  fixedCents: number;
  percent: number;
  minNoticeHours: number;
  appliesTo: NoShowFeeEvent[];
}

type SettingsRow = typeof salonSettingsTable.$inferSelect;

export function feePolicyFromSettings(row: SettingsRow | null): NoShowFeePolicy {
  const applies: NoShowFeeEvent[] = Array.isArray(row?.noShowFeeAppliesTo)
    ? row.noShowFeeAppliesTo.filter((e): e is NoShowFeeEvent =>
        ['no_show', 'late_cancel', 'late_reschedule'].includes(e as string),
      )
    : ['no_show', 'late_cancel'];
  return {
    enabled: row?.noShowFeeEnabled ?? false,
    kind: row?.noShowFeeKind ?? 'fixed',
    fixedCents: Math.max(0, row?.noShowFeeCents ?? 0),
    percent: Math.min(100, Math.max(0, row?.noShowFeePercent ?? 0)),
    minNoticeHours: Math.max(
      0,
      row?.noShowFeeMinNoticeHours ?? row?.cancelMinHours ?? 2,
    ),
    appliesTo: applies,
  };
}

export async function currentFeePolicy(
  executor: DbExecutor,
): Promise<NoShowFeePolicy> {
  const [row] = await executor
    .select()
    .from(salonSettingsTable)
    .where(eq(salonSettingsTable.id, 1))
    .limit(1);
  return feePolicyFromSettings(row ?? null);
}

const EVENT_LABEL: Record<NoShowFeeEvent, string> = {
  no_show: 'falta sem aviso',
  late_cancel: 'cancelamento tardio',
  late_reschedule: 'remarcação tardia',
};

export function snapshotFeePolicy(
  policy: NoShowFeePolicy,
  servicePriceCents: number | null,
  now: Date = new Date(),
): CancellationPolicySnapshot {
  const feeCents = !policy.enabled
    ? 0
    : policy.kind === 'fixed'
      ? policy.fixedCents
      : servicePriceCents == null
        ? 0
        : Math.round((servicePriceCents * policy.percent) / 100);
  const feeLabel =
    policy.kind === 'fixed'
      ? formatBRL(policy.fixedCents)
      : `${policy.percent}% do serviço${feeCents > 0 ? ` (${formatBRL(feeCents)})` : ''}`;
  const events = policy.appliesTo.map((e) => EVENT_LABEL[e]).join(', ');
  const text = policy.enabled
    ? `Taxa de ${feeLabel} em caso de ${events}. Cancele ou remarque com pelo menos ${policy.minNoticeHours}h de antecedência para não pagar a taxa. Pagamento presencial no salão.`
    : 'Sem taxa de falta/cancelamento tardio.';
  return {
    version: 1,
    enabled: policy.enabled,
    kind: policy.kind,
    fixedCents: policy.fixedCents,
    percent: policy.percent,
    feeCents,
    feeLabel,
    minNoticeHours: policy.minNoticeHours,
    appliesTo: policy.appliesTo,
    text,
    servicePriceCents,
    capturedAt: now.toISOString(),
  };
}

export interface CancellationPolicyNotice {
  enabled: boolean;
  feeCents: number;
  feeLabel: string;
  kind: NoShowFeeKind;
  fixedCents: number;
  percent: number;
  minNoticeHours: number;
  appliesTo: NoShowFeeEvent[];
  text: string;
}

export function noticeFromSnapshot(
  snapshot: CancellationPolicySnapshot | null | undefined,
): CancellationPolicyNotice | null {
  if (!snapshot) return null;
  return {
    enabled: snapshot.enabled,
    feeCents: snapshot.feeCents,
    feeLabel: snapshot.feeLabel,
    kind: snapshot.kind,
    fixedCents: snapshot.fixedCents,
    percent: snapshot.percent,
    minNoticeHours: snapshot.minNoticeHours,
    appliesTo: snapshot.appliesTo,
    text: snapshot.text,
  };
}

/** Aviso estruturado p/ UI mostrar ANTES de confirmar (availability). */
export async function feeNoticeForService(
  executor: DbExecutor,
  servicePriceCents: number | null,
): Promise<CancellationPolicyNotice> {
  const policy = await currentFeePolicy(executor);
  return noticeFromSnapshot(snapshotFeePolicy(policy, servicePriceCents))!;
}

export function isLateForFee(
  snapshot: CancellationPolicySnapshot | null | undefined,
  startsAt: Date,
  now: Date = new Date(),
): boolean {
  if (!snapshot?.enabled) return false;
  return startsAt.getTime() - now.getTime() < snapshot.minNoticeHours * 3_600_000;
}

export type AppointmentFeeRow = typeof appointmentFeesTable.$inferSelect;

export function serializeFee(
  fee: AppointmentFeeRow,
  transaction?: {
    id: number;
    status: string;
    amountCents: number;
    paidAmountCents: number;
    dueDate: string | null;
  } | null,
) {
  return {
    id: fee.id,
    appointmentId: fee.appointmentId,
    clientId: fee.clientId,
    reason: fee.reason,
    amountCents: fee.amountCents,
    status: fee.status,
    financialTransactionId: fee.financialTransactionId,
    financialTransaction: transaction ?? null,
    waivedBy: fee.waivedBy,
    waivedReason: fee.waivedReason,
    waivedAt: fee.waivedAt,
    createdAt: fee.createdAt,
    updatedAt: fee.updatedAt,
  };
}

/**
 * Lança a taxa do evento se o snapshot do agendamento mandar.
 * Idempotente por appointment+motivo. Retorna null quando não cabe
 * (sem snapshot, desligada, valor zero ou evento não coberto).
 */
export async function ensureAppointmentFee(
  executor: DbExecutor,
  input: {
    appointment: AppointmentRow;
    event: NoShowFeeEvent;
    serviceName: string;
    clientName: string;
    createdBy: number;
  },
): Promise<{ fee: AppointmentFeeRow; created: boolean } | null> {
  const snapshot = input.appointment.cancellationPolicySnapshot;
  if (
    !snapshot?.enabled ||
    snapshot.feeCents <= 0 ||
    !snapshot.appliesTo.includes(input.event)
  ) {
    return null;
  }
  const [inserted] = await executor
    .insert(appointmentFeesTable)
    .values({
      appointmentId: input.appointment.id,
      clientId: input.appointment.clientId,
      reason: input.event,
      amountCents: snapshot.feeCents,
      status: 'pendente',
    })
    .onConflictDoNothing({
      target: [appointmentFeesTable.appointmentId, appointmentFeesTable.reason],
    })
    .returning();
  if (!inserted) {
    const [existing] = await executor
      .select()
      .from(appointmentFeesTable)
      .where(
        and(
          eq(appointmentFeesTable.appointmentId, input.appointment.id),
          eq(appointmentFeesTable.reason, input.event),
        ),
      )
      .limit(1);
    return existing ? { fee: existing, created: false } : null;
  }

  const dueDate = dayKey(new Date(Date.now() + FEE_DUE_DAYS * 86_400_000));
  const [transaction] = await executor
    .insert(financialTransactionsTable)
    .values({
      kind: 'receita',
      category: CATEGORY_TAXAS,
      description:
        `Taxa de ${EVENT_LABEL[input.event]}: ${input.serviceName} — ` +
        `${input.clientName} — ${formatAppointmentWhen(input.appointment.startsAt)}`,
      amountCents: snapshot.feeCents,
      status: 'pendente',
      dueDate,
      appointmentId: input.appointment.id,
      clientId: input.appointment.clientId,
      professionalId: input.appointment.professionalId,
      createdBy: input.createdBy,
    })
    .returning({ id: financialTransactionsTable.id });
  const [fee] = await executor
    .update(appointmentFeesTable)
    .set({ financialTransactionId: transaction?.id ?? null })
    .where(eq(appointmentFeesTable.id, inserted.id))
    .returning();

  const notice = {
    kind: 'fee.charged',
    title: `Taxa de ${EVENT_LABEL[input.event]}: ${formatBRL(snapshot.feeCents)}`,
    body:
      `Foi lançada uma taxa de ${formatBRL(snapshot.feeCents)} (${EVENT_LABEL[input.event]}) ` +
      `do atendimento de ${formatAppointmentWhen(input.appointment.startsAt)}, conforme a política ` +
      `informada no agendamento. Pagamento presencial no salão, vencimento em ${FEE_DUE_DAYS} dias.`,
    data: {
      appointmentId: input.appointment.id,
      feeId: inserted.id,
      reason: input.event,
      amountCents: snapshot.feeCents,
      financialTransactionId: transaction?.id ?? null,
    },
  };
  await notifyClient(executor, input.appointment.clientId, notice);
  await notifyAdmins(executor, {
    ...notice,
    title: `Taxa lançada (${EVENT_LABEL[input.event]}): ${input.clientName} — ${formatBRL(snapshot.feeCents)}`,
  });
  return { fee: fee ?? inserted, created: true };
}

/**
 * Isenção pelo admin: estorna o recebível de forma rastreável
 * (compensatória, como o estorno financeiro) e marca a taxa isenta
 * com motivo/autor/data. Já isenta: idempotente. Se já houve baixa, o
 * estorno compensa o valor baixado; devolução presencial é manual.
 */
export async function waiveAppointmentFee(
  executor: DbExecutor,
  input: { fee: AppointmentFeeRow; reason: string; adminUserId: number },
): Promise<AppointmentFeeRow> {
  const { fee } = input;
  if (fee.status === 'isenta') return fee;
  const now = new Date();
  if (fee.financialTransactionId != null) {
    const [row] = await executor
      .select()
      .from(financialTransactionsTable)
      .where(eq(financialTransactionsTable.id, fee.financialTransactionId))
      .for('update')
      .limit(1);
    if (row && row.status !== 'estornado' && !row.isReversal) {
      const paid = row.paidAmountCents;
      const [reversal] = await executor
        .insert(financialTransactionsTable)
        .values({
          kind: 'despesa',
          category: row.category,
          description: `Isenção de taxa: ${row.description ?? 'taxa'} — ${input.reason}`,
          amountCents: paid > 0 ? paid : row.amountCents,
          paidAmountCents: paid > 0 ? paid : 0,
          paymentMethod: paid > 0 ? (row.paymentMethod ?? 'outro') : null,
          status: paid > 0 ? 'pago' : 'estornado',
          dueDate: dayKey(now),
          paidAt: paid > 0 ? now : null,
          appointmentId: row.appointmentId,
          clientId: row.clientId,
          professionalId: row.professionalId,
          createdBy: input.adminUserId,
          reversedById: row.id,
          reversalReason: input.reason,
          isReversal: true,
        })
        .returning({ id: financialTransactionsTable.id });
      if (paid > 0 && reversal) {
        await insertPayment(executor, {
          transactionId: reversal.id,
          amountCents: paid,
          paymentMethod: row.paymentMethod ?? 'outro',
          paidAt: now,
          createdBy: input.adminUserId,
        });
      }
      await executor
        .update(financialTransactionsTable)
        .set({
          status: 'estornado',
          reversedById: reversal?.id ?? null,
          reversalReason: input.reason,
        })
        .where(eq(financialTransactionsTable.id, row.id));
    }
  }
  const [updated] = await executor
    .update(appointmentFeesTable)
    .set({
      status: 'isenta',
      waivedBy: input.adminUserId,
      waivedReason: input.reason,
      waivedAt: now,
    })
    .where(eq(appointmentFeesTable.id, fee.id))
    .returning();
  const [client] = await executor
    .select({ userId: clientsTable.userId })
    .from(clientsTable)
    .where(eq(clientsTable.id, fee.clientId))
    .limit(1);
  if (client?.userId) {
    await notifyClient(executor, fee.clientId, {
      kind: 'fee.waived',
      title: `Taxa isentada: ${formatBRL(fee.amountCents)}`,
      body: `A taxa de ${formatBRL(fee.amountCents)} foi isentada pelo salão. Motivo: ${input.reason}`,
      data: { appointmentId: fee.appointmentId, feeId: fee.id },
    });
  }
  return updated ?? fee;
}
