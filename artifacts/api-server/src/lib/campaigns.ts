/**
 * Campanhas (Fase 7): regras de desconto de promoção/aniversário, resgate
 * (redemption) e sorteio auditável.
 *
 * REGRA DE COMBINAÇÃO (decisão documentada): promoção e desconto de
 * aniversário NÃO acumulam. O backend avalia os dois (quando elegíveis) e
 * aplica SOMENTE o maior desconto; em empate, vale a promoção. O snapshot
 * da avaliação (valores dos dois lados, motivo de inelegibilidade e o
 * escolhido) fica em `appointments.discount_details`, com
 * `discount_source`/`discount_label`/`promotion_id`/`discount_cents`.
 *
 * PREÇO "A DEFINIR" (price_cents NULL ou 0): nenhum desconto automático é
 * aplicado e a promoção NÃO consome uso (sem redemption). O agendamento é
 * criado normalmente com desconto 0 e `discount_details.reason =
 * 'preco_a_definir'` — nunca inventamos preço para calcular desconto.
 *
 * VIGÊNCIA DA PROMOÇÃO é avaliada na data/hora DO AGENDAMENTO (starts_at),
 * não no instante da reserva: reservar hoje para um dia dentro da promoção
 * vale; remarcar para fora do período remove o desconto (ver remarcação).
 *
 * ANIVERSÁRIO: janela em dias de calendário (America/Sao_Paulo) em volta do
 * aniversário da cliente no ano da ocorrência (windowDaysBefore/After).
 * Quem nasceu em 29/02 comemora em 28/02 nos anos não bissextos.
 * `maxUsesPerClient` limita quantos agendamentos com desconto de
 * aniversário cabem na MESMA janela/ocorrência (cancelado/não-compareceu
 * não conta). Configuração vem de
 * `salon_settings.automation_settings.birthdayDiscount`
 * {enabled, kind:'percentual'|'valor'|'valor_fixo', value, serviceIds:number[]
 * ([] = todos), windowDaysBefore, windowDaysAfter, maxUsesPerClient}.
 *
 * LIMITES SEM ESTOURAR: as funções de resolução devem rodar DENTRO da
 * transação do agendamento, que já segura o advisory lock do salão
 * (lockSalonAgenda) em criação/remarcação/edição — isso serializa as
 * contagens. Além disso travamos a linha da promoção (FOR UPDATE) e um
 * advisory lock por cliente/ocorrência de aniversário, para a contagem
 * continuar correta mesmo se um chamador futuro não segurar o lock do salão.
 *
 * REDEMPTION: uma linha por agendamento (unique). 'reservada' ao agendar
 * com promoção vencedora, 'utilizada' ao concluir, 'cancelada' ao cancelar
 * (ou não comparecer) e quando o desconto sai (remarcação inelegível,
 * desconto aprovado/manual substituindo). Reativar reutiliza a mesma linha.
 *
 * SORTEIO AUDITÁVEL: participantes ativos congelados ordenados por entry
 * id (snapshot), seed fornecida pelo admin ou gerada com crypto,
 * participants_hash = SHA-256(seed + '.' + JSON canônico do snapshot) e
 * vencedor = HMAC-SHA256(seed, participants_hash) interpretado como
 * BigInt módulo nº de participantes. Com seed+snapshot publicados no
 * payload, qualquer pessoa reproduz o resultado.
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import {
  appointmentsTable,
  clientsTable,
  promotionRedemptionsTable,
  promotionsTable,
  salonSettingsTable,
  usersTable,
  type DiscountKind,
} from '@workspace/db';
import { and, count, eq, gte, inArray, isNull, lt, ne, notInArray, or, sql } from 'drizzle-orm';
import {
  addDaysToDateOnly,
  isValidDateOnly,
  localDateOnly,
  unprocessable,
  zonedLocalToUtc,
  type AppointmentRow,
  type DbExecutor,
} from './availability.js';
import { toDateOnly } from './dates.js';

export type DiscountSource = 'promocao' | 'aniversario' | 'aprovado' | 'manual';
export type PromotionRow = typeof promotionsTable.$inferSelect;
export type RedemptionRow = typeof promotionRedemptionsTable.$inferSelect;

/**
 * Aviso legal dos sorteios, devolvido em todos os payloads de sorteio.
 * Não é parecer jurídico: distribuição gratuita de prêmios no Brasil pode
 * exigir autorização prévia (Lei nº 5.768/1971 e regulamentação da
 * SECAP/MF, hoje SPA/MF) conforme a modalidade — o salão deve confirmar a
 * necessidade de autorização antes de divulgar o sorteio.
 */
