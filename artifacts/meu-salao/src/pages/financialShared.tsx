import { useState, type ReactNode } from 'react';
import { FileSpreadsheet, FileText } from 'lucide-react';
import {
  api, downloadAuthenticatedFile, num, qs, type AnyRecord, type Id,
} from '../lib/api';
import { errMsg, money } from '../lib/format';
import { GlassCard } from '../components/ui';
import { DonutChart, type ChartSlice, type EvolutionPoint } from '../components/PieChart';
import { periodParams, type PeriodState } from '../components/PeriodSelector';

/**
 * Fase 6 — Financeiro: cliente da API /api/admin/financial (contrato da fase)
 * e peças compartilhadas entre Financeiro, Fluxo de caixa, Comissões e
 * Relatórios. Normalização defensiva só de apresentação; nenhum dado inventado.
 */

const BASE = '/api/admin/financial';

export type FinancialKind = 'receita' | 'despesa';

export interface FinancialSummary {
  periodLabel: string;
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

export interface FinancialCharts {
  receitasPorCategoria: ChartSlice[];
  despesasPorCategoria: ChartSlice[];
  formasPagamento: ChartSlice[];
  receitaPorServico: ChartSlice[];
  receitaPorProfissional: ChartSlice[];
  evolucao: EvolutionPoint[];
}

export interface FinancialTransaction {
  id: Id;
  kind: string;
  category: string;
  description: string;
  amountCents: number;
  paidAmountCents: number;
  remainingCents: number;
  paymentMethod: string;
  status: string;
  dueDate: string;
  paidAt: string;
  overdue: boolean;
  clientName: string;
  professionalName: string;
  createdByName: string;
  reversedById: Id | null;
  isReversal: boolean;
  createdAt: string;
}

export interface FinancialCategory {
  id: Id;
  name: string;
  isActive: boolean;
}

export interface Commission {
  id: Id;
  professionalName: string;
  serviceName: string;
  baseCents: number;
  percent: number | null;
  amountCents: number;
  status: string;
  paidAt: string;
  createdAt: string;
}

export interface CommissionsResult {
  items: Commission[];
  totals: { geradoCents: number; pagoCents: number; pendenteCents: number };
  porProfissional: {
    professionalId: Id; professionalName: string;
    geradoCents: number; pagoCents: number; pendenteCents: number;
  }[];
}

/* ---------------- rótulos ---------------- */

/** Mesmas formas já usadas na venda de produtos (Products.tsx). */
export const PAYMENT_METHODS = [
  { value: 'pix', label: 'Pix' },
  { value: 'dinheiro', label: 'Dinheiro' },
  { value: 'credito', label: 'Cartão de crédito' },
  { value: 'debito', label: 'Cartão de débito' },
  { value: 'outro', label: 'Outro' },
];

export function paymentLabel(method: string | null | undefined): string {
  if (!method) return 'A definir';
  const found = PAYMENT_METHODS.find((m) => m.value === method);
  if (found) return found.label;
  const aliases: Record<string, string> = {
    cartao_credito: 'Cartão de crédito', cartao_debito: 'Cartão de débito',
    transferencia: 'Transferência', boleto: 'Boleto',
  };
  return aliases[method] ?? method.replace(/_/g, ' ');
}

const STATUS_LABELS: Record<string, string> = {
  pendente: 'Pendente',
  parcial: 'Parcialmente baixado',
  recebido: 'Recebido',
  pago: 'Pago',
  paga: 'Paga',
  gerada: 'Gerada (pendente)',
  aberta: 'Em aberto',
  estornado: 'Estornado',
  estornada: 'Estornada',
  cancelado: 'Cancelado',
  vencido: 'Vencido',
};

export function financialStatusLabel(status: string | null | undefined): string {
  if (!status) return '—';
  return STATUS_LABELS[status] ?? status.replace(/_/g, ' ');
}

export function isSettledStatus(status: string): boolean {
  return ['recebido', 'pago', 'paga'].includes(status);
}
export function isOpenStatus(status: string): boolean {
  return ['pendente', 'parcial', 'gerada', 'aberta', 'vencido'].includes(status);
}
export function isReversedStatus(status: string): boolean {
  return ['estornado', 'estornada', 'cancelado'].includes(status);
}

/* ---------------- normalização ---------------- */

function rec(v: unknown): AnyRecord {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as AnyRecord) : {};
}
function cents(v: unknown): number {
  return num(v) ?? 0;
}
function text(v: unknown): string {
  return typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v);
}

