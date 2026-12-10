import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CalendarClock, CalendarOff, CalendarPlus, Check, ChevronLeft, ChevronRight, Clock,
  FileSignature, MessageCircle, Play, Scissors, Trash2, UserRound, X,
} from 'lucide-react';
import {
  createAdminAppointment, createScheduleBlock, deleteScheduleBlock,
  fetchAdminAgenda, fetchAdminClients, fetchAdminProfessionals, fetchAdminServices,
  fetchAvailability, fetchMyProfessional, fetchScheduleBlocks, patchAdminAppointment, setAdminAppointmentStatus,
  type Appointment, type ClientRecord, type ProfessionalFull, type ScheduleBlock, type ServiceFull, type Slot,
} from '../lib/api';
import {
  MONTHS_LONG, WEEKDAYS_LONG, WEEKDAYS_SHORT, addDaysISO, dateLong, dateShort, errMsg,
  isoToDateISO, isoToLocalInput, localInputToISO, maskPhone, mondayISO, monthRangeISO, money,
  timeOf, todayISO, weekdayOf,
} from '../lib/format';
import {
  Avatar, ConfirmDialog, EmptyState, ErrorBox, GlassCard, Loading, Modal, Notice, PageTitle,
  SearchInput, SelectField, SlotGrid, StatusBadge, Tabs, TextField, Toggle, slotKey, useToast,
} from '../components/ui';
import { FinalizeAppointmentModal } from './FinalizeAppointment';
import { CancellationFeeBadge, WaiveFeeButton } from '../components/CancellationFee';

type ViewMode = 'dia' | 'semana' | 'mes';

const STATUS_OPTIONS = [
  { value: '', label: 'Todos os status' },
  { value: 'aguardando_confirmacao', label: 'Aguardando confirmação' },
  { value: 'confirmado', label: 'Confirmado' },
  { value: 'em_andamento', label: 'Em andamento' },
  { value: 'concluido', label: 'Concluído' },
  { value: 'cancelado', label: 'Cancelado' },
  { value: 'nao_compareceu', label: 'Não compareceu' },
];
const BLOCK_KINDS = [
  { value: 'bloqueio', label: 'Bloqueio de horário' },
  { value: 'folga', label: 'Folga' },
  { value: 'ferias', label: 'Férias' },
  { value: 'pausa', label: 'Pausa' },
];
const blockKindLabel = (k: string) => BLOCK_KINDS.find((x) => x.value === k)?.label ?? k;

function rangeFor(mode: ViewMode, anchor: string): { fromDate: string; toDate: string; days: string[] } {
  if (mode === 'dia') return { fromDate: anchor, toDate: addDaysISO(anchor, 1), days: [anchor] };
  if (mode === 'semana') {
    const mon = mondayISO(anchor);
    return {
      fromDate: mon, toDate: addDaysISO(mon, 7),
      days: Array.from({ length: 7 }, (_, i) => addDaysISO(mon, i)),
    };
  }
  const [y, m] = anchor.split('-').map(Number);
  const { from, to } = monthRangeISO(y ?? 2000, (m ?? 1) - 1);
  const count = Number(to.slice(8, 10));
  return {
    fromDate: from, toDate: addDaysISO(to, 1),
    days: Array.from({ length: count }, (_, i) => addDaysISO(from, i)),
  };
}

/**
 * Agenda: admin vê a geral; profissional (scope='professional') vê só
 * a dela — o backend força o escopo, aqui a tela nem oferece o resto.
 * Agendamento manual existe nos dois escopos; cliente nunca vê.
 */
