/**
 * Núcleo financeiro da Fase 6 — semântica única usada por summary, charts,
 * exportação e dashboard. Dinheiro sempre em centavos inteiros; datas de
 * negócio em America/Sao_Paulo; intervalos [início, fim) em timestamptz.
 *
 * SEMÂNTICA (contrato com o frontend):
 * - Faturamento bruto (competência): receitas das categorias Serviços,
 *   Produtos e Sinais GERADAS no período (created_at), excluindo estornadas
 *   e compensatórias de estorno. É o valor lançado (preço já líquido do
 *   desconto do atendimento; o desconto vai à parte em descontosCents) e
 *   NÃO significa dinheiro em caixa: receita pendente entra aqui, não no caixa.
 * - Caixa (receitas recebidas / despesas pagas / saldo / fluxo / evolução /
 *   categorias e formas de pagamento): calculado SOMENTE das baixas
 *   (financial_payments), cada uma no dia do seu pagamento. Valor pendente
 *   nunca entra em caixa; baixa parcial conta no dia dela. Lançamento
 *   nascido recebido/pago tem uma baixa integral (sem duplicar).
 * - Estorno no caixa: a baixa original permanece e a compensatória entra
 *   como valor NEGATIVO no tipo original (estornar receita reduz receitas
 *   recebidas da categoria dela; estornar despesa reduz despesas). Assim
 *   categorias/formas/evolução mostram o líquido real do período.
 * - Contas a receber/pagar e comissões pendentes: POSIÇÃO ATUAL (todo o
 *   saldo pendente, vencido ou a vencer), independente do período consultado.
 * - Custo dos produtos vendidos: movimentações 'venda' do período × custo
 *   unitário snapshot (fallback: custo atual do produto; sem custo
 *   cadastrado, contribui 0 — custo não é inventado).
 * - Comissões geradas: criadas no período (exceto canceladas); pagas:
 *   paid_at no período; pendentes: posição atual.
 * - Lucro bruto = faturamento − custo dos produtos vendidos − comissões
 *   geradas. Resultado operacional = receitas recebidas − despesas pagas
 *   (caixa do período). Saldo de caixa = histórico recebido − pago.
 * - Receita por serviço/profissional (charts): atendimentos concluídos no
 *   período (completed_at), valor preço − desconto (inclui a parte coberta
 *   por sinal, que na competência aparece como Sinais + restante Serviços).
 */
import {
  appointmentsTable,
  commissionsTable,
  db,
  financialPaymentsTable,
  financialTransactionsTable,
  productsTable,
  professionalsTable,
  servicesTable,
  stockMovementsTable,
  type CommissionRuleKind,
  type FinancialKind,
  type PaymentMethod,
} from '@workspace/db';
import { and, eq, gte, inArray, lt, ne, or, sql } from 'drizzle-orm';
import type { DbExecutor } from './availability.js';
import { dayKey, salonDayRange, todayKey } from './dates.js';
import { badRequest } from './errors.js';

export const CATEGORY_SERVICOS = 'Serviços';
export const CATEGORY_PRODUTOS = 'Produtos';
export const CATEGORY_SINAIS = 'Sinais';
export const CATEGORY_PACOTES = 'Pacotes';
export const CATEGORY_TAXAS = 'Taxas';
export const CATEGORY_COMISSOES = 'Comissões';
/** Categorias que compõem o faturamento bruto (competência). */
export const FATURAMENTO_CATEGORIES = [
  CATEGORY_SERVICOS,
  CATEGORY_PRODUTOS,
  CATEGORY_SINAIS,
  // Pacote entra no faturamento na VENDA (contratação); a sessão
  // consumida não lança receita nova (sem dupla contagem).
  CATEGORY_PACOTES,
  CATEGORY_TAXAS,
] as const;