export const RAFFLE_LEGAL_NOTICE =
  'Sorteio promocional gratuito, sem necessidade de compra para participar. ' +
  'A realização de sorteios pode exigir autorização prévia do órgão competente ' +
  '(Lei nº 5.768/1971 e regulamentação aplicável); o salão é responsável por ' +
  'verificar essa exigência e por entregar o prêmio conforme as regras publicadas.';

// ---------------------------------------------------------------------------
// Cálculo puro de desconto
// ---------------------------------------------------------------------------

/**
 * Desconto em centavos de uma regra sobre um preço.
 * - percentual: value é 0–100 (inteiro), arredonda para o centavo mais próximo;
 * - valor: value é o desconto em centavos;
 * - preco_fixo: value é o preço final em centavos (desconto = preço − value).
 * Resultado sempre entre 0 e o preço; sem preço (null/<=0) => 0.
 */
export function computeDiscountCents(
  kind: DiscountKind,
  value: number,
  priceCents: number | null,
): number {
  if (priceCents == null || priceCents <= 0) return 0;
  let discount: number;
  switch (kind) {
    case 'percentual':
      discount = Math.round((priceCents * value) / 100);
      break;
    case 'valor':
      discount = value;
      break;
    case 'preco_fixo':
      discount = priceCents - value;
      break;
    default:
      discount = 0;
  }
  return Math.min(priceCents, Math.max(0, Math.trunc(discount)));
}

// ---------------------------------------------------------------------------
// Configuração do desconto de aniversário (automation_settings)
// ---------------------------------------------------------------------------

