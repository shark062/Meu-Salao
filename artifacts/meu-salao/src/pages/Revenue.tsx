import {
  ArrowDownCircle, BadgePercent, CalendarCheck, CreditCard, Receipt, Scale,
  Ticket, TrendingDown, TrendingUp, Users,
} from 'lucide-react';
import { api, qs } from '../lib/api';
import { money } from '../lib/format';
import { ErrorBox, GlassCard, Loading, PageTitle, useFetch, useToast } from '../components/ui';
import { EvolutionChart, type ChartSlice, type EvolutionPoint } from '../components/PieChart';
import {
  PeriodSelector, periodKey, periodParams, usePeriodState,
} from '../components/PeriodSelector';
import { ChartCard, ExportButtons, IndicatorCard } from './financialShared';

/** View admin `faturamento`: indicadores reais, pizzas e comparativo. */

interface Compare {
  currentCents: number;
  previousCents: number;
  changeCents: number;
  changePercent: number | null;
}
interface RankingRow { label: string; valueCents: number; appointments: number }
interface RevenueData {
  period: { from: string; to: string; label: string };
  previousPeriod: { from: string; to: string; label: string };
  indicators: {
    faturamentoBrutoCents: number;
    receitasRecebidasCents: number;
    contasAReceberCents: number;
    descontosCents: number;
    appointments: number;
    uniqueClients: number;
    ticketMedioCents: number;
    serviceRevenueCents: number;
  };
  comparison: {
    faturamentoBruto: Compare;
    receitasRecebidas: Compare;
    despesasPagas: Compare;
    resultadoOperacional: Compare;
    appointments: { current: number; previous: number; changePercent: number | null };
    ticketMedio: Compare;
  };
  charts: {
    faturamentoPorCategoria: ChartSlice[];
    receitaPorServico: ChartSlice[];
    receitaPorProfissional: ChartSlice[];
    formasPagamento: ChartSlice[];
    evolucao: EvolutionPoint[];
  };
  rankingServicos: RankingRow[];
  rankingProfissionais: RankingRow[];
}

