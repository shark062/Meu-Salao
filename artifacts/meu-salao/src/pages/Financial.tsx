import { useEffect, useState } from 'react';
import {
  ArrowDownCircle, ArrowUpCircle, BadgePercent, HandCoins, Package, PiggyBank,
  Plus, Receipt, Scale, TrendingDown, TrendingUp, Wallet,
} from 'lucide-react';
import { fetchAdminAgenda, type Appointment } from '../lib/api';
import {
  addDaysISO, dateTime, errMsg, money, parseMoneyInput, statusLabel, todayISO,
} from '../lib/format';
import {
  ErrorBox, GlassCard, Loading, Modal, Notice, PageTitle, SearchInput,
  SelectField, Tabs, TextField, useFetch, useToast,
} from '../components/ui';
import { EvolutionChart } from '../components/PieChart';
import {
  PeriodSelector, periodKey, periodParams, usePeriodState,
} from '../components/PeriodSelector';
import {
  ChartCard, ExportButtons, IndicatorCard, PAYMENT_METHODS,
  createDeposit, createFinancialCategory, createTransaction,
  fetchFinancialCategories, fetchFinancialCharts, fetchFinancialSummary,
  type FinancialCategory, type FinancialKind,
} from './financialShared';

/** View admin `financeiro`: indicadores, pizzas, evolução, lançamento manual e sinal. */
export function FinancialPage() {
  const { toast, show } = useToast();
  const [period, setPeriod] = usePeriodState('mes');
  const validPeriod = periodParams(period) !== null;
  const [creating, setCreating] = useState(false);
  const [depositing, setDepositing] = useState(false);

  const data = useFetch(async () => {
    if (!validPeriod) return null;
    const [summary, charts] = await Promise.all([
      fetchFinancialSummary(period),
      fetchFinancialCharts(period),
    ]);
    return { summary, charts };
  }, [periodKey(period)]);

  const s = data.data?.summary;
  const charts = data.data?.charts;

  return (
    <div className="flex flex-col gap-6 anim-rise">
      <PageTitle title="Financeiro"
        subtitle="Receitas, despesas e resultado do salão — com gráficos em pizza para enxergar para onde o dinheiro vai." />

      <PeriodSelector value={period} onChange={setPeriod} />

      <div className="grid gap-3 sm:grid-cols-2">
        <button type="button" className="btn-gold" onClick={() => setCreating(true)}>
          <Plus size={19} aria-hidden /> Novo lançamento
        </button>
        <button type="button" className="btn-ghost" onClick={() => setDepositing(true)}>
          <HandCoins size={19} className="text-gold" aria-hidden /> Registrar sinal de agendamento
        </button>
      </div>

      {!validPeriod
        ? <GlassCard><p className="text-muted">Escolha as datas do período personalizado para ver os números.</p></GlassCard>
        : data.loading ? <Loading label="Carregando financeiro…" />
        : data.error || !s || !charts
          ? <ErrorBox message={data.error || 'Não foi possível carregar o financeiro agora.'} onRetry={data.reload} />
          : (
            <>
              {s.periodLabel && <p className="text-muted -mb-2">Período: <strong className="text-gold">{s.periodLabel}</strong></p>}

              <section aria-label="Indicadores principais" className="grid gap-4 grid-cols-2 lg:grid-cols-4">
                <IndicatorCard highlight label="Faturamento bruto" valueCents={s.faturamentoBrutoCents}
                  hint="Vendas e serviços antes dos descontos"
                  icon={<TrendingUp className="text-gold" size={22} aria-hidden />} />
                <IndicatorCard highlight label="Receitas recebidas" valueCents={s.receitasRecebidasCents}
                  hint="Dinheiro que já entrou no período"
                  icon={<ArrowDownCircle className="text-gold" size={22} aria-hidden />} />
                <IndicatorCard highlight label="Resultado operacional" valueCents={s.resultadoOperacionalCents}
                  hint="Depois de despesas, custos e comissões"
                  icon={<Scale className="text-gold" size={22} aria-hidden />} />
                <IndicatorCard highlight label="Saldo de caixa" valueCents={s.saldoCaixaCents}
                  hint="Entradas menos saídas realizadas"
                  icon={<Wallet className="text-gold" size={22} aria-hidden />} />
              </section>

              <section aria-label="Detalhes do período" className="grid gap-4 grid-cols-2 lg:grid-cols-4">
                <IndicatorCard label="Descontos concedidos" valueCents={s.descontosCents}
                  icon={<BadgePercent className="text-gold" size={20} aria-hidden />} />
                <IndicatorCard label="Contas a receber" valueCents={s.contasAReceberCents}
                  hint="Receitas ainda não recebidas"
                  icon={<Receipt className="text-gold" size={20} aria-hidden />} />
                <IndicatorCard label="Despesas do período" valueCents={s.despesasCents}
                  hint="Gastos registrados no período"
                  icon={<TrendingDown className="text-gold" size={20} aria-hidden />} />
                <IndicatorCard label="Contas a pagar" valueCents={s.contasAPagarCents}
                  hint="Despesas ainda não pagas"
                  icon={<ArrowUpCircle className="text-gold" size={20} aria-hidden />} />
                <IndicatorCard label="Custo dos produtos vendidos" valueCents={s.custoProdutosVendidosCents}
                  icon={<Package className="text-gold" size={20} aria-hidden />} />
                <IndicatorCard label="Lucro bruto" valueCents={s.lucroBrutoCents}
                  hint="Faturamento menos custos diretos"
                  icon={<PiggyBank className="text-gold" size={20} aria-hidden />} />
                <IndicatorCard label="Comissões geradas" valueCents={s.comissoesGeradasCents}
                  hint={`Pagas ${money(s.comissoesPagasCents)} • pendentes ${money(s.comissoesPendentesCents)}`}
                  icon={<HandCoins className="text-gold" size={20} aria-hidden />} />
                <IndicatorCard label="Comissões pendentes" valueCents={s.comissoesPendentesCents}
                  hint="A pagar para a equipe"
                  icon={<HandCoins className="text-gold" size={20} aria-hidden />} />
              </section>

              <section aria-label="Gráficos em pizza" className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
                <ChartCard title="Receitas por categoria" slices={charts.receitasPorCategoria} centerLabel="Receitas" />
                <ChartCard title="Despesas por categoria" slices={charts.despesasPorCategoria} centerLabel="Despesas" />
                <ChartCard title="Formas de pagamento" subtitle="Como o dinheiro entrou"
                  slices={charts.formasPagamento} centerLabel="Recebido" />
              </section>

              <GlassCard>
                <h3 className="text-lg font-bold">Evolução do período</h3>
                <p className="text-muted text-sm mt-0.5 mb-4">Receitas e despesas dia a dia (agrupadas por mês em períodos longos).</p>
                <EvolutionChart points={charts.evolucao} />
              </GlassCard>

              <GlassCard>
                <h3 className="text-lg font-bold mb-1">Exportar relatório</h3>
                <p className="text-muted text-sm mb-4">Baixe o relatório financeiro do período selecionado.</p>
                <ExportButtons kind="relatorio" period={period} onError={(m) => show(m, 'error')} />
              </GlassCard>
            </>
          )}

      {creating && (
        <NewTransactionModal
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            show('Lançamento registrado com sucesso.');
            data.reload();
          }} />
      )}
      {depositing && (
        <DepositModal
          onClose={() => setDepositing(false)}
          onCreated={() => {
            setDepositing(false);
            show('Sinal registrado com sucesso.');
            data.reload();
          }} />
      )}
      {toast}
    </div>
  );
}

