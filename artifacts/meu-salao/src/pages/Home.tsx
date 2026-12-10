import {
  AlertTriangle, ArrowRight, Bell, Cake, CalendarCheck, CalendarClock, CalendarPlus, CalendarX,
  DollarSign, History, Package, Receipt, Repeat, Sparkles, TrendingDown, TrendingUp, UserPlus,
  Users, Wallet,
} from 'lucide-react';
import { api, asList, normalizePromotion, str, type AnyRecord, type Professional, type Service } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dateOnly, dateTime, discountLabel, duration, firstName, greeting, money, welcomeMessage } from '../lib/format';
import { Avatar, EmptyState, ErrorBox, GlassCard, Loading, useFetch } from '../components/ui';
import { DonutChart } from '../components/PieChart';

export type Navigate = (view: string) => void;

function appointmentLine(a: AnyRecord): { title: string; when: string; who: string; status: string } {
  return {
    title: str(a, 'serviceName', 'service', 'title') || 'Atendimento',
    when: dateTime(a['startsAt'] ?? a['startAt'] ?? a['scheduledAt'] ?? a['date']),
    who: [str(a, 'clientName', 'client'), str(a, 'professionalName', 'professional')].filter(Boolean).join(' • '),
    status: str(a, 'status'),
  };
}

export function AppointmentCard({ a }: { a: AnyRecord }) {
  const l = appointmentLine(a);
  return (
    <div className="glass glass-hover p-4 flex items-center gap-4">
      <span className="rounded-full p-3 shrink-0" style={{ background: 'rgba(197,161,91,.18)' }}>
        <CalendarCheck className="text-gold" size={22} aria-hidden />
      </span>
      <div className="min-w-0">
        <p className="font-semibold truncate">{l.title}</p>
        <p className="text-muted text-sm">{[l.when, l.who].filter(Boolean).join(' • ') || 'Horário a confirmar'}</p>
        {l.status && <p className="text-gold text-xs font-semibold uppercase tracking-wide mt-0.5">{l.status}</p>}
      </div>
    </div>
  );
}

export function ServiceCard({ s }: { s: Service }) {
  return (
    <article className="glass glass-hover overflow-hidden">
      {s.photoUrl && <img src={s.photoUrl} alt={s.name} className="w-full h-36 object-cover" loading="lazy" />}
      <div className="p-4">
        <h3 className="font-semibold text-lg leading-snug">{s.name}</h3>
        {s.description && <p className="text-muted text-sm mt-1 line-clamp-3">{s.description}</p>}
        <div className="flex items-center justify-between mt-3">
          <span className="text-gold font-bold">{money(s.priceCents)}</span>
          {s.durationMinutes ? <span className="text-muted text-sm">{duration(s.durationMinutes)}</span> : null}
        </div>
      </div>
    </article>
  );
}

export function ProfessionalCard({ p }: { p: Professional }) {
  const specs = Array.isArray(p.specialties) ? p.specialties.join(' • ') : (p.specialties ?? '');
  return (
    <article className="glass glass-hover p-5 text-center">
      <div className="flex justify-center"><Avatar name={p.name} src={p.photoUrl} size={84} /></div>
      <h3 className="font-semibold text-lg mt-3">{p.name}</h3>
      {specs && <p className="text-gold text-sm mt-1">{specs}</p>}
    </article>
  );
}

interface ClientHome {
  nextAppointment: AnyRecord | null;
  popularServices: Service[];
  promotions: AnyRecord[];
  recentAppointments: AnyRecord[];
}

