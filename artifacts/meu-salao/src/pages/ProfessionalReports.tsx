import { useMemo, useState } from 'react';
import { Crown, Users } from 'lucide-react';
import {
  fetchMyProfessional, fetchProfessionalReport, fetchProfessionalsReport,
  type Id, type ProfessionalReportItem, type ProfessionalReportSummary,
} from '../lib/api';
import { money } from '../lib/format';
import { DonutChart } from '../components/PieChart';
import {
  PeriodSelector, periodKey, periodParams, usePeriodState, type PeriodState,
} from '../components/PeriodSelector';
import { EmptyState, ErrorBox, GlassCard, Loading, PageTitle, useFetch } from '../components/ui';

/**
 * Relatório por profissional (Fase 8, somente admin — a rota nem é oferecida
 * à cliente e a API responde 403). Números vêm de
 * GET /api/admin/reports/professionals[/:id]; zero é zero honesto.
 */

function StatCard({ label, value, highlight = false, hint }: {
  label: string; value: string; highlight?: boolean; hint?: string;
}) {
  return (
    <GlassCard className="!p-4" >
      <p className={`text-xl sm:text-2xl font-bold break-words ${highlight ? 'text-gold' : ''}`}>{value}</p>
      <p className="text-muted text-sm mt-0.5">{label}</p>
      {hint && <p className="text-muted text-xs mt-1">{hint}</p>}
    </GlassCard>
  );
}

function SummaryCards({ s }: { s: ProfessionalReportSummary }) {
  return (
    <section aria-label="Indicadores do período" className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <StatCard highlight label="Atendimentos concluídos" value={String(s.completedAppointments)} />
      <StatCard highlight label="Clientes únicas atendidas" value={String(s.uniqueClients)} />
      <StatCard label="Faturamento" value={money(s.revenueCents)}
        hint={s.appointmentsWithoutPrice > 0
          ? `${s.appointmentsWithoutPrice} concluído(s) sem preço não entraram no valor.`
          : undefined} />
      <StatCard label="Ticket médio" value={money(s.averageTicketCents)} />
      <StatCard label="Comissões geradas" value={money(s.commissions.generatedCents)} />
      <StatCard label="Comissões pagas" value={money(s.commissions.paidCents)} />
      <StatCard label="Comissões pendentes" value={money(s.commissions.pendingCents)} />
      <StatCard label="Cancelamentos / não compareceu"
        value={`${s.cancelledAppointments} / ${s.noShowAppointments}`} />
    </section>
  );
}

type RankingKey = 'byCompletedAppointments' | 'byRevenueCents' | 'byCommissionsGeneratedCents';
const RANKINGS: { value: RankingKey; label: string; metric: (p: ProfessionalReportItem) => string }[] = [
  { value: 'byCompletedAppointments', label: 'Atendimentos', metric: (p) => `${p.completedAppointments} concluído(s)` },
  { value: 'byRevenueCents', label: 'Faturamento', metric: (p) => money(p.revenueCents) },
  { value: 'byCommissionsGeneratedCents', label: 'Comissão gerada', metric: (p) => money(p.commissions.generatedCents) },
];

