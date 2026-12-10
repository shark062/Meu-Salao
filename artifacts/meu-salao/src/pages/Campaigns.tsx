import { useState } from 'react';
import {
  BadgePercent, CalendarPlus, Check, Gift, Pencil, Plus, Scale, Ticket, Trash2, Trophy, Users, X,
} from 'lucide-react';
import {
  createPromotion, createRaffle, deletePromotion, deleteRaffle, drawRaffle, enterRaffle,
  fetchMyRaffleEntries, fetchPromotions, fetchRaffleEntries, fetchRaffleWinners, fetchRaffles, fetchServices,
  leaveRaffle, updatePromotion, updateRaffle,
  type DiscountKind, type Id, type Promotion, type PromotionAnnouncement,
  type PromotionInput, type Raffle, type RaffleInput,
} from '../lib/api';
import {
  centsToInput, dateTime, discountLabel, errMsg, isoToLocalInput, localInputToISO,
  parseMoneyInput,
} from '../lib/format';
import {
  ConfirmDialog, EmptyState, ErrorBox, GlassCard, Loading, Modal, Notice, PageTitle,
  SelectField, TextField, Toggle, useFetch, useToast,
} from '../components/ui';
import type { Navigate } from './Home';

/** Aviso legal brasileiro exibido em toda tela de sorteio. */
export function RaffleLegalNotice() {
  return (
    <div className="glass !rounded-2xl p-4 flex gap-3" role="note">
      <Scale className="text-gold shrink-0 mt-0.5" size={20} aria-hidden />
      <p className="text-sm text-muted">
        <strong>Aviso legal:</strong> sorteios e promoções comerciais no Brasil podem depender de
        autorização prévia do órgão competente (Secretaria de Prêmios e Apostas do Ministério da
        Fazenda — SPA/MF, nos termos da Lei nº 5.768/1971 e normas vigentes) e de regulamento próprio
        com período, prêmio e forma de apuração. A participação aqui é gratuita e não exige compra.
        Antes de divulgar um sorteio, confirme a legislação aplicável e, se necessário, busque
        orientação jurídica — este aviso não substitui essa análise.
      </p>
    </div>
  );
}

function periodLabel(startsAt: string, endsAt: string): string {
  const from = dateTime(startsAt);
  const until = dateTime(endsAt);
  if (from && until) return `${from} até ${until}`;
  if (until) return `Válida até ${until}`;
  if (from) return `A partir de ${from}`;
  return '';
}

function ServicePicker({ selected, onChange }: { selected: Id[]; onChange: (ids: Id[]) => void }) {
  const services = useFetch(fetchServices);
  if (services.loading) return <p className="text-muted text-sm">Carregando serviços…</p>;
  if (services.error) {
    return <Notice kind="info">Não foi possível listar os serviços ({services.error}). A seleção atual é mantida ao salvar.</Notice>;
  }
  return (
    <div>
      <div className="flex flex-wrap gap-2">
        {(services.data ?? []).map((s) => {
          const active = selected.some((id) => String(id) === String(s.id));
          return (
            <button key={String(s.id)} type="button" aria-pressed={active}
              className="rounded-full border px-3.5 min-h-11 text-sm font-semibold cursor-pointer"
              style={active
                ? { background: 'linear-gradient(135deg,#d8b66b,#c5a15b)', color: '#1c1608', borderColor: '#d8b66b' }
                : { borderColor: 'var(--glass-border)', background: 'var(--glass-bg)' }}
              onClick={() => onChange(active
                ? selected.filter((id) => String(id) !== String(s.id))
                : [...selected, s.id])}>
              {s.name}
            </button>
          );
        })}
      </div>
      <p className="text-muted text-xs mt-2">
        {selected.length ? `${selected.length} serviço(s) participante(s).` : 'Nenhum serviço selecionado.'}
      </p>
    </div>
  );
}

/* ============================ Promoções ============================ */

interface PromoForm {
  title: string; description: string; imageUrl: string; kind: DiscountKind; valueText: string;
  startsAt: string; endsAt: string; isActive: boolean; serviceIds: Id[];
  usageLimit: string; perClientLimit: string;
}

function promoToForm(p: Promotion | null): PromoForm {
  if (!p) {
    return {
      title: '', description: '', imageUrl: '', kind: 'percent', valueText: '',
      startsAt: '', endsAt: '', isActive: true, serviceIds: [], usageLimit: '', perClientLimit: '',
    };
  }
  return {
    title: p.title, description: p.description, imageUrl: p.imageUrl, kind: p.kind,
    valueText: p.kind === 'percent' ? String(p.value || '') : centsToInput(p.value),
    startsAt: isoToLocalInput(p.startsAt), endsAt: isoToLocalInput(p.endsAt),
    isActive: p.isActive, serviceIds: p.serviceIds,
    usageLimit: p.usageLimit === null ? '' : String(p.usageLimit),
    perClientLimit: p.perClientLimit === null ? '' : String(p.perClientLimit),
  };
}