function pctText(pct: number | null): string {
  if (pct === null) return 'sem base no período anterior';
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% vs. período anterior`;
}

function CompareRow({ label, compare, invert = false }: {
  label: string; compare: Compare; invert?: boolean;
}) {
  const up = compare.changeCents > 0;
  const good = compare.changeCents === 0 ? null : invert ? !up : up;
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-3 border-b last:border-b-0"
      style={{ borderColor: 'var(--glass-border)' }}>
      <div className="min-w-0">
        <p className="font-semibold">{label}</p>
        <p className="text-muted text-sm">
          Anterior: {money(compare.previousCents)} • variação {money(compare.changeCents)}
        </p>
      </div>
      <div className="text-right">
        <p className="font-bold text-lg">{money(compare.currentCents)}</p>
        <p className="text-sm font-semibold flex items-center justify-end gap-1"
          style={{ color: good === null ? 'var(--text-muted)' : good ? 'var(--success)' : 'var(--danger)' }}>
          {compare.changeCents !== 0 && (up
            ? <TrendingUp size={15} aria-hidden />
            : <TrendingDown size={15} aria-hidden />)}
          {pctText(compare.changePercent)}
        </p>
      </div>
    </li>
  );
}

function Ranking({ title, rows, emptyText }: { title: string; rows: RankingRow[]; emptyText: string }) {
  return (
    <GlassCard>
      <h3 className="text-lg font-bold mb-3">{title}</h3>
      {rows.length === 0
        ? <p className="text-muted text-sm">{emptyText}</p>
        : (
          <ol className="flex flex-col">
            {rows.slice(0, 8).map((row, i) => (
              <li key={row.label} className="flex items-center justify-between gap-3 py-2.5 border-b last:border-b-0"
                style={{ borderColor: 'var(--glass-border)' }}>
                <span className="min-w-0">
                  <span className="text-gold font-bold mr-2">{i + 1}º</span>
                  <span className="font-medium">{row.label}</span>
                  <span className="text-muted text-sm"> • {row.appointments} atendimento(s)</span>
                </span>
                <strong className="whitespace-nowrap">{money(row.valueCents)}</strong>
              </li>
            ))}
          </ol>
        )}
    </GlassCard>
  );
}

export function RevenuePage() {
  const { toast, show } = useToast();
  const [period, setPeriod] = usePeriodState('mes');
  const validPeriod = periodParams(period) !== null;
  const data = useFetch(async () => {
    if (!validPeriod) return null;
    return api<RevenueData>(`/api/admin/financial/revenue${qs(periodParams(period) ?? {})}`);
  }, [periodKey(period)]);

  const d = data.data;
  const ind = d?.indicators;

  return (
    <div className="flex flex-col gap-6 anim-rise">
      <PageTitle title="Faturamento"
        subtitle="Quanto o salão faturou, de onde veio e como está em relação ao período anterior — números reais do caixa e dos atendimentos." />

      <PeriodSelector value={period} onChange={setPeriod} />

      {!validPeriod
        ? <GlassCard><p className="text-muted">Escolha as datas do período personalizado para ver o faturamento.</p></GlassCard>
        : data.loading ? <Loading label="Carregando faturamento…" />
        : data.error || !d || !ind
          ? <ErrorBox message={data.error || 'Não foi possível carregar o faturamento agora.'} onRetry={data.reload} />
          : (
            <>
              <p className="text-muted -mb-2">
                Período: <strong className="text-gold">{d.period.label}</strong>
                {' '}• comparando com <strong>{d.previousPeriod.label}</strong>
              </p>

              <section aria-label="Indicadores de faturamento" className="grid gap-4 grid-cols-2 lg:grid-cols-4">
                <IndicatorCard highlight label="Faturamento bruto" valueCents={ind.faturamentoBrutoCents}
                  hint="Serviços, produtos, sinais, pacotes e taxas lançados no período"
                  icon={<CreditCard className="text-gold" size={22} aria-hidden />} />
                <IndicatorCard highlight label="Receitas recebidas" valueCents={ind.receitasRecebidasCents}
                  hint="Dinheiro que já entrou (baixas do período)"
                  icon={<ArrowDownCircle className="text-gold" size={22} aria-hidden />} />
                <IndicatorCard label="Ticket médio por atendimento" valueCents={ind.ticketMedioCents}
                  hint={`${ind.appointments} atendimento(s) concluído(s) • ${ind.uniqueClients} cliente(s)`}
                  icon={<Ticket className="text-gold" size={20} aria-hidden />} />
                <IndicatorCard label="Contas a receber" valueCents={ind.contasAReceberCents}
                  hint="Saldo pendente atual (todos os períodos)"
                  icon={<Receipt className="text-gold" size={20} aria-hidden />} />
                <IndicatorCard label="Receita de atendimentos" valueCents={ind.serviceRevenueCents}
                  hint="Atendimentos concluídos, já sem desconto"
                  icon={<CalendarCheck className="text-gold" size={20} aria-hidden />} />
                <IndicatorCard label="Descontos concedidos" valueCents={ind.descontosCents}
                  hint="Nos atendimentos concluídos do período"
                  icon={<BadgePercent className="text-gold" size={20} aria-hidden />} />
                <GlassCard className="glass-hover !p-4 sm:!p-5">
                  <Users className="text-gold mb-2" size={20} aria-hidden />
                  <p className="font-bold text-xl sm:text-2xl">{ind.uniqueClients}</p>
                  <p className="font-semibold text-sm mt-0.5">Clientes atendidas</p>
                  <p className="text-muted text-xs mt-0.5">
                    {pctText(d.comparison.appointments.changePercent)} em atendimentos
                    ({d.comparison.appointments.previous} → {d.comparison.appointments.current})
                  </p>
                </GlassCard>
                <GlassCard className="glass-hover !p-4 sm:!p-5">
                  <Scale className="text-gold mb-2" size={20} aria-hidden />
                  <p className="font-bold text-xl sm:text-2xl">
                    {money(d.comparison.resultadoOperacional.currentCents)}
                  </p>
                  <p className="font-semibold text-sm mt-0.5">Resultado operacional</p>
                  <p className="text-muted text-xs mt-0.5">Recebido menos despesas pagas no período</p>
                </GlassCard>
              </section>

              <GlassCard>
                <h3 className="text-lg font-bold">Comparativo com o período anterior</h3>
                <p className="text-muted text-sm mt-0.5">
                  {d.previousPeriod.label} → {d.period.label} (mesma duração, imediatamente antes).
                </p>
                <ul className="mt-2">
                  <CompareRow label="Faturamento bruto" compare={d.comparison.faturamentoBruto} />
                  <CompareRow label="Receitas recebidas" compare={d.comparison.receitasRecebidas} />
                  <CompareRow label="Despesas pagas" compare={d.comparison.despesasPagas} invert />
                  <CompareRow label="Resultado operacional" compare={d.comparison.resultadoOperacional} />
                  <CompareRow label="Ticket médio" compare={d.comparison.ticketMedio} />
                </ul>
              </GlassCard>

              <section aria-label="Gráficos em pizza do faturamento" className="grid gap-6 md:grid-cols-2">
                <ChartCard title="Faturamento por categoria" subtitle="Competência: o que foi lançado no período"
                  slices={d.charts.faturamentoPorCategoria} centerLabel="Faturamento" />
                <ChartCard title="Receita por serviço" subtitle="Atendimentos concluídos, sem desconto"
                  slices={d.charts.receitaPorServico} centerLabel="Serviços" />
                <ChartCard title="Receita por profissional" subtitle="Atendimentos concluídos de cada profissional"
                  slices={d.charts.receitaPorProfissional} centerLabel="Equipe" />
                <ChartCard title="Formas de pagamento" subtitle="Como o dinheiro recebido entrou"
                  slices={d.charts.formasPagamento} centerLabel="Recebido" />
              </section>

              <div className="grid gap-6 lg:grid-cols-2">
                <Ranking title="Serviços que mais faturaram" rows={d.rankingServicos}
                  emptyText="Nenhum atendimento concluído neste período ainda." />
                <Ranking title="Profissionais que mais faturaram" rows={d.rankingProfissionais}
                  emptyText="Nenhum atendimento concluído neste período ainda." />
              </div>

              <GlassCard>
                <h3 className="text-lg font-bold">Evolução do período</h3>
                <p className="text-muted text-sm mt-0.5 mb-4">Receitas recebidas e despesas pagas dia a dia.</p>
                <EvolutionChart points={d.charts.evolucao} />
              </GlassCard>

              <GlassCard>
                <h3 className="text-lg font-bold mb-1">Exportar relatório financeiro</h3>
                <p className="text-muted text-sm mb-4">O arquivo traz os números do período selecionado.</p>
                <ExportButtons kind="relatorio" period={period}
                  onError={(m) => show(m, 'error')} />
              </GlassCard>
            </>
          )}
      {toast}
    </div>
  );
}