/** Comparativo da empresa + profissionais lado a lado (tela Relatórios, admin). */
export function ProfessionalsComparison({ period }: { period: PeriodState }) {
  const params = periodParams(period);
  const [ranking, setRanking] = useState<RankingKey>('byCompletedAppointments');
  const data = useFetch(
    async () => (params ? fetchProfessionalsReport(params) : null),
    [periodKey(period)],
  );
  const report = data.data;
  const ordered = useMemo(() => {
    if (!report) return [];
    const byId = new Map(report.professionals.map((p) => [String(p.professionalId), p]));
    const fromRanking = report.rankings[ranking]
      .map((id) => byId.get(String(id)))
      .filter((p): p is ProfessionalReportItem => Boolean(p));
    const rest = report.professionals.filter((p) => !fromRanking.includes(p));
    return [...fromRanking, ...rest];
  }, [report, ranking]);
  const metric = RANKINGS.find((r) => r.value === ranking)?.metric ?? RANKINGS[0]!.metric;

  if (!params) {
    return <GlassCard><p className="text-muted">Escolha as datas do período personalizado para ver o desempenho da equipe.</p></GlassCard>;
  }
  if (data.loading) return <Loading label="Calculando desempenho da equipe…" />;
  if (data.error || !report) {
    return <ErrorBox message={data.error || 'Não foi possível gerar o relatório da equipe agora.'} onRetry={data.reload} />;
  }

  const { company } = report;
  return (
    <section aria-label="Desempenho da equipe" className="flex flex-col gap-4">
      <div>
        <h3 className="text-xl font-bold flex items-center gap-2">
          <Users className="text-gold" size={22} aria-hidden /> Desempenho da equipe
        </h3>
        <p className="text-muted text-sm mt-0.5">
          Total da empresa e cada profissional no período
          {report.period.label ? <> — <strong className="text-gold">{report.period.label}</strong></> : null}.
          Cliente atendida por duas profissionais conta uma vez na empresa.
        </p>
      </div>

      <SummaryCards s={company} />

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Ordenar ranking por">
        <span className="text-muted text-sm font-semibold mr-1">Ranking por:</span>
        {RANKINGS.map((r) => {
          const selected = ranking === r.value;
          return (
            <button key={r.value} type="button" aria-pressed={selected}
              className={`min-h-11 px-4 rounded-full font-semibold cursor-pointer border transition-all ${selected ? 'text-[#1c1608]' : 'text-muted'}`}
              style={selected
                ? { background: 'linear-gradient(135deg,#d8b66b,#c5a15b)', borderColor: '#d8b66b' }
                : { background: 'var(--glass-bg)', borderColor: 'var(--glass-border)' }}
              onClick={() => setRanking(r.value)}>
              {r.label}
            </button>
          );
        })}
      </div>

      {ordered.length === 0 ? (
        <EmptyState title="Nenhuma profissional cadastrada"
          text="Cadastre a equipe para acompanhar atendimentos, clientes e comissões por profissional." />
      ) : (
        <>
          {/* Desktop: tabela comparativa */}
          <div className="hidden lg:block glass p-2 overflow-x-auto">
            <table className="w-full text-sm" aria-label="Comparativo por profissional">
              <caption className="text-left text-muted text-sm p-3">
                Profissionais ordenadas pelo ranking escolhido. Valores do período selecionado.
              </caption>
              <thead>
                <tr className="text-left text-muted border-b" style={{ borderColor: 'var(--glass-border)' }}>
                  {['#', 'Profissional', 'Clientes únicas', 'Concluídos', 'Faturamento', 'Ticket médio',
                    'Comissão gerada', 'Paga', 'Pendente', 'Cancel. / faltas'].map((h) => (
                    <th key={h} scope="col" className="p-3 font-semibold whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ordered.map((p, i) => (
                  <tr key={String(p.professionalId)} className="border-b last:border-0" style={{ borderColor: 'var(--glass-border)' }}>
                    <td className="p-3 font-bold text-gold whitespace-nowrap">
                      {i === 0 ? <span className="inline-flex items-center gap-1"><Crown size={15} aria-hidden />1º</span> : `${i + 1}º`}
                    </td>
                    <th scope="row" className="p-3 font-semibold text-left">
                      {p.professionalName}
                      {!p.isActive && <span className="text-muted font-normal"> (inativa)</span>}
                      <span className="block text-muted text-xs font-normal">{metric(p)}</span>
                    </th>
                    <td className="p-3">{p.uniqueClients}</td>
                    <td className="p-3">{p.completedAppointments}</td>
                    <td className="p-3 font-semibold whitespace-nowrap">{money(p.revenueCents)}</td>
                    <td className="p-3 whitespace-nowrap">{money(p.averageTicketCents)}</td>
                    <td className="p-3 whitespace-nowrap">{money(p.commissions.generatedCents)}</td>
                    <td className="p-3 whitespace-nowrap">{money(p.commissions.paidCents)}</td>
                    <td className="p-3 whitespace-nowrap">{money(p.commissions.pendingCents)}</td>
                    <td className="p-3">{p.cancelledAppointments} / {p.noShowAppointments}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile/tablet: cards lado a lado, sem overflow */}
          <div className="grid gap-4 sm:grid-cols-2 lg:hidden">
            {ordered.map((p, i) => (
              <GlassCard key={String(p.professionalId)} className="!p-5">
                <p className="font-bold text-gold flex items-center gap-1.5">
                  {i === 0 && <Crown size={16} aria-hidden />}{i + 1}º — {metric(p)}
                </p>
                <h4 className="font-semibold text-lg mt-1">
                  {p.professionalName}
                  {!p.isActive && <span className="text-muted text-sm font-normal"> (inativa)</span>}
                </h4>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 mt-3 text-sm">
                  <div><dt className="text-muted">Clientes únicas</dt><dd className="font-bold">{p.uniqueClients}</dd></div>
                  <div><dt className="text-muted">Concluídos</dt><dd className="font-bold">{p.completedAppointments}</dd></div>
                  <div><dt className="text-muted">Faturamento</dt><dd className="font-bold">{money(p.revenueCents)}</dd></div>
                  <div><dt className="text-muted">Ticket médio</dt><dd className="font-bold">{money(p.averageTicketCents)}</dd></div>
                  <div><dt className="text-muted">Comissão gerada</dt><dd className="font-bold">{money(p.commissions.generatedCents)}</dd></div>
                  <div><dt className="text-muted">Paga / pendente</dt>
                    <dd className="font-bold">{money(p.commissions.paidCents)} / {money(p.commissions.pendingCents)}</dd></div>
                  <div><dt className="text-muted">Cancelamentos</dt><dd className="font-bold">{p.cancelledAppointments}</dd></div>
                  <div><dt className="text-muted">Não compareceu</dt><dd className="font-bold">{p.noShowAppointments}</dd></div>
                </dl>
              </GlassCard>
            ))}
          </div>
          {company.completedAppointments === 0 && (
            <p className="text-muted text-sm">
              Sem atendimentos concluídos no período — os zeros acima são os números reais, nada estimado.
            </p>
          )}
        </>
      )}
    </section>
  );
}

/** Ficha de desempenho de uma profissional (aba Desempenho, admin). */
export function ProfessionalReportDetail({ professionalId }: { professionalId: Id }) {
  const [period, setPeriod] = usePeriodState('mes');
  const params = periodParams(period);
  const data = useFetch(
    async () => (params ? fetchProfessionalReport(professionalId, params) : null),
    [String(professionalId), periodKey(period)],
  );
  const report = data.data;

  return (
    <div className="flex flex-col gap-4">
      <PeriodSelector value={period} onChange={setPeriod} />
      {!params ? (
        <GlassCard><p className="text-muted">Escolha as datas do período personalizado para ver o desempenho.</p></GlassCard>
      ) : data.loading ? (
        <Loading label="Calculando desempenho…" />
      ) : data.error || !report ? (
        <ErrorBox message={data.error || 'Não foi possível gerar o desempenho agora.'} onRetry={data.reload} />
      ) : (
        <>
          {report.period.label && (
            <p className="text-muted">Período: <strong className="text-gold">{report.period.label}</strong>
              {!report.professional.isActive && <> • profissional inativa</>}</p>
          )}
          <SummaryCards s={report.summary} />

          <GlassCard>
            <h4 className="text-lg font-bold">Serviços mais realizados</h4>
            {report.topServices.length ? (
              <ol className="mt-3 flex flex-col gap-1">
                {report.topServices.map((s, i) => (
                  <li key={String(s.serviceId)}
                    className="flex items-center gap-3 rounded-xl px-2.5 py-2 min-h-11"
                    style={i === 0 ? { background: 'rgba(197,161,91,.14)' } : undefined}>
                    <span className="font-bold text-gold w-7 shrink-0">{i + 1}º</span>
                    <span className="flex-1 min-w-0">
                      <span className="block font-medium truncate">{s.serviceName}</span>
                      <span className="block text-muted text-xs">
                        {s.count} atendimento(s) • {s.percent.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% dos concluídos
                      </span>
                    </span>
                    <span className="font-bold whitespace-nowrap">{money(s.revenueCents)}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-muted text-sm mt-2">
                Nenhum atendimento concluído no período — quando houver, os serviços aparecem aqui.
              </p>
            )}
          </GlassCard>

          <div className="grid gap-4 md:grid-cols-2">
            <GlassCard>
              <h4 className="text-lg font-bold">Faturamento por serviço</h4>
              <p className="text-muted text-sm mt-0.5 mb-3">Participação de cada serviço no faturamento dela</p>
              <DonutChart title="Faturamento por serviço" centerLabel="Faturamento"
                emptyText="Sem faturamento no período"
                slices={report.charts.services.map((s) => ({ label: s.label, valueCents: s.valueCents, percent: s.percent }))} />
            </GlassCard>
            <GlassCard>
              <h4 className="text-lg font-bold">Formas de pagamento</h4>
              <p className="text-muted text-sm mt-0.5 mb-3">Como as clientes pagaram os atendimentos dela</p>
              <DonutChart title="Formas de pagamento" centerLabel="Recebido"
                emptyText="Sem pagamentos no período"
                slices={report.charts.paymentMethods.map((s) => ({ label: s.label, valueCents: s.valueCents, percent: s.percent }))} />
            </GlassCard>
          </div>
        </>
      )}
    </div>
  );
}

/** Relatório da própria profissional logada (escopo dela, sem comparativo). */
export function MyProfessionalReportPage() {
  const me = useFetch(() => fetchMyProfessional());
  return (
    <div className="anim-rise">
      <PageTitle title="Meu relatório"
        subtitle="Seus atendimentos, clientes e comissões no período." />
      {me.loading ? <Loading label="Carregando seu relatório…" />
        : me.error || !me.data ? (
          <ErrorBox message={me.error || 'Não foi possível carregar seu cadastro.'} onRetry={me.reload} />
        ) : (
          <ProfessionalReportDetail professionalId={me.data.id} />
        )}
    </div>
  );
}