function promoFormToInput(f: PromoForm): PromotionInput | string {
  const value = f.kind === 'percent'
    ? Number(f.valueText.replace(',', '.')) || 0
    : parseMoneyInput(f.valueText) ?? 0;
  if (!f.title.trim()) return 'Informe o título da promoção.';
  if (value <= 0) return 'Informe o valor do desconto.';
  if (f.kind === 'percent' && value > 100) return 'O percentual não pode passar de 100%.';
  if (f.startsAt && f.endsAt && f.endsAt < f.startsAt) return 'O fim da promoção não pode ser antes do início.';
  const limit = (t: string) => (t.trim() === '' ? null : Math.max(0, Number(t) || 0));
  return {
    title: f.title.trim(), description: f.description.trim(), imageUrl: f.imageUrl.trim(),
    kind: f.kind, value,
    startsAt: f.startsAt ? localInputToISO(f.startsAt) : null,
    endsAt: f.endsAt ? localInputToISO(f.endsAt) : null,
    isActive: f.isActive, serviceIds: f.serviceIds,
    usageLimit: limit(f.usageLimit), perClientLimit: limit(f.perClientLimit),
  };
}

export function PromotionsPage({ isAdmin, navigate }: { isAdmin: boolean; navigate: Navigate }) {
  const list = useFetch(() => fetchPromotions(isAdmin), [isAdmin]);
  const services = useFetch(fetchServices);
  const [editing, setEditing] = useState<Promotion | 'new' | null>(null);
  const [form, setForm] = useState<PromoForm>(() => promoToForm(null));
  const [deleting, setDeleting] = useState<Promotion | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [announcement, setAnnouncement] = useState<{ title: string; data: PromotionAnnouncement } | null>(null);
  const { toast, show } = useToast();

  const serviceName = (id: Id) => (services.data ?? []).find((s) => String(s.id) === String(id))?.name;

  function open(p: Promotion | 'new') {
    setEditing(p);
    setForm(promoToForm(p === 'new' ? null : p));
    setError('');
  }

  async function save() {
    const input = promoFormToInput(form);
    if (typeof input === 'string') { setError(input); return; }
    setBusy('save'); setError('');
    try {
      const result = editing === 'new'
        ? await createPromotion(input)
        : editing ? await updatePromotion(editing.id, input) : null;
      if (result?.announcement) {
        setAnnouncement({ title: input.title, data: result.announcement });
        show(result.announcement.triggered ? 'Promoção publicada e clientes avisadas.' : 'Promoção salva.');
      } else {
        setAnnouncement(null);
        show(editing === 'new' ? 'Promoção criada.' : 'Promoção atualizada.');
      }
      setEditing(null);
      list.reload();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(''); }
  }

  async function toggleActive(p: Promotion) {
    setBusy(`toggle-${String(p.id)}`); setError('');
    try {
      const input = promoFormToInput({ ...promoToForm(p), isActive: !p.isActive });
      if (typeof input === 'string') throw new Error(input);
      const result = await updatePromotion(p.id, input);
      if (result.announcement) setAnnouncement({ title: p.title, data: result.announcement });
      show(p.isActive ? 'Promoção desativada.' : 'Promoção ativada.');
      list.reload();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(''); }
  }

  async function remove() {
    if (!deleting) return;
    setBusy('delete'); setError('');
    try {
      await deletePromotion(deleting.id);
      show('Promoção excluída.');
      setDeleting(null);
      list.reload();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(''); }
  }

  return (
    <div className="anim-rise">
      {toast}
      <PageTitle title="Promoções"
        subtitle={isAdmin ? 'Crie e gerencie as ofertas do salão.' : 'Ofertas especiais preparadas para você.'} />
      {error && !editing && <div className="mb-4"><Notice kind="error">{error}</Notice></div>}
      {isAdmin && announcement && (
        <div className="mb-5">
          <AnnouncementSummary title={announcement.title} data={announcement.data}
            onClose={() => setAnnouncement(null)} />
        </div>
      )}
      {isAdmin && (
        <button type="button" className="btn-gold mb-5" onClick={() => open('new')}>
          <Plus size={18} aria-hidden /> Nova promoção
        </button>
      )}
      {list.loading ? <Loading label="Carregando promoções…" />
        : list.error ? <ErrorBox message={list.error} onRetry={list.reload} />
        : list.data && list.data.length ? (
          <div className="grid gap-4 sm:grid-cols-2">
            {list.data.map((p) => {
              const names = p.serviceNames.length
                ? p.serviceNames
                : p.serviceIds.map(serviceName).filter(Boolean) as string[];
              const remaining = p.usageLimit !== null && p.usedCount !== null
                ? Math.max(0, p.usageLimit - p.usedCount) : null;
              return (
                <GlassCard key={String(p.id)} className={`glass-hover ${isAdmin && !p.isActive ? 'opacity-70' : ''}`}>
                  {p.imageUrl && <img src={p.imageUrl} alt="" className="w-full h-36 object-cover rounded-2xl mb-4" loading="lazy" />}
                  <div className="flex items-start gap-3">
                    <BadgePercent className="text-gold shrink-0 mt-1" aria-hidden />
                    <div className="flex-1 min-w-0">
                      <h3 className="font-semibold text-lg">{p.title || 'Promoção'}</h3>
                      <p className="text-gold font-bold text-lg mt-0.5">{discountLabel(p.kind, p.value)}</p>
                      {p.description && <p className="text-muted text-sm mt-1">{p.description}</p>}
                      {periodLabel(p.startsAt, p.endsAt) && (
                        <p className="text-muted text-sm mt-2">{periodLabel(p.startsAt, p.endsAt)}</p>
                      )}
                      {names.length > 0 && (
                        <p className="text-muted text-sm mt-1">Serviços: {names.join(', ')}</p>
                      )}
                      <p className="text-muted text-sm mt-1">
                        {p.usedCount !== null && <>Usos: {p.usedCount}{p.usageLimit !== null ? ` de ${p.usageLimit}` : ''}. </>}
                        {remaining !== null && <>{remaining > 0 ? `Restam ${remaining}.` : 'Limite atingido.'} </>}
                        {p.perClientLimit !== null && <>Limite de {p.perClientLimit} por cliente.</>}
                      </p>
                      {isAdmin && (
                        <p className="text-sm mt-1 font-semibold" style={{ color: p.isActive ? 'var(--success)' : 'var(--text-muted)' }}>
                          {p.isActive ? 'Ativa' : 'Inativa'}
                        </p>
                      )}
                    </div>
                  </div>
                  {!isAdmin && (
                    <button type="button" className="btn-gold w-full mt-4" onClick={() => navigate('agendar')}>
                      <CalendarPlus size={18} aria-hidden /> Agendar com esta promoção
                    </button>
                  )}
                  {isAdmin && (
                    <div className="flex flex-wrap gap-2 mt-4">
                      <button type="button" className="btn-ghost !min-h-11 text-sm" onClick={() => open(p)}>
                        <Pencil size={15} aria-hidden /> Editar
                      </button>
                      <button type="button" className="btn-ghost !min-h-11 text-sm"
                        disabled={busy === `toggle-${String(p.id)}`} onClick={() => void toggleActive(p)}>
                        {p.isActive ? 'Desativar' : 'Ativar'}
                      </button>
                      <button type="button" className="btn-ghost !min-h-11 text-sm" onClick={() => setDeleting(p)}>
                        <Trash2 size={15} aria-hidden /> Excluir
                      </button>
                    </div>
                  )}
                </GlassCard>
              );
            })}
          </div>
        ) : (
          <EmptyState title={isAdmin ? 'Nenhuma promoção cadastrada' : 'Nenhuma promoção ativa'}
            text={isAdmin
              ? 'Crie a primeira promoção com período, desconto e serviços participantes.'
              : 'No momento não há promoções vigentes. Fique de olho — novidades chegam sempre!'} />
        )}
      {!isAdmin && (
        <p className="text-muted text-sm mt-5">
          Promoção e desconto de aniversário <strong>não acumulam</strong>: na reserva vale o maior desconto.
        </p>
      )}

      {editing && (
        <Modal wide title={editing === 'new' ? 'Nova promoção' : 'Editar promoção'} onClose={() => setEditing(null)}>
          {error && <div className="mb-4"><Notice kind="error">{error}</Notice></div>}
          <div className="flex flex-col gap-4">
            <TextField label="Título" value={form.title} required
              onChange={(v) => setForm({ ...form, title: v })} placeholder="Ex.: Semana do cabelo hidratado" />
            <TextField label="Descrição" value={form.description} rows={3}
              onChange={(v) => setForm({ ...form, description: v })} />
            <TextField label="URL da imagem (opcional)" value={form.imageUrl} type="url"
              onChange={(v) => setForm({ ...form, imageUrl: v })} placeholder="https://…" />
            {form.imageUrl.trim() && (
              <img src={form.imageUrl.trim()} alt="Pré-visualização da promoção"
                className="w-full h-32 object-cover rounded-2xl" loading="lazy" />
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <SelectField label="Tipo de desconto" value={form.kind}
                onChange={(v) => setForm({ ...form, kind: v as DiscountKind, valueText: '' })}
                options={[{ value: 'percent', label: 'Percentual (%)' }, { value: 'fixed', label: 'Valor fixo (R$)' }]} />
              <TextField label={form.kind === 'percent' ? 'Percentual (%)' : 'Valor (R$)'}
                value={form.valueText} inputMode="decimal" required
                onChange={(v) => setForm({ ...form, valueText: v })}
                placeholder={form.kind === 'percent' ? 'Ex.: 20' : 'Ex.: 25,00'} />
              <TextField label="Início" type="datetime-local" value={form.startsAt}
                onChange={(v) => setForm({ ...form, startsAt: v })} />
              <TextField label="Fim" type="datetime-local" value={form.endsAt}
                onChange={(v) => setForm({ ...form, endsAt: v })} />
              <TextField label="Limite total de usos (vazio = sem limite)" type="number" inputMode="numeric"
                value={form.usageLimit} onChange={(v) => setForm({ ...form, usageLimit: v })} />
              <TextField label="Limite por cliente (vazio = sem limite)" type="number" inputMode="numeric"
                value={form.perClientLimit} onChange={(v) => setForm({ ...form, perClientLimit: v })} />
            </div>
            <div>
              <p className="field-label">Serviços participantes</p>
              <ServicePicker selected={form.serviceIds}
                onChange={(ids) => setForm({ ...form, serviceIds: ids })} />
            </div>
            <Toggle label="Promoção ativa" checked={form.isActive}
              onChange={(v) => setForm({ ...form, isActive: v })} />
            <div className="flex flex-col-reverse sm:flex-row gap-3">
              <button type="button" className="btn-ghost flex-1" onClick={() => setEditing(null)}>Cancelar</button>
              <button type="button" className="btn-gold flex-1" disabled={busy === 'save'} onClick={() => void save()}>
                <Check size={18} aria-hidden /> {busy === 'save' ? 'Salvando…' : 'Salvar promoção'}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {deleting && (
        <ConfirmDialog title="Excluir promoção?" danger busy={busy === 'delete'}
          text={`“${deleting.title}” será excluída. Reservas já feitas não são alteradas por esta tela.`}
          confirmLabel="Excluir" onClose={() => setDeleting(null)} onConfirm={() => void remove()} />
      )}
    </div>
  );
}

/** Resumo real do aviso de promoção (contadores da API, sem inventar). */
function AnnouncementSummary({ title, data, onClose }: {
  title: string; data: PromotionAnnouncement; onClose: () => void;
}) {
  return (
    <GlassCard className="!p-5" >
      <div className="flex items-start justify-between gap-3">
        <h3 className="font-bold text-lg">Aviso da promoção “{title}”</h3>
        <button type="button" aria-label="Fechar resumo do aviso"
          className="btn-ghost !min-h-11 !min-w-11 !px-2.5 shrink-0" onClick={onClose}>
          <X size={18} aria-hidden />
        </button>
      </div>
      {data.triggered ? (
        <div className="text-sm mt-2 flex flex-col gap-1.5" role="status">
          <p><strong className="text-gold">{data.internalNotificationsCreated}</strong> notificação(ões)
            criada(s) no app para as clientes com conta
            ({data.eligibleClients} cliente(s) ativa(s) considerada(s)
            {data.skippedNoAccount > 0 ? `; ${data.skippedNoAccount} sem conta no app` : ''}).</p>
          <p><strong className="text-gold">{data.whatsappMessagesQueued}</strong> mensagem(ns) de WhatsApp
            enfileirada(s) para quem autorizou
            {data.whatsappAwaitingConfiguration > 0
              ? <> — <strong>{data.whatsappAwaitingConfiguration}</strong> aguardando a configuração
                  do WhatsApp no servidor (ainda não enviadas)</>
              : ' (o envio segue pela fila, com status na central de mensagens)'}.</p>
          {data.skippedWithoutConsentOrPreferenceOrWhatsapp > 0 && (
            <p className="text-muted">{data.skippedWithoutConsentOrPreferenceOrWhatsapp} cliente(s) não
              receberam WhatsApp por falta de consentimento, preferência desligada ou número válido.</p>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted mt-2" role="status">
          Nenhum novo aviso foi disparado nesta edição — quem já recebeu não recebe de novo.
          Para avisar de novo, publique uma promoção nova.
        </p>
      )}
    </GlassCard>
  );
}

/* ============================ Sorteios ============================ */

const RAFFLE_STATUS_LABEL: Record<string, string> = {
  rascunho: 'Rascunho', ativa: 'Inscrições abertas', encerrada: 'Inscrições encerradas',
  sorteada: 'Sorteado', cancelada: 'Cancelado',
  open: 'Inscrições abertas', active: 'Inscrições abertas', closed: 'Inscrições encerradas',
  drawn: 'Sorteado', cancelled: 'Cancelado',
};

export const RAFFLE_NO_REPEAT_TEXT =
  'Quem já ganhou um sorteio anterior fica fora dos próximos enquanto houver ' +
  'participantes inscritas que nunca ganharam. Se todas as participantes já ' +
  'tiverem ganhado alguma vez, o ciclo reinicia e todas voltam a concorrer.';

export function RaffleNoRepeatNotice() {
  return (
    <div className="glass !rounded-2xl p-4 flex gap-3" role="note">
      <Trophy className="text-gold shrink-0 mt-0.5" size={20} aria-hidden />
      <p className="text-sm text-muted">
        <strong>Regra de não-repetição:</strong> {RAFFLE_NO_REPEAT_TEXT}{' '}
        O sorteio é aleatório e auditável (seed e hash do snapshot de elegíveis ficam registrados).
      </p>
    </div>
  );
}

function raffleStatus(r: Raffle): string {
  if (r.winnerName || r.drawnAt || r.status === 'sorteada') return 'Sorteado';
  return RAFFLE_STATUS_LABEL[r.status.toLowerCase()] ?? 'Sorteio';
}

function AuditSummary({ r }: { r: Raffle }) {
  if (!r.seed && !r.hash && !r.snapshotSummary) return null;
  return (
    <div className="glass !rounded-2xl p-3.5 mt-3 text-sm">
      <p className="field-label">Auditoria do sorteio</p>
      <dl className="flex flex-col gap-1 break-all">
        {r.seed && <div><dt className="text-muted inline">Seed: </dt><dd className="inline font-mono text-xs">{r.seed}</dd></div>}
        {r.hash && <div><dt className="text-muted inline">Hash do snapshot: </dt><dd className="inline font-mono text-xs">{r.hash}</dd></div>}
        {r.snapshotSummary && <div><dt className="text-muted inline">Snapshot: </dt><dd className="inline">{r.snapshotSummary}</dd></div>}
        {r.drawnAt && <div><dt className="text-muted inline">Sorteado em: </dt><dd className="inline">{dateTime(r.drawnAt)}{r.drawMode ? ` (${r.drawMode === 'automatico' ? 'automático' : 'manual'})` : ''}</dd></div>}
        {r.eligibleCount !== null && (
          <div><dt className="text-muted inline">Elegíveis: </dt><dd className="inline">
            {r.eligibleCount}
            {r.excludedPreviousWinners ? ` • ${r.excludedPreviousWinners} ganhadora(s) anterior(es) fora pela não-repetição` : ''}
            {r.cycleReset ? ' • ciclo reiniciado (todas já tinham ganhado)' : ''}
          </dd></div>
        )}
      </dl>
    </div>
  );
}

interface RaffleForm {
  title: string; description: string; prize: string; imageUrl: string;
  startsAt: string; endsAt: string; drawAt: string; isActive: boolean;
  autoDraw: boolean; rules: string;
}

function raffleToForm(r: Raffle | null): RaffleForm {
  if (!r) {
    return {
      title: '', description: '', prize: '', imageUrl: '', startsAt: '', endsAt: '',
      drawAt: '', isActive: true, autoDraw: true, rules: '',
    };
  }
  return {
    title: r.title, description: r.description, prize: r.prize, imageUrl: r.imageUrl,
    startsAt: isoToLocalInput(r.startsAt), endsAt: isoToLocalInput(r.endsAt),
    drawAt: isoToLocalInput(r.drawAt), isActive: r.isActive,
    autoDraw: r.autoDraw, rules: r.rules,
  };
}

function raffleFormToInput(f: RaffleForm, currentStatus?: string): RaffleInput | string {
  if (!f.title.trim()) return 'Informe o título do sorteio.';
  if (!f.prize.trim()) return 'Informe o prêmio.';
  if (f.startsAt && f.endsAt && f.endsAt < f.startsAt) return 'O encerramento das inscrições não pode ser antes do início.';
  if (f.endsAt && f.drawAt && f.drawAt < f.endsAt) return 'O sorteio não pode ser antes do encerramento das inscrições.';
  if (f.autoDraw && !f.drawAt) return 'Informe a data/hora do sorteio automático ou desligue o automático.';
  return {
    title: f.title.trim(), description: f.description.trim(), prize: f.prize.trim(),
    imageUrl: f.imageUrl.trim(),
    startsAt: f.startsAt ? localInputToISO(f.startsAt) : null,
    endsAt: f.endsAt ? localInputToISO(f.endsAt) : null,
    drawAt: f.drawAt ? localInputToISO(f.drawAt) : null,
    // Toggle ligado = inscrições abertas; desligado = rascunho (novo) ou
    // inscrições encerradas (existente, aguardando apuração).
    status: f.isActive ? 'ativa' : currentStatus === 'rascunho' || !currentStatus ? 'rascunho' : 'encerrada',
    autoDraw: f.autoDraw,
    rules: f.rules.trim(),
  };
}

export function RafflesPage({ isAdmin }: { isAdmin: boolean }) {
  const list = useFetch(() => fetchRaffles(isAdmin), [isAdmin]);
  const myEntries = useFetch(async () => {
    if (isAdmin) return [];
    return fetchMyRaffleEntries();
  }, [isAdmin]);
  const [editing, setEditing] = useState<Raffle | 'new' | null>(null);
  const [form, setForm] = useState<RaffleForm>(() => raffleToForm(null));
  const [deleting, setDeleting] = useState<Raffle | null>(null);
  const [drawing, setDrawing] = useState<Raffle | null>(null);
  const [drawResult, setDrawResult] = useState<Raffle | null>(null);
  const [entriesOf, setEntriesOf] = useState<Raffle | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const { toast, show } = useToast();

  const winners = useFetch(async () => {
    if (!isAdmin) return null;
    return fetchRaffleWinners().catch(() => null);
  }, [isAdmin]);

  const enteredIds = new Set((myEntries.data ?? []).map((e) => String(e.raffleId)));

  function open(r: Raffle | 'new') {
    setEditing(r);
    setForm(raffleToForm(r === 'new' ? null : r));
    setError('');
  }

  async function save() {
    const input = raffleFormToInput(form);
    if (typeof input === 'string') { setError(input); return; }
    setBusy('save'); setError('');
    try {
      if (editing === 'new') { await createRaffle(input); show('Sorteio criado.'); }
      else if (editing) { await updateRaffle(editing.id, input); show('Sorteio atualizado.'); }
      setEditing(null);
      list.reload();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(''); }
  }

  async function toggleActive(r: Raffle) {
    setBusy(`toggle-${String(r.id)}`); setError('');
    try {
      const input = raffleFormToInput({ ...raffleToForm(r), isActive: !r.isActive }, r.status);
      if (typeof input === 'string') throw new Error(input);
      await updateRaffle(r.id, input);
      show(r.isActive ? 'Inscrições encerradas.' : 'Inscrições abertas.');
      list.reload();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(''); }
  }

  async function remove() {
    if (!deleting) return;
    setBusy('delete'); setError('');
    try {
      await deleteRaffle(deleting.id);
      show('Sorteio cancelado.');
      setDeleting(null);
      list.reload();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(''); }
  }

  async function participate(r: Raffle, enter: boolean) {
    setBusy(`enter-${String(r.id)}`); setError('');
    try {
      if (enter) { await enterRaffle(r.id); show('Você está participando. Boa sorte!'); }
      else { await leaveRaffle(r.id); show('Você saiu do sorteio.'); }
      myEntries.reload();
      list.reload();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(''); }
  }

  async function doDraw() {
    if (!drawing) return;
    setBusy('draw'); setError('');
    try {
      const result = await drawRaffle(drawing.id);
      setDrawResult({ ...drawing, ...result, title: result.title || drawing.title });
      setDrawing(null);
      list.reload();
      winners.reload();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(''); }
  }

  return (
    <div className="anim-rise">
      {toast}
      <PageTitle title="Sorteios"
        subtitle={isAdmin ? 'Crie sorteios, veja participantes e realize a apuração.' : 'Participe e concorra a momentos de beleza.'} />
      <div className="mb-4"><RaffleNoRepeatNotice /></div>
      <div className="mb-5"><RaffleLegalNotice /></div>
      {error && !editing && <div className="mb-4"><Notice kind="error">{error}</Notice></div>}
      {!isAdmin && myEntries.error && (
        <div className="mb-4">
          <Notice kind="info">Não foi possível confirmar suas participações ({myEntries.error}). Ao tocar em participar, o servidor valida de novo.</Notice>
        </div>
      )}
      {isAdmin && (
        <button type="button" className="btn-gold mb-5" onClick={() => open('new')}>
          <Plus size={18} aria-hidden /> Novo sorteio
        </button>
      )}
      {list.loading ? <Loading label="Carregando sorteios…" />
        : list.error ? <ErrorBox message={list.error} onRetry={list.reload} />
        : list.data && list.data.length ? (
          <div className="grid gap-4 sm:grid-cols-2">
            {list.data.map((r) => {
              const status = raffleStatus(r);
              const entered = enteredIds.has(String(r.id));
              const finished = r.status === 'sorteada' || r.status === 'cancelada' || r.status === 'encerrada';
              const canDraw = r.status === 'ativa' || r.status === 'encerrada';
              const canEdit = r.status !== 'sorteada' && r.status !== 'cancelada';
              return (
                <GlassCard key={String(r.id)} className={`glass-hover ${isAdmin && !r.isActive ? 'opacity-70' : ''}`}>
                  {r.imageUrl && <img src={r.imageUrl} alt="" className="w-full h-36 object-cover rounded-2xl mb-4" loading="lazy" />}
                  <div className="flex items-start gap-3">
                    <Ticket className="text-gold shrink-0 mt-1" aria-hidden />
                    <div className="flex-1 min-w-0">
                      <h3 className="font-semibold text-lg">{r.title || 'Sorteio'}</h3>
                      <p className="text-sm font-bold uppercase tracking-wide text-gold mt-0.5">{status}</p>
                      {r.prize && <p className="font-semibold mt-1.5 flex items-center gap-1.5">
                        <Gift size={16} className="text-gold" aria-hidden /> Prêmio: {r.prize}</p>}
                      {r.description && <p className="text-muted text-sm mt-1">{r.description}</p>}
                      {periodLabel(r.startsAt, r.endsAt) && (
                        <p className="text-muted text-sm mt-2">Inscrições: {periodLabel(r.startsAt, r.endsAt)}</p>
                      )}
                      {r.drawAt && (
                        <p className="text-muted text-sm mt-1">
                          Sorteio em {dateTime(r.drawAt)}
                          {canDraw && (r.autoDraw
                            ? ' • automático nesta data/hora'
                            : ' • apuração manual (automático desligado)')}
                        </p>
                      )}
                      {r.entriesCount !== null && (
                        <p className="text-muted text-sm mt-1">{r.entriesCount} participante(s)</p>
                      )}
                      <p className="text-muted text-sm mt-1">1 inscrição por cliente.</p>
                      {r.rules && <p className="text-muted text-sm mt-2 whitespace-pre-wrap">Regulamento: {r.rules}</p>}
                      {r.winnerName && (
                        <p className="font-bold mt-3 flex items-center gap-2">
                          <Trophy size={18} className="text-gold" aria-hidden />
                          Ganhadora: <span className="text-gold">{r.winnerName}</span>
                        </p>
                      )}
                    </div>
                  </div>
                  <AuditSummary r={r} />
                  {!isAdmin && !finished && (
                    entered ? (
                      <div className="flex flex-col gap-2 mt-4">
                        <p className="text-sm font-semibold flex items-center gap-2" style={{ color: 'var(--success)' }}>
                          <Check size={17} aria-hidden /> Você está participando. Boa sorte!
                        </p>
                        <button type="button" className="btn-ghost w-full" disabled={busy === `enter-${String(r.id)}`}
                          onClick={() => void participate(r, false)}>
                          <X size={17} aria-hidden /> Sair do sorteio
                        </button>
                      </div>
                    ) : (
                      <button type="button" className="btn-gold w-full mt-4" disabled={busy === `enter-${String(r.id)}`}
                        onClick={() => void participate(r, true)}>
                        <Ticket size={18} aria-hidden />
                        {busy === `enter-${String(r.id)}` ? 'Registrando…' : 'Participar gratuitamente'}
                      </button>
                    )
                  )}
                  {isAdmin && (
                    <div className="flex flex-wrap gap-2 mt-4">
                      {canEdit && (
                        <button type="button" className="btn-ghost !min-h-11 text-sm" onClick={() => open(r)}>
                          <Pencil size={15} aria-hidden /> Editar
                        </button>
                      )}
                      {canEdit && (
                        <button type="button" className="btn-ghost !min-h-11 text-sm"
                          disabled={busy === `toggle-${String(r.id)}`} onClick={() => void toggleActive(r)}>
                          {r.isActive ? 'Encerrar inscrições' : 'Abrir inscrições'}
                        </button>
                      )}
                      <button type="button" className="btn-ghost !min-h-11 text-sm" onClick={() => setEntriesOf(r)}>
                        <Users size={15} aria-hidden /> Participantes
                      </button>
                      {canDraw && (
                        <button type="button" className="btn-gold !min-h-11 text-sm" onClick={() => setDrawing(r)}>
                          <Trophy size={15} aria-hidden /> Sortear agora
                        </button>
                      )}
                      {canEdit && (
                        <button type="button" className="btn-ghost !min-h-11 text-sm" onClick={() => setDeleting(r)}>
                          <Trash2 size={15} aria-hidden /> Cancelar sorteio
                        </button>
                      )}
                    </div>
                  )}
                </GlassCard>
              );
            })}
          </div>
        ) : (
          <EmptyState title={isAdmin ? 'Nenhum sorteio cadastrado' : 'Nenhum sorteio ativo'}
            text={isAdmin
              ? 'Crie o primeiro sorteio com prêmio, período de inscrições e data da apuração.'
              : 'No momento não há sorteios abertos. Quando houver, você poderá participar por aqui.'} />
        )}

      {isAdmin && winners.data && (
        <GlassCard className="mt-6">
          <h3 className="text-lg font-bold flex items-center gap-2">
            <Trophy className="text-gold" size={20} aria-hidden /> Histórico de ganhadoras
          </h3>
          <p className="text-muted text-sm mt-1">{winners.data.noRepeatRule || RAFFLE_NO_REPEAT_TEXT}</p>
          {winners.data.items.length === 0
            ? <p className="text-muted text-sm mt-3">Nenhum sorteio apurado ainda.</p>
            : (
              <ul className="mt-3 flex flex-col">
                {winners.data.items.map((w) => (
                  <li key={String(w.raffleId)} className="flex flex-wrap items-center justify-between gap-2 py-3 border-b last:border-b-0"
                    style={{ borderColor: 'var(--glass-border)' }}>
                    <div className="min-w-0">
                      <p className="font-semibold">
                        <span className="text-gold">{w.winnerClientName || 'Ganhadora'}</span>
                        <span className="text-muted font-normal"> • {w.name}{w.prize ? ` — ${w.prize}` : ''}</span>
                      </p>
                      <p className="text-muted text-sm">
                        {[
                          w.drawnAt ? dateTime(w.drawnAt) : '',
                          w.drawMode === 'automatico' ? 'automático' : w.drawMode === 'manual' ? 'manual' : '',
                          w.eligibleCount !== null ? `${w.eligibleCount} elegível(is)` : '',
                          w.excludedPreviousWinners
                            ? `${w.excludedPreviousWinners} ganhadora(s) anterior(es) fora` : '',
                          w.cycleReset ? 'ciclo reiniciado' : '',
                        ].filter(Boolean).join(' • ')}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
        </GlassCard>
      )}

      {editing && (
        <Modal wide title={editing === 'new' ? 'Novo sorteio' : 'Editar sorteio'} onClose={() => setEditing(null)}>
          {error && <div className="mb-4"><Notice kind="error">{error}</Notice></div>}
          <div className="flex flex-col gap-4">
            <TextField label="Título" value={form.title} required
              onChange={(v) => setForm({ ...form, title: v })} placeholder="Ex.: Sorteio de aniversário do salão" />
            <TextField label="Prêmio" value={form.prize} required
              onChange={(v) => setForm({ ...form, prize: v })} placeholder="Ex.: Uma hidratação completa" />
            <TextField label="Descrição" value={form.description} rows={3}
              onChange={(v) => setForm({ ...form, description: v })} />
            <TextField label="URL da imagem (opcional)" value={form.imageUrl} type="url"
              onChange={(v) => setForm({ ...form, imageUrl: v })} placeholder="https://…" />
            {form.imageUrl.trim() && (
              <img src={form.imageUrl.trim()} alt="Pré-visualização do sorteio"
                className="w-full h-32 object-cover rounded-2xl" loading="lazy" />
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField label="Início das inscrições" type="datetime-local" value={form.startsAt}
                onChange={(v) => setForm({ ...form, startsAt: v })} />
              <TextField label="Fim das inscrições" type="datetime-local" value={form.endsAt}
                onChange={(v) => setForm({ ...form, endsAt: v })} />
              <TextField label="Data/hora do sorteio" type="datetime-local" value={form.drawAt}
                onChange={(v) => setForm({ ...form, drawAt: v })} />
            </div>
            <TextField label="Regulamento (opcional)" value={form.rules} rows={4}
              onChange={(v) => setForm({ ...form, rules: v })}
              placeholder="Regras de participação, apuração e entrega do prêmio." />
            <Toggle label="Inscrições abertas" checked={form.isActive}
              onChange={(v) => setForm({ ...form, isActive: v })} />
            <Toggle label="Sorteio automático na data/hora acima" checked={form.autoDraw}
              onChange={(v) => setForm({ ...form, autoDraw: v })} />
            <p className="text-muted text-sm -mt-2">
              Ligado: o sistema apura sozinho no horário marcado (você também pode sortear
              manualmente antes). Desligado: só apura quando você tocar em Sortear agora.
              Sem data/hora, não há apuração automática.
            </p>
            <RaffleNoRepeatNotice />
            <RaffleLegalNotice />
            <div className="flex flex-col-reverse sm:flex-row gap-3">
              <button type="button" className="btn-ghost flex-1" onClick={() => setEditing(null)}>Cancelar</button>
              <button type="button" className="btn-gold flex-1" disabled={busy === 'save'} onClick={() => void save()}>
                <Check size={18} aria-hidden /> {busy === 'save' ? 'Salvando…' : 'Salvar sorteio'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {entriesOf && <EntriesModal raffle={entriesOf} onClose={() => setEntriesOf(null)} />}

      {drawing && (
        <ConfirmDialog title="Realizar o sorteio agora?" busy={busy === 'draw'}
          text={`A apuração de “${drawing.title}” será feita agora pelo servidor entre as participantes elegíveis. ${RAFFLE_NO_REPEAT_TEXT} O resultado fica registrado com seed/hash para auditoria e não pode ser refeito.`}
          confirmLabel="Sortear agora" onClose={() => setDrawing(null)} onConfirm={() => void doDraw()} />
      )}
      {drawResult && (
        <Modal title="Resultado do sorteio" onClose={() => setDrawResult(null)}>
          <div className="text-center">
            <Trophy className="mx-auto mb-3 text-gold" size={48} aria-hidden />
            <p className="text-muted">{drawResult.title}</p>
            {drawResult.winnerName
              ? <p className="text-2xl font-bold mt-2">Ganhadora: <span className="gold-text">{drawResult.winnerName}</span></p>
              : <p className="mt-2">Sorteio realizado. O servidor não devolveu o nome da ganhadora nesta resposta — confira na lista atualizada.</p>}
            {drawResult.prize && <p className="mt-2">Prêmio: <strong>{drawResult.prize}</strong></p>}
          </div>
          <AuditSummary r={drawResult} />
          <button type="button" className="btn-gold w-full mt-5" onClick={() => setDrawResult(null)}>Fechar</button>
        </Modal>
      )}
      {deleting && (
        <ConfirmDialog title="Cancelar sorteio?" danger busy={busy === 'delete'}
          text={`“${deleting.title}” será cancelado e não poderá ser sorteado. O histórico e as inscrições ficam preservados.`}
          confirmLabel="Cancelar sorteio" onClose={() => setDeleting(null)} onConfirm={() => void remove()} />
      )}
    </div>
  );
}

function EntriesModal({ raffle, onClose }: { raffle: Raffle; onClose: () => void }) {
  const entries = useFetch(() => fetchRaffleEntries(raffle.id), [String(raffle.id)]);
  return (
    <Modal wide title={`Participantes — ${raffle.title || 'Sorteio'}`} onClose={onClose}>
      {entries.loading ? <Loading label="Carregando participantes…" />
        : entries.error ? <ErrorBox message={entries.error} onRetry={entries.reload} />
        : entries.data && entries.data.length ? (
          <>
            <p className="text-muted text-sm mb-1">{entries.data.length} inscrição(ões)</p>
            <p className="text-muted text-sm mb-3">{RAFFLE_NO_REPEAT_TEXT}</p>
            <ul className="flex flex-col gap-2">
              {entries.data.map((e, i) => (
                <li key={String(e.id || i)} className="glass !rounded-2xl px-4 py-3 flex flex-wrap justify-between gap-2">
                  <span className="font-medium">
                    {e.clientName || `Cliente ${String(e.clientId ?? '')}`}
                    {e.isWinner && <span className="text-gold text-xs font-bold uppercase tracking-wide ml-2">Ganhadora</span>}
                    {!e.isWinner && e.hasWonBefore && !e.eligible && (
                      <span className="text-muted text-xs font-bold uppercase tracking-wide ml-2">Já ganhou — fora deste</span>
                    )}
                    {!e.isWinner && e.hasWonBefore && e.eligible && (
                      <span className="text-muted text-xs font-bold uppercase tracking-wide ml-2">Já ganhou — ciclo reiniciado</span>
                    )}
                  </span>
                  <span className="text-muted text-sm">
                    {e.ticket && <>nº {e.ticket} • </>}
                    {e.createdAt && dateTime(e.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <EmptyState title="Nenhuma participante ainda"
            text="Assim que as clientes se inscreverem, elas aparecem aqui." />
        )}
    </Modal>
  );
}