function normalizeSlices(v: unknown): ChartSlice[] {
  if (!Array.isArray(v)) return [];
  return v.map((raw) => {
    const s = rec(raw);
    return {
      label: text(s['label'] ?? s['name'] ?? s['category']),
      valueCents: cents(s['valueCents'] ?? s['value'] ?? s['amountCents']),
      percent: num(s['percent']),
    };
  });
}

function normalizeTransaction(raw: unknown): FinancialTransaction {
  const t = rec(raw);
  const amount = cents(t['amountCents']);
  const paid = cents(t['paidAmountCents']);
  return {
    id: (t['id'] as Id) ?? '',
    kind: text(t['kind']),
    category: text(t['category']),
    description: text(t['description']),
    amountCents: amount,
    paidAmountCents: paid,
    remainingCents: num(t['remainingCents']) ?? Math.max(0, amount - paid),
    paymentMethod: text(t['paymentMethod']),
    status: text(t['status']),
    dueDate: text(t['dueDate']),
    paidAt: text(t['paidAt']),
    overdue: t['overdue'] === true,
    clientName: text(t['clientName']),
    professionalName: text(t['professionalName']),
    createdByName: text(t['createdByName']),
    reversedById: (t['reversedById'] as Id | null) ?? null,
    isReversal: t['isReversal'] === true,
    createdAt: text(t['createdAt']),
  };
}

/* ---------------- chamadas ---------------- */

function requirePeriod(state: PeriodState): { period: string; from?: string; to?: string } {
  const p = periodParams(state);
  if (!p) throw new Error('Escolha um período válido para continuar.');
  return p;
}

export async function fetchFinancialSummary(state: PeriodState): Promise<FinancialSummary> {
  const data = rec(await api(`${BASE}/summary${qs(requirePeriod(state))}`));
  const period = rec(data['period']);
  return {
    periodLabel: text(period['label']),
    faturamentoBrutoCents: cents(data['faturamentoBrutoCents']),
    descontosCents: cents(data['descontosCents']),
    receitasRecebidasCents: cents(data['receitasRecebidasCents']),
    contasAReceberCents: cents(data['contasAReceberCents']),
    despesasCents: cents(data['despesasCents']),
    contasAPagarCents: cents(data['contasAPagarCents']),
    custoProdutosVendidosCents: cents(data['custoProdutosVendidosCents']),
    comissoesGeradasCents: cents(data['comissoesGeradasCents']),
    comissoesPagasCents: cents(data['comissoesPagasCents']),
    comissoesPendentesCents: cents(data['comissoesPendentesCents']),
    lucroBrutoCents: cents(data['lucroBrutoCents']),
    resultadoOperacionalCents: cents(data['resultadoOperacionalCents']),
    saldoCaixaCents: cents(data['saldoCaixaCents']),
  };
}

export async function fetchFinancialCharts(state: PeriodState): Promise<FinancialCharts> {
  const data = rec(await api(`${BASE}/charts${qs(requirePeriod(state))}`));
  const evolucaoRaw = Array.isArray(data['evolucao']) ? data['evolucao'] : [];
  return {
    receitasPorCategoria: normalizeSlices(data['receitasPorCategoria']),
    despesasPorCategoria: normalizeSlices(data['despesasPorCategoria']),
    formasPagamento: normalizeSlices(data['formasPagamento']),
    receitaPorServico: normalizeSlices(data['receitaPorServico']),
    receitaPorProfissional: normalizeSlices(data['receitaPorProfissional']),
    evolucao: evolucaoRaw.map((raw) => {
      const p = rec(raw);
      return {
        date: text(p['date']),
        receitasCents: cents(p['receitasCents']),
        despesasCents: cents(p['despesasCents']),
      };
    }),
  };
}

export interface TransactionsQuery {
  period: PeriodState;
  kind?: string;
  category?: string;
  paymentMethod?: string;
  professionalId?: string;
  status?: string;
  search?: string;
  page: number;
  pageSize: number;
}

