import { useEffect, useState } from 'react';
import {
  AlarmClock, CalendarClock, Check, ChevronLeft, ChevronRight, HandCoins,
  PiggyBank, Plus, Receipt, TrendingDown, Undo2,
} from 'lucide-react';
import { api, qs } from '../lib/api';
import { centsToInput, dateOnly, dateTime, errMsg, money, parseMoneyInput } from '../lib/format';
import {
  EmptyState, ErrorBox, GlassCard, Loading, Modal, Notice, PageTitle, SearchInput,
  SelectField, TextField, useFetch, useToast,
} from '../components/ui';
import { EvolutionChart, type ChartSlice, type EvolutionPoint } from '../components/PieChart';
import {
  PeriodSelector, periodKey, periodParams, usePeriodState,
} from '../components/PeriodSelector';
import {
  ChartCard, FinancialStatusBadge, IndicatorCard, PAYMENT_METHODS,
  createFinancialCategory, createTransaction, fetchFinancialCategories,
  fetchTransactions, isOpenStatus, isReversedStatus, paymentLabel,
  reverseTransaction, settleTransaction,
  type FinancialTransaction,
} from './financialShared';

/** View admin `despesas`: indicadores, contas a pagar e cadastro real. */

interface ExpenseItem {
  id: number;
  category: string | null;
  description: string | null;
  amountCents: number;
  remainingCents: number;
  status: string;
  dueDate: string | null;
  overdue: boolean;
}
interface ExpensesOverview {
  period: { label: string };
  previousPeriod: { label: string };
  indicators: {
    despesasPagasCents: number;
    despesasPagasAnteriorCents: number;
    changePercent: number | null;
    contasAPagarCents: number;
    vencidasCents: number;
    vencidasCount: number;
    vencendo7DiasCents: number;
    vencendo7DiasCount: number;
    vencendo30DiasCents: number;
    vencendo30DiasCount: number;
    pendentesCount: number;
  };
  despesasPorCategoria: ChartSlice[];
  evolucao: EvolutionPoint[];
  proximasContas: ExpenseItem[];
  maioresDespesas: ExpenseItem[];
}

const PAGE_SIZE = 20;

