import { ErrorBox, GlassCard, Loading, PageTitle, useFetch, useToast } from '../components/ui';
import { DonutChart, EvolutionChart } from '../components/PieChart';
import {
  PeriodSelector, periodKey, periodParams, usePeriodState,
} from '../components/PeriodSelector';
import {
  ChartCard, ExportButtons, IndicatorCard,
  fetchFinancialCharts, fetchFinancialSummary,
} from './financialShared';
import { ProfessionalsComparison } from './ProfessionalReports';

/** View admin `relatorios`: relatório financeiro em gráficos pizza, por período. */
export function ReportsPage() {
  const { toast, show } = useToast();
  const [period, setPeriod] = usePeriodState('mes');
  const validPeriod = periodParams(period) !== null;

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
      <PageTitle title="Relatórios"
        subtitle="Desempenho da equipe e o financeiro em gráficos de pizza, no mesmo período." />

      <PeriodSelector value={period} onChange={setPeriod} />

      <ProfessionalsComparison period={period} />

      {!validPeriod
        ? <GlassCard><p className="text-muted">Escolha as datas do período personalizado para gerar o relatório.</p></GlassCard>
        : data.loading ? <Loading label="Gerando relatório…" />
        : data.error || !s || !charts
          ? <ErrorBox message={data.error || 'Não foi possível gerar o relatório agora.'} onRetry={data.reload} />
          : (
            <>
              {s.periodLabel && <p className="text-muted -mb-2">Período: <strong className="text-gold">{s.periodLabel}</strong></p>}

              <section aria-label="Resumo do período" className="grid gap-4 grid-cols-2 lg:grid-cols-5">
                <IndicatorCard label="Faturamento bruto" valueCents={s.faturamentoBrutoCents} />
                <IndicatorCard label="Receitas recebidas" valueCents={s.receitasRecebidasCents} />
                <IndicatorCard label="Despesas" valueCents={s.despesasCents} />
                <IndicatorCard highlight label="Resultado operacional" valueCents={s.resultadoOperacionalCents} />
                <IndicatorCard highlight label="Saldo de caixa" valueCents={s.saldoCaixaCents} />
              </section>

              <section aria-label="Gráficos em pizza" className="grid gap-6 md:grid-cols-2">
                <ChartCard title="Receita por serviço" subtitle="Quais serviços mais faturam"
                  slices={charts.receitaPorServico} centerLabel="Receita" />
                <ChartCard title="Receita por profissional" subtitle="Quem mais gera receita"
                  slices={charts.receitaPorProfissional} centerLabel="Receita" />
                <ChartCard title="Receitas por categoria" slices={charts.receitasPorCategoria} centerLabel="Receitas" />
                <ChartCard title="Despesas por categoria" subtitle="Para onde o dinheiro vai"
                  slices={charts.despesasPorCategoria} centerLabel="Despesas" />
                <ChartCard title="Formas de pagamento" subtitle="Como o dinheiro entrou"
                  slices={charts.formasPagamento} centerLabel="Recebido" />
                <GlassCard>
                  <h3 className="text-lg font-bold">Receitas x despesas</h3>
                  <p className="text-muted text-sm mt-0.5 mb-2">Comparativo direto do período</p>
                  <div className="mt-3">
                    <ChartCardInner
                      receitas={s.receitasRecebidasCents}
                      despesas={s.despesasCents} />
                  </div>
                </GlassCard>
              </section>

              <GlassCard>
                <h3 className="text-lg font-bold">Evolução do período</h3>
                <p className="text-muted text-sm mt-0.5 mb-4">Receitas e despesas ao longo do tempo.</p>
                <EvolutionChart points={charts.evolucao} />
              </GlassCard>

              <GlassCard>
                <h3 className="text-lg font-bold mb-1">Exportar relatório</h3>
                <p className="text-muted text-sm mb-4">Baixe o relatório financeiro do período selecionado em PDF ou planilha.</p>
                <ExportButtons kind="relatorio" period={period} onError={(m) => show(m, 'error')} />
              </GlassCard>
            </>
          )}
      {toast}
    </div>
  );
}

function ChartCardInner({ receitas, despesas }: { receitas: number; despesas: number }) {
  return (
    <DonutChart title="Receitas x despesas" centerLabel="Movimentado" slices={[
      { label: 'Receitas recebidas', valueCents: receitas },
      { label: 'Despesas', valueCents: despesas },
    ]} />
  );
}
