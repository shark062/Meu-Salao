import { useState } from 'react';
import { CalendarCheck, CalendarClock, CalendarPlus, CalendarX, Clock, Scissors } from 'lucide-react';
import {
  ApiError, cancelMyAppointment, fetchMyAppointments, rescheduleMyAppointment,
  type Appointment, type Slot,
} from '../lib/api';
import { useAuth } from '../lib/auth';
import { dateLong, errMsg, isoToDateISO, money, timeOf, todayISO } from '../lib/format';
import {
  Avatar, ConfirmDialog, EmptyState, ErrorBox, GlassCard, Loading, Modal, Notice, PageTitle,
  StatusBadge, Tabs, TextField, useFetch, useToast,
} from '../components/ui';
import { AvailabilityPicker } from './Booking';
import { CancellationFeeBadge } from '../components/CancellationFee';
import type { Navigate } from './Home';

const ACTIVE = new Set(['aguardando_confirmacao', 'confirmado', 'em_andamento']);

function isUpcoming(a: Appointment): boolean {
  return ACTIVE.has(a.status) && isoToDateISO(a.startsAt) >= todayISO();
}

function AppointmentItem({ a, onCancel, onReschedule }: {
  a: Appointment;
  onCancel?: (a: Appointment) => void;
  onReschedule?: (a: Appointment) => void;
}) {
  const upcoming = isUpcoming(a);
  return (
    <GlassCard className="!p-4 sm:!p-5">
      <div className="flex items-start gap-4">
        <Avatar name={a.professionalName || a.serviceName} src={a.professionalPhotoUrl} size={52} />
        <div className="flex-1 min-w-0">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <h3 className="font-semibold text-lg leading-snug">{a.serviceName || 'Atendimento'}</h3>
            <StatusBadge status={a.status} />
          </div>
          <p className="text-muted text-sm mt-1 capitalize">
            {dateLong(isoToDateISO(a.startsAt))} às {timeOf(a.startsAt)}
            {a.endsAt ? ` – ${timeOf(a.endsAt)}` : ''}
          </p>
          {a.professionalName && (
            <p className="text-muted text-sm flex items-center gap-1.5 mt-0.5">
              <Scissors size={14} className="text-gold" aria-hidden /> {a.professionalName}
            </p>
          )}
          <p className="mt-1.5">
            <span className="text-gold font-bold">{a.priceCents === null ? 'valor a definir' : money(a.priceCents)}</span>
            {a.discountCents > 0 && <span className="text-muted text-sm"> • desconto de {money(a.discountCents)}</span>}
          </p>
          {a.status === 'cancelado' && a.cancelReason && (
            <p className="text-muted text-sm mt-1">Motivo: {a.cancelReason}</p>
          )}
          {a.notes && <p className="text-muted text-sm mt-1">{a.notes}</p>}
          <CancellationFeeBadge appointment={a} />
        </div>
      </div>
      {upcoming && (onCancel || onReschedule) && (
        <div className="flex flex-col sm:flex-row gap-2.5 mt-4">
          {onReschedule && (
            <button type="button" className="btn-ghost flex-1 !min-h-11" onClick={() => onReschedule(a)}>
              <CalendarClock size={18} aria-hidden /> Remarcar
            </button>
          )}
          {onCancel && (
            <button type="button" className="btn-ghost flex-1 !min-h-11" onClick={() => onCancel(a)}>
              <CalendarX size={18} aria-hidden /> Cancelar
            </button>
          )}
        </div>
      )}
    </GlassCard>
  );
}