export function ExpensesPage() {
  const { toast, show } = useToast();
  const [period, setPeriod] = usePeriodState('mes');
  const validPeriod = periodParams(period) !== null;
  const [status, setStatus] = useState('');
  const [category, setCategory] = useState('');
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [settling, setSettling] = useState<FinancialTransaction | null>(null);
  const [reversing, setReversing] = useState<FinancialTransaction | null>(null);

  useEffect(() => {
    const id = window.setTimeout(() => setAppliedSearch(search), 400);
    return () => window.clearTimeout(id);
  }, [search]);
  useEffect(() => { setPage(1); }, [periodKey(period), status, category, appliedSearch]); // eslint-disable-line react-hooks/exhaustive-deps

  const overview = useFetch(async () => {
    if (!validPeriod) return null;
    return api<ExpensesOverview>(
      `/api/admin/financial/expenses-overview${qs(periodParams(period) ?? {})}`,
    );
  }, [periodKey(period)]);

  const list = useFetch(async () => {
    if (!validPeriod) return null;
    return fetchTransactions({
      period, kind: 'despesa', category, status,
      search: appliedSearch, page, pageSize: PAGE_SIZE,
    });
  }, [periodKey(period), status, category, appliedSearch, page]);

  const categories = useFetch(
    () => fetchFinancialCategories().then((c) => c.despesa).catch(() => []),
  );

  const ind = overview.data?.indicators;
  const totalPages = list.data ? Math.max(1, Math.ceil(list.data.total / PAGE_SIZE)) : 1;
  const reloadAll = () => { overview.reload(); list.reload(); categories.reload(); };

  return (
    <div className="flex flex-col gap-6 anim-rise">
      <PageTitle title="Despesas"
        subtitle="Contas do salão sob controle: o que já foi pago, o que vence e o que está atrasado." />

      <PeriodSelector value={period} onChange={setPeriod} />

      <button type="button" className="btn-gold self-start" onClick={() => setCreating(true)}>
        <Plus size={19} aria-hidden /> Nova despesa
      </button>

      {!validPeriod
        ? <GlassCard><p className="text-muted">Escolha as datas do período personalizado para ver as despesas.</p></GlassCard>
        : overview.loading ? <Loading label="Carregando despesas…" />
        : overview.error || !overview.data || !ind
          ? <ErrorBox message={overview.error || 'Não foi possível carregar as despesas agora.'} onRetry={overview.reload} />
          : (
            <>
              <p className="text-muted -mb-2">
                Período: <strong className="text-gold">{overview.data.period.label}</strong>
              </p>
              <section aria-label="Indicadores de despesas" className="grid gap-4 grid-cols-2 lg:grid-cols-4">
                <IndicatorCard highlight label="Despesas pagas no período" valueCents={ind.despesasPagasCents}
                  hint={ind.changePercent === null
                    ? `Anterior (${overview.data.previousPeriod.label}): ${money(ind.despesasPagasAnteriorCents)}`
                    : `${ind.changePercent > 0 ? '+' : ''}${ind.changePercent.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% vs. ${overview.data.previousPeriod.label} (${money(ind.despesasPagasAnteriorCents)})`}
                  icon={<TrendingDown className="text-gold" size={22} aria-hidden />} />
                <IndicatorCard label="Contas a pagar" valueCents={ind.contasAPagarCents}
                  hint={`${ind.pendentesCount} conta(s) pendente(s) no total`}
                  icon={<Receipt className="text-gold" size={20} aria-hidden />} />
                <IndicatorCard label="Vencidas" valueCents={ind.vencidasCents}
                  hint={ind.vencidasCount ? `${ind.vencidasCount} conta(s) atrasada(s) — atenção!` : 'Nenhuma conta atrasada'}
                  icon={<AlarmClock size={20} style={{ color: ind.vencidasCount ? 'var(--danger)' : undefined }} className={ind.vencidasCount ? '' : 'text-gold'} aria-hidden />} />
                <IndicatorCard label="Vencendo em 7 dias" valueCents={ind.vencendo7DiasCents}
                  hint={`${ind.vencendo7DiasCount} conta(s) • em 30 dias: ${money(ind.vencendo30DiasCents)} (${ind.vencendo30DiasCount})`}
                  icon={<CalendarClock className="text-gold" size={20} aria-hidden />} />
              </section>

              <div className="grid gap-6 lg:grid-cols-2">
                <ChartCard title="Despesas por categoria" subtitle="O que foi pago no período, por categoria"
                  slices={overview.data.despesasPorCategoria} centerLabel="Pagas" />
                <GlassCard>
                  <h3 className="text-lg font-bold mb-1">Próximas contas a pagar</h3>
                  <p className="text-muted text-sm mb-3">Pendentes ordenadas pelo vencimento (vencidas primeiro).</p>
                  {overview.data.proximasContas.length === 0
                    ? <p className="text-muted text-sm">Nenhuma conta pendente. Tudo em dia!</p>
                    : (
                      <ul className="flex flex-col">
                        {overview.data.proximasContas.map((item) => (
                          <li key={item.id} className="flex items-center justify-between gap-3 py-2.5 border-b last:border-b-0"
                            style={{ borderColor: 'var(--glass-border)' }}>
                            <span className="min-w-0">
                              <span className="font-medium">{item.description || item.category || 'Despesa'}</span>
                              <span className="text-muted text-sm block">
                                {[item.category, item.dueDate ? `vence ${dateOnly(item.dueDate)}` : 'sem vencimento']
                                  .filter(Boolean).join(' • ')}
                                {item.overdue && (
                                  <strong style={{ color: 'var(--danger)' }}> • vencida</strong>
                                )}
                              </span>
                            </span>
                            <strong className="whitespace-nowrap">{money(item.remainingCents)}</strong>
                          </li>
                        ))}
                      </ul>
                    )}
                  {overview.data.maioresDespesas.length > 0 && (
                    <>
                      <h4 className="font-bold mt-5 mb-2">Maiores despesas lançadas no período</h4>
                      <ul className="flex flex-col">
                        {overview.data.maioresDespesas.map((item) => (
                          <li key={item.id} className="flex items-center justify-between gap-3 py-2 border-b last:border-b-0"
                            style={{ borderColor: 'var(--glass-border)' }}>
                            <span className="min-w-0">
                              <span className="font-medium">{item.description || item.category || 'Despesa'}</span>
                              {item.category && <span className="text-muted text-sm"> • {item.category}</span>}
                            </span>
                            <strong className="whitespace-nowrap">{money(item.amountCents)}</strong>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </GlassCard>
              </div>

              <GlassCard>
                <h3 className="text-lg font-bold">Evolução do período</h3>
                <p className="text-muted text-sm mt-0.5 mb-4">Receitas recebidas e despesas pagas dia a dia.</p>
                <EvolutionChart points={overview.data.evolucao} />
              </GlassCard>
            </>
          )}

      <GlassCard className="flex flex-col gap-4">
        <h3 className="text-lg font-bold flex items-center gap-2">
          <PiggyBank className="text-gold" size={20} aria-hidden /> Todas as despesas do período
        </h3>
        <SearchInput label="Buscar despesa por descrição ou categoria" value={search} onChange={setSearch} />
        <div className="grid grid-cols-2 gap-3 max-w-xl">
          <SelectField label="Categoria" value={category} onChange={setCategory}
            options={[{ value: '', label: 'Todas as categorias' },
              ...(categories.data ?? []).map((c) => ({ value: c.name, label: c.name }))]} />
          <SelectField label="Situação" value={status} onChange={setStatus} options={[
            { value: '', label: 'Todas as situações' },
            { value: 'pendente', label: 'Pendente' },
            { value: 'parcial', label: 'Parcialmente paga' },
            { value: 'pago', label: 'Paga' },
            { value: 'estornado', label: 'Estornada' },
          ]} />
        </div>
      </GlassCard>

      {validPeriod && (list.loading ? <Loading label="Carregando lista de despesas…" />
        : list.error || !list.data
          ? <ErrorBox message={list.error || 'Não foi possível carregar a lista agora.'} onRetry={list.reload} />
          : list.data.items.length === 0
            ? <EmptyState title="Nenhuma despesa aqui"
                text="Nada encontrado com esses filtros no período. Cadastre a primeira despesa no botão Nova despesa." />
            : (
              <>
                <ul className="flex flex-col gap-3" aria-label="Despesas">
                  {list.data.items.map((t) => {
                    const canSettle = isOpenStatus(t.status) && !t.isReversal
                      && t.reversedById === null && t.remainingCents > 0;
                    const canReverse = !t.isReversal && !isReversedStatus(t.status)
                      && t.reversedById === null;
                    return (
                      <li key={String(t.id)} className="glass glass-hover p-4 sm:p-5">
                        <div className="flex items-start gap-3">
                          <div className="flex-1 min-w-0">
                            <p className="font-semibold break-words">
                              {t.description || t.category || 'Despesa'}
                              {t.isReversal && <span className="text-gold text-xs font-bold uppercase tracking-wide ml-2">Estorno</span>}
                            </p>
                            <p className="text-muted text-sm">
                              {[t.category, paymentLabel(t.paymentMethod)].filter(Boolean).join(' • ')}
                            </p>
                            <p className="text-muted text-xs mt-1">
                              {[
                                t.dueDate ? `Vencimento ${dateOnly(t.dueDate)}` : '',
                                t.paidAt ? `Pago em ${dateTime(t.paidAt)}` : '',
                                t.createdAt ? `Lançado em ${dateTime(t.createdAt)}` : '',
                                t.createdByName ? `por ${t.createdByName}` : '',
                              ].filter(Boolean).join(' • ')}
                            </p>
                            {t.paidAmountCents > 0 && t.remainingCents > 0 && (
                              <p className="text-sm mt-1">
                                Pago <strong>{money(t.paidAmountCents)}</strong> • falta{' '}
                                <strong className="text-gold">{money(t.remainingCents)}</strong>
                              </p>
                            )}
                          </div>
                          <div className="text-right shrink-0">
                            <p className="font-bold text-lg whitespace-nowrap" style={{ color: 'var(--danger)' }}>
                              − {money(t.amountCents)}
                            </p>
                            <div className="mt-1.5">
                              <FinancialStatusBadge status={t.status} overdue={t.overdue} />
                            </div>
                          </div>
                        </div>
                        {(canSettle || canReverse) && (
                          <div className="flex flex-col sm:flex-row gap-2.5 mt-4">
                            {canSettle && (
                              <button type="button" className="btn-gold flex-1 !min-h-11"
                                onClick={() => setSettling(t)}>
                                <HandCoins size={17} aria-hidden /> Baixar pagamento
                              </button>
                            )}
                            {canReverse && (
                              <button type="button" className="btn-ghost flex-1 !min-h-11"
                                onClick={() => setReversing(t)}>
                                <Undo2 size={17} className="text-gold" aria-hidden /> Estornar
                              </button>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
                <div className="flex items-center justify-between gap-3">
                  <button type="button" className="btn-ghost !min-h-11" disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}>
                    <ChevronLeft size={18} aria-hidden /> Anterior
                  </button>
                  <p className="text-muted text-sm text-center">
                    Página {page} de {totalPages} • {list.data.total} despesa(s)
                  </p>
                  <button type="button" className="btn-ghost !min-h-11" disabled={page >= totalPages}
                    onClick={() => setPage((p) => p + 1)}>
                    Próxima <ChevronRight size={18} aria-hidden />
                  </button>
                </div>
              </>
            ))}

      {creating && (
        <CreateExpenseModal
          categories={(categories.data ?? []).filter((c) => c.isActive).map((c) => c.name)}
          onClose={() => setCreating(false)}
          onDone={() => { setCreating(false); show('Despesa registrada.'); reloadAll(); }}
        />
      )}
      {settling && (
        <SettleExpenseModal t={settling} onClose={() => setSettling(null)}
          onDone={() => { setSettling(null); show('Pagamento baixado.'); reloadAll(); }} />
      )}
      {reversing && (
        <ReverseExpenseModal t={reversing} onClose={() => setReversing(null)}
          onDone={() => { setReversing(null); show('Despesa estornada.'); reloadAll(); }} />
      )}
      {toast}
    </div>
  );
}

function CreateExpenseModal({ categories, onClose, onDone }: {
  categories: string[]; onClose: () => void; onDone: () => void;
}) {
  const [category, setCategory] = useState(categories[0] ?? '');
  const [newCategory, setNewCategory] = useState('');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [status, setStatus] = useState('pendente');
  const [paymentMethod, setPaymentMethod] = useState('pix');
  const [dueDate, setDueDate] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit() {
    const amountCents = parseMoneyInput(amount);
    const finalCategory = newCategory.trim() || category;
    if (!finalCategory) { setError('Escolha ou cadastre uma categoria.'); return; }
    if (amountCents === null || amountCents <= 0) { setError('Informe o valor da despesa.'); return; }
    if (status === 'pendente' && !dueDate) {
      setError('Despesa pendente precisa de vencimento para entrar nas contas a pagar.');
      return;
    }
    setBusy(true); setError('');
    try {
      if (newCategory.trim()) await createFinancialCategory('despesa', newCategory.trim());
      await createTransaction({
        kind: 'despesa',
        category: finalCategory,
        description: description.trim(),
        amountCents,
        paymentMethod,
        status,
        dueDate: dueDate || undefined,
      });
      onDone();
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  }

  return (
    <Modal title="Nova despesa" onClose={onClose}>
      <div className="flex flex-col gap-4">
        {error && <Notice kind="error">{error}</Notice>}
        <SelectField label="Categoria" value={category} onChange={setCategory}
          options={categories.length
            ? categories.map((c) => ({ value: c, label: c }))
            : [{ value: '', label: 'Nenhuma categoria — cadastre abaixo' }]} />
        <TextField label="Ou nova categoria" value={newCategory} onChange={setNewCategory}
          placeholder="Ex.: Aluguel, Produtos, Energia" />
        <TextField label="Descrição" value={description} onChange={setDescription}
          placeholder="Ex.: Aluguel de dezembro" />
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label="Valor (R$)" required inputMode="decimal" value={amount}
            onChange={setAmount} placeholder="0,00" />
          <SelectField label="Situação" value={status} onChange={setStatus} options={[
            { value: 'pendente', label: 'A pagar (pendente)' },
            { value: 'pago', label: 'Já paga' },
          ]} />
          <SelectField label="Forma de pagamento" value={paymentMethod} onChange={setPaymentMethod}
            options={PAYMENT_METHODS} />
          <TextField label="Vencimento" type="date" value={dueDate} onChange={setDueDate} />
        </div>
        <div className="flex flex-col-reverse sm:flex-row gap-3">
          <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={onClose}>Cancelar</button>
          <button type="button" className="btn-gold flex-1" disabled={busy} onClick={() => void submit()}>
            <Check size={18} aria-hidden /> {busy ? 'Salvando…' : 'Registrar despesa'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function SettleExpenseModal({ t, onClose, onDone }: {
  t: FinancialTransaction; onClose: () => void; onDone: () => void;
}) {
  const [amount, setAmount] = useState(centsToInput(t.remainingCents));
  const [paymentMethod, setPaymentMethod] = useState(t.paymentMethod || 'pix');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit() {
    const amountCents = parseMoneyInput(amount);
    if (amountCents === null || amountCents <= 0) { setError('Informe o valor do pagamento.'); return; }
    if (amountCents > t.remainingCents) {
      setError(`O valor passa do restante (${money(t.remainingCents)}).`);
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
    <Modal title="Baixar pagamento" onClose={onClose}>
      <div className="flex flex-col gap-4">
        <p className="text-muted">
          {t.description || t.category} — total {money(t.amountCents)},
          restante <strong className="text-gold">{money(t.remainingCents)}</strong>.
          Informe um valor menor para baixa parcial.
        </p>
        {error && <Notice kind="error">{error}</Notice>}
        <TextField label="Valor pago (R$)" required inputMode="decimal" value={amount}
          onChange={setAmount} placeholder="0,00" />
        <SelectField label="Forma de pagamento" value={paymentMethod} onChange={setPaymentMethod}
          options={PAYMENT_METHODS} />
        <div className="flex flex-col-reverse sm:flex-row gap-3">
          <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={onClose}>Cancelar</button>
          <button type="button" className="btn-gold flex-1" disabled={busy} onClick={() => void submit()}>
            {busy ? 'Baixando…' : 'Confirmar pagamento'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function ReverseExpenseModal({ t, onClose, onDone }: {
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
    <Modal title="Estornar despesa?" onClose={onClose}>
      <div className="flex flex-col gap-4">
        <p className="text-muted">
          {t.description || t.category} — {money(t.amountCents)}. O estorno fica registrado
          e o lançamento original não some do histórico.
        </p>
        {error && <Notice kind="error">{error}</Notice>}
        <TextField label="Motivo do estorno" required rows={3} value={reason} onChange={setReason}
          placeholder="Ex.: lançado em duplicidade" />
        <div className="flex flex-col-reverse sm:flex-row gap-3">
          <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={onClose}>Voltar</button>
          <button type="button" className="btn-gold flex-1" disabled={busy} onClick={() => void submit()}>
            {busy ? 'Estornando…' : 'Estornar despesa'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