export async function fetchTransactions(q: TransactionsQuery): Promise<{
  items: FinancialTransaction[];
  total: number;
  totals: { receitasCents: number; despesasCents: number; saldoCents: number };
}> {
  const data = rec(await api(`${BASE}/transactions${qs({
    ...requirePeriod(q.period),
    kind: q.kind || undefined,
    category: q.category || undefined,
    paymentMethod: q.paymentMethod || undefined,
    professionalId: q.professionalId || undefined,
    status: q.status || undefined,
    search: q.search?.trim() || undefined,
    page: q.page,
    pageSize: q.pageSize,
  })}`));
  const totals = rec(data['totals']);
  const items = Array.isArray(data['items']) ? data['items'].map(normalizeTransaction) : [];
  return {
    items,
    total: num(data['total']) ?? items.length,
    totals: {
      receitasCents: cents(totals['receitasCents']),
      despesasCents: cents(totals['despesasCents']),
      saldoCents: cents(totals['saldoCents']),
    },
  };
}

export async function createTransaction(body: {
  kind: FinancialKind; category: string; description: string; amountCents: number;
  paymentMethod?: string; status: string; dueDate?: string;
}): Promise<void> {
  await api(`${BASE}/transactions`, { method: 'POST', body });
}

export async function settleTransaction(id: Id, amountCents: number, paymentMethod: string): Promise<void> {
  await api(`${BASE}/transactions/${encodeURIComponent(String(id))}/settle`, {
    method: 'POST', body: { amountCents, paymentMethod },
  });
}

export async function reverseTransaction(id: Id, reason: string): Promise<void> {
  await api(`${BASE}/transactions/${encodeURIComponent(String(id))}/reverse`, {
    method: 'POST', body: { reason },
  });
}

export async function fetchFinancialCategories(): Promise<Record<FinancialKind, FinancialCategory[]>> {
  const data = rec(await api(`${BASE}/categories`));
  const map = (v: unknown): FinancialCategory[] => (Array.isArray(v) ? v : []).map((raw) => {
    const c = rec(raw);
    return { id: (c['id'] as Id) ?? '', name: text(c['name']), isActive: c['isActive'] !== false };
  }).filter((c) => c.name);
  return { receita: map(data['receita']), despesa: map(data['despesa']) };
}

export async function createFinancialCategory(kind: FinancialKind, name: string): Promise<void> {
  await api(`${BASE}/categories`, { method: 'POST', body: { kind, name } });
}

export async function createDeposit(appointmentId: Id, amountCents: number, paymentMethod: string): Promise<void> {
  await api(`${BASE}/deposits`, { method: 'POST', body: { appointmentId, amountCents, paymentMethod } });
}

export async function fetchCommissions(params: {
  period: PeriodState; professionalId?: string; status?: string;
}): Promise<CommissionsResult> {
  const data = rec(await api(`${BASE}/commissions${qs({
    ...requirePeriod(params.period),
    professionalId: params.professionalId || undefined,
    status: params.status || undefined,
  })}`));
  const totals = rec(data['totals']);
  return {
    items: (Array.isArray(data['items']) ? data['items'] : []).map((raw) => {
      const c = rec(raw);
      return {
        id: (c['id'] as Id) ?? '',
        professionalName: text(c['professionalName']),
        serviceName: text(c['serviceName']),
        baseCents: cents(c['baseCents']),
        percent: num(c['percent']),
        amountCents: cents(c['amountCents']),
        status: text(c['status']),
        paidAt: text(c['paidAt']),
        createdAt: text(c['createdAt']),
      };
    }),
    totals: {
      geradoCents: cents(totals['geradoCents']),
      pagoCents: cents(totals['pagoCents']),
      pendenteCents: cents(totals['pendenteCents']),
    },
    porProfissional: (Array.isArray(data['porProfissional']) ? data['porProfissional'] : []).map((raw) => {
      const p = rec(raw);
      return {
        professionalId: (p['professionalId'] as Id) ?? '',
        professionalName: text(p['professionalName']),
        geradoCents: cents(p['geradoCents']),
        pagoCents: cents(p['pagoCents']),
        pendenteCents: cents(p['pendenteCents']),
      };
    }),
  };
}