export interface BirthdayDiscountConfig {
  enabled: boolean;
  kind: 'percentual' | 'valor';
  value: number;
  serviceIds: number[];
  windowDaysBefore: number;
  windowDaysAfter: number;
  maxUsesPerClient: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonNegativeInt(value: unknown, fallback: number, max: number): number {
  const parsed = typeof value === 'number' ? Math.trunc(value) : NaN;
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(parsed, max);
}

/**
 * Normaliza `automation_settings.birthdayDiscount` de forma defensiva
 * (config ausente/parcial/inválida => desconto desligado, nunca quebra a
 * reserva). Padrões: janela 0/0 (só no dia), 1 uso por cliente/ocorrência.
 */
export function parseBirthdayDiscountConfig(
  automationSettings: unknown,
): BirthdayDiscountConfig | null {
  const root = asRecord(automationSettings);
  const raw = asRecord(root?.birthdayDiscount);
  if (!raw || raw.enabled !== true) return null;
  // Frente A grava 'valor_fixo'; contrato original dizia 'valor' — aceita os dois.
  const kind =
    raw.kind === 'valor' || raw.kind === 'valor_fixo'
      ? 'valor'
      : raw.kind === 'percentual'
        ? 'percentual'
        : null;
  const value = typeof raw.value === 'number' ? Math.trunc(raw.value) : NaN;
  if (!kind || !Number.isFinite(value) || value <= 0) return null;
  if (kind === 'percentual' && value > 100) return null;
  const serviceIds = Array.isArray(raw.serviceIds)
    ? [...new Set(raw.serviceIds.filter((id): id is number => Number.isInteger(id) && id > 0))]
    : [];
  return {
    enabled: true,
    kind,
    value,
    serviceIds,
    windowDaysBefore: nonNegativeInt(raw.windowDaysBefore, 0, 366),
    windowDaysAfter: nonNegativeInt(raw.windowDaysAfter, 0, 366),
    // maxUsesPerClient ausente => 1; 0 explícito desliga na prática.
    maxUsesPerClient:
      raw.maxUsesPerClient === undefined
        ? 1
        : nonNegativeInt(raw.maxUsesPerClient, 1, 1000),
  };
}

export interface BirthdayWindow {
  inWindow: boolean;
  /** Data da ocorrência do aniversário considerada ('YYYY-MM-DD'). */
  occurrenceDateOnly: string;
  occurrenceYear: number;
  windowStartDateOnly: string;
  windowEndDateOnly: string;
}

function birthdayOccurrence(birthDateOnly: string, year: number): string {
  const [, month, day] = birthDateOnly.split('-').map(Number) as [number, number, number];
  // 29/02 em ano não bissexto => 28/02.
  const candidate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  if (isValidDateOnly(candidate)) return candidate;
  return `${year}-02-28`;
}

/**
 * A data do agendamento (dia local) cai na janela do aniversário?
 * Considera ocorrências do ano anterior/atual/seguinte (janela que cruza a
 * virada do ano, ex.: aniversário 02/01 com 7 dias antes alcança dezembro).
 */
export function birthdayWindowFor(
  birthDateOnly: string,
  appointmentDateOnly: string,
  windowDaysBefore: number,
  windowDaysAfter: number,
): BirthdayWindow | null {
  if (!isValidDateOnly(birthDateOnly) || !isValidDateOnly(appointmentDateOnly)) return null;
  const appointmentYear = Number(appointmentDateOnly.slice(0, 4));
  let closest: BirthdayWindow | null = null;
  for (const year of [appointmentYear - 1, appointmentYear, appointmentYear + 1]) {
    const occurrence = birthdayOccurrence(birthDateOnly, year);
    const windowStart = addDaysToDateOnly(occurrence, -windowDaysBefore);
    const windowEnd = addDaysToDateOnly(occurrence, windowDaysAfter);
    const candidate: BirthdayWindow = {
      inWindow: appointmentDateOnly >= windowStart && appointmentDateOnly <= windowEnd,
      occurrenceDateOnly: occurrence,
      occurrenceYear: year,
      windowStartDateOnly: windowStart,
      windowEndDateOnly: windowEnd,
    };
    if (candidate.inWindow) return candidate;
    if (
      !closest ||
      Math.abs(Date.parse(occurrence) - Date.parse(appointmentDateOnly)) <
        Math.abs(Date.parse(closest.occurrenceDateOnly) - Date.parse(appointmentDateOnly))
    ) {
      closest = candidate;
    }
  }
  return closest;
}

// ---------------------------------------------------------------------------
// Resolução do desconto do agendamento (promoção x aniversário)
// ---------------------------------------------------------------------------

export interface DiscountDecision {
  discountCents: number;
  source: 'promocao' | 'aniversario' | null;
  label: string | null;
  /** Promoção vencedora (só quando source='promocao'). */
  promotionId: number | null;
  /** Promoção pedida/avaliada, mesmo se o aniversário venceu ou ela caiu. */
  promotionCandidateId: number | null;
  details: Record<string, unknown>;
  /** Motivo (código) de a promoção pedida não ter sido aplicada, se houver. */
  promotionRejectedReason: string | null;
}

export interface ResolveDiscountInput {
  clientId: number;
  serviceId: number;
  startsAt: Date;
  priceCents: number | null;
  /** Promoção escolhida pela cliente/admin (opcional). */
  promotionId?: number | null;
  /** Agendamento sendo remarcado: não conta o próprio uso nos limites. */
  excludeAppointmentId?: number | null;
  /**
   * 'throw' (criação): promoção pedida inelegível aborta com 422 — a
   * cliente escolheu aquela promoção e precisa saber que não vale.
   * 'drop' (remarcação): inelegível só remove o desconto e registra o
   * motivo; remarcar nunca falha por causa de promoção.
   */
  onPromotionIneligible?: 'throw' | 'drop';
}

// 'confirmada' (schema Fase 7) também consome uso, como reservada/utilizada.
const ACTIVE_REDEMPTION_STATUSES = ['reservada', 'confirmada', 'utilizada'] as const;

async function countRedemptions(
  executor: DbExecutor,
  promotionId: number,
  options: { clientId?: number; excludeAppointmentId?: number | null } = {},
): Promise<number> {
  const conditions = [
    eq(promotionRedemptionsTable.promotionId, promotionId),
    inArray(promotionRedemptionsTable.status, [...ACTIVE_REDEMPTION_STATUSES]),
  ];
  if (options.clientId != null) {
    conditions.push(eq(promotionRedemptionsTable.clientId, options.clientId));
  }
  if (options.excludeAppointmentId != null) {
    const exclude = or(
      isNull(promotionRedemptionsTable.appointmentId),
      ne(promotionRedemptionsTable.appointmentId, options.excludeAppointmentId),
    );
    if (exclude) conditions.push(exclude);
  }
  const [row] = await executor
    .select({ total: count() })
    .from(promotionRedemptionsTable)
    .where(and(...conditions));
  return row?.total ?? 0;
}

/** Uso atual (reservada+utilizada) de várias promoções, p/ serializers. */
export async function promotionUsage(
  executor: DbExecutor,
  promotionIds: number[],
  clientId?: number | null,
): Promise<Map<number, { usedCount: number; usedByClient: number }>> {
  const usage = new Map<number, { usedCount: number; usedByClient: number }>();
  for (const id of promotionIds) usage.set(id, { usedCount: 0, usedByClient: 0 });
  if (promotionIds.length === 0) return usage;
  const rows = await executor
    .select({
      promotionId: promotionRedemptionsTable.promotionId,
      clientId: promotionRedemptionsTable.clientId,
    })
    .from(promotionRedemptionsTable)
    .where(
      and(
        inArray(promotionRedemptionsTable.promotionId, promotionIds),
        inArray(promotionRedemptionsTable.status, [...ACTIVE_REDEMPTION_STATUSES]),
      ),
    );
  for (const row of rows) {
    const entry = usage.get(row.promotionId);
    if (!entry) continue;
    entry.usedCount += 1;
    if (clientId != null && row.clientId === clientId) entry.usedByClient += 1;
  }
  return usage;
}

interface PromotionEvaluation {
  eligible: boolean;
  discountCents: number;
  reason: string | null;
  message: string | null;
  promotion: PromotionRow | null;
}

async function evaluatePromotion(
  executor: DbExecutor,
  input: ResolveDiscountInput,
  promotionId: number,
): Promise<PromotionEvaluation> {
  // Trava a linha: serializa contagem de limites entre reservas simultâneas
  // da mesma promoção (além do lock do salão segurado pelo chamador).
  const [promotion] = await executor
    .select()
    .from(promotionsTable)
    .where(eq(promotionsTable.id, promotionId))
    .limit(1)
    .for('update');
  const fail = (reason: string, message: string): PromotionEvaluation => ({
    eligible: false,
    discountCents: 0,
    reason,
    message,
    promotion: promotion ?? null,
  });
  if (!promotion) return fail('promocao_nao_encontrada', 'Promoção não encontrada.');
  if (!promotion.isActive) {
    return fail('promocao_inativa', `A promoção "${promotion.name}" não está ativa.`);
  }
  if (promotion.startsAt && input.startsAt.getTime() < promotion.startsAt.getTime()) {
    return fail(
      'promocao_ainda_nao_comecou',
      `A promoção "${promotion.name}" ainda não começou para a data do agendamento.`,
    );
  }
  if (promotion.endsAt && input.startsAt.getTime() > promotion.endsAt.getTime()) {
    return fail(
      'promocao_expirada',
      `A promoção "${promotion.name}" já terminou para a data do agendamento.`,
    );
  }
  const serviceIds = Array.isArray(promotion.serviceIds) ? promotion.serviceIds : [];
  if (serviceIds.length > 0 && !serviceIds.includes(input.serviceId)) {
    return fail(
      'servico_nao_elegivel',
      `A promoção "${promotion.name}" não vale para este serviço.`,
    );
  }
  if (promotion.maxUses != null) {
    const used = await countRedemptions(executor, promotionId, {
      excludeAppointmentId: input.excludeAppointmentId,
    });
    if (used >= promotion.maxUses) {
      return fail('promocao_esgotada', `A promoção "${promotion.name}" atingiu o limite de usos.`);
    }
  }
  if (promotion.maxUsesPerClient != null) {
    const usedByClient = await countRedemptions(executor, promotionId, {
      clientId: input.clientId,
      excludeAppointmentId: input.excludeAppointmentId,
    });
    if (usedByClient >= promotion.maxUsesPerClient) {
      return fail(
        'limite_por_cliente',
        `Você já usou a promoção "${promotion.name}" o número máximo de vezes.`,
      );
    }
  }
  return {
    eligible: true,
    discountCents: computeDiscountCents(
      promotion.discountKind,
      promotion.discountValue,
      input.priceCents,
    ),
    reason: null,
    message: null,
    promotion,
  };
}

interface BirthdayEvaluation {
  eligible: boolean;
  discountCents: number;
  reason: string | null;
  config: BirthdayDiscountConfig | null;
  window: BirthdayWindow | null;
}

async function evaluateBirthday(
  executor: DbExecutor,
  input: ResolveDiscountInput,
): Promise<BirthdayEvaluation> {
  const none = (reason: string): BirthdayEvaluation => ({
    eligible: false,
    discountCents: 0,
    reason,
    config: null,
    window: null,
  });
  const [settings] = await executor
    .select({ automationSettings: salonSettingsTable.automationSettings })
    .from(salonSettingsTable)
    .where(eq(salonSettingsTable.id, 1))
    .limit(1);
  const config = parseBirthdayDiscountConfig(settings?.automationSettings);
  if (!config) return none('desativado');
  if (config.serviceIds.length > 0 && !config.serviceIds.includes(input.serviceId)) {
    return { ...none('servico_nao_elegivel'), config };
  }
  const [client] = await executor
    .select({ birthDate: clientsTable.birthDate, userId: clientsTable.userId })
    .from(clientsTable)
    .where(eq(clientsTable.id, input.clientId))
    .limit(1);
  let birthDateOnly = toDateOnly(client?.birthDate);
  if (!birthDateOnly && client?.userId != null) {
    const [user] = await executor
      .select({ birthDate: usersTable.birthDate })
      .from(usersTable)
      .where(eq(usersTable.id, client.userId))
      .limit(1);
    birthDateOnly = toDateOnly(user?.birthDate);
  }
  if (!birthDateOnly) return { ...none('sem_data_nascimento'), config };
  const window = birthdayWindowFor(
    birthDateOnly,
    localDateOnly(input.startsAt),
    config.windowDaysBefore,
    config.windowDaysAfter,
  );
  if (!window?.inWindow) return { ...none('fora_da_janela'), config, window };
  if (config.maxUsesPerClient <= 0) return { ...none('limite_por_cliente'), config, window };

  // Serializa a contagem por cliente/ocorrência dentro da transação.
  await executor.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`meu-salao:aniversario:${input.clientId}:${window.occurrenceDateOnly}`}, 0))`,
  );
  const windowStart = zonedLocalToUtc(window.windowStartDateOnly, 0);
  const windowEndExclusive = zonedLocalToUtc(addDaysToDateOnly(window.windowEndDateOnly, 1), 0);
  const conditions = [
    eq(appointmentsTable.clientId, input.clientId),
    eq(appointmentsTable.discountSource, 'aniversario'),
    notInArray(appointmentsTable.status, ['cancelado', 'nao_compareceu']),
    gte(appointmentsTable.startsAt, windowStart),
    lt(appointmentsTable.startsAt, windowEndExclusive),
  ];
  if (input.excludeAppointmentId != null) {
    conditions.push(ne(appointmentsTable.id, input.excludeAppointmentId));
  }
  const [row] = await executor
    .select({ total: count() })
    .from(appointmentsTable)
    .where(and(...conditions));
  if ((row?.total ?? 0) >= config.maxUsesPerClient) {
    return { ...none('limite_por_cliente'), config, window };
  }
  return {
    eligible: true,
    discountCents: computeDiscountCents(config.kind, config.value, input.priceCents),
    reason: null,
    config,
    window,
  };
}

/**
 * Avalia promoção pedida + aniversário automático e devolve a decisão
 * (maior desconto, empate = promoção). Não grava nada: quem chama grava o
 * snapshot no agendamento e chama `syncPromotionRedemption` na mesma
 * transação. Deve rodar dentro da transação do agendamento.
 */
export async function resolveAppointmentDiscount(
  executor: DbExecutor,
  input: ResolveDiscountInput,
): Promise<DiscountDecision> {
  const priceCents = input.priceCents;
  const details: Record<string, unknown> = {
    rule: 'maior_desconto_sem_acumulo_empate_promocao',
    priceCents,
    serviceId: input.serviceId,
    appointmentStartsAt: input.startsAt.toISOString(),
    evaluatedAt: new Date().toISOString(),
  };
  if (priceCents == null || priceCents <= 0) {
    details.reason = 'preco_a_definir';
  }

  let promotionEval: PromotionEvaluation | null = null;
  if (input.promotionId != null) {
    promotionEval = await evaluatePromotion(executor, input, input.promotionId);
    details.promotion = {
      id: input.promotionId,
      name: promotionEval.promotion?.name ?? null,
      kind: promotionEval.promotion?.discountKind ?? null,
      value: promotionEval.promotion?.discountValue ?? null,
      eligible: promotionEval.eligible,
      discountCents: promotionEval.discountCents,
      reason: promotionEval.reason,
    };
    // Sem preço a promoção não seria aplicada nem consumiria uso: não
    // aborta a reserva por inelegibilidade dela (fica registrada acima).
    if (
      !promotionEval.eligible &&
      priceCents != null &&
      priceCents > 0 &&
      (input.onPromotionIneligible ?? 'throw') === 'throw'
    ) {
      throw unprocessable(promotionEval.message ?? 'Promoção não aplicável a este agendamento.');
    }
  }

  const birthdayEval = await evaluateBirthday(executor, input);
  details.birthday = {
    eligible: birthdayEval.eligible,
    discountCents: birthdayEval.discountCents,
    reason: birthdayEval.reason,
    kind: birthdayEval.config?.kind ?? null,
    value: birthdayEval.config?.value ?? null,
    occurrenceDate: birthdayEval.window?.occurrenceDateOnly ?? null,
    windowStart: birthdayEval.window?.windowStartDateOnly ?? null,
    windowEnd: birthdayEval.window?.windowEndDateOnly ?? null,
  };

  const promotionDiscount = promotionEval?.eligible ? promotionEval.discountCents : 0;
  const birthdayDiscount = birthdayEval.eligible ? birthdayEval.discountCents : 0;

  let decision: DiscountDecision;
  if (promotionDiscount > 0 && promotionDiscount >= birthdayDiscount) {
    decision = {
      discountCents: promotionDiscount,
      source: 'promocao',
      label: promotionEval?.promotion?.name ?? 'Promoção',
      promotionId: input.promotionId ?? null,
      promotionCandidateId: input.promotionId ?? null,
      details,
      promotionRejectedReason: null,
    };
  } else if (birthdayDiscount > 0) {
    decision = {
      discountCents: birthdayDiscount,
      source: 'aniversario',
      label: 'Desconto de aniversário',
      promotionId: null,
      promotionCandidateId: input.promotionId ?? null,
      details,
      promotionRejectedReason: promotionEval && !promotionEval.eligible ? promotionEval.reason : null,
    };
  } else {
    if (!details.reason) {
      details.reason =
        promotionEval && !promotionEval.eligible
          ? promotionEval.reason
          : birthdayEval.eligible || promotionEval?.eligible
            ? 'desconto_zero'
            : 'sem_desconto_elegivel';
    }
    decision = {
      discountCents: 0,
      source: null,
      label: null,
      promotionId: null,
      promotionCandidateId: input.promotionId ?? null,
      details,
      promotionRejectedReason: promotionEval && !promotionEval.eligible ? promotionEval.reason : null,
    };
  }
  details.chosen = decision.source;
  details.discountCents = decision.discountCents;
  details.finalCents = priceCents == null ? null : priceCents - decision.discountCents;
  return decision;
}

// ---------------------------------------------------------------------------
// Redemption (reserva/uso/cancelamento do uso da promoção)
// ---------------------------------------------------------------------------

/**
 * Sincroniza a redemption do agendamento com a decisão: promoção vencedora
 * => linha 'reservada' (cria ou reutiliza a linha única do agendamento);
 * qualquer outro resultado => 'reservada' vira 'cancelada' (libera o uso).
 * Redemption já 'utilizada' nunca é mexida aqui.
 */
export async function syncPromotionRedemption(
  executor: DbExecutor,
  appointmentId: number,
  clientId: number,
  decision: Pick<DiscountDecision, 'source' | 'promotionId' | 'discountCents'>,
): Promise<void> {
  const [existing] = await executor
    .select()
    .from(promotionRedemptionsTable)
    .where(eq(promotionRedemptionsTable.appointmentId, appointmentId))
    .limit(1)
    .for('update');
  if (decision.source === 'promocao' && decision.promotionId != null) {
    if (existing) {
      if (existing.status === 'utilizada') return;
      await executor
        .update(promotionRedemptionsTable)
        .set({
          promotionId: decision.promotionId,
          clientId,
          discountCents: decision.discountCents,
          status: 'reservada',
        })
        .where(eq(promotionRedemptionsTable.id, existing.id));
    } else {
      await executor.insert(promotionRedemptionsTable).values({
        promotionId: decision.promotionId,
        clientId,
        appointmentId,
        discountCents: decision.discountCents,
        status: 'reservada',
      });
    }
    return;
  }
  if (existing && (existing.status === 'reservada' || existing.status === 'confirmada')) {
    await executor
      .update(promotionRedemptionsTable)
      .set({ status: 'cancelada' })
      .where(eq(promotionRedemptionsTable.id, existing.id));
  }
}

/** Cancela a redemption reservada (cancelamento/não-compareceu/substituição). */
export async function cancelPromotionRedemption(
  executor: DbExecutor,
  appointmentId: number,
): Promise<void> {
  await executor
    .update(promotionRedemptionsTable)
    .set({ status: 'cancelada' })
    .where(
      and(
        eq(promotionRedemptionsTable.appointmentId, appointmentId),
        inArray(promotionRedemptionsTable.status, ['reservada', 'confirmada']),
      ),
    );
}

/** Marca a redemption como utilizada na conclusão (idempotente). */
export async function markPromotionRedemptionUsed(
  executor: DbExecutor,
  appointmentId: number,
): Promise<void> {
  await executor
    .update(promotionRedemptionsTable)
    .set({ status: 'utilizada' })
    .where(
      and(
        eq(promotionRedemptionsTable.appointmentId, appointmentId),
        inArray(promotionRedemptionsTable.status, ['reservada', 'confirmada']),
      ),
    );
}

// ---------------------------------------------------------------------------
// Remarcação/edição: revalidação do desconto
// ---------------------------------------------------------------------------

export interface RevalidatedDiscount {
  discountCents: number;
  source: DiscountSource | null;
  label: string | null;
  promotionId: number | null;
  details: Record<string, unknown>;
  /** true se fonte/valor mudaram (preço final mudou — refletido no retorno). */
  changed: boolean;
  removedReason: string | null;
}

function previousSnapshot(current: AppointmentRow): Record<string, unknown> {
  return {
    source: current.discountSource ?? null,
    label: current.discountLabel ?? null,
    discountCents: current.discountCents,
    promotionId: current.promotionId ?? null,
    priceCents: current.priceCents,
    startsAt: current.startsAt.toISOString(),
    serviceId: current.serviceId,
  };
}

function promotionCandidateFromDetails(current: AppointmentRow): number | null {
  if (current.promotionId != null) return current.promotionId;
  const details = asRecord(current.discountDetails);
  const promotion = asRecord(details?.promotion);
  const id = promotion?.id;
  return Number.isInteger(id) && (id as number) > 0 ? (id as number) : null;
}

/**
 * Revalida o desconto para novo horário/serviço/preço (remarcação da
 * cliente ou edição do admin), já sincronizando a redemption na transação.
 *
 * - 'aprovado'/'manual' (e desconto legado sem fonte): autorizado por
 *   humano, NÃO é revalidado — mantém o valor, só limita ao novo preço.
 * - 'promocao'/'aniversario'/sem desconto: recalcula o melhor elegível na
 *   nova data (a promoção candidata é lembrada de discount_details mesmo
 *   se o aniversário tinha vencido). Se ficou inelegível, o desconto sai,
 *   a redemption é cancelada e o motivo fica em discount_details — o preço
 *   final novo vai no retorno da remarcação, nunca muda em silêncio.
 */
export async function revalidateAppointmentDiscount(
  executor: DbExecutor,
  current: AppointmentRow,
  next: { startsAt: Date; serviceId: number; priceCents: number | null },
  options: {
    /**
     * Promoção explicitamente escolhida na edição (admin): substitui a
     * candidata lembrada e força reavaliação automática mesmo sobre
     * desconto aprovado/manual; inelegível aborta com 422. `null` remove a
     * promoção candidata (aniversário continua sendo avaliado).
     */
    promotionIdOverride?: number | null;
  } = {},
): Promise<RevalidatedDiscount> {
  const previous = previousSnapshot(current);
  const source = (current.discountSource ?? null) as DiscountSource | null;
  const isHumanAuthorized =
    options.promotionIdOverride === undefined &&
    (source === 'aprovado' || source === 'manual' || (source === null && current.discountCents > 0));

  if (isHumanAuthorized) {
    const discountCents =
      next.priceCents == null
        ? current.discountCents
        : Math.min(current.discountCents, Math.max(0, next.priceCents));
    const details: Record<string, unknown> = {
      ...(asRecord(current.discountDetails) ?? {}),
      previous,
      revalidatedAt: new Date().toISOString(),
      revalidation: 'desconto_autorizado_mantido',
      priceCents: next.priceCents,
      discountCents,
      finalCents: next.priceCents == null ? null : next.priceCents - discountCents,
    };
    return {
      discountCents,
      source: source ?? 'manual',
      label: current.discountLabel ?? 'Desconto manual',
      promotionId: null,
      details,
      changed: discountCents !== current.discountCents,
      removedReason: null,
    };
  }

  const decision = await resolveAppointmentDiscount(executor, {
    clientId: current.clientId,
    serviceId: next.serviceId,
    startsAt: next.startsAt,
    priceCents: next.priceCents,
    promotionId:
      options.promotionIdOverride !== undefined
        ? options.promotionIdOverride
        : promotionCandidateFromDetails(current),
    excludeAppointmentId: current.id,
    onPromotionIneligible: options.promotionIdOverride !== undefined ? 'throw' : 'drop',
  });
  const removedReason =
    current.discountCents > 0 && decision.discountCents === 0
      ? ((decision.details.reason as string | undefined) ?? 'inelegivel_na_nova_data')
      : decision.promotionRejectedReason;
  const details: Record<string, unknown> = {
    ...decision.details,
    previous,
    revalidatedAt: new Date().toISOString(),
    ...(removedReason ? { removedReason } : {}),
  };
  await syncPromotionRedemption(executor, current.id, current.clientId, decision);
  return {
    discountCents: decision.discountCents,
    source: decision.source,
    label: decision.label,
    promotionId: decision.promotionId,
    details,
    changed:
      decision.discountCents !== current.discountCents || decision.source !== source,
    removedReason: removedReason ?? null,
  };
}

// ---------------------------------------------------------------------------
// Sorteio auditável (funções puras)
// ---------------------------------------------------------------------------

export interface RaffleParticipantSnapshot {
  entryId: number;
  clientId: number;
  clientName: string;
  enteredAt: string;
}

/** JSON canônico do snapshot: ordem de chaves fixa, sem espaços. */
export function canonicalParticipantsSnapshot(snapshot: RaffleParticipantSnapshot[]): string {
  return JSON.stringify(
    snapshot.map((participant) => ({
      entryId: participant.entryId,
      clientId: participant.clientId,
      clientName: participant.clientName,
      enteredAt: participant.enteredAt,
    })),
  );
}

/** participants_hash = SHA-256(seed + '.' + snapshot canônico), em hex. */
export function hashParticipants(seed: string, snapshot: RaffleParticipantSnapshot[]): string {
  return createHash('sha256')
    .update(`${seed}.${canonicalParticipantsSnapshot(snapshot)}`, 'utf8')
    .digest('hex');
}

/**
 * Índice do vencedor: HMAC-SHA256(chave=seed, mensagem=participants_hash)
 * como BigInt módulo nº de participantes. Determinístico e reproduzível
 * a partir de seed + snapshot publicados.
 */
export function drawWinnerIndex(seed: string, participantsHash: string, total: number): number {
  if (total <= 0) throw new Error('drawWinnerIndex sem participantes');
  const digest = createHmac('sha256', seed).update(participantsHash, 'utf8').digest('hex');
  return Number(BigInt(`0x${digest}`) % BigInt(total));
}

/** Seed criptográfica quando o admin não fornece uma. */
export function generateDrawSeed(): string {
  return randomBytes(32).toString('hex');
}

/** Regra de não-repetição, exibida na tela do sorteio e nos payloads. */
export const RAFFLE_NO_REPEAT_RULE =
  'Quem já ganhou um sorteio anterior fica fora dos próximos enquanto houver ' +
  'participantes inscritas que nunca ganharam. Se todas as participantes já ' +
  'tiverem ganhado alguma vez, o ciclo reinicia e todas voltam a concorrer.';

export interface RaffleEligibility {
  /** Participantes que concorrem de fato (snapshot congelado do sorteio). */
  eligible: RaffleParticipantSnapshot[];
  /** Inscritas excluídas por já terem ganhado antes (0 no reinício). */
  excludedPreviousWinners: number;
  /** true quando todas já ganharam e o ciclo reiniciou. */
  cycleReset: boolean;
}

/**
 * Regra de não-repetição entre sorteios (função pura): ganhadoras de
 * sorteios anteriores só concorrem de novo quando TODAS as inscritas já
 * ganharam alguma vez (ciclo reinicia). Com pelo menos uma inscrita que
 * nunca ganhou, as anteriores ficam fora deste sorteio.
 */
export function raffleEligibleParticipants(
  participants: RaffleParticipantSnapshot[],
  previousWinnerClientIds: ReadonlySet<number>,
): RaffleEligibility {
  const neverWon = participants.filter((p) => !previousWinnerClientIds.has(p.clientId));
  if (neverWon.length > 0) {
    return {
      eligible: neverWon,
      excludedPreviousWinners: participants.length - neverWon.length,
      cycleReset: false,
    };
  }
  return { eligible: participants, excludedPreviousWinners: 0, cycleReset: participants.length > 0 };
}

export const RAFFLE_DRAW_ALGORITHM =
  'vencedor = HMAC-SHA256(seed, participantsHash) mod nº de participantes; ' +
  'participantsHash = SHA-256(seed + "." + JSON canônico do snapshot ordenado por entryId)';