/** Views cliente `meus-agendamentos` (initialTab="proximos") e `historico` ("historico"). */
export function MyAppointmentsPage({ navigate, initialTab = 'proximos' }: {
  navigate: Navigate; initialTab?: 'proximos' | 'historico';
}) {
  const { salon } = useAuth();
  const { toast, show } = useToast();
  const list = useFetch(fetchMyAppointments);
  const [tab, setTab] = useState<'proximos' | 'historico'>(initialTab);
  const [cancelling, setCancelling] = useState<Appointment | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [rescheduling, setRescheduling] = useState<Appointment | null>(null);
  const [newSlot, setNewSlot] = useState<Slot | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [reloadSignal, setReloadSignal] = useState(0);

  const all = list.data ?? [];
  const upcoming = all.filter(isUpcoming);
  const history = all.filter((a) => !isUpcoming(a)).reverse();
  const shown = tab === 'proximos' ? upcoming : history;

  async function doCancel() {
    if (!cancelling) return;
    setBusy(true); setActionError('');
    try {
      await cancelMyAppointment(cancelling.id, cancelReason.trim() || undefined);
      setCancelling(null); setCancelReason('');
      show('Agendamento cancelado. Esperamos você em breve!');
      list.reload();
    } catch (e) {
      setActionError(errMsg(e)); // política do backend, exibida como veio
    } finally { setBusy(false); }
  }

  async function doReschedule() {
    if (!rescheduling || !newSlot) return;
    setBusy(true); setActionError('');
    try {
      await rescheduleMyAppointment(rescheduling.id, newSlot.startsAt);
      setRescheduling(null); setNewSlot(null);
      show('Horário remarcado com sucesso!');
      list.reload();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setActionError(`${e.message} Atualizamos os horários livres — escolha outro.`);
        setNewSlot(null);
        setReloadSignal((n) => n + 1);
      } else {
        setActionError(errMsg(e));
      }
    } finally { setBusy(false); }
  }

  return (
    <div className="anim-rise max-w-3xl mx-auto">
      <PageTitle title={initialTab === 'historico' ? 'Histórico' : 'Meus agendamentos'}
        subtitle="Seus momentos de beleza, organizados para você." />
      <div className="mb-5">
        <Tabs label="Próximos ou histórico" value={tab} onChange={setTab} options={[
          { value: 'proximos', label: `Próximos${upcoming.length ? ` (${upcoming.length})` : ''}` },
          { value: 'historico', label: 'Histórico' },
        ]} />
      </div>

      {list.loading ? <Loading label="Carregando seus agendamentos…" />
        : list.error ? <ErrorBox message={list.error} onRetry={list.reload} />
        : shown.length ? (
          <div className="flex flex-col gap-4">
            {shown.map((a) => (
              <AppointmentItem key={String(a.id)} a={a}
                onCancel={tab === 'proximos' ? (x) => { setCancelling(x); setActionError(''); } : undefined}
                onReschedule={tab === 'proximos' ? (x) => { setRescheduling(x); setNewSlot(null); setActionError(''); } : undefined} />
            ))}
          </div>
        ) : (
          <div>
            <EmptyState
              title={tab === 'proximos' ? 'Nenhum horário marcado' : 'Nenhum atendimento ainda'}
              text={tab === 'proximos'
                ? 'Que tal reservar um momento só para você? Escolha o serviço, a profissional e o melhor horário.'
                : 'Seu histórico de beleza aparecerá aqui após o primeiro atendimento.'} />
            {tab === 'proximos' && (
              <button type="button" className="btn-gold w-full sm:w-auto mt-5" onClick={() => navigate('agendar')}>
                <CalendarPlus size={19} aria-hidden /> Agendar horário
              </button>
            )}
          </div>
        )}

      {cancelling && (
        <ConfirmDialog
          title="Cancelar agendamento?"
          text={`${cancelling.serviceName || 'Atendimento'} em ${dateLong(isoToDateISO(cancelling.startsAt))} às ${timeOf(cancelling.startsAt)}.`}
          confirmLabel="Sim, cancelar" danger busy={busy}
          onClose={() => setCancelling(null)} onConfirm={() => void doCancel()}>
          <div className="mt-4 flex flex-col gap-3">
            {salon.cancellationPolicy && <Notice kind="info">{salon.cancellationPolicy}</Notice>}
            {actionError && <Notice kind="error">{actionError}</Notice>}
            <TextField label="Motivo (opcional)" value={cancelReason} onChange={setCancelReason}
              placeholder="Conte para a gente, se quiser" />
          </div>
        </ConfirmDialog>
      )}

      {rescheduling && (
        <Modal title="Remarcar horário" onClose={() => setRescheduling(null)} wide>
          <p className="text-muted mb-4">
            <strong className="text-gold">{rescheduling.serviceName || 'Atendimento'}</strong>
            {rescheduling.professionalName ? ` com ${rescheduling.professionalName}` : ''} — escolha o novo dia e horário livre.
          </p>
          {actionError && <div className="mb-4"><Notice kind="error">{actionError}</Notice></div>}
          {rescheduling.serviceId !== null && rescheduling.professionalId !== null ? (
            <AvailabilityPicker
              serviceId={rescheduling.serviceId}
              professionals={[{ id: rescheduling.professionalId, name: rescheduling.professionalName }]}
              value={newSlot} onPick={setNewSlot} reloadSignal={reloadSignal} />
          ) : (
            <Notice kind="error">
              Não conseguimos identificar o serviço e a profissional deste agendamento para buscar horários.
              Fale com o salão para remarcar.
            </Notice>
          )}
          {newSlot && (
            <p className="mt-4 flex items-center gap-2">
              <Clock size={17} className="text-gold" aria-hidden />
              Novo horário: <strong className="capitalize">{dateLong(isoToDateISO(newSlot.startsAt))} às {timeOf(newSlot.startsAt)}</strong>
            </p>
          )}
          <div className="flex flex-col-reverse sm:flex-row gap-3 mt-6">
            <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={() => setRescheduling(null)}>Voltar</button>
            <button type="button" className="btn-gold flex-1" disabled={busy || !newSlot} onClick={() => void doReschedule()}>
              <CalendarCheck size={18} aria-hidden /> {busy ? 'Remarcando…' : 'Confirmar novo horário'}
            </button>
          </div>
        </Modal>
      )}
      {toast}
    </div>
  );
}

/** View cliente `historico`. */
export function HistoryPage({ navigate }: { navigate: Navigate }) {
  return <MyAppointmentsPage navigate={navigate} initialTab="historico" />;
}
