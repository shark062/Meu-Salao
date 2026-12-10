import { useEffect, useState } from 'react';
import {
  ArrowDownCircle, ArrowUpCircle, ChevronLeft, ChevronRight, HandCoins, Undo2,
} from 'lucide-react';
import { fetchAdminProfessionals, type ProfessionalFull } from '../lib/api';
import {
  centsToInput, dateOnly, dateTime, errMsg, money, parseMoneyInput,
} from '../lib/format';
import {
  EmptyState, ErrorBox, GlassCard, Loading, Modal, Notice, PageTitle, SearchInput,
  SelectField, TextField, useFetch, useToast,
} from '../components/ui';
import {
  PeriodSelector, periodKey, periodParams, usePeriodState,
} from '../components/PeriodSelector';
import {
  ExportButtons, FinancialStatusBadge, IndicatorCard, PAYMENT_METHODS,
  fetchFinancialCategories, fetchTransactions, isOpenStatus, isReversedStatus,
  paymentLabel, reverseTransaction, settleTransaction,
  type FinancialCategory, type FinancialKind, type FinancialTransaction,
} from './financialShared';

const PAGE_SIZE = 20;

/** View admin `fluxo-caixa`: lançamentos com filtros, baixa, estorno e exportação. */
export function CashFlowPage() {
  const { toast, show } = useToast();
  const [period, setPeriod] = usePeriodState('mes');
  const [kind, setKind] = useState('');
  const [category, setCategory] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [status, setStatus] = useState('');
  const [professionalId, setProfessionalId] = useState('');
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [settling, setSettling] = useState<FinancialTransaction | null>(null);
  const [reversing, setReversing] = useState<FinancialTransaction | null>(null);

  useEffect(() => {
    const id = window.setTimeout(() => setAppliedSearch(search), 400);
    return () => window.clearTimeout(id);
  }, [search]);

  // Qualquer filtro novo volta para a primeira página.
  useEffect(() => { setPage(1); },
    [periodKey(period), kind, category, paymentMethod, status, professionalId, appliedSearch]); // eslint-disable-line react-hooks/exhaustive-deps

  const validPeriod = periodParams(period) !== null;
  const data = useFetch(async () => {
    if (!validPeriod) return null;
    return fetchTransactions({
      period, kind, category, paymentMethod, professionalId, status,
      search: appliedSearch, page, pageSize: PAGE_SIZE,
    });
  }, [periodKey(period), kind, category, paymentMethod, status, professionalId, appliedSearch, page]);

  const categories = useFetch<Record<FinancialKind, FinancialCategory[]>>(
    () => fetchFinancialCategories().catch(() => ({ receita: [], despesa: [] })));
  const professionals = useFetch<ProfessionalFull[]>(
    () => fetchAdminProfessionals().then((r) => r.items).catch(() => []));

  const categoryOptions = [
    { value: '', label: 'Todas as categorias' },
    ...[...(categories.data?.receita ?? []), ...(categories.data?.despesa ?? [])]
      .filter((c, i, all) => all.findIndex((x) => x.name === c.name) === i)
      .map((c) => ({ value: c.name, label: c.name })),
  ];

  const totalPages = data.data ? Math.max(1, Math.ceil(data.data.total / PAGE_SIZE)) : 1;

  return (
    <div className="flex flex-col gap-6 anim-rise">
      <PageTitle title="Fluxo de caixa"
        subtitle="Entradas e saídas lançamento a lançamento, com baixa, estorno e vencimentos à vista." />

      <PeriodSelector value={period} onChange={setPeriod} />

      <GlassCard className="flex flex-col gap-4">
        <SearchInput label="Buscar por descrição, cliente ou profissional" value={search} onChange={setSearch} />
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <SelectField label="Tipo" value={kind} onChange={setKind} options={[
            { value: '', label: 'Receitas e despesas' },
            { value: 'receita', label: 'Só receitas' },
            { value: 'despesa', label: 'Só despesas' },
          ]} />
          <SelectField label="Categoria" value={category} onChange={setCategory} options={categoryOptions} />
          <SelectField label="Forma de pagamento" value={paymentMethod} onChange={setPaymentMethod}
            options={[{ value: '', label: 'Todas as formas' }, ...PAYMENT_METHODS]} />
          <SelectField label="Situação" value={status} onChange={setStatus} options={[
            { value: '', label: 'Todas as situações' },
            { value: 'pendente', label: 'Pendente' },
            { value: 'parcial', label: 'Parcialmente baixado' },
            { value: 'recebido', label: 'Recebido' },
            { value: 'pago', label: 'Pago' },
            { value: 'estornado', label: 'Estornado' },
          ]} />
          <SelectField label="Profissional" value={professionalId} onChange={setProfessionalId}
            options={[{ value: '', label: 'Todas as profissionais' },
              ...(professionals.data ?? []).map((p) => ({ value: String(p.id), label: p.name }))]} />
        </div>
      </GlassCard>

      {!validPeriod
        ? <GlassCard><p className="text-muted">Escolha as datas do período personalizado para ver os lançamentos.</p></GlassCard>
        : data.loading ? <Loading label="Carregando lançamentos…" />
        : data.error || !data.data
          ? <ErrorBox message={data.error || 'Não foi possível carregar o fluxo de caixa agora.'} onRetry={data.reload} />
          : (
            <>
              <section aria-label="Totais do filtro" className="grid gap-4 grid-cols-3">
                <IndicatorCard label="Receitas do filtro" valueCents={data.data.totals.receitasCents} />
                <IndicatorCard label="Despesas do filtro" valueCents={data.data.totals.despesasCents} />
                <IndicatorCard highlight label="Saldo do filtro" valueCents={data.data.totals.saldoCents} />
              </section>

              {data.data.items.length === 0
                ? <EmptyState title="Nenhum lançamento aqui"
                    text="Nada encontrado com esses filtros no período. Ajuste os filtros ou registre um lançamento na tela Financeiro." />
                : (
                  <ul className="flex flex-col gap-3" aria-label="Lançamentos">
                    {data.data.items.map((t) => (
                      <TransactionCard key={String(t.id)} t={t}
                        onSettle={() => setSettling(t)}
                        onReverse={() => setReversing(t)} />
                    ))}
                  </ul>
                )}

              <div className="flex items-center justify-between gap-3">
                <button type="button" className="btn-ghost !min-h-11" disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}>
                  <ChevronLeft size={18} aria-hidden /> Anterior
                </button>
                <p className="text-muted text-sm text-center">
                  Página {page} de {totalPages} • {data.data.total} lançamento{data.data.total === 1 ? '' : 's'}
                </p>
                <button type="button" className="btn-ghost !min-h-11" disabled={page >= totalPages}
                  onClick={() => setPage((p) => p + 1)}>
                  Próxima <ChevronRight size={18} aria-hidden />
                </button>
              </div>

              <GlassCard>
                <h3 className="text-lg font-bold mb-1">Exportar fluxo de caixa</h3>
                <p className="text-muted text-sm mb-4">O arquivo traz os lançamentos do período selecionado.</p>
                <ExportButtons kind="fluxo" period={period} onError={(m) => show(m, 'error')} />
              </GlassCard>
            </>
          )}

      {settling && (
        <SettleModal t={settling} onClose={() => setSettling(null)}
          onDone={() => { setSettling(null); show('Baixa registrada com sucesso.'); data.reload(); }} />
      )}
      {reversing && (
        <ReverseModal t={reversing} onClose={() => setReversing(null)}
          onDone={() => { setReversing(null); show('Lançamento estornado.'); data.reload(); }} />
      )}
      {toast}
    </div>
  );
}

