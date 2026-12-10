import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowRight, BadgePercent, CalendarCheck, CheckCircle2, ClipboardList, Clock, Scissors, Sparkles, Users,
} from 'lucide-react';
import {
  ApiError, createMyAppointment, fetchAvailability, fetchAvailabilityDays, fetchMyAnamnesis,
  fetchMyPackages,
  fetchProfessionals, fetchPromotions, fetchServices, type Appointment, type Id, type ProfessionalFull, type Promotion,
  type ServiceFull, type Slot,
} from '../lib/api';
import {
  dateLong, discountCentsFor, discountLabel, duration, errMsg, isoToDateISO, money,
  monthRangeISO, timeOf,
} from '../lib/format';
import {
  Avatar, EmptyState, ErrorBox, GlassCard, Loading, MonthCalendar, Notice, PageTitle,
  SlotGrid, StatusBadge, StepProgress, slotKey, useFetch,
} from '../components/ui';
import type { Navigate } from './Home';
import { CancellationFeeNotice } from '../components/CancellationFee';
import {
  BookingAuthorizations, draftToChoices, emptyConsentDraft, type ConsentDraft,
} from '../components/Consents';

export interface PickerProfessional { id: Id; name: string }

/**
 * Calendário + horários livres reais para um serviço.
 * Com várias profissionais ("qualquer profissional"), consulta a
 * disponibilidade de cada uma e mescla — o horário escolhido carrega a
 * profissional dona dele. Erro de dias degrada para "escolha e veja os
 * horários"; erro de horários é exibido com opção de tentar de novo.
 */