export function AgendaPage({ scope = 'admin' }: { scope?: 'admin' | 'professional' }) {
  const isProfessional = scope === 'professional';
  const { toast, show } = useToast();
  const [mode, setMode] = useState<ViewMode>('dia');
  const [anchor, setAnchor] = useState(todayISO());
  const [professionalId, setProfessionalId] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [status, setStatus] = useState('');

  const [appointments, setAppointments] = useState<Appointment[] | null>(null);
  const [blocks, setBlocks] = useState<ScheduleBlock[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [services, setServices] = useState<ServiceFull[]>([]);
  const [professionals, setProfessionals] = useState<ProfessionalFull[]>([]);
  const [busyId, setBusyId] = useState('');

  const [confirmAction, setConfirmAction] = useState<{ appt: Appointment; status: string; label: string } | null>(null);
  const [rescheduling, setRescheduling] = useState<Appointment | null>(null);
  const [rescheduleForm, setRescheduleForm] = useState({ startsAt: '', force: false });
  const [lateFor, setLateFor] = useState<Appointment | null>(null);
  const [lateMinutes, setLateMinutes] = useState('15');
  const [creating, setCreating] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const [deletingBlock, setDeletingBlock] = useState<ScheduleBlock | null>(null);
  const [finalizing, setFinalizing] = useState<Appointment | null>(null);
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(false);

  const range = useMemo(() => rangeFor(mode, anchor), [mode, anchor]);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    const from = `${range.fromDate}T00:00:00-03:00`;
    const to = `${range.toDate}T00:00:00-03:00`;
    try {
      const [agenda, blockList] = await Promise.all([
        fetchAdminAgenda({ from, to, professionalId, serviceId, status }),
        fetchScheduleBlocks({ from, to, professionalId }).catch(() => [] as ScheduleBlock[]),
      ]);
      setAppointments(agenda);
      setBlocks(blockList);
    } catch (e) {
      setError(errMsg(e));
    } finally { setLoading(false); }
  }, [range.fromDate, range.toDate, professionalId, serviceId, status]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (isProfessional) {
      fetchMyProfessional()
        .then((me) => {
          setServices(me.services);
          setProfessionals([{
            id: me.id, name: me.name, photoUrl: me.photoUrl, specialties: null,
            commissionPercent: null, isActive: true, notes: null,
            services: me.services.map((svc) => ({ serviceId: svc.id })),
            hasServiceInfo: me.services.length > 0,
          } as ProfessionalFull]);
          setProfessionalId(String(me.id));
        })
        .catch(() => { /* erro aparece ao tentar agendar */ });
      return;
    }
    Promise.allSettled([fetchAdminServices(), fetchAdminProfessionals()]).then(([s, p]) => {
      if (s.status === 'fulfilled') setServices(s.value.items);
      if (p.status === 'fulfilled') setProfessionals(p.value.items);
    });
  }, [isProfessional]);

  const byDay = useMemo(() => {
    const map = new Map<string, Appointment[]>();
    for (const a of appointments ?? []) {
      const day = isoToDateISO(a.startsAt);
      map.set(day, [...(map.get(day) ?? []), a]);
    }
    return map;
  }, [appointments]);
  const blocksByDay = useMemo(() => {
    const map = new Map<string, ScheduleBlock[]>();
    for (const b of blocks) {
      const day = isoToDateISO(b.startsAt);
      map.set(day, [...(map.get(day) ?? []), b]);
    }
    return map;
  }, [blocks]);

  function move(delta: number) {
    if (mode === 'dia') setAnchor(addDaysISO(anchor, delta));
    else if (mode === 'semana') setAnchor(addDaysISO(anchor, delta * 7));
    else {
      const [y, m] = anchor.split('-').map(Number);
      const d = new Date(Date.UTC(y ?? 2000, (m ?? 1) - 1 + delta, 1));
      setAnchor(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`);
    }
  }

  const periodLabel = mode === 'dia'
    ? dateLong(anchor)
    : mode === 'semana'
      ? `${dateShort(range.days[0] ?? '')} a ${dateShort(range.days[6] ?? '')}`
      : `${MONTHS_LONG[Number(anchor.slice(5, 7)) - 1]} de ${anchor.slice(0, 4)}`;

  async function changeStatus(appt: Appointment, next: string, success: string) {
    setBusyId(String(appt.id));
    try {
      await setAdminAppointmentStatus(appt.id, next);
      show(success);
      setConfirmAction(null);
      await load();
    } catch (e) {
      show(errMsg(e), 'error');
    } finally { setBusyId(''); }
  }

  async function doReschedule() {
    if (!rescheduling || !rescheduleForm.startsAt) return;
    setBusy(true); setActionError('');
    try {
      await patchAdminAppointment(rescheduling.id, {
        startsAt: localInputToISO(rescheduleForm.startsAt),
        ...(rescheduleForm.force ? { force: true } : {}),
      });
      show('Agendamento remarcado.');
      setRescheduling(null);
      await load();
    } catch (e) {
      setActionError(errMsg(e));
    } finally { setBusy(false); }
  }

  async function doLate() {
    if (!lateFor) return;
    const minutes = Number(lateMinutes);
    if (!Number.isInteger(minutes) || minutes <= 0) {
      setActionError('Informe o atraso em minutos (número inteiro maior que zero).');
      return;
    }
    setBusy(true); setActionError('');
    try {
      await patchAdminAppointment(lateFor.id, { lateMinutes: minutes });
      show(`Atraso de ${minutes} min registrado.`);
      setLateFor(null);
      await load();
    } catch (e) {
      setActionError(errMsg(e));
    } finally { setBusy(false); }
  }

  return (
    <div className="anim-rise">
      <PageTitle title={isProfessional ? 'Minha agenda' : 'Agenda geral'}
        subtitle={isProfessional
          ? 'Seus atendimentos e agendamento manual para as suas clientes.'
          : 'Atendimentos, encaixes e bloqueios do salão.'} />

      <div className="flex flex-col gap-3 mb-5">
        <div className="flex flex-col lg:flex-row gap-3 lg:items-center">
          <div className="lg:w-80">
            <Tabs label="Visão da agenda" value={mode} onChange={setMode} options={[
              { value: 'dia', label: 'Dia' },
              { value: 'semana', label: 'Semana' },
              { value: 'mes', label: 'Mês' },
            ]} />
          </div>
          <div className="flex items-center gap-2 flex-1">
            <button type="button" aria-label="Período anterior" className="btn-ghost !min-h-11 !px-3" onClick={() => move(-1)}>
              <ChevronLeft size={19} aria-hidden />
            </button>
            <p className="font-display font-bold text-lg capitalize flex-1 text-center lg:text-left">{periodLabel}</p>
            <button type="button" className="btn-ghost !min-h-11" onClick={() => setAnchor(todayISO())}>Hoje</button>
            <button type="button" aria-label="Próximo período" className="btn-ghost !min-h-11 !px-3" onClick={() => move(1)}>
              <ChevronRight size={19} aria-hidden />
            </button>
          </div>
        </div>
        <div className={`grid gap-3 ${isProfessional ? 'sm:grid-cols-2' : 'sm:grid-cols-3'}`}>
          {!isProfessional && (
            <SelectField label="Profissional" value={professionalId} onChange={setProfessionalId}
              options={[{ value: '', label: 'Todas as profissionais' },
                ...professionals.map((p) => ({ value: String(p.id), label: p.name }))]} />
          )}
          <SelectField label="Serviço" value={serviceId} onChange={setServiceId}
            options={[{ value: '', label: 'Todos os serviços' },
              ...services.map((s) => ({ value: String(s.id), label: s.name }))]} />
          <SelectField label="Status" value={status} onChange={setStatus} options={STATUS_OPTIONS} />
        </div>
        <div className="flex flex-col sm:flex-row gap-3">
          <button type="button" className="btn-gold flex-1" onClick={() => { setCreating(true); setActionError(''); }}>
            <CalendarPlus size={19} aria-hidden /> Novo agendamento manual
          </button>
          {!isProfessional && (
            <button type="button" className="btn-ghost flex-1" onClick={() => { setBlocking(true); setActionError(''); }}>
              <CalendarOff size={19} aria-hidden /> Bloquear horário / folga
            </button>
          )}
        </div>
      </div>

      {loading ? <Loading label="Carregando agenda…" />
        : error ? <ErrorBox message={error} onRetry={() => void load()} />
        : mode === 'mes' ? (
          <MonthOverview days={range.days} byDay={byDay} blocksByDay={blocksByDay}
            onPickDay={(d) => { setAnchor(d); setMode('dia'); }} />
        ) : (
          <div className={mode === 'semana' ? 'grid gap-5 lg:grid-cols-7 lg:gap-3 items-start' : 'flex flex-col gap-5'}>
            {range.days.map((day) => {
              const dayAppts = byDay.get(day) ?? [];
              const dayBlocks = blocksByDay.get(day) ?? [];
              if (mode === 'semana' && !dayAppts.length && !dayBlocks.length) {
                return (
                  <section key={day} aria-label={dateLong(day)} className="glass !p-3 opacity-70">
                    <h3 className="font-bold capitalize text-sm">
                      {WEEKDAYS_SHORT[weekdayOf(day)]} {dateShort(day)}
                      {day === todayISO() && <span className="text-gold"> • hoje</span>}
                    </h3>
                    <p className="text-muted text-xs mt-1">Sem atendimentos</p>
                  </section>
                );
              }
              return (
                <section key={day} aria-label={dateLong(day)} className={mode === 'semana' ? 'min-w-0' : ''}>
                  <h3 className="font-bold text-lg capitalize mb-3">
                    {mode === 'semana' ? `${WEEKDAYS_LONG[weekdayOf(day)]} ${dateShort(day)}` : dateLong(day)}
                    {day === todayISO() && <span className="text-gold text-sm"> • hoje</span>}
                    <span className="text-muted text-sm font-normal"> • {dayAppts.length} atendimento{dayAppts.length === 1 ? '' : 's'}</span>
                  </h3>
                  {dayBlocks.map((b) => (
                    <div key={String(b.id)} className="glass !p-3.5 mb-3 flex items-center gap-3"
                      style={{ borderStyle: 'dashed' }}>
                      <CalendarOff className="text-gold shrink-0" size={19} aria-hidden />
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold text-sm">{blockKindLabel(b.kind)}
                          {b.professionalName ? ` — ${b.professionalName}` : b.professionalId === null ? ' — salão inteiro' : ''}
                        </p>
                        <p className="text-muted text-xs">
                          {timeOf(b.startsAt)} até {isoToDateISO(b.endsAt) !== day ? `${dateShort(isoToDateISO(b.endsAt))} ` : ''}{timeOf(b.endsAt)}
                          {b.reason ? ` • ${b.reason}` : ''}
                        </p>
                      </div>
                      <button type="button" className="btn-ghost !min-h-11 !px-2.5 shrink-0"
                        aria-label="Remover bloqueio" onClick={() => setDeletingBlock(b)}>
                        <Trash2 size={15} aria-hidden />
                      </button>
                    </div>
                  ))}
                  {dayAppts.length ? (
                    <div className="flex flex-col gap-3">
                      {dayAppts.map((a) => (
                        <AppointmentAdminCard key={String(a.id)} a={a} compact={mode === 'semana'}
                          canWaiveFee={!isProfessional}
                          busy={busyId === String(a.id)}
                          onStatus={(next, label, confirm) => {
                            if (confirm) setConfirmAction({ appt: a, status: next, label });
                            else void changeStatus(a, next, label);
                          }}
                          onReschedule={() => {
                            setRescheduling(a); setActionError('');
                            setRescheduleForm({ startsAt: isoToLocalInput(a.startsAt), force: false });
                          }}
                          onLate={() => { setLateFor(a); setLateMinutes('15'); setActionError(''); }}
                          onFinalize={() => setFinalizing(a)}
                          onFeeWaived={() => { show('Taxa isentada com motivo registrado.'); void load(); }} />
                      ))}
                    </div>
                  ) : (
                    <EmptyState title="Nenhum atendimento"
                      text="Nada marcado neste dia com os filtros atuais. Use Novo agendamento manual para marcar para uma cliente." />
                  )}
                </section>
              );
            })}
          </div>
        )}

      {confirmAction && (
        <ConfirmDialog
          title={`${confirmAction.label}?`}
          text={`${confirmAction.appt.clientName || 'Cliente'} — ${confirmAction.appt.serviceName || 'atendimento'} às ${timeOf(confirmAction.appt.startsAt)}.`}
          confirmLabel={confirmAction.label} danger busy={busyId !== ''}
          onClose={() => setConfirmAction(null)}
          onConfirm={() => void changeStatus(confirmAction.appt, confirmAction.status, 'Status atualizado.')} />
      )}

      {rescheduling && (
        <Modal title="Remarcar atendimento" onClose={() => setRescheduling(null)}>
          <p className="text-muted mb-4">
            {rescheduling.clientName || 'Cliente'} — {rescheduling.serviceName || 'atendimento'}
            {rescheduling.professionalName ? ` com ${rescheduling.professionalName}` : ''}.
          </p>
          {actionError && <div className="mb-4"><Notice kind="error">{actionError}</Notice></div>}
          <div className="flex flex-col gap-4">
            <TextField label="Novo dia e horário" type="datetime-local" required
              value={rescheduleForm.startsAt}
              onChange={(startsAt) => setRescheduleForm({ ...rescheduleForm, startsAt })} />
            <Toggle label="Encaixe (permitir mesmo se houver conflito)" checked={rescheduleForm.force}
              onChange={(force) => setRescheduleForm({ ...rescheduleForm, force })} />
            <div className="flex flex-col-reverse sm:flex-row gap-3">
              <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={() => setRescheduling(null)}>Voltar</button>
              <button type="button" className="btn-gold flex-1" disabled={busy || !rescheduleForm.startsAt}
                onClick={() => void doReschedule()}>
                {busy ? 'Remarcando…' : 'Confirmar novo horário'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {lateFor && (
        <Modal title="Registrar atraso" onClose={() => setLateFor(null)}>
          <p className="text-muted mb-4">
            {lateFor.clientName || 'Cliente'} tinha horário às {timeOf(lateFor.startsAt)}.
          </p>
          {actionError && <div className="mb-4"><Notice kind="error">{actionError}</Notice></div>}
          <div className="flex flex-col gap-4">
            <TextField label="Atraso (minutos)" type="number" inputMode="numeric" required
              value={lateMinutes} onChange={setLateMinutes} />
            <div className="flex flex-col-reverse sm:flex-row gap-3">
              <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={() => setLateFor(null)}>Voltar</button>
              <button type="button" className="btn-gold flex-1" disabled={busy} onClick={() => void doLate()}>
                <Clock size={18} aria-hidden /> {busy ? 'Registrando…' : 'Registrar atraso'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {finalizing && (
        <FinalizeAppointmentModal appointment={finalizing}
          onClose={() => setFinalizing(null)}
          onDone={async () => { setFinalizing(null); show('Atendimento finalizado e documento assinado.'); await load(); }} />
      )}

      {creating && (
        <NewAppointmentModal services={services} professionals={professionals}
          fixedProfessionalId={isProfessional ? professionalId : undefined}
          initialDate={anchor}
          onClose={() => setCreating(false)}
          onCreated={async () => { setCreating(false); show('Agendamento criado.'); await load(); }} />
      )}

      {blocking && (
        <NewBlockModal professionals={professionals} initialDate={anchor}
          onClose={() => setBlocking(false)}
          onCreated={async () => { setBlocking(false); show('Bloqueio registrado.'); await load(); }} />
      )}

      {deletingBlock && (
        <ConfirmDialog title="Remover bloqueio?" danger busy={busy}
          text={`${blockKindLabel(deletingBlock.kind)}${deletingBlock.professionalName ? ` de ${deletingBlock.professionalName}` : ''} — o período volta a ficar livre.`}
          confirmLabel="Sim, remover"
          onClose={() => setDeletingBlock(null)}
          onConfirm={() => void (async () => {
            setBusy(true);
            try {
              await deleteScheduleBlock(deletingBlock.id);
              show('Bloqueio removido.');
              setDeletingBlock(null);
              await load();
            } catch (e) { show(errMsg(e), 'error'); } finally { setBusy(false); }
          })()} />
      )}
      {toast}
    </div>
  );
}

function MonthOverview({ days, byDay, blocksByDay, onPickDay }: {
  days: string[];
  byDay: Map<string, Appointment[]>;
  blocksByDay: Map<string, ScheduleBlock[]>;
  onPickDay: (day: string) => void;
}) {
  const first = days[0] ?? todayISO();
  const blanks = weekdayOf(first);
  return (
    <div className="glass p-4 sm:p-5">
      <div className="grid grid-cols-7 gap-1.5 text-center">
        {WEEKDAYS_SHORT.map((d) => (
          <span key={d} className="text-muted text-xs font-semibold uppercase py-1" aria-hidden>{d}</span>
        ))}
        {Array.from({ length: blanks }, (_, i) => <span key={`b-${i}`} aria-hidden />)}
        {days.map((day) => {
          const count = byDay.get(day)?.length ?? 0;
          const hasBlock = (blocksByDay.get(day)?.length ?? 0) > 0;
          const isToday = day === todayISO();
          return (
            <button key={day} type="button" onClick={() => onPickDay(day)}
              aria-label={`${dateLong(day)}: ${count} atendimento${count === 1 ? '' : 's'}${hasBlock ? ', com bloqueio' : ''}`}
              className="min-h-16 sm:min-h-20 rounded-xl border p-1.5 text-left cursor-pointer transition-all hover:-translate-y-0.5"
              style={{
                borderColor: isToday ? 'var(--accent)' : 'var(--glass-border)',
                background: isToday ? 'rgba(197,161,91,.16)' : 'var(--glass-bg)',
              }}>
              <span className={`font-bold ${isToday ? 'text-gold' : ''}`}>{Number(day.slice(8, 10))}</span>
              {count > 0 && (
                <span className="block text-[11px] sm:text-xs font-semibold mt-0.5" style={{ color: 'var(--accent-ink)' }}>
                  {count} atend.
                </span>
              )}
              {hasBlock && <span className="block text-[11px] text-muted">bloqueio</span>}
            </button>
          );
        })}
      </div>
      <p className="text-muted text-xs mt-3 text-center">Toque em um dia para ver os atendimentos.</p>
    </div>
  );
}

function AppointmentAdminCard({ a, compact, busy, canWaiveFee = true, onStatus, onReschedule, onLate, onFinalize, onFeeWaived }: {
  a: Appointment; compact: boolean; busy: boolean; canWaiveFee?: boolean;
  onStatus: (status: string, label: string, confirm: boolean) => void;
  onReschedule: () => void; onLate: () => void; onFinalize: () => void;
  onFeeWaived: () => void;
}) {
  const whatsapp = a.clientPhone.replace(/\D/g, '');
  const actions: { label: string; icon: typeof Check; run: () => void; primary?: boolean }[] = [];
  if (a.status === 'aguardando_confirmacao') {
    actions.push({ label: 'Confirmar', icon: Check, primary: true, run: () => onStatus('confirmado', 'Agendamento confirmado.', false) });
  }
  if (a.status === 'confirmado') {
    actions.push({ label: 'Iniciar', icon: Play, primary: true, run: () => onStatus('em_andamento', 'Atendimento iniciado.', false) });
  }
  if (a.status === 'em_andamento') {
    actions.push({ label: 'Concluir', icon: Check, primary: true, run: () => onStatus('concluido', 'Atendimento concluído.', false) });
  }
  if (a.status === 'aguardando_confirmacao' || a.status === 'confirmado') {
    actions.push({ label: 'Remarcar', icon: CalendarClock, run: onReschedule });
    actions.push({ label: 'Atraso', icon: Clock, run: onLate });
    actions.push({ label: 'Não compareceu', icon: UserRound, run: () => onStatus('nao_compareceu', 'Marcar como não compareceu', true) });
    actions.push({ label: 'Cancelar', icon: X, run: () => onStatus('cancelado', 'Cancelar agendamento', true) });
  }
  if (a.status === 'em_andamento') {
    actions.push({ label: 'Atraso', icon: Clock, run: onLate });
  }
  if (a.status === 'em_andamento' || a.status === 'concluido') {
    actions.push({ label: 'Finalizar e assinar', icon: FileSignature, run: onFinalize });
  }

  return (
    <GlassCard className="!p-4">
      <div className="flex items-start gap-3">
        <div className="text-center shrink-0 w-14">
          <p className="font-bold text-lg leading-tight text-gold">{timeOf(a.startsAt)}</p>
          {a.endsAt && <p className="text-muted text-xs">até {timeOf(a.endsAt)}</p>}
        </div>
        <Avatar name={a.professionalName || a.clientName} src={a.professionalPhotoUrl} size={compact ? 38 : 46} />
        <div className="flex-1 min-w-0">
          <p className="font-semibold leading-snug truncate">{a.clientName || 'Cliente'}</p>
          <p className="text-muted text-sm truncate">
            {a.serviceName || 'Atendimento'}{a.professionalName ? ` • ${a.professionalName}` : ''}
          </p>
          <div className="flex items-center gap-2 mt-1.5 flex-wrap">
            <StatusBadge status={a.status} />
            <span className="text-gold font-bold text-sm">
              {a.priceCents === null ? 'valor a definir' : money(a.priceCents)}
            </span>
            {a.lateMinutes ? <span className="text-sm" style={{ color: 'var(--danger)' }}>atraso {a.lateMinutes} min</span> : null}
          </div>
          {a.notes && <p className="text-muted text-sm mt-1">{a.notes}</p>}
          {a.status === 'cancelado' && a.cancelReason && (
            <p className="text-muted text-sm mt-1">Motivo: {a.cancelReason}</p>
          )}
          <CancellationFeeBadge appointment={a} />
          {canWaiveFee && (
            <div className="mt-2">
              <WaiveFeeButton appointment={a} onDone={onFeeWaived} />
            </div>
          )}
        </div>
        {whatsapp && (
          <a className="btn-ghost !min-h-11 !px-2.5 shrink-0" target="_blank" rel="noreferrer"
            aria-label={`WhatsApp de ${a.clientName || 'cliente'}`}
            href={`https://wa.me/${whatsapp.startsWith('55') ? whatsapp : `55${whatsapp}`}`}>
            <MessageCircle size={17} aria-hidden />
          </a>
        )}
      </div>
      {actions.length > 0 && (
        <div className="flex flex-wrap gap-2 mt-3.5">
          {actions.map((action) => (
            <button key={action.label} type="button" disabled={busy}
              className={`${action.primary ? 'btn-gold' : 'btn-ghost'} !min-h-11 !py-1.5 !px-3.5 text-sm flex-1 basis-[30%]`}
              onClick={action.run}>
              <action.icon size={15} aria-hidden /> {action.label}
            </button>
          ))}
        </div>
      )}
    </GlassCard>
  );
}