function TransactionCard({ t, onSettle, onReverse }: {
  t: FinancialTransaction;
  onSettle: () => void;
  onReverse: () => void;
}) {
  const isReceita = t.kind === 'receita';
  const canSettle = isOpenStatus(t.status) && !t.isReversal && t.reversedById === null && t.remainingCents > 0;
  const canReverse = !t.isReversal && !isReversedStatus(t.status) && t.reversedById === null;
  const reference = [t.clientName, t.professionalName].filter(Boolean).join(' • ');

  return (
    <li className="glass glass-hover p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <span className="rounded-full p-2.5 shrink-0" style={{ background: 'rgba(197,161,91,.18)' }}>
          {isReceita
            ? <ArrowDownCircle className="text-gold" size={20} aria-hidden />
            : <ArrowUpCircle size={20} style={{ color: 'var(--danger)' }} aria-hidden />}
        </span>
        <div className="flex-1 min-w-0">
          <p className="font-semibold break-words">
            {t.description || (isReceita ? 'Receita' : 'Despesa')}
            {t.isReversal && <span className="text-gold text-xs font-bold uppercase tracking-wide ml-2">Estorno</span>}
            {t.reversedById !== null && !t.isReversal && (
              <span className="text-xs font-bold uppercase tracking-wide ml-2" style={{ color: 'var(--danger)' }}>Estornado</span>
            )}
          </p>
          <p className="text-muted text-sm">
            {[isReceita ? 'Receita' : 'Despesa', t.category, paymentLabel(t.paymentMethod)]
              .filter(Boolean).join(' • ')}
          </p>
          {reference && <p className="text-muted text-sm">{reference}</p>}
          <p className="text-muted text-xs mt-1">
            {[
              t.dueDate ? `Vencimento ${dateOnly(t.dueDate)}` : '',
              t.paidAt ? `Baixado em ${dateTime(t.paidAt)}` : '',
              t.createdAt ? `Lançado em ${dateTime(t.createdAt)}` : '',
              t.createdByName ? `por ${t.createdByName}` : '',
            ].filter(Boolean).join(' • ')}
          </p>
          {(t.paidAmountCents > 0 && t.remainingCents > 0) && (
            <p className="text-sm mt-1">
              Baixado <strong>{money(t.paidAmountCents)}</strong> • falta{' '}
              <strong className="text-gold">{money(t.remainingCents)}</strong>
            </p>
          )}
        </div>
        <div className="text-right shrink-0">
          <p className="font-bold text-lg whitespace-nowrap"
            style={isReceita ? undefined : { color: 'var(--danger)' }}>
            {isReceita ? '+' : '−'} {money(t.amountCents)}
          </p>
          <div className="mt-1.5"><FinancialStatusBadge status={t.status} overdue={t.overdue} /></div>
        </div>
      </div>
      {(canSettle || canReverse) && (
        <div className="flex flex-col sm:flex-row gap-2.5 mt-4">
          {canSettle && (
            <button type="button" className="btn-gold flex-1 !min-h-11" onClick={onSettle}>
              <HandCoins size={17} aria-hidden /> {isReceita ? 'Baixar recebimento' : 'Baixar pagamento'}
            </button>
          )}
          {canReverse && (
            <button type="button" className="btn-ghost flex-1 !min-h-11" onClick={onReverse}>
              <Undo2 size={17} className="text-gold" aria-hidden /> Estornar
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function SettleModal({ t, onClose, onDone }: {
  t: FinancialTransaction; onClose: () => void; onDone: () => void;
}) {
  const [amount, setAmount] = useState(centsToInput(t.remainingCents));
  const [paymentMethod, setPaymentMethod] = useState(t.paymentMethod || 'pix');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const isReceita = t.kind === 'receita';

  async function submit() {
    const amountCents = parseMoneyInput(amount);
    if (amountCents === null || amountCents <= 0) { setError('Informe o valor da baixa.'); return; }
    if (amountCents > t.remainingCents) {
      setError(`O valor passa do restante (${money(t.remainingCents)}). Ajuste para baixar parcial ou total.`);
      return;
    }
    setBusy(true); setError('');
    try {
      await settleTransaction(t.id, amountCents, paymentMethod);
      onDone();
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  }

  return (
    <Modal title={isReceita ? 'Baixar recebimento' : 'Baixar pagamento'} onClose={onClose}>
      <div className="flex flex-col gap-4">
        <p className="text-muted">
          {t.description || t.category} — total {money(t.amountCents)}
          {t.paidAmountCents > 0 ? `, já baixado ${money(t.paidAmountCents)}` : ''},
          restante <strong className="text-gold">{money(t.remainingCents)}</strong>.
          Informe um valor menor para baixa parcial.
        </p>
        {error && <Notice kind="error">{error}</Notice>}
        <TextField label="Valor da baixa (R$)" required inputMode="decimal" value={amount}
          onChange={setAmount} placeholder="0,00" />
        <SelectField label="Forma de pagamento" value={paymentMethod} onChange={setPaymentMethod}
          options={PAYMENT_METHODS} />
        <div className="flex flex-col-reverse sm:flex-row gap-3 mt-2">
          <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={onClose}>Cancelar</button>
          <button type="button" className="btn-gold flex-1" disabled={busy} onClick={() => void submit()}>
            {busy ? 'Baixando…' : 'Confirmar baixa'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function ReverseModal({ t, onClose, onDone }: {
  t: FinancialTransaction; onClose: () => void; onDone: () => void;
}) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (!reason.trim()) { setError('Conte o motivo do estorno para ficar registrado.'); return; }
    setBusy(true); setError('');
    try {
      await reverseTransaction(t.id, reason.trim());
      onDone();
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  }

  return (
    <Modal title="Estornar lançamento?" onClose={onClose}>
      <div className="flex flex-col gap-4">
        <p className="text-muted">
          {t.description || t.category} — {money(t.amountCents)}. O estorno fica registrado
          no histórico e o lançamento original não some.
        </p>
        {error && <Notice kind="error">{error}</Notice>}
        <TextField label="Motivo do estorno" required rows={3} value={reason} onChange={setReason}
          placeholder="Ex.: lançado em duplicidade" />
        <div className="flex flex-col-reverse sm:flex-row gap-3 mt-2">
          <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={onClose}>Voltar</button>
          <button type="button" className="btn-gold flex-1" disabled={busy} onClick={() => void submit()}
            style={{ background: 'linear-gradient(135deg,#e8b4b4,#c96a6a)', borderColor: '#e8b4b4' }}>
            {busy ? 'Estornando…' : 'Estornar lançamento'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