export const PAYMENT_METHODS = ['dinheiro', 'pix', 'credito', 'debito', 'outro'] as const;
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  dinheiro: 'Dinheiro',
  pix: 'Pix',
  credito: 'Crédito',
  debito: 'Débito',
  outro: 'Outro',
};

// ---------------------------------------------------------------------------
// Períodos
// ---------------------------------------------------------------------------

export type PeriodKey =
  | 'hoje'
  | 'ontem'
  | '7d'
  | '30d'
  | 'mes'
  | 'mes_anterior'
  | 'ano'
  | 'custom';

export interface ResolvedPeriod {
  key: PeriodKey;
  /** Primeiro dia do período ('YYYY-MM-DD', America/Sao_Paulo). */
  from: string;
  /** Último dia INCLUÍDO no período ('YYYY-MM-DD') — exibição/eco do custom. */
  to: string;
  /** Instante inicial (inclusive). */
  start: Date;
  /** Instante final (exclusive): meia-noite SP do dia seguinte a `to`. */
  end: Date;
  label: string;
}

const MONTH_NAMES = [
  'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
];

function addDays(dateOnly: string, days: number): string {
  const [y, m, d] = dateOnly.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return date.toISOString().slice(0, 10);
}

function isValidDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
  );
}

function brDate(dateOnly: string): string {
  const [y, m, d] = dateOnly.split('-');
  return `${d}/${m}/${y}`;
}

function buildPeriod(key: PeriodKey, from: string, to: string, label: string): ResolvedPeriod {
  return {
    key,
    from,
    to,
    start: salonDayRange(from).start,
    end: salonDayRange(addDays(to, 1)).start,
    label,
  };
}

/**
 * Resolve ?period=hoje|ontem|7d|30d|mes|mes_anterior|ano|custom
 * (+from/to no custom, datas inclusivas). Sem period: mês atual.
 * 7d/30d = últimos 7/30 dias incluindo hoje.
 */