/**
 * Agendamento manual do admin: para cliente que não usa o celular.
 * Busca cliente existente OU cadastra nova na hora (nome + WhatsApp,
 * e-mail opcional p/ vínculo futuro) e marca em horário livre real
 * (mesma engine de disponibilidade/anti-conflito da reserva online).
 * Encaixe (force) continua existindo: horário livre digitado, mas
 * conflito com outro atendimento segue recusado pelo backend.
 * Cliente nova + agendamento nascem numa transação só (newClient).
 */
function NewAppointmentModal({ services, professionals, fixedProfessionalId, initialDate, onClose, onCreated }: {
  services: ServiceFull[]; professionals: ProfessionalFull[];
  /** Profissional logada: agenda só na própria agenda, sem escolha. */
  fixedProfessionalId?: string;
  initialDate: string;
  onClose: () => void; onCreated: () => Promise<void>;
}) {
  const [clientMode, setClientMode] = useState<'existente' | 'nova'>('existente');
  const [clientSearch, setClientSearch] = useState('');
  const [clients, setClients] = useState<ClientRecord[]>([]);
  const [clientId, setClientId] = useState('');
  const [newClient, setNewClient] = useState({ name: '', phone: '', email: '' });
  const [serviceId, setServiceId] = useState('');
  const [professionalId, setProfessionalId] = useState(fixedProfessionalId ?? '');
  const [date, setDate] = useState(initialDate >= todayISO() ? initialDate : todayISO());
  const [slots, setSlots] = useState<Slot[] | null>(null);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsError, setSlotsError] = useState('');
  const [slot, setSlot] = useState<Slot | null>(null);
  const [force, setForce] = useState(false);
  const [forceStartsAt, setForceStartsAt] = useState(`${initialDate}T09:00`);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const id = window.setTimeout(() => {
      fetchAdminClients(clientSearch, 1)
        .then((r) => setClients(r.items))
        .catch(() => setClients([]));
    }, 300);
    return () => window.clearTimeout(id);
  }, [clientSearch]);

  // Horários livres reais do dia (grade + bloqueios + conflitos).
  useEffect(() => {
    setSlot(null);
    if (force || !serviceId || !professionalId || !date) { setSlots(null); return; }
    let cancelled = false;
    setSlotsLoading(true); setSlotsError('');
    fetchAvailability(serviceId, professionalId, date)
      .then((list) => { if (!cancelled) setSlots(list); })
      .catch((e) => { if (!cancelled) { setSlots(null); setSlotsError(errMsg(e)); } })
      .finally(() => { if (!cancelled) setSlotsLoading(false); });
    return () => { cancelled = true; };
  }, [force, serviceId, professionalId, date]);

  const service = services.find((s) => String(s.id) === serviceId);
  const anyHasInfo = professionals.some((p) => p.hasServiceInfo);
  const enabledPros = service && anyHasInfo
    ? professionals.filter((p) => p.services.some((l) => String(l.serviceId) === String(service.id)))
    : professionals;
  const priceCents = slot?.priceCents ?? service?.priceCents ?? null;

  async function submit() {
    setError('');
    if (clientMode === 'existente' && !clientId) { setError('Escolha a cliente.'); return; }
    if (clientMode === 'nova' && newClient.name.trim().length < 2) { setError('Informe o nome da nova cliente.'); return; }
    if (clientMode === 'nova' && newClient.phone.replace(/\D/g, '').length < 10) {
      setError('Informe o WhatsApp da nova cliente com DDD.'); return;
    }
    if (!serviceId) { setError('Escolha o serviço.'); return; }
    if (!professionalId) { setError('Escolha a profissional.'); return; }
    if (!force && !slot) { setError('Escolha um horário livre.'); return; }
    if (force && !forceStartsAt) { setError('Informe o dia e o horário do encaixe.'); return; }
    setBusy(true);
    try {
      await createAdminAppointment({
        ...(clientMode === 'nova'
          ? {
              newClient: {
                name: newClient.name.trim(),
                whatsapp: newClient.phone.trim(),
                ...(newClient.email.trim() ? { email: newClient.email.trim() } : {}),
              },
            }
          : { clientId }),
        serviceId,
        professionalId,
        startsAt: force ? localInputToISO(forceStartsAt) : slot!.startsAt,
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        ...(force ? { force: true } : {}),
      });
      await onCreated();
    } catch (e) {
      setError(errMsg(e));
    } finally { setBusy(false); }
  }

  return (
    <Modal wide title="Novo agendamento manual" onClose={onClose}>
      <form noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }} className="flex flex-col gap-4">
        <p className="text-muted text-sm">
          Para cliente nova ou que não mexe com celular: você marca por ela aqui,
          no horário livre de verdade da agenda.
        </p>
        {error && <Notice kind="error">{error}</Notice>}
        <Tabs label="Cliente existente ou nova" value={clientMode} onChange={setClientMode} options={[
          { value: 'existente', label: 'Cliente cadastrada' },
          { value: 'nova', label: 'Cliente nova' },
        ]} />
        {clientMode === 'existente' ? (
          <>
            <SearchInput value={clientSearch} onChange={setClientSearch} label="Buscar cliente por nome, WhatsApp ou e-mail" />
            <SelectField label="Cliente" required value={clientId} onChange={setClientId}
              options={[
                { value: '', label: clients.length ? 'Escolha a cliente…' : 'Nenhuma cliente encontrada' },
                ...clients.filter((c) => c.id !== null).map((c) => ({
                  value: String(c.id),
                  label: `${c.name}${c.whatsapp || c.phone ? ` • ${maskPhone(c.whatsapp || c.phone)}` : ''}${c.userId ? '' : ' • sem conta no app'}`,
                })),
              ]} />
          </>
        ) : (
          <>
            <div className="grid sm:grid-cols-2 gap-3">
              <TextField label="Nome da cliente" required value={newClient.name}
                onChange={(name) => setNewClient({ ...newClient, name })} />
              <TextField label="WhatsApp (com DDD)" type="tel" inputMode="tel" required value={newClient.phone}
                onChange={(v) => setNewClient({ ...newClient, phone: maskPhone(v) })}
                placeholder="(00) 00000-0000" />
            </div>
            <TextField label="E-mail (opcional)" type="email" inputMode="email" value={newClient.email}
              onChange={(email) => setNewClient({ ...newClient, email })}
              hint="Se ela se cadastrar no app depois com este mesmo e-mail, a conta dela herda este histórico automaticamente." />
          </>
        )}
        <div className="grid sm:grid-cols-2 gap-3">
          <SelectField label="Serviço" required value={serviceId}
            onChange={(v) => { setServiceId(v); if (!fixedProfessionalId) setProfessionalId(''); }}
            options={[
              { value: '', label: 'Escolha o serviço…' },
              ...services.filter((s) => s.isActive).map((s) => ({
                value: String(s.id),
                label: `${s.name} — ${s.priceCents === null ? 'valor a definir' : money(s.priceCents)}`,
              })),
            ]} />
          {fixedProfessionalId ? (
            <div>
              <p className="field-label">Profissional</p>
              <p className="input-glass flex items-center">
                {professionals.find((p) => String(p.id) === fixedProfessionalId)?.name ?? 'Você'}
                <span className="text-muted text-sm">&nbsp;(sua agenda)</span>
              </p>
            </div>
          ) : (
            <SelectField label="Profissional" required value={professionalId} onChange={setProfessionalId}
              options={[
                { value: '', label: serviceId && !enabledPros.length ? 'Nenhuma habilitada neste serviço' : 'Escolha a profissional…' },
                ...enabledPros.filter((p) => p.isActive).map((p) => ({ value: String(p.id), label: p.name })),
              ]} />
          )}
        </div>
        {service && (
          <p className="text-sm">
            <span className="text-muted">Valor do atendimento: </span>
            <strong className="text-gold">{priceCents === null ? 'a definir' : money(priceCents)}</strong>
            {service.durationMinutes ? <span className="text-muted"> • duração prevista {service.durationMinutes} min</span> : null}
          </p>
        )}
        <Toggle label="Encaixe (horário fora da grade; conflito com outro atendimento continua barrado)"
          checked={force} onChange={setForce} />
        {force ? (
          <TextField label="Dia e horário do encaixe" type="datetime-local" required
            value={forceStartsAt} onChange={setForceStartsAt} />
        ) : (
          <>
            <TextField label="Dia" type="date" required value={date} onChange={setDate} />
            {!serviceId || !professionalId ? (
              <p className="text-muted text-sm">Escolha serviço e profissional para ver os horários livres do dia.</p>
            ) : slotsLoading ? (
              <Loading label="Buscando horários livres…" />
            ) : slotsError ? (
              <Notice kind="error">{slotsError}</Notice>
            ) : slots && slots.length ? (
              <div>
                <p className="field-label">Horários livres</p>
                <SlotGrid slots={slots} value={slot ? slotKey(slot) : ''} onSelect={setSlot} />
              </div>
            ) : (
              <Notice kind="info">Nenhum horário livre neste dia para esta profissional. Tente outro dia ou use o encaixe.</Notice>
            )}
          </>
        )}
        <TextField label="Observações (opcional)" rows={2} value={notes} onChange={setNotes} />
        <div className="flex flex-col-reverse sm:flex-row gap-3">
          <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={onClose}>Cancelar</button>
          <button type="submit" className="btn-gold flex-1" disabled={busy}>
            <Scissors size={18} aria-hidden /> {busy ? 'Agendando…' : 'Agendar manualmente'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function NewBlockModal({ professionals, initialDate, onClose, onCreated }: {
  professionals: ProfessionalFull[]; initialDate: string;
  onClose: () => void; onCreated: () => Promise<void>;
}) {
  const [form, setForm] = useState({
    professionalId: '', kind: 'bloqueio',
    startsAt: `${initialDate}T09:00`, endsAt: `${initialDate}T18:00`, reason: '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    setError('');
    if (!form.startsAt || !form.endsAt) { setError('Informe início e fim.'); return; }
    if (form.endsAt <= form.startsAt) { setError('O fim precisa ser depois do início.'); return; }
    setBusy(true);
    try {
      await createScheduleBlock({
        professionalId: form.professionalId || null,
        startsAt: localInputToISO(form.startsAt),
        endsAt: localInputToISO(form.endsAt),
        kind: form.kind,
        reason: form.reason.trim() || undefined,
      });
      await onCreated();
    } catch (e) {
      setError(errMsg(e));
    } finally { setBusy(false); }
  }

  return (
    <Modal title="Bloquear horário / folga / férias" onClose={onClose}>
      <form noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }} className="flex flex-col gap-4">
        {error && <Notice kind="error">{error}</Notice>}
        <SelectField label="Profissional" value={form.professionalId}
          onChange={(professionalId) => setForm({ ...form, professionalId })}
          options={[
            { value: '', label: 'Salão inteiro' },
            ...professionals.map((p) => ({ value: String(p.id), label: p.name })),
          ]} />
        <SelectField label="Tipo" value={form.kind} options={BLOCK_KINDS}
          onChange={(kind) => setForm({ ...form, kind })} />
        <div className="grid sm:grid-cols-2 gap-3">
          <TextField label="Início" type="datetime-local" required value={form.startsAt}
            onChange={(startsAt) => setForm({ ...form, startsAt })} />
          <TextField label="Fim" type="datetime-local" required value={form.endsAt}
            onChange={(endsAt) => setForm({ ...form, endsAt })} />
        </div>
        <TextField label="Motivo (opcional)" value={form.reason}
          onChange={(reason) => setForm({ ...form, reason })} />
        <div className="flex flex-col-reverse sm:flex-row gap-3">
          <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={onClose}>Cancelar</button>
          <button type="submit" className="btn-gold flex-1" disabled={busy}>
            <CalendarOff size={18} aria-hidden /> {busy ? 'Bloqueando…' : 'Bloquear período'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