export function ClientHome({ navigate }: { navigate: Navigate }) {
  const { user } = useAuth();
  const home = useFetch<ClientHome>(async () => {
    const r = await api<AnyRecord>('/api/me/home');
    return {
      nextAppointment: (r['nextAppointment'] as AnyRecord | null) ?? null,
      popularServices: asList<Service>(r['popularServices']),
      promotions: asList<AnyRecord>(r['promotions']),
      recentAppointments: asList<AnyRecord>(r['recentAppointments']),
    };
  });
  const pros = useFetch(async () => asList<Professional>(await api('/api/professionals')));
  // Só as 3 exibidas (antes baixava até 100 para mostrar 3).
  const notifs = useFetch(async () => asList<AnyRecord>(await api('/api/me/notifications?limit=3')));

  return (
    <div className="flex flex-col gap-6 anim-rise">
      <GlassCard className="glass-strong !p-6 sm:!p-8">
        <div className="flex items-center gap-4">
          <Avatar name={user?.name} src={user?.avatarUrl} size={72} />
          <div>
            <h2 className="text-2xl sm:text-3xl font-bold">{greeting()}, {firstName(user?.name)}!</h2>
            <p className="font-script text-xl" style={{ color: 'var(--accent-ink)' }}>{welcomeMessage()}</p>
          </div>
        </div>
        <button type="button" className="btn-gold w-full sm:w-auto mt-6 text-base" onClick={() => navigate('agendar')}>
          <CalendarPlus size={20} aria-hidden /> Agendar horário
        </button>
      </GlassCard>

      <section aria-label="Próximo agendamento">
        <h3 className="text-xl font-bold mb-3 flex items-center gap-2"><CalendarClock className="text-gold" aria-hidden /> Seu próximo momento</h3>
        {home.loading ? <Loading /> : home.error ? <ErrorBox message={home.error} onRetry={home.reload} />
          : home.data?.nextAppointment ? <AppointmentCard a={home.data.nextAppointment} />
          : <EmptyState title="Nenhum agendamento por enquanto"
              text="Que tal reservar um momento só para você? Toque em Agendar horário e escolha o melhor dia." />}
      </section>

      {home.data && home.data.promotions.length > 0 && (
        <section aria-label="Promoções">
          <SectionHead title="Promoções para você" icon={<Sparkles className="text-gold" aria-hidden />} onAll={() => navigate('promocoes')} />
          <div className="grid gap-4 sm:grid-cols-2">
            {home.data.promotions.slice(0, 4).map((p, i) => (
              <GlassCard key={String(p['id'] ?? i)} className="glass-hover">
                <h4 className="font-semibold text-lg">{str(p, 'title', 'name') || 'Promoção'}</h4>
                {normalizePromotion(p).value > 0 && (
                  <p className="text-gold font-bold">{discountLabel(normalizePromotion(p).kind, normalizePromotion(p).value)}</p>
                )}
                {str(p, 'description') && <p className="text-muted text-sm mt-1">{str(p, 'description')}</p>}
              </GlassCard>
            ))}
          </div>
        </section>
      )}

      <section aria-label="Serviços populares">
        <SectionHead title="Serviços populares" icon={<Sparkles className="text-gold" aria-hidden />} onAll={() => navigate('servicos')} />
        {home.loading ? <Loading /> : home.data && home.data.popularServices.length
          ? <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {home.data.popularServices.slice(0, 6).map((s) => <ServiceCard key={s.id} s={s} />)}
            </div>
          : <EmptyState title="Serviços em breve" text="O salão ainda não cadastrou os serviços. Volte em breve para conferir as novidades." />}
      </section>

      <section aria-label="Profissionais">
        <SectionHead title="Nossos profissionais" icon={<Users className="text-gold" aria-hidden />} onAll={() => navigate('profissionais')} />
        {pros.loading ? <Loading /> : pros.error ? <ErrorBox message={pros.error} onRetry={pros.reload} />
          : pros.data && pros.data.length
            ? <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
                {pros.data.slice(0, 4).map((p) => <ProfessionalCard key={p.id} p={p} />)}
              </div>
            : <EmptyState title="Equipe em breve" text="Os profissionais do salão aparecerão aqui assim que forem cadastrados." />}
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section aria-label="Histórico recente">
          <SectionHead title="Histórico recente" icon={<History className="text-gold" aria-hidden />} onAll={() => navigate('historico')} />
          {home.data && home.data.recentAppointments.length
            ? <div className="flex flex-col gap-3">{home.data.recentAppointments.slice(0, 3).map((a, i) => <AppointmentCard key={String(a['id'] ?? i)} a={a} />)}</div>
            : <EmptyState title="Sem atendimentos ainda" text="Seu histórico de beleza aparecerá aqui após o primeiro atendimento." />}
        </section>
        <section aria-label="Notificações">
          <SectionHead title="Notificações" icon={<Bell className="text-gold" aria-hidden />} onAll={() => navigate('notificacoes')} />
          {notifs.loading ? <Loading /> : notifs.data && notifs.data.length
            ? <div className="flex flex-col gap-3">
                {notifs.data.slice(0, 3).map((n, i) => (
                  <GlassCard key={String(n['id'] ?? i)} className="!p-4">
                    <p className="font-semibold">{str(n, 'title') || 'Aviso do salão'}</p>
                    {str(n, 'message', 'body') && <p className="text-muted text-sm mt-0.5">{str(n, 'message', 'body')}</p>}
                  </GlassCard>
                ))}
              </div>
            : <EmptyState title="Tudo tranquilo por aqui" text="Você não tem notificações no momento." />}
        </section>
      </div>
    </div>
  );
}