export function resolvePeriod(query: {
  period?: string;
  from?: string;
  to?: string;
}): ResolvedPeriod {
  const key = (query.period ?? 'mes') as PeriodKey;
  const today = todayKey();
  const [year, month] = today.split('-').map(Number) as [number, number];
  switch (key) {
    case 'hoje':
      return buildPeriod(key, today, today, 'Hoje');
    case 'ontem': {
      const yesterday = addDays(today, -1);
      return buildPeriod(key, yesterday, yesterday, 'Ontem');
    }
    case '7d':
      return buildPeriod(key, addDays(today, -6), today, 'Últimos 7 dias');
    case '30d':
      return buildPeriod(key, addDays(today, -29), today, 'Últimos 30 dias');
    case 'mes': {
      const from = `${year}-${String(month).padStart(2, '0')}-01`;
      const to = addDays(
        month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, '0')}-01`,
        -1,
      );
      return buildPeriod(key, from, to, `${MONTH_NAMES[month - 1]} de ${year}`);
    }
    case 'mes_anterior': {
      const prevYear = month === 1 ? year - 1 : year;
      const prevMonth = month === 1 ? 12 : month - 1;
      const from = `${prevYear}-${String(prevMonth).padStart(2, '0')}-01`;
      const to = addDays(`${year}-${String(month).padStart(2, '0')}-01`, -1);
      return buildPeriod(key, from, to, `${MONTH_NAMES[prevMonth - 1]} de ${prevYear}`);
    }
    case 'ano':
      return buildPeriod(key, `${year}-01-01`, `${year}-12-31`, `Ano de ${year}`);
    case 'custom': {
      const { from, to } = query;
      if (!from || !to || !isValidDateOnly(from) || !isValidDateOnly(to)) {
        throw badRequest('Período personalizado exige from e to válidos (AAAA-MM-DD).');
      }
      if (from > to) throw badRequest('Período personalizado: from deve ser anterior ou igual a to.');
      const days =
        (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
      if (days > 366) throw badRequest('Período personalizado máximo é de 366 dias.');
      return buildPeriod(key, from, to, `${brDate(from)} a ${brDate(to)}`);
    }
    default:
      throw badRequest(
        'Período inválido: use hoje, ontem, 7d, 30d, mes, mes_anterior, ano ou custom.',
      );
  }
}

export function periodView(period: ResolvedPeriod) {
  return { from: period.from, to: period.to, label: period.label };
}

// ---------------------------------------------------------------------------
// Caixa a partir das baixas
// ---------------------------------------------------------------------------

export interface CashPaymentRow {
  amountCents: number;
  paymentMethod: PaymentMethod;
  paidAt: Date;
  kind: FinancialKind;
  category: string | null;
  isReversal: boolean;
}

/**
 * Efeito de uma baixa no caixa: lançamento normal soma no seu tipo; baixa de
 * compensatória de estorno SUBTRAI no tipo do lançamento original (a
 * compensatória tem o tipo oposto, por isso invertemos de volta).
 */
export function cashEffect(row: Pick<CashPaymentRow, 'amountCents' | 'kind' | 'isReversal'>): { kind: FinancialKind; cents: number } {
  if (!row.isReversal) return { kind: row.kind, cents: row.amountCents };
  return {
    kind: row.kind === 'receita' ? 'despesa' : 'receita',
    cents: -row.amountCents,
  };
}

/**
 * Caixa agregado NO BANCO (performance): antes o summary relia TODAS as
 * baixas da história para somar em memória — custo crescia sem limite.
 * Mesma semântica de cashEffect(): baixa normal soma no seu tipo; baixa
 * compensatória de estorno subtrai no tipo ORIGINAL (a compensatória tem
 * o tipo oposto). Saldo histórico = receitas − despesas de todas as baixas.
 */
async function cashTotals(period: ResolvedPeriod): Promise<{
  receitasRecebidasCents: number;
  despesasCents: number;
  saldoCaixaCents: number;
}> {
  const amt = financialPaymentsTable.amountCents;
  const kind = financialTransactionsTable.kind;
  const reversal = financialTransactionsTable.isReversal;
  const inPeriod = sql`${financialPaymentsTable.paidAt} >= ${period.start} AND ${financialPaymentsTable.paidAt} < ${period.end}`;
  const [row] = await db
    .select({
      receitas: sql<number>`coalesce(sum(case
        when ${inPeriod} and ${kind} = 'receita' and not ${reversal} then ${amt}
        when ${inPeriod} and ${kind} = 'despesa' and ${reversal} then -${amt}
        else 0 end), 0)::int`,
      despesas: sql<number>`coalesce(sum(case
        when ${inPeriod} and ${kind} = 'despesa' and not ${reversal} then ${amt}
        when ${inPeriod} and ${kind} = 'receita' and ${reversal} then -${amt}
        else 0 end), 0)::int`,
      saldo: sql<number>`coalesce(sum(case when ${kind} = 'receita' then ${amt} else -${amt} end), 0)::int`,
    })
    .from(financialPaymentsTable)
    .innerJoin(
      financialTransactionsTable,
      eq(financialPaymentsTable.transactionId, financialTransactionsTable.id),
    );
  return {
    receitasRecebidasCents: row?.receitas ?? 0,
    despesasCents: row?.despesas ?? 0,
    saldoCaixaCents: row?.saldo ?? 0,
  };
}

/** Registra uma baixa (caixa). Usado por venda, sinal, manual, settle, estorno e comissões. */
export async function insertPayment(
  executor: DbExecutor,
  input: {
    transactionId: number;
    amountCents: number;
    paymentMethod: PaymentMethod;
    paidAt: Date;
    createdBy: number | null;
  },
): Promise<void> {
  await executor.insert(financialPaymentsTable).values(input);
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

export interface FinancialSummary {
  period: { from: string; to: string; label: string };
  faturamentoBrutoCents: number;
  descontosCents: number;
  receitasRecebidasCents: number;
  contasAReceberCents: number;
  despesasCents: number;
  contasAPagarCents: number;
  custoProdutosVendidosCents: number;
  comissoesGeradasCents: number;
  comissoesPagasCents: number;
  comissoesPendentesCents: number;
  lucroBrutoCents: number;
  resultadoOperacionalCents: number;
  saldoCaixaCents: number;
}

export async function computeSummary(period: ResolvedPeriod): Promise<FinancialSummary> {
  const [faturamentoRows, completedRows, cash, pendingRows, saleMovements, commissionRows] =
    await Promise.all([
      db
        .select({ amountCents: financialTransactionsTable.amountCents })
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
      db
        .select({ discountCents: appointmentsTable.discountCents })
        .from(appointmentsTable)
        .where(
          and(
            eq(appointmentsTable.status, 'concluido'),
            gte(appointmentsTable.completedAt, period.start),
            lt(appointmentsTable.completedAt, period.end),
          ),
        ),
      cashTotals(period),
      db
        .select({
          kind: financialTransactionsTable.kind,
          amountCents: financialTransactionsTable.amountCents,
          paidAmountCents: financialTransactionsTable.paidAmountCents,
        })
        .from(financialTransactionsTable)
        .where(eq(financialTransactionsTable.status, 'pendente')),
      db
        .select({
          quantity: stockMovementsTable.quantity,
          unitCostCents: stockMovementsTable.unitCostCents,
          productCostCents: productsTable.costCents,
        })
        .from(stockMovementsTable)
        .innerJoin(productsTable, eq(stockMovementsTable.productId, productsTable.id))
        .where(
          and(
            eq(stockMovementsTable.kind, 'venda'),
            gte(stockMovementsTable.createdAt, period.start),
            lt(stockMovementsTable.createdAt, period.end),
          ),
        ),
      db
        .select({
          amountCents: commissionsTable.amountCents,
          status: commissionsTable.status,
          createdAt: commissionsTable.createdAt,
          paidAt: commissionsTable.paidAt,
        })
        .from(commissionsTable)
        .where(
          or(
            and(
              gte(commissionsTable.createdAt, period.start),
              lt(commissionsTable.createdAt, period.end),
            ),
            and(
              gte(commissionsTable.paidAt, period.start),
              lt(commissionsTable.paidAt, period.end),
            ),
            eq(commissionsTable.status, 'pendente'),
          ),
        ),
    ]);

  const faturamentoBrutoCents = faturamentoRows.reduce((sum, r) => sum + r.amountCents, 0);
  const descontosCents = completedRows.reduce((sum, r) => sum + r.discountCents, 0);

  const { receitasRecebidasCents, despesasCents, saldoCaixaCents } = cash;

  let contasAReceberCents = 0;
  let contasAPagarCents = 0;
  for (const row of pendingRows) {
    const remaining = Math.max(0, row.amountCents - row.paidAmountCents);
    if (row.kind === 'receita') contasAReceberCents += remaining;
    else contasAPagarCents += remaining;
  }

  const custoProdutosVendidosCents = saleMovements.reduce(
    (sum, r) => sum + Math.abs(r.quantity) * (r.unitCostCents ?? r.productCostCents ?? 0),
    0,
  );

  let comissoesGeradasCents = 0;
  let comissoesPagasCents = 0;
  let comissoesPendentesCents = 0;
  for (const row of commissionRows) {
    if (
      row.status !== 'cancelado' &&
      row.createdAt >= period.start &&
      row.createdAt < period.end
    ) {
      comissoesGeradasCents += row.amountCents;
    }
    if (
      row.status === 'pago' &&
      row.paidAt != null &&
      row.paidAt >= period.start &&
      row.paidAt < period.end
    ) {
      comissoesPagasCents += row.amountCents;
    }
    if (row.status === 'pendente') comissoesPendentesCents += row.amountCents;
  }

  return {
    period: periodView(period),
    faturamentoBrutoCents,
    descontosCents,
    receitasRecebidasCents,
    contasAReceberCents,
    despesasCents,
    contasAPagarCents,
    custoProdutosVendidosCents,
    comissoesGeradasCents,
    comissoesPagasCents,
    comissoesPendentesCents,
    lucroBrutoCents: faturamentoBrutoCents - custoProdutosVendidosCents - comissoesGeradasCents,
    resultadoOperacionalCents: receitasRecebidasCents - despesasCents,
    saldoCaixaCents,
  };
}

// ---------------------------------------------------------------------------
// Charts
// ---------------------------------------------------------------------------

export interface ChartSlice {
  label: string;
  valueCents: number;
  percent: number;
}

/**
 * Fatias ordenadas desc, percent com 1 casa somando exatamente 100,0 quando
 * há dados (maior resto em décimos). Valores líquidos <= 0 (ex.: categoria
 * só com estorno no período) não viram fatia; sem dados positivos, [].
 */
export function toSlices(values: Map<string, number>): ChartSlice[] {
  const entries = [...values.entries()]
    .filter(([, value]) => value > 0)
    .sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((sum, [, value]) => sum + value, 0);
  if (total <= 0) return [];
  const tenths = entries.map(([, value]) => Math.floor((value * 1000) / total));
  let remainder = 1000 - tenths.reduce((sum, t) => sum + t, 0);
  const byFraction = entries
    .map(([, value], index) => ({ index, fraction: (value * 1000) / total - (tenths[index] ?? 0) }))
    .sort((a, b) => b.fraction - a.fraction);
  for (const { index } of byFraction) {
    if (remainder <= 0) break;
    tenths[index] = (tenths[index] ?? 0) + 1;
    remainder -= 1;
  }
  return entries.map(([label, valueCents], index) => ({
    label,
    valueCents,
    percent: (tenths[index] ?? 0) / 10,
  }));
}

export interface FinancialCharts {
  receitasPorCategoria: ChartSlice[];
  despesasPorCategoria: ChartSlice[];
  formasPagamento: ChartSlice[];
  receitaPorServico: ChartSlice[];
  receitaPorProfissional: ChartSlice[];
  evolucao: Array<{ date: string; receitasCents: number; despesasCents: number }>;
}

export async function computeCharts(period: ResolvedPeriod): Promise<FinancialCharts> {
  const [payments, completed] = await Promise.all([
    db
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
      .where(
        and(
          gte(financialPaymentsTable.paidAt, period.start),
          lt(financialPaymentsTable.paidAt, period.end),
        ),
      ),
    db
      .select({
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
      ),
  ]);

  const receitasCategoria = new Map<string, number>();
  const despesasCategoria = new Map<string, number>();
  const formas = new Map<string, number>();
  const evolucaoMap = new Map<string, { receitasCents: number; despesasCents: number }>();
  for (let date = period.from; date <= period.to; date = addDays(date, 1)) {
    evolucaoMap.set(date, { receitasCents: 0, despesasCents: 0 });
  }
  const add = (map: Map<string, number>, key: string, cents: number) =>
    map.set(key, (map.get(key) ?? 0) + cents);

  for (const payment of payments) {
    const effect = cashEffect(payment);
    const category = payment.category ?? 'Sem categoria';
    if (effect.kind === 'receita') {
      add(receitasCategoria, category, effect.cents);
      add(formas, PAYMENT_METHOD_LABELS[payment.paymentMethod], effect.cents);
    } else {
      add(despesasCategoria, category, effect.cents);
    }
    const day = evolucaoMap.get(dayKey(payment.paidAt));
    if (day) {
      if (effect.kind === 'receita') day.receitasCents += effect.cents;
      else day.despesasCents += effect.cents;
    }
  }

  const [serviceRows, professionalRows] = await Promise.all([
    db.select({ id: servicesTable.id, name: servicesTable.name }).from(servicesTable),
    db
      .select({ id: professionalsTable.id, name: professionalsTable.name })
      .from(professionalsTable),
  ]);
  const serviceName = new Map(serviceRows.map((r) => [r.id, r.name]));
  const professionalName = new Map(professionalRows.map((r) => [r.id, r.name]));
  const porServico = new Map<string, number>();
  const porProfissional = new Map<string, number>();
  for (const row of completed) {
    const value = (row.priceCents ?? 0) - row.discountCents;
    if (value <= 0) continue;
    add(porServico, serviceName.get(row.serviceId) ?? 'Serviço', value);
    add(porProfissional, professionalName.get(row.professionalId) ?? 'Profissional', value);
  }

  return {
    receitasPorCategoria: toSlices(receitasCategoria),
    despesasPorCategoria: toSlices(despesasCategoria),
    formasPagamento: toSlices(formas),
    receitaPorServico: toSlices(porServico),
    receitaPorProfissional: toSlices(porProfissional),
    evolucao: [...evolucaoMap.entries()].map(([date, values]) => ({ date, ...values })),
  };
}

// ---------------------------------------------------------------------------
// Regra de comissão (precedência documentada)
// ---------------------------------------------------------------------------

export interface CommissionRuleSource {
  commissionPercent: string | number | null | undefined;
  commissionFixedCents: number | null | undefined;
}

export interface ResolvedCommission {
  ruleKind: CommissionRuleKind;
  /** Percentual aplicado (null quando fixo). */
  percent: number | null;
  /** Valor fixo aplicado em centavos (null quando percentual). */
  fixedCents: number | null;
  amountCents: number;
}

/**
 * Precedência da comissão: vínculo profissional×serviço > serviço >
 * profissional > nenhuma (0). Em cada nível, NULL = "herda do próximo";
 * valor definido (inclusive 0) vence e encerra a busca — 0 explícito é
 * "sem comissão", não herança. Dentro do mesmo nível, valor fixo vence
 * percentual se ambos estiverem definidos (a UI deve definir só um).
 * Percentual: arredondamento half-up em aritmética inteira
 * (percentual com 2 casas -> pontos-base; ex.: base 10005 a 10% = 1000,5
 * -> 1001). Valor fixo não é limitado pela base. Retorna null quando a
 * regra resolvida gera 0 (nenhuma comissão é lançada).
 */
export function resolveCommissionRule(
  sources: {
    link?: CommissionRuleSource | null;
    service?: CommissionRuleSource | null;
    professional?: CommissionRuleSource | null;
  },
  baseCents: number,
): ResolvedCommission | null {
  for (const source of [sources.link, sources.service, sources.professional]) {
    if (!source) continue;
    if (source.commissionFixedCents != null) {
      const fixedCents = source.commissionFixedCents;
      if (fixedCents <= 0) return null;
      return { ruleKind: 'fixo', percent: null, fixedCents, amountCents: fixedCents };
    }
    if (source.commissionPercent != null) {
      const percent = Number(source.commissionPercent);
      if (!Number.isFinite(percent) || percent <= 0) return null;
      const basisPoints = Math.round(percent * 100);
      const amountCents = Math.floor((baseCents * basisPoints + 5000) / 10000);
      if (amountCents <= 0) return null;
      return { ruleKind: 'percentual', percent, fixedCents: null, amountCents };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Formatação
// ---------------------------------------------------------------------------

/** Centavos -> '1.234,56' (pt-BR, sem símbolo). Negativo ganha '-'. */
export function formatReais(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const integer = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const fraction = String(abs % 100).padStart(2, '0');
  return `${sign}${integer},${fraction}`;
}

export function formatBRL(cents: number): string {
  return `R$ ${formatReais(cents)}`;
}