export async function payCommissions(commissionIds: Id[], paymentMethod: string): Promise<{
  paidIds: Id[]; ignoredIds: Id[]; totalCents: number;
}> {
  const data = rec(await api(`${BASE}/commissions/pay`, {
    method: 'POST', body: { commissionIds, paymentMethod },
  }));
  return {
    paidIds: Array.isArray(data['paidIds']) ? (data['paidIds'] as Id[]) : [],
    ignoredIds: Array.isArray(data['ignoredIds']) ? (data['ignoredIds'] as Id[]) : [],
    totalCents: cents(data['totalCents']),
  };
}

export async function exportFinancial(
  format: 'csv' | 'pdf', kind: 'fluxo' | 'relatorio', state: PeriodState,
): Promise<void> {
  const path = `${BASE}/export${qs({ format, kind, ...requirePeriod(state) })}`;
  await downloadAuthenticatedFile(path, `${kind === 'fluxo' ? 'fluxo-de-caixa' : 'relatorio-financeiro'}.${format}`);
}

/* ---------------- peças de tela compartilhadas ---------------- */

export function ExportButtons({ kind, period, onError }: {
  kind: 'fluxo' | 'relatorio';
  period: PeriodState;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState<'csv' | 'pdf' | ''>('');
  async function run(format: 'csv' | 'pdf') {
    setBusy(format);
    try {
      await exportFinancial(format, kind, period);
    } catch (e) {
      onError(errMsg(e));
    } finally {
      setBusy('');
    }
  }
  return (
    <div className="flex flex-col sm:flex-row gap-3">
      <button type="button" className="btn-ghost flex-1" disabled={busy !== ''} onClick={() => void run('pdf')}>
        <FileText size={18} className="text-gold" aria-hidden />
        {busy === 'pdf' ? 'Gerando PDF…' : 'Exportar PDF'}
      </button>
      <button type="button" className="btn-ghost flex-1" disabled={busy !== ''} onClick={() => void run('csv')}>
        <FileSpreadsheet size={18} className="text-gold" aria-hidden />
        {busy === 'csv' ? 'Gerando planilha…' : 'Exportar Excel (CSV)'}
      </button>
    </div>
  );
}

export function IndicatorCard({ label, valueCents, hint, highlight = false, icon }: {
  label: string;
  valueCents: number;
  hint?: string;
  highlight?: boolean;
  icon?: ReactNode;
}) {
  const negative = valueCents < 0;
  return (
    <GlassCard className={`glass-hover !p-4 sm:!p-5 ${highlight ? 'glass-strong' : ''}`}>
      {icon && <div className="mb-2">{icon}</div>}
      <p className={`font-bold break-words ${highlight ? 'text-2xl sm:text-3xl gold-text' : 'text-xl sm:text-2xl'}`}
        style={negative && !highlight ? { color: 'var(--danger)' } : undefined}>
        {money(valueCents)}
      </p>
      <p className="font-semibold text-sm mt-0.5">{label}</p>
      {hint && <p className="text-muted text-xs mt-0.5">{hint}</p>}
      {negative && <p className="text-xs mt-0.5" style={{ color: 'var(--danger)' }}>Valor negativo no período</p>}
    </GlassCard>
  );
}

export function ChartCard({ title, subtitle, slices, centerLabel }: {
  title: string;
  subtitle?: string;
  slices: ChartSlice[];
  centerLabel?: string;
}) {
  return (
    <GlassCard>
      <h3 className="text-lg font-bold">{title}</h3>
      {subtitle && <p className="text-muted text-sm mt-0.5 mb-2">{subtitle}</p>}
      <div className="mt-3">
        <DonutChart title={title} slices={slices} centerLabel={centerLabel} />
      </div>
    </GlassCard>
  );
}

/** Selo de status financeiro (dourado = baixado, contorno = pendente, vermelho = estornado/vencido). */
export function FinancialStatusBadge({ status, overdue = false }: { status: string; overdue?: boolean }) {
  const settled = isSettledStatus(status);
  const reversed = isReversedStatus(status);
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold uppercase tracking-wide border"
      style={settled
        ? { background: 'linear-gradient(135deg,#d8b66b,#c5a15b)', color: '#1c1608', borderColor: '#d8b66b' }
        : reversed || overdue
          ? { color: 'var(--danger)', borderColor: 'var(--danger)', background: 'transparent' }
          : { color: 'var(--accent-ink)', borderColor: 'var(--accent)', background: 'rgba(197,161,91,.14)' }}>
      {overdue && !settled && !reversed ? 'Vencido' : financialStatusLabel(status)}
    </span>
  );
}