function SectionHead({ title, icon, onAll }: { title: string; icon: React.ReactNode; onAll: () => void }) {
  return (
    <div className="flex items-center justify-between mb-3">
      <h3 className="text-xl font-bold flex items-center gap-2">{icon} {title}</h3>
      <button type="button" onClick={onAll} className="text-gold text-sm font-semibold inline-flex items-center gap-1 cursor-pointer min-h-11 px-2 -mr-2">
        Ver tudo <ArrowRight size={16} aria-hidden />
      </button>
    </div>
  );
}


/** Barras douradas em CSS puro com dados reais (refs. 9/13); sem dados, vazio honesto. */
export function GoldBars({ title, items }: { title: string; items: { label: string; value: number; display: string }[] }) {
  const max = Math.max(...items.map((i) => i.value), 0);
  return (
    <GlassCard>
      <h3 className="text-lg font-bold mb-4">{title}</h3>
      {max <= 0
        ? <p className="text-muted text-sm">Ainda sem movimentação para exibir aqui. Assim que houver dados reais, o gráfico aparece.</p>
        : (
          <div className="flex items-end gap-3 sm:gap-5" role="img" aria-label={items.map((i) => `${i.label}: ${i.display}`).join('; ')}>
            {items.map((i) => (
              <div key={i.label} className="flex-1 flex flex-col items-center gap-2 min-w-0">
                <span className="text-gold text-xs sm:text-sm font-bold truncate w-full text-center">{i.display}</span>
                <div className="gold-bar w-full max-w-14" style={{ height: `${Math.max(6, (i.value / max) * 130)}px` }} />
                <span className="text-muted text-xs text-center leading-tight">{i.label}</span>
              </div>
            ))}
          </div>
        )}
    </GlassCard>
  );
}

/* ---------------- Dashboard admin ---------------- */
type NumOrList = number | AnyRecord[] | undefined;
interface PendingAccounts {
  count?: number;
  totalCents?: number;
  receberCents?: number;
  pagarCents?: number;
  vencidas?: number;
  vencidasReceberCents?: number;
  vencidasPagarCents?: number;
}
interface Dashboard {
  // Campos atuais (fases 1–5)
  revenueTodayCents?: number; revenueMonthCents?: number; expensesMonthCents?: number;
  profitMonthCents?: number; appointmentsToday?: NumOrList; appointmentsUpcoming?: NumOrList;
  cancellationsMonth?: number; newClientsMonth?: number; totalClients?: number;
  lowStockProducts?: NumOrList; birthdaysToday?: NumOrList;
  pendingMessages?: number; failedMessages?: number; topServices?: AnyRecord[];
  // Fase 6 — Financeiro (podem faltar se o backend antigo responder)
  faturamentoHojeCents?: number; faturamentoMesCents?: number; despesasMesCents?: number;
  lucroMesCents?: number; agendamentosHoje?: NumOrList; cancelamentosMes?: number;
  clientesNovasMes?: number; clientesRecorrentesMes?: number;
  proximosAtendimentos?: NumOrList; servicosMaisRealizados?: AnyRecord[];
  profissionaisDestaque?: AnyRecord[]; aniversariantes?: NumOrList;
  contasPendentes?: PendingAccounts | NumOrList; mensagensComFalha?: number;
}
const count = (v: NumOrList): number => (Array.isArray(v) ? v.length : (v ?? 0));
const list = (v: NumOrList): AnyRecord[] => (Array.isArray(v) ? v : []);
const finite = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
/**
 * O dashboard atual devolve um resumo agregado; versões antigas podiam
 * devolver só a contagem ou uma lista. Normalizar aqui impede que um objeto
 * chegue à renderização como "[object Object]".
 */