/* ---------------- lançamento manual ---------------- */

function NewTransactionModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [kind, setKind] = useState<FinancialKind>('receita');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState('');
  const [newCategory, setNewCategory] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('pix');
  const [settled, setSettled] = useState(true);
  const [dueDate, setDueDate] = useState('');
  const [categories, setCategories] = useState<Record<FinancialKind, FinancialCategory[]> | null>(null);
  const [categoriesError, setCategoriesError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function loadCategories(selectName?: string) {
    try {
      const cats = await fetchFinancialCategories();
      setCategories(cats);
      setCategoriesError('');
      const list = cats[kind].filter((c) => c.isActive);
      setCategory(selectName ?? list[0]?.name ?? '');
    } catch (e) {
      setCategoriesError(errMsg(e));
    }
  }

  useEffect(() => { void loadCategories(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function changeKind(next: FinancialKind) {
    setKind(next);
    const list = (categories?.[next] ?? []).filter((c) => c.isActive);
    setCategory(list[0]?.name ?? '');
    setNewCategory('');
  }

  async function addCategory() {
    const name = newCategory.trim();
    if (!name) { setError('Escreva o nome da nova categoria.'); return; }
    setBusy(true); setError('');
    try {
      await createFinancialCategory(kind, name);
      setNewCategory('');
      await loadCategories(name);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    const amountCents = parseMoneyInput(amount);
    if (!description.trim()) { setError('Descreva o lançamento.'); return; }
    if (amountCents === null || amountCents <= 0) { setError('Informe um valor maior que zero.'); return; }
    if (!category) { setError('Escolha uma categoria (ou crie uma nova abaixo).'); return; }
    setBusy(true); setError('');
    try {
      await createTransaction({
        kind,
        category,
        description: description.trim(),
        amountCents,
        paymentMethod: paymentMethod || undefined,
        status: settled ? (kind === 'receita' ? 'recebido' : 'pago') : 'pendente',
        dueDate: !settled && dueDate ? dueDate : undefined,
      });
      onCreated();
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  }

  const options = (categories?.[kind] ?? []).filter((c) => c.isActive)
    .map((c) => ({ value: c.name, label: c.name }));

  return (
    <Modal wide title="Novo lançamento" onClose={onClose}>
      <div className="flex flex-col gap-4">
        <Tabs label="Tipo de lançamento" value={kind} onChange={changeKind} options={[
          { value: 'receita', label: 'Receita (entrada)' },
          { value: 'despesa', label: 'Despesa (saída)' },
        ]} />
        {error && <Notice kind="error">{error}</Notice>}
        {categoriesError && (
          <Notice kind="error">
            Não foi possível carregar as categorias: {categoriesError}{' '}
            <button type="button" className="underline font-semibold cursor-pointer" onClick={() => void loadCategories()}>
              Tentar de novo
            </button>
          </Notice>
        )}
        <TextField label="Descrição" required value={description} onChange={setDescription}
          placeholder={kind === 'receita' ? 'Ex.: venda de kit de tratamento' : 'Ex.: compra de esmaltes'} />
        <div className="grid sm:grid-cols-2 gap-4">
          <TextField label="Valor (R$)" required inputMode="decimal" value={amount} onChange={setAmount}
            placeholder="0,00" />
          <SelectField label="Categoria" required value={category} onChange={setCategory}
            options={options.length ? options : [{ value: '', label: 'Nenhuma categoria cadastrada' }]} />
        </div>
        <div className="flex items-end gap-3">
          <div className="flex-1">
            <TextField label="Nova categoria" value={newCategory} onChange={setNewCategory}
              placeholder={kind === 'receita' ? 'Ex.: pacotes' : 'Ex.: aluguel'} />
          </div>
          <button type="button" className="btn-ghost shrink-0" disabled={busy} onClick={() => void addCategory()}>
            <Plus size={17} aria-hidden /> Criar
          </button>
        </div>
        <div className="grid sm:grid-cols-2 gap-4">
          <SelectField label="Situação" value={settled ? 'baixado' : 'pendente'}
            onChange={(v) => setSettled(v === 'baixado')}
            options={[
              { value: 'baixado', label: kind === 'receita' ? 'Já recebido' : 'Já pago' },
              { value: 'pendente', label: kind === 'receita' ? 'A receber (pendente)' : 'A pagar (pendente)' },
            ]} />
          <SelectField label="Forma de pagamento" value={paymentMethod} onChange={setPaymentMethod}
            options={[...PAYMENT_METHODS, { value: '', label: 'A definir' }]} />
        </div>
        {!settled && (
          <TextField label="Data de vencimento" type="date" value={dueDate} onChange={setDueDate}
            hint="Usada para sinalizar atraso no fluxo de caixa." />
        )}
        <div className="flex flex-col-reverse sm:flex-row gap-3 mt-2">
          <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={onClose}>Cancelar</button>
          <button type="button" className="btn-gold flex-1" disabled={busy} onClick={() => void submit()}>
            {busy ? 'Salvando…' : 'Salvar lançamento'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/* ---------------- registrar sinal ---------------- */

/**
 * Sinal de agendamento: busca na agenda admin existente (últimos 7 dias até
 * 90 dias à frente) e registra via POST /deposits do contrato financeiro.
 */
function DepositModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Appointment | null>(null);
  const [amount, setAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('pix');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const agenda = useFetch(async () => {
    const today = todayISO();
    const list = await fetchAdminAgenda({
      from: `${addDaysISO(today, -7)}T00:00:00-03:00`,
      to: `${addDaysISO(today, 91)}T00:00:00-03:00`,
    });
    return list.filter((a) => !['cancelado', 'nao_compareceu'].includes(a.status));
  });

  const term = search.trim().toLowerCase();
  const results = (agenda.data ?? []).filter((a) => !term
    || [a.clientName, a.serviceName, a.professionalName].join(' ').toLowerCase().includes(term))
    .slice(0, 12);

  async function submit() {
    const amountCents = parseMoneyInput(amount);
    if (!selected) { setError('Escolha o agendamento que recebeu o sinal.'); return; }
    if (amountCents === null || amountCents <= 0) { setError('Informe o valor do sinal.'); return; }
    setBusy(true); setError('');
    try {
      await createDeposit(selected.id, amountCents, paymentMethod);
      onCreated();
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  }

  return (
    <Modal wide title="Registrar sinal" onClose={onClose}>
      <div className="flex flex-col gap-4">
        <p className="text-muted text-sm">
          O sinal entra como receita recebida vinculada ao agendamento escolhido.
        </p>
        {error && <Notice kind="error">{error}</Notice>}
        <SearchInput label="Buscar por cliente, serviço ou profissional" value={search} onChange={setSearch} />
        {agenda.loading ? <Loading label="Buscando agendamentos…" />
          : agenda.error ? <ErrorBox message={agenda.error} onRetry={agenda.reload} />
          : results.length === 0
            ? <p className="text-muted text-sm">Nenhum agendamento encontrado nesse período. Confira o nome ou crie o agendamento na agenda primeiro.</p>
            : (
              <ul className="flex flex-col gap-2 max-h-72 overflow-y-auto pr-1" aria-label="Agendamentos">
                {results.map((a) => {
                  const isSelected = selected !== null && String(selected.id) === String(a.id);
                  return (
                    <li key={String(a.id)}>
                      <button type="button" aria-pressed={isSelected}
                        className="w-full text-left rounded-2xl border p-3.5 cursor-pointer transition-colors min-h-11"
                        style={isSelected
                          ? { borderColor: 'var(--accent)', background: 'rgba(197,161,91,.16)' }
                          : { borderColor: 'var(--glass-border)', background: 'var(--glass-bg)' }}
                        onClick={() => setSelected(a)}>
                        <span className="font-semibold block truncate">
                          {a.clientName || 'Cliente'} — {a.serviceName || 'Atendimento'}
                        </span>
                        <span className="text-muted text-sm block">
                          {[dateTime(a.startsAt), a.professionalName, statusLabel(a.status),
                            a.priceCents !== null ? money(a.priceCents) : '']
                            .filter(Boolean).join(' • ')}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
        <div className="grid sm:grid-cols-2 gap-4">
          <TextField label="Valor do sinal (R$)" required inputMode="decimal" value={amount}
            onChange={setAmount} placeholder="0,00" />
          <SelectField label="Forma de pagamento" value={paymentMethod} onChange={setPaymentMethod}
            options={PAYMENT_METHODS} />
        </div>
        <div className="flex flex-col-reverse sm:flex-row gap-3 mt-2">
          <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={onClose}>Cancelar</button>
          <button type="button" className="btn-gold flex-1" disabled={busy} onClick={() => void submit()}>
            {busy ? 'Registrando…' : 'Registrar sinal'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