export function AvailabilityPicker({ serviceId, professionals, value, onPick, reloadSignal = 0 }: {
  serviceId: Id;
  professionals: PickerProfessional[];
  value: Slot | null;
  onPick: (slot: Slot | null) => void;
  reloadSignal?: number;
}) {
  const [date, setDate] = useState('');
  const [month, setMonth] = useState<{ year: number; month0: number } | null>(null);
  const [daysMap, setDaysMap] = useState<Map<string, boolean> | null>(null);
  const [daysLoading, setDaysLoading] = useState(false);
  const [daysError, setDaysError] = useState('');
  const [slots, setSlots] = useState<Slot[] | null>(null);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsError, setSlotsError] = useState('');
  const [slotsTick, setSlotsTick] = useState(0);
  const prosKey = professionals.map((p) => String(p.id)).join(',');

  const onMonthChange = useCallback((year: number, month0: number) => {
    setMonth((m) => (m && m.year === year && m.month0 === month0 ? m : { year, month0 }));
  }, []);

  useEffect(() => {
    if (!month || !professionals.length) return;
    let cancelled = false;
    const { from, to } = monthRangeISO(month.year, month.month0);
    setDaysLoading(true); setDaysError('');
    Promise.allSettled(professionals.map((p) => fetchAvailabilityDays(serviceId, p.id, from, to)))
      .then((results) => {
        if (cancelled) return;
        const ok = results.filter((r): r is PromiseFulfilledResult<Map<string, boolean>> => r.status === 'fulfilled');
        if (!ok.length) {
          setDaysMap(null);
          const first = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
          setDaysError(first ? errMsg(first.reason) : 'Não foi possível verificar os dias disponíveis.');
        } else {
          const merged = new Map<string, boolean>();
          for (const r of ok) for (const [d, has] of r.value) merged.set(d, (merged.get(d) ?? false) || has);
          setDaysMap(merged);
        }
        setDaysLoading(false);
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month, serviceId, prosKey, reloadSignal]);

  useEffect(() => {
    if (!date || !professionals.length) { setSlots(null); return; }
    let cancelled = false;
    setSlotsLoading(true); setSlotsError('');
    Promise.allSettled(professionals.map(async (p): Promise<Slot[]> => {
      const list = await fetchAvailability(serviceId, p.id, date);
      return list.map((s) => ({ ...s, professionalId: s.professionalId ?? p.id, professionalName: p.name }));
    })).then((results) => {
      if (cancelled) return;
      const ok = results.filter((r): r is PromiseFulfilledResult<Slot[]> => r.status === 'fulfilled');
      if (!ok.length) {
        setSlots(null);
        const first = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
        setSlotsError(first ? errMsg(first.reason) : 'Não foi possível buscar os horários.');
      } else {
        const seen = new Set<string>();
        const merged = ok.flatMap((r) => r.value)
          .filter((s) => { const k = slotKey(s); if (seen.has(k)) return false; seen.add(k); return true; })
          .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
        setSlots(merged);
      }
      setSlotsLoading(false);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, serviceId, prosKey, reloadSignal, slotsTick]);

  return (
    <div className="flex flex-col gap-4">
      <MonthCalendar value={date} daysMap={daysMap} loadingDays={daysLoading} onMonthChange={onMonthChange}
        onSelect={(d) => { setDate(d); onPick(null); }} />
      {daysError && (
        <Notice kind="info">
          Não conseguimos marcar os dias livres no calendário ({daysError}). Escolha um dia e veja os horários reais abaixo.
        </Notice>
      )}
      {date && (
        <div className="anim-rise">
          <h3 className="font-bold text-lg capitalize mb-3">{dateLong(date)}</h3>
          {slotsLoading ? <Loading label="Buscando horários livres…" />
            : slotsError ? <ErrorBox message={slotsError} onRetry={() => setSlotsTick((t) => t + 1)} />
            : slots && slots.length
              ? <SlotGrid slots={slots} value={value ? slotKey(value) : ''} onSelect={onPick}
                  showProfessional={professionals.length > 1} />
              : <EmptyState title="Sem horários neste dia"
                  text="Todos os horários deste dia já estão ocupados ou o salão não atende. Experimente outro dia do calendário." />}
        </div>
      )}
    </div>
  );
}

const STEPS = ['Serviço', 'Profissional', 'Data e horário', 'Revisão'];

/** View cliente `agendar`. */
export function BookingPage({ navigate }: { navigate: Navigate }) {
  const catalog = useFetch(async () => {
    const [services, professionals] = await Promise.all([fetchServices(), fetchProfessionals()]);
    return { services: services.filter((s) => s.isActive), professionals: professionals.filter((p) => p.isActive) };
  });
  const [step, setStep] = useState(0);
  const [service, setService] = useState<ServiceFull | null>(null);
  const [professional, setProfessional] = useState<ProfessionalFull | 'any' | null>(null);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState('');
  const [reloadSignal, setReloadSignal] = useState(0);
  const [done, setDone] = useState<Appointment | null>(null);
  const [promotion, setPromotion] = useState<Promotion | null>(null);
  const [consentDraft, setConsentDraft] = useState<ConsentDraft>(emptyConsentDraft);
  const [needsConsentPrompt, setNeedsConsentPrompt] = useState(false);
  const topRef = useRef<HTMLDivElement>(null);

  const goStep = (n: number) => { setStep(n); setError(''); topRef.current?.scrollIntoView({ behavior: 'smooth' }); };

  // Vindo da galeria ("Agendar este serviço"): pré-seleciona e avança.
  useEffect(() => {
    if (!catalog.data || service) return;
    let wanted = '';
    try {
      wanted = sessionStorage.getItem('meu-salao-agendar-servico') ?? '';
      if (wanted) sessionStorage.removeItem('meu-salao-agendar-servico');
    } catch { /* sem pré-seleção */ }
    if (!wanted) return;
    const found = catalog.data.services.find((s) => String(s.id) === wanted);
    if (found) { setService(found); setStep(1); }
  }, [catalog.data, service]);

  if (catalog.loading) return <Loading label="Carregando serviços e profissionais…" />;
  if (catalog.error || !catalog.data) return <ErrorBox message={catalog.error || 'Sem dados.'} onRetry={catalog.reload} />;
  const { services, professionals } = catalog.data;

  // Só profissionais habilitadas no serviço; se o backend não informar os
  // vínculos, mostra todas e a disponibilidade real decide no horário.
  const anyHasInfo = professionals.some((p) => p.hasServiceInfo);
  const enabled = service
    ? (anyHasInfo
        ? professionals.filter((p) => p.services.some((l) => String(l.serviceId) === String(service.id)))
        : professionals)
    : [];
  const priceFor = (p: ProfessionalFull | 'any' | null): number | null => {
    if (!service) return null;
    if (slot?.priceCents !== null && slot?.priceCents !== undefined) return slot.priceCents;
    if (p && p !== 'any') {
      const link = p.services.find((l) => String(l.serviceId) === String(service.id));
      if (link && link.priceCents !== null) return link.priceCents;
    }
    return service.priceCents;
  };
  const chosenProfessional: ProfessionalFull | null = professional === 'any'
    ? (professionals.find((p) => String(p.id) === String(slot?.professionalId)) ?? null)
    : professional;
  const pickerPros: PickerProfessional[] = professional === 'any'
    ? enabled.map((p) => ({ id: p.id, name: p.name }))
    : professional ? [{ id: professional.id, name: professional.name }] : [];

  async function confirm() {
    if (!service || !slot || slot.professionalId === undefined) return;
    setBusy(true); setError(''); setConflict('');
    try {
      const appt = await createMyAppointment({
        serviceId: service.id, professionalId: slot.professionalId, startsAt: slot.startsAt,
        ...(promotion ? { promotionId: promotion.id } : {}),
        // Autorizações só são registradas para quem nunca respondeu.
        ...(needsConsentPrompt ? { consents: draftToChoices(consentDraft) } : {}),
      });
      setDone(appt);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setConflict(`${e.message} Atualizamos os horários livres — escolha outro, por favor.`);
        setSlot(null);
        setReloadSignal((n) => n + 1);
        goStep(2);
      } else {
        setError(errMsg(e));
      }
    } finally { setBusy(false); }
  }

  if (done) {
    const when = done.startsAt || slot?.startsAt || '';
    return (
      <div className="anim-rise max-w-2xl mx-auto text-center">
        <GlassCard className="glass-strong !p-8">
          <CheckCircle2 className="mx-auto mb-4 text-gold" size={56} aria-hidden />
          <h2 className="text-2xl sm:text-3xl font-bold">Horário reservado!</h2>
          <div className="mt-3"><StatusBadge status={done.status || 'aguardando_confirmacao'} /></div>
          <p className="text-muted mt-4">
            {done.status === 'confirmado'
              ? 'Seu horário está confirmado. Mal podemos esperar para cuidar de você!'
              : 'Recebemos seu pedido e o salão vai confirmar em breve. Você será avisada por aqui.'}
          </p>
          <dl className="text-left mt-6 flex flex-col gap-2.5 max-w-sm mx-auto">
            <div className="flex justify-between gap-4"><dt className="text-muted">Serviço</dt><dd className="font-semibold text-right">{done.serviceName || service?.name}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-muted">Profissional</dt><dd className="font-semibold text-right">{done.professionalName || chosenProfessional?.name || 'A definir'}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-muted">Quando</dt>
              <dd className="font-semibold text-right capitalize">{dateLong(isoToDateISO(when))} às {timeOf(when)}</dd></div>
            {done.packageApplied && (
              <div className="flex justify-between gap-4"><dt className="text-muted">Pacote</dt>
                <dd className="font-semibold text-right" style={{ color: 'var(--success)' }}>
                  Vinculado ao seu pacote — sessão debitada ao concluir{done.packageRemainingAfter !== null
                    ? `; saldo atual ${done.packageRemainingAfter} sessões` : ''}
                </dd></div>
            )}
            {done.discountCents > 0 && (
              <div className="flex justify-between gap-4"><dt className="text-muted">Desconto aplicado</dt>
                <dd className="font-semibold text-right" style={{ color: 'var(--success)' }}>− {money(done.discountCents)}</dd></div>
            )}
            <div className="flex justify-between gap-4"><dt className="text-muted">Valor</dt>
              <dd className="font-semibold text-right text-gold">{money(done.priceCents ?? priceFor(professional))}</dd></div>
          </dl>
          <div className="mt-6 text-left">
            <AnamnesisBookingNotice navigate={navigate} confirmed />
          </div>
          <div className="flex flex-col sm:flex-row gap-3 mt-6">
            <button type="button" className="btn-gold flex-1" onClick={() => navigate('meus-agendamentos')}>
              <CalendarCheck size={19} aria-hidden /> Meus agendamentos
            </button>
            <button type="button" className="btn-ghost flex-1" onClick={() => navigate('inicio')}>Voltar ao início</button>
          </div>
        </GlassCard>
      </div>
    );
  }

  return (
    <div className="anim-rise max-w-3xl mx-auto" ref={topRef}>
      <PageTitle title="Agendar horário" subtitle="Escolha com calma — leva menos de um minuto." />
      <StepProgress steps={STEPS} current={step} />
      {error && <div className="mb-4"><Notice kind="error">{error}</Notice></div>}
      {conflict && step === 2 && <div className="mb-4"><Notice kind="error">{conflict}</Notice></div>}

      {step === 0 && (
        services.length ? (
          <div className="grid gap-4 sm:grid-cols-2">
            {services.map((s) => (
              <button key={String(s.id)} type="button" aria-pressed={service?.id === s.id}
                className="glass glass-hover text-left overflow-hidden cursor-pointer"
                style={service?.id === s.id ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 2px var(--accent)' } : undefined}
                onClick={() => { setService(s); setProfessional(null); setSlot(null); setPromotion(null); goStep(1); }}>
                {s.photoUrl && <img src={s.photoUrl} alt="" className="w-full h-32 object-cover" loading="lazy" />}
                <span className="block p-4">
                  <span className="font-semibold text-lg leading-snug flex items-center gap-2">
                    <Sparkles size={18} className="text-gold shrink-0" aria-hidden /> {s.name}
                  </span>
                  {s.description && <span className="text-muted text-sm mt-1 line-clamp-2 block">{s.description}</span>}
                  <span className="flex items-center justify-between mt-3">
                    <span className="text-gold font-bold text-lg">{s.priceCents === null ? 'valor a definir' : money(s.priceCents)}</span>
                    {s.durationMinutes ? (
                      <span className="text-muted text-sm inline-flex items-center gap-1">
                        <Clock size={15} aria-hidden /> {duration(s.durationMinutes)}
                      </span>
                    ) : null}
                  </span>
                </span>
              </button>
            ))}
          </div>
        ) : (
          <EmptyState title="Serviços em breve"
            text="O salão ainda não cadastrou os serviços para agendamento online. Fale com a gente pelo WhatsApp na tela de Ajuda." />
        )
      )}

      {step === 1 && service && (
        <div>
          <p className="text-muted mb-4">Quem vai cuidar de você em <strong className="text-gold">{service.name}</strong>?</p>
          {enabled.length ? (
            <div className="grid gap-4 grid-cols-2 lg:grid-cols-3">
              {enabled.length > 1 && (
                <button type="button" aria-pressed={professional === 'any'}
                  className="glass glass-hover p-5 text-center cursor-pointer"
                  style={professional === 'any' ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 2px var(--accent)' } : undefined}
                  onClick={() => { setProfessional('any'); setSlot(null); goStep(2); }}>
                  <span className="mx-auto gold-ring rounded-full w-[84px] h-[84px] flex items-center justify-center"
                    style={{ background: 'linear-gradient(135deg,#292929,#171717)' }}>
                    <Users className="text-gold" size={34} aria-hidden />
                  </span>
                  <span className="block font-semibold text-lg mt-3">Qualquer profissional</span>
                  <span className="text-muted text-sm block mt-1">O primeiro horário livre</span>
                </button>
              )}
              {enabled.map((p) => {
                const specs = Array.isArray(p.specialties) ? p.specialties.join(' • ') : (p.specialties ?? '');
                const price = priceFor(p);
                return (
                  <button key={String(p.id)} type="button" aria-pressed={professional !== 'any' && professional?.id === p.id}
                    className="glass glass-hover p-5 text-center cursor-pointer"
                    style={professional !== 'any' && professional?.id === p.id
                      ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 2px var(--accent)' } : undefined}
                    onClick={() => { setProfessional(p); setSlot(null); goStep(2); }}>
                    <span className="flex justify-center"><Avatar name={p.name} src={p.photoUrl} size={84} /></span>
                    <span className="block font-semibold text-lg mt-3">{p.name}</span>
                    {specs && <span className="text-gold text-sm block mt-1">{specs}</span>}
                    <span className="text-muted text-sm block mt-1">{price === null ? 'valor a definir' : money(price)}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <EmptyState title="Nenhuma profissional disponível"
              text="No momento nenhuma profissional está habilitada para este serviço no agendamento online. Tente outro serviço ou fale com o salão." />
          )}
          {!anyHasInfo && enabled.length > 0 && (
            <p className="text-muted text-sm mt-4">A disponibilidade real de cada profissional é confirmada na escolha do horário.</p>
          )}
        </div>
      )}

      {step === 2 && service && professional && (
        <div>
          <p className="text-muted mb-4">
            {service.name} com <strong className="text-gold">
              {professional === 'any' ? 'qualquer profissional' : professional.name}</strong> — escolha o dia e o horário livre.
          </p>
          <AvailabilityPicker serviceId={service.id} professionals={pickerPros}
            value={slot} onPick={setSlot} reloadSignal={reloadSignal} />
        </div>
      )}

      {step === 3 && service && slot && (
        <GlassCard className="glass-strong">
          <h3 className="text-xl font-bold mb-4 flex items-center gap-2">
            <Scissors className="text-gold" aria-hidden /> Confira seu momento
          </h3>
          <dl className="flex flex-col gap-3">
            <div className="flex justify-between gap-4"><dt className="text-muted">Serviço</dt><dd className="font-semibold text-right">{service.name}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-muted">Profissional</dt>
              <dd className="font-semibold text-right">{chosenProfessional?.name ?? slot.professionalName ?? 'A definir pelo salão'}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-muted">Data</dt>
              <dd className="font-semibold text-right capitalize">{dateLong(isoToDateISO(slot.startsAt))}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-muted">Horário</dt>
              <dd className="font-semibold text-right">{timeOf(slot.startsAt)}{slot.endsAt ? ` – ${timeOf(slot.endsAt)}` : ''}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-muted">Duração</dt>
              <dd className="font-semibold text-right">{duration(slot.durationMinutes ?? service.durationMinutes) || 'a confirmar'}</dd></div>
            {promotion && discountCentsFor(promotion.kind, promotion.value, priceFor(professional)) !== null && (
              <div className="flex justify-between gap-4">
                <dt className="text-muted">Desconto ({promotion.title || 'promoção'})</dt>
                <dd className="font-semibold text-right" style={{ color: 'var(--success)' }}>
                  − {money(discountCentsFor(promotion.kind, promotion.value, priceFor(professional)))}
                </dd>
              </div>
            )}
            <div className="flex justify-between gap-4 border-t pt-3" style={{ borderColor: 'var(--glass-border)' }}>
              <dt className="text-muted">Valor{promotion ? ' estimado com desconto' : ''}</dt>
              <dd className="font-bold text-lg text-gold text-right">
                {priceFor(professional) === null ? 'valor a definir no salão'
                  : money((priceFor(professional) ?? 0)
                      - (promotion ? (discountCentsFor(promotion.kind, promotion.value, priceFor(professional)) ?? 0) : 0))}
              </dd>
            </div>
          </dl>
          <div className="mt-5">
            <PromotionPicker serviceId={service.id} priceCents={priceFor(professional)}
              value={promotion} onChange={setPromotion} />
          </div>
          <div className="mt-5">
            <PackageCoverageNotice serviceId={service.id} />
          </div>
          <div className="mt-5">
            <CancellationFeeNotice servicePriceCents={priceFor(professional)} />
          </div>
          <div className="mt-5">
            <BookingAuthorizations draft={consentDraft} onChange={setConsentDraft}
              navigate={navigate} onNeedsPrompt={setNeedsConsentPrompt} />
          </div>
          <div className="mt-5">
            <AnamnesisBookingNotice navigate={navigate} />
          </div>
          <button type="button" className="btn-gold w-full mt-6 text-base" disabled={busy} onClick={() => void confirm()}>
            <CalendarCheck size={20} aria-hidden /> {busy ? 'Reservando seu horário…' : 'Confirmar agendamento'}
          </button>
        </GlassCard>
      )}

      {step > 0 && (
        <div className="flex gap-3 mt-6">
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => goStep(step - 1)}>
            <ArrowLeft size={18} aria-hidden /> Voltar
          </button>
          {step === 2 && (
            <button type="button" className="btn-gold flex-1" disabled={!slot} onClick={() => goStep(3)}>
              Revisar e confirmar <ArrowRight size={18} aria-hidden />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Fase 5: estado da anamnese na revisão/confirmação da reserva.
 * Nunca bloqueia o agendamento — só convida a preencher (2–3 minutos).
 */
function AnamnesisBookingNotice({ navigate, confirmed = false }: {
  navigate: Navigate; confirmed?: boolean;
}) {
  const anamnesis = useFetch(fetchMyAnamnesis);
  if (anamnesis.loading) {
    return (
      <Notice kind="info">
        <span className="inline-flex items-start gap-1.5">
          <ClipboardList size={16} aria-hidden className="mt-0.5 shrink-0" />
          Verificando sua ficha de anamnese…
        </span>
      </Notice>
    );
  }
  if (anamnesis.error || !anamnesis.data) {
    return (
      <div className="glass !rounded-2xl p-4">
        <p className="flex items-start gap-2">
          <ClipboardList size={19} aria-hidden className="text-gold shrink-0 mt-0.5" />
          <span>
            Não conseguimos verificar sua anamnese agora, mas isso <strong>não bloqueia sua reserva</strong>.
            Você pode preencher em “Minha anamnese” quando quiser — leva 2–3 minutos.
          </span>
        </p>
        <button type="button" className="btn-ghost mt-3.5 w-full sm:w-auto" onClick={() => navigate('anamnese')}>
          Abrir minha anamnese
        </button>
      </div>
    );
  }
  if (anamnesis.data.status.hasValid) {
    return (
      <p className="inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-bold border"
        style={{ color: 'var(--accent-ink)', borderColor: 'var(--accent)', background: 'rgba(197,161,91,.14)' }}>
        <CheckCircle2 size={17} aria-hidden /> Anamnese em dia
      </p>
    );
  }
  const expired = anamnesis.data.status.expired;
  return (
    <div className="glass-strong !rounded-2xl p-4 sm:p-5" style={{ borderColor: 'var(--accent)' }}>
      <p className="font-bold flex items-center gap-2 text-base">
        <ClipboardList size={20} aria-hidden className="text-gold shrink-0" />
        {expired ? 'Sua anamnese venceu — vamos renovar?' : 'Falta só sua anamnese'}
      </p>
      <p className="text-muted text-sm mt-1.5">
        É uma ficha curtinha (2–3 minutos) para a profissional cuidar de você com segurança.
        {confirmed
          ? ' Seu horário já está reservado — preencha agora e chegue tranquila.'
          : ' Ela não bloqueia esta reserva: você pode confirmar o horário e preencher em seguida.'}
      </p>
      <button type="button" className="btn-gold mt-3.5 w-full sm:w-auto" onClick={() => navigate('anamnese')}>
        <ClipboardList size={18} aria-hidden /> Preencher agora
      </button>
      {!confirmed && (
        <p className="text-muted text-xs mt-2.5">
          Atenção: ao sair agora, esta reserva ainda não estará confirmada e você precisará escolher o horário de novo ao voltar.
        </p>
      )}
    </div>
  );
}

/**
 * Fase 7: promoção elegível para o serviço na revisão da reserva.
 * Erro/sem promoção nunca bloqueia o agendamento. Promoção e desconto de
 * aniversário não acumulam — o servidor aplica o maior desconto.
 */
function PromotionPicker({ serviceId, priceCents, value, onChange }: {
  serviceId: Id; priceCents: number | null;
  value: Promotion | null; onChange: (p: Promotion | null) => void;
}) {
  const promos = useFetch(() => fetchPromotions(false));
  if (promos.loading) {
    return <p className="text-muted text-sm flex items-center gap-2">
      <BadgePercent size={16} className="text-gold" aria-hidden /> Verificando promoções para este serviço…</p>;
  }
  if (promos.error) {
    return (
      <Notice kind="info">
        Não conseguimos verificar as promoções agora ({promos.error}). Você pode confirmar a reserva
        normalmente, sem promoção.
      </Notice>
    );
  }
  const eligible = (promos.data ?? []).filter((p) => p.isActive
    && (p.serviceIds.length === 0 || p.serviceIds.some((id) => String(id) === String(serviceId))));
  if (!eligible.length) {
    return <p className="text-muted text-sm flex items-center gap-2">
      <BadgePercent size={16} className="text-gold" aria-hidden />
      Nenhuma promoção elegível para este serviço no momento.</p>;
  }
  const optionStyle = (active: boolean) => active
    ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 2px var(--accent)', background: 'rgba(197,161,91,.14)' }
    : { borderColor: 'var(--glass-border)', background: 'var(--glass-bg)' };
  return (
    <div>
      <p className="field-label flex items-center gap-2">
        <BadgePercent size={16} className="text-gold" aria-hidden /> Promoção
      </p>
      <div className="flex flex-col gap-2" role="radiogroup" aria-label="Promoção para esta reserva">
        <button type="button" role="radio" aria-checked={!value}
          className="rounded-2xl border px-4 py-3 text-left cursor-pointer min-h-11"
          style={optionStyle(!value)} onClick={() => onChange(null)}>
          <span className="font-medium">Sem promoção</span>
        </button>
        {eligible.map((p) => {
          const saving = discountCentsFor(p.kind, p.value, priceCents);
          const active = value?.id === p.id;
          return (
            <button key={String(p.id)} type="button" role="radio" aria-checked={active}
              className="rounded-2xl border px-4 py-3 text-left cursor-pointer min-h-11"
              style={optionStyle(active)} onClick={() => onChange(p)}>
              <span className="font-semibold">{p.title || 'Promoção'}</span>
              <span className="text-gold font-bold"> • {discountLabel(p.kind, p.value)}</span>
              {saving !== null && <span className="text-muted text-sm block">Você economiza {money(saving)} nesta reserva.</span>}
            </button>
          );
        })}
      </div>
      <p className="text-muted text-xs mt-2">
        Promoção e desconto de aniversário <strong>não acumulam</strong>: se você tiver os dois,
        vale o maior desconto, aplicado pelo salão na confirmação.
      </p>
    </div>
  );
}


/** Cobertura de pacote para o serviço escolhido (saldo real da API). */
function PackageCoverageNotice({ serviceId }: { serviceId: Id }) {
  const pkgs = useFetch(fetchMyPackages);
  if (pkgs.loading || pkgs.error || !pkgs.data) return null;
  const covering = pkgs.data
    .map((p) => ({ pkg: p, item: p.items.find((i) => String(i.serviceId) === String(serviceId)) }))
    .filter((x) => x.item);
  if (!covering.length) return null;
  const active = covering.find((x) => x.pkg.status === 'ativo' && (x.item?.remaining ?? 0) > 0);
  if (active) {
    return (
      <Notice kind="success">
        Vinculado ao seu pacote “{active.pkg.name}” — a sessão é debitada ao concluir o
        atendimento; saldo atual {active.item?.remaining} sessões deste serviço, sem pagar avulso.
      </Notice>
    );
  }
  return (
    <Notice kind="info">
      Seu pacote não cobre este agendamento agora (sem saldo, vencido ou aguardando pagamento
      presencial) — vale o preço avulso, pago presencialmente no salão, sem bloquear sua reserva.
      Você pode renovar em Pacotes quando quiser.
    </Notice>
  );
}