const pendingSummary = (v: Dashboard['contasPendentes']) => {
  if (Array.isArray(v)) {
    const totalCents = v.reduce((sum, item) => sum + finite(item['amountCents'] ?? item['totalCents']), 0);
    return { count: v.length, totalCents, receberCents: 0, pagarCents: 0, vencidas: 0 };
  }
  if (typeof v === 'number') {
    return { count: finite(v), totalCents: 0, receberCents: 0, pagarCents: 0, vencidas: 0 };
  }
  const receberCents = finite(v?.receberCents);
  const pagarCents = finite(v?.pagarCents);
  return {
    count: finite(v?.count),
    totalCents: typeof v?.totalCents === 'number' ? finite(v.totalCents) : receberCents + pagarCents,
    receberCents,
    pagarCents,
    vencidas: finite(v?.vencidas),
  };
};
/** Valor em centavos de um item de ranking (count ou receita), sem inventar. */
const rankValue = (r: AnyRecord): number =>
  Number(r['count'] ?? r['total'] ?? r['appointments'] ?? r['atendimentos'] ?? 0) || 0;
const rankMoney = (r: AnyRecord): number | null => {
  const v = r['receitaCents'] ?? r['revenueCents'] ?? r['faturamentoCents'] ?? r['totalCents'];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};
const rankDisplay = (r: AnyRecord): string => {
  const cents = rankMoney(r);
  const n = rankValue(r);
  if (n > 0 && cents !== null) return `${n} • ${money(cents)}`;
  if (n > 0) return String(n);
  return cents !== null ? money(cents) : '';
};

export function AdminDashboard({ navigate }: { navigate: Navigate }) {
  const { user } = useAuth();
  const dash = useFetch(() => api<Dashboard>('/api/admin/dashboard'));
  if (dash.loading) return <Loading label="Carregando indicadores…" />;
  if (dash.error || !dash.data) return <ErrorBox message={dash.error || 'Sem dados.'} onRetry={dash.reload} />;
  const d = dash.data;

  // Fase 6 com fallback honesto para os nomes antigos do dashboard.
  const faturamentoHoje = d.faturamentoHojeCents ?? d.revenueTodayCents ?? 0;
  const faturamentoMes = d.faturamentoMesCents ?? d.revenueMonthCents ?? 0;
  const despesasMes = d.despesasMesCents ?? d.expensesMonthCents ?? 0;
  const lucroMes = d.lucroMesCents ?? d.profitMonthCents ?? 0;
  const agendamentosHoje = count(d.agendamentosHoje ?? d.appointmentsToday);
  const proximos = list(d.proximosAtendimentos ?? d.appointmentsUpcoming);
  const cancelamentosMes = d.cancelamentosMes ?? d.cancellationsMonth ?? 0;
  const clientesNovasMes = d.clientesNovasMes ?? d.newClientsMonth ?? 0;
  const aniversariantes = list(d.aniversariantes ?? d.birthdaysToday);
  const mensagensComFalha = d.mensagensComFalha ?? d.failedMessages ?? 0;
  const topServicos = d.servicosMaisRealizados ?? d.topServices ?? [];
  const contasPendentes = pendingSummary(d.contasPendentes);

  const cards = [
    { label: 'Faturamento de hoje', value: money(faturamentoHoje), icon: DollarSign },
    { label: 'Faturamento do mês', value: money(faturamentoMes), icon: TrendingUp },
    { label: 'Despesas do mês', value: money(despesasMes), icon: TrendingDown },
    { label: 'Lucro do mês', value: money(lucroMes), icon: Wallet },
    { label: 'Agendamentos hoje', value: String(agendamentosHoje), icon: CalendarCheck },
    { label: 'Próximos atendimentos', value: String(count(d.proximosAtendimentos ?? d.appointmentsUpcoming)), icon: CalendarClock },
    { label: 'Cancelamentos no mês', value: String(cancelamentosMes), icon: CalendarX },
    { label: 'Clientes novas no mês', value: String(clientesNovasMes), icon: UserPlus },
    { label: 'Clientes recorrentes no mês', value: String(d.clientesRecorrentesMes ?? 0), icon: Repeat },
    {
      label: 'Contas pendentes',
      value: money(contasPendentes.totalCents),
      detail: `${contasPendentes.count} conta${contasPendentes.count === 1 ? '' : 's'} em aberto`,
      icon: Receipt,
    },
    { label: 'Total de clientes', value: String(d.totalClients ?? 0), icon: Users },
    { label: 'Produtos com estoque baixo', value: String(count(d.lowStockProducts)), icon: Package },
    { label: 'Aniversariantes', value: String(count(d.aniversariantes ?? d.birthdaysToday)), icon: Cake },
    { label: 'Mensagens pendentes / com falha', value: `${d.pendingMessages ?? 0} / ${mensagensComFalha}`, icon: Bell },
  ];

  return (
    <div className="flex flex-col gap-6 anim-rise">
      <GlassCard className="glass-strong !p-6 sm:!p-8">
        <div className="flex items-center gap-4">
          <Avatar name={user?.name} src={user?.avatarUrl} size={64} />
          <div>
            <h2 className="text-2xl sm:text-3xl font-bold">{greeting()}, {firstName(user?.name)}!</h2>
            <p className="text-muted mt-1">Visão geral do seu salão em tempo real.</p>
          </div>
        </div>
      </GlassCard>

      {mensagensComFalha > 0 && (
        <div className="glass p-4 flex items-center gap-3" role="alert"
          style={{ borderColor: 'var(--danger)' }}>
          <AlertTriangle size={22} style={{ color: 'var(--danger)' }} aria-hidden />
          <p className="text-sm">
            <strong>{mensagensComFalha} mensagem{mensagensComFalha === 1 ? '' : 'ns'} com falha</strong> de envio.
            Confira a central de notificações para reenviar.
          </p>
        </div>
      )}

      <section aria-label="Indicadores" className="grid gap-4 grid-cols-2 lg:grid-cols-4">
        {cards.map((c) => (
          <GlassCard key={c.label} className="glass-hover !p-4 sm:!p-5">
            <c.icon className="text-gold mb-2" size={22} aria-hidden />
            <p className="text-xl sm:text-2xl font-bold break-words">{c.value}</p>
            <p className="text-muted text-sm mt-0.5">{c.label}</p>
            {'detail' in c && c.detail && <p className="text-muted text-xs mt-1">{c.detail}</p>}
          </GlassCard>
        ))}
      </section>

      <div className="grid gap-6 lg:grid-cols-2 items-start">
        <GlassCard>
          <h3 className="text-lg font-bold">Receitas x despesas do mês</h3>
          <p className="text-muted text-sm mt-0.5 mb-3">Faturamento do mês comparado às despesas.</p>
          <DonutChart title="Receitas x despesas do mês" centerLabel="Movimentado" size={200} slices={[
            { label: 'Faturamento do mês', valueCents: faturamentoMes },
            { label: 'Despesas do mês', valueCents: despesasMes },
          ]} />
          <button type="button" className="btn-ghost w-full mt-4 !min-h-11" onClick={() => navigate('financeiro')}>
            Abrir financeiro completo
          </button>
        </GlassCard>
        <GoldBars title="Serviços mais realizados" items={topServicos.slice(0, 5).map((sv) => ({
          label: str(sv, 'name', 'serviceName', 'title') || 'Serviço',
          value: rankValue(sv) || (rankMoney(sv) ?? 0),
          display: rankDisplay(sv) || '0',
        }))} />
      </div>

      {proximos.length > 0 && (
        <section aria-label="Próximos atendimentos">
          <SectionHead title="Próximos atendimentos" icon={<CalendarClock className="text-gold" aria-hidden />} onAll={() => navigate('agenda')} />
          <div className="flex flex-col gap-3">
            {proximos.slice(0, 5).map((a, i) => <AppointmentCard key={String(a['id'] ?? i)} a={a} />)}
          </div>
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-3 items-start">
        <section aria-label="Profissionais em destaque">
          <h3 className="text-lg font-bold mb-3 flex gap-2 items-center"><Sparkles className="text-gold" aria-hidden /> Profissionais em destaque</h3>
          {d.profissionaisDestaque && d.profissionaisDestaque.length
            ? <div className="flex flex-col gap-3">{d.profissionaisDestaque.slice(0, 5).map((p, i) => (
                <GlassCard key={String(p['id'] ?? p['professionalId'] ?? i)} className="!p-4 flex items-center gap-3">
                  <Avatar name={str(p, 'name', 'professionalName')} src={str(p, 'photoUrl', 'avatarUrl') || null} size={40} />
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold truncate">{str(p, 'name', 'professionalName') || 'Profissional'}</p>
                    {rankDisplay(p) && <p className="text-muted text-sm">{rankDisplay(p)}</p>}
                  </div>
                </GlassCard>))}</div>
            : <EmptyState title="Sem destaque ainda" text="As profissionais com mais atendimentos e receita aparecerão aqui." />}
        </section>
        <section aria-label="Contas pendentes">
          <SectionHead title="Contas pendentes" icon={<Receipt className="text-gold" aria-hidden />} onAll={() => navigate('fluxo-caixa')} />
          {contasPendentes.count > 0 || contasPendentes.totalCents > 0
            ? <GlassCard className="!p-4">
                <p className="font-semibold">
                  {money(contasPendentes.totalCents)} em {contasPendentes.count} conta{contasPendentes.count === 1 ? '' : 's'} em aberto
                </p>
                <p className="text-muted text-sm mt-1">
                  A receber: {money(contasPendentes.receberCents)} • A pagar: {money(contasPendentes.pagarCents)}
                  {contasPendentes.vencidas > 0
                    ? ` • ${contasPendentes.vencidas} vencida${contasPendentes.vencidas === 1 ? '' : 's'}`
                    : ''}
                </p>
                <p className="text-muted text-sm">Veja os detalhes e baixe no fluxo de caixa.</p>
              </GlassCard>
            : <EmptyState title="Nada pendente" text="Nenhuma conta a pagar ou receber em aberto no momento." />}
        </section>
        <section aria-label="Aniversariantes">
          <h3 className="text-lg font-bold mb-3 flex gap-2 items-center"><Cake className="text-gold" aria-hidden /> Aniversariantes</h3>
          {aniversariantes.length
            ? <div className="flex flex-col gap-3">{aniversariantes.slice(0, 5).map((p, i) => (
                <GlassCard key={String(p['id'] ?? i)} className="!p-4 flex items-center gap-3">
                  <Avatar name={str(p, 'name')} src={str(p, 'avatarUrl', 'photoUrl') || null} size={40} />
                  <div className="min-w-0">
                    <p className="font-semibold truncate">{str(p, 'name') || 'Cliente'}</p>
                    {str(p, 'birthDate', 'aniversario') && (
                      <p className="text-muted text-sm">{dateOnly(str(p, 'birthDate', 'aniversario'))}</p>
                    )}
                  </div>
                </GlassCard>))}</div>
            : count(d.aniversariantes ?? d.birthdaysToday) > 0
              ? <GlassCard className="!p-4"><p className="font-semibold">{count(d.aniversariantes ?? d.birthdaysToday)} aniversariante{count(d.aniversariantes ?? d.birthdaysToday) === 1 ? '' : 's'}</p><p className="text-muted text-sm">Confira a lista de clientes para parabenizar.</p></GlassCard>
              : <EmptyState title="Nenhum aniversário por aqui" text="Quando uma cliente fizer aniversário, ela aparecerá aqui." />}
        </section>
      </div>

      <div className="grid gap-6 lg:grid-cols-2 items-start">
        <section aria-label="Estoque baixo">
          <h3 className="text-lg font-bold mb-3 flex gap-2 items-center"><Package className="text-gold" aria-hidden /> Estoque baixo</h3>
          {list(d.lowStockProducts).length
            ? <div className="flex flex-col gap-3">{list(d.lowStockProducts).slice(0, 5).map((p, i) => (
                <GlassCard key={String(p['id'] ?? i)} className="!p-4">
                  <p className="font-semibold">{str(p, 'name', 'title') || 'Produto'}</p>
                  <p className="text-muted text-sm">Restam {str(p, 'stock', 'quantity', 'stockQuantity') || 'poucas'} unidades</p>
                </GlassCard>))}</div>
            : <EmptyState title="Estoque em dia" text="Nenhum produto com estoque baixo no momento." />}
        </section>
        <section aria-label="Serviços mais realizados">
          <h3 className="text-lg font-bold mb-3 flex gap-2 items-center"><Sparkles className="text-gold" aria-hidden /> Mais realizados</h3>
          {topServicos.length
            ? <div className="flex flex-col gap-3">{topServicos.slice(0, 5).map((s, i) => (
                <GlassCard key={String(s['id'] ?? i)} className="!p-4 flex justify-between gap-3">
                  <p className="font-semibold">{str(s, 'name', 'serviceName', 'title') || 'Serviço'}</p>
                  <span className="text-gold font-bold whitespace-nowrap">{rankDisplay(s)}</span>
                </GlassCard>))}</div>
            : <EmptyState title="Sem dados ainda" text="Os serviços mais realizados aparecerão conforme os atendimentos acontecem." />}
        </section>
      </div>
    </div>
  );
}
