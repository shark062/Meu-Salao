import { useCallback, useEffect, useState } from 'react';
import { CalendarOff, Pencil, Plus, Scissors, Trash2 } from 'lucide-react';
import {
  createAdminProfessional, createProfessionalAccount, createScheduleBlock,
  deactivateProfessionalAccount, deleteAdminProfessional, deleteScheduleBlock,
  fetchAdminProfessional, fetchAdminProfessionals, fetchAdminServices,
  fetchProfessionalSchedule, fetchScheduleBlocks, patchAdminProfessional,
  resetProfessionalAccountPassword,
  saveProfessionalSchedule, saveProfessionalServices,
  type Id, type ProfessionalFull, type ScheduleBlock, type ServiceFull, type WorkingDay,
} from '../lib/api';
import {
  WEEKDAYS_LONG, centsToInput, dateTime, errMsg, localInputToISO, maskPhone, money,
  parseMoneyInput,
} from '../lib/format';
import {
  Avatar, ConfirmDialog, EmptyState, ErrorBox, GlassCard, Loading, Modal, Notice, PageTitle,
  PhotoInput, SearchInput, SelectField, Tabs, TextField, Toggle, useFetch, useToast,
} from '../components/ui';
import { ProfessionalReportDetail } from './ProfessionalReports';
import { BarChart3 } from 'lucide-react';

type Tab = 'dados' | 'servicos' | 'grade' | 'bloqueios' | 'desempenho';

interface LinkForm { enabled: boolean; price: string; commission: string }

const BLOCK_KINDS = [
  { value: 'folga', label: 'Folga' },
  { value: 'ferias', label: 'Férias' },
  { value: 'pausa', label: 'Pausa' },
  { value: 'bloqueio', label: 'Bloqueio' },
];
const blockKindLabel = (k: string) => BLOCK_KINDS.find((x) => x.value === k)?.label ?? k;

/** View admin `profissionais`. */
export function ProfessionalsAdminPage() {
  const { toast, show } = useToast();
  const data = useFetch(async () => {
    const [professionals, services] = await Promise.all([
      fetchAdminProfessionals(),
      fetchAdminServices().catch(() => ({ items: [] as ServiceFull[], fromPublicList: false })),
    ]);
    return { professionals, services: services.items };
  });
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<ProfessionalFull | 'new' | null>(null);
  const [tab, setTab] = useState<Tab>('dados');
  const [deleting, setDeleting] = useState<ProfessionalFull | null>(null);
  const [busy, setBusy] = useState(false);

  // Dados
  const [form, setForm] = useState({ name: '', phone: '', specialties: '', commissionPercent: '', notes: '', photoUrl: null as string | null, isActive: true });
  const [formError, setFormError] = useState('');
  // Serviços habilitados
  const [links, setLinks] = useState<Record<string, LinkForm>>({});
  const [linksKnown, setLinksKnown] = useState(true);
  // Grade
  const [schedule, setSchedule] = useState<WorkingDay[] | null>(null);
  const [scheduleError, setScheduleError] = useState('');
  const [scheduleLoading, setScheduleLoading] = useState(false);
  // Bloqueios
  const [blocks, setBlocks] = useState<ScheduleBlock[] | null>(null);
  const [blocksError, setBlocksError] = useState('');
  const [blockForm, setBlockForm] = useState({ kind: 'folga', startsAt: '', endsAt: '', reason: '' });
  const [deletingBlock, setDeletingBlock] = useState<ScheduleBlock | null>(null);
  // Acesso ao app (conta criada pelo admin)
  const [accountEmail, setAccountEmail] = useState('');
  const [tempPassword, setTempPassword] = useState<string | null>(null);
  const [deactivatingAccount, setDeactivatingAccount] = useState(false);

  const professionals = data.data?.professionals.items ?? [];
  const services = data.data?.services ?? [];
  const filtered = professionals.filter((p) => p.name.toLowerCase().includes(search.trim().toLowerCase()));
  const editingId: Id | null = editing && editing !== 'new' ? editing.id : null;

  const initLinks = useCallback((p: ProfessionalFull) => {
    const next: Record<string, LinkForm> = {};
    for (const s of services) {
      const link = p.services.find((l) => String(l.serviceId) === String(s.id));
      next[String(s.id)] = {
        enabled: Boolean(link),
        price: centsToInput(link?.priceCents),
        commission: link?.commissionPercent !== null && link?.commissionPercent !== undefined
          ? String(link.commissionPercent).replace('.', ',') : '',
      };
    }
    setLinks(next);
    setLinksKnown(p.hasServiceInfo);
  }, [services]);

  async function open(p: ProfessionalFull | 'new', initialTab: Tab = 'dados') {
    setTab(initialTab); setFormError(''); setTempPassword(null); setAccountEmail('');
    setSchedule(null); setScheduleError(''); setBlocks(null); setBlocksError('');
    if (p === 'new') {
      setEditing('new');
      setForm({ name: '', phone: '', specialties: '', commissionPercent: '', notes: '', photoUrl: null, isActive: true });
      setLinks({});
      return;
    }
    setEditing(p);
    setForm({
      name: p.name, phone: maskPhone(p.phone ?? ''),
      specialties: Array.isArray(p.specialties) ? p.specialties.join(', ') : (p.specialties ?? ''),
      commissionPercent: p.commissionPercent !== null ? String(p.commissionPercent).replace('.', ',') : '',
      notes: p.notes ?? '', photoUrl: p.photoUrl ?? null, isActive: p.isActive,
    });
    initLinks(p);
    // Detalhe pode trazer grade/desempenho/vínculos mais completos.
    try {
      const detail = await fetchAdminProfessional(p.id);
      setEditing(detail.professional);
      initLinks(detail.professional);
      if (detail.schedule) setSchedule(detail.schedule);
    } catch { /* mantém os dados da lista */ }
  }

  const loadSchedule = useCallback(async () => {
    if (editingId === null) return;
    setScheduleLoading(true); setScheduleError('');
    try {
      setSchedule(await fetchProfessionalSchedule(editingId));
    } catch (e) {
      setScheduleError(errMsg(e));
    } finally { setScheduleLoading(false); }
  }, [editingId]);

  const loadBlocks = useCallback(async () => {
    if (editingId === null) return;
    setBlocksError('');
    try {
      const all = await fetchScheduleBlocks({ professionalId: editingId });
      setBlocks(all.filter((b) => b.professionalId === null || String(b.professionalId) === String(editingId)));
    } catch (e) {
      setBlocksError(errMsg(e));
    }
  }, [editingId]);

  async function run(action: () => Promise<void>, success: string) {
    setBusy(true); setFormError('');
    try {
      await action();
      show(success);
    } catch (e) {
      setFormError(errMsg(e));
    } finally { setBusy(false); }
  }

  async function saveData() {
    if (form.name.trim().length < 2) { setFormError('Informe o nome da profissional.'); return; }
    let commission: number | null = null;
    if (form.commissionPercent.trim()) {
      commission = Number(form.commissionPercent.replace(',', '.'));
      if (!Number.isFinite(commission) || commission < 0 || commission > 100) {
        setFormError('Comissão entre 0 e 100%.');
        return;
      }
    }
    const payload: Record<string, unknown> = {
      name: form.name.trim(),
      phone: form.phone.trim() || null,
      specialties: form.specialties.trim() || null,
      commissionPercent: commission,
      notes: form.notes.trim() || null,
      photoUrl: form.photoUrl,
      isActive: form.isActive,
    };
    await run(async () => {
      if (editing === 'new') {
        const created = await createAdminProfessional(payload);
        setEditing(created);
        initLinks(created);
        setTab('servicos');
      } else if (editingId !== null) {
        const updated = await patchAdminProfessional(editingId, payload);
        setEditing(updated);
      }
      data.reload();
    }, editing === 'new' ? 'Profissional criada. Agora habilite os serviços dela.' : 'Dados salvos.');
  }

  async function saveLinks() {
    if (editingId === null) return;
    const payload = services
      .filter((s) => links[String(s.id)]?.enabled)
      .map((s) => {
        const link = links[String(s.id)]!;
        return {
          serviceId: s.id,
          priceCents: link.price.trim() ? parseMoneyInput(link.price) : null,
          commissionPercent: link.commission.trim() ? Number(link.commission.replace(',', '.')) : null,
        };
      });
    const invalid = payload.some((l) =>
      (l.commissionPercent !== null && (!Number.isFinite(l.commissionPercent) || l.commissionPercent < 0 || l.commissionPercent > 100)));
    if (invalid) { setFormError('Comissão específica entre 0 e 100%.'); return; }
    await run(async () => {
      await saveProfessionalServices(editingId, payload);
      data.reload();
    }, 'Serviços habilitados salvos.');
  }

  async function saveSchedule() {
    if (editingId === null || !schedule) return;
    const invalid = schedule.some((d) => d.isActive && (!d.startTime || !d.endTime || d.endTime <= d.startTime));
    if (invalid) { setFormError('Confira os horários: o fim precisa ser depois do início.'); return; }
    await run(() => saveProfessionalSchedule(editingId, schedule), 'Grade semanal salva.');
  }

  async function addBlock() {
    if (editingId === null) return;
    if (!blockForm.startsAt || !blockForm.endsAt) { setFormError('Informe início e fim do bloqueio.'); return; }
    if (blockForm.endsAt <= blockForm.startsAt) { setFormError('O fim precisa ser depois do início.'); return; }
    await run(async () => {
      await createScheduleBlock({
        professionalId: editingId,
        startsAt: localInputToISO(blockForm.startsAt),
        endsAt: localInputToISO(blockForm.endsAt),
        kind: blockForm.kind,
        reason: blockForm.reason.trim() || undefined,
      });
      setBlockForm({ kind: 'folga', startsAt: '', endsAt: '', reason: '' });
      setBlocks(null); setBlocksError('');
      await loadBlocks();
    }, 'Bloqueio registrado na agenda.');
  }

  async function doDeleteProfessional() {
    if (!deleting) return;
    setBusy(true);
    try {
      await deleteAdminProfessional(deleting.id);
      show('Profissional removida/desativada.');
      setDeleting(null);
      setEditing(null);
      data.reload();
    } catch (e) { show(errMsg(e), 'error'); } finally { setBusy(false); }
  }

  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  return (
    <div className="anim-rise">
      <PageTitle title="Profissionais" subtitle="Equipe, serviços habilitados, grade e folgas." />
      {data.data?.professionals.fromPublicList && (
        <div className="mb-4">
          <Notice kind="info">
            A lista administrativa ainda não respondeu; mostrando apenas as profissionais ativas.
          </Notice>
        </div>
      )}
      <div className="flex flex-col sm:flex-row gap-3 mb-5">
        <div className="flex-1"><SearchInput value={search} onChange={setSearch} label="Buscar profissional" /></div>
        <button type="button" className="btn-gold shrink-0" onClick={() => void open('new')}>
          <Plus size={19} aria-hidden /> Nova profissional
        </button>
      </div>

      {data.loading ? <Loading label="Carregando profissionais…" />
        : data.error ? <ErrorBox message={data.error} onRetry={data.reload} />
        : filtered.length ? (
          <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
            {filtered.map((p) => {
              const specs = Array.isArray(p.specialties) ? p.specialties.join(' • ') : (p.specialties ?? '');
              return (
                <GlassCard key={String(p.id)} className={`!p-5 text-center glass-hover ${p.isActive ? '' : 'opacity-60'}`}>
                  <div className="flex justify-center"><Avatar name={p.name} src={p.photoUrl} size={84} /></div>
                  <h3 className="font-semibold text-lg mt-3">{p.name}</h3>
                  {specs && <p className="text-gold text-sm mt-1">{specs}</p>}
                  <p className="text-muted text-sm mt-1">
                    {p.commissionPercent !== null ? `Comissão ${String(p.commissionPercent).replace('.', ',')}%` : 'Sem comissão definida'}
                    {!p.isActive && <span className="font-bold uppercase block" style={{ color: 'var(--danger)' }}>inativa</span>}
                  </p>
                  <button type="button" className="btn-ghost !min-h-11 w-full mt-4" onClick={() => void open(p)}>
                    <Pencil size={16} aria-hidden /> Gerenciar
                  </button>
                  <button type="button" className="btn-ghost !min-h-11 w-full mt-2"
                    aria-label={`Ver desempenho de ${p.name}`} onClick={() => void open(p, 'desempenho')}>
                    <BarChart3 size={16} aria-hidden /> Desempenho
                  </button>
                </GlassCard>
              );
            })}
          </div>
        ) : (
          <EmptyState title={search ? 'Nenhuma profissional encontrada' : 'Nenhuma profissional ainda'}
            text={search ? 'Tente outro nome ou limpe a busca.'
              : 'Cadastre a primeira profissional para montar a agenda do salão.'} />
        )}

      {editing && (
        <Modal wide onClose={() => setEditing(null)}
          title={editing === 'new' ? 'Nova profissional' : editing.name}>
          {editing !== 'new' && (
            <div className="mb-5 overflow-x-auto">
              <Tabs label="Seções da profissional" value={tab} onChange={setTab} options={[
                { value: 'dados', label: 'Dados' },
                { value: 'servicos', label: 'Serviços' },
                { value: 'grade', label: 'Grade semanal' },
                { value: 'bloqueios', label: 'Folgas e bloqueios' },
                { value: 'desempenho', label: 'Desempenho' },
              ]} />
            </div>
          )}
          {formError && <div className="mb-4"><Notice kind="error">{formError}</Notice></div>}

          {tab === 'dados' && (
            <form noValidate onSubmit={(e) => { e.preventDefault(); void saveData(); }} className="flex flex-col gap-4">
              <PhotoInput name={form.name} src={form.photoUrl} label="Foto da profissional"
                onChange={(photoUrl) => set({ photoUrl })} />
              <div className="grid sm:grid-cols-2 gap-4">
                <TextField label="Nome" required value={form.name} onChange={(name) => set({ name })} />
                <TextField label="Telefone / WhatsApp" type="tel" inputMode="tel" value={form.phone}
                  onChange={(v) => set({ phone: maskPhone(v) })} placeholder="(00) 00000-0000" />
              </div>
              <TextField label="Especialidades" value={form.specialties}
                onChange={(specialties) => set({ specialties })}
                placeholder="Ex.: Alongamento, Nail art, Spa dos pés" />
              <div className="grid sm:grid-cols-2 gap-4">
                <TextField label="Comissão padrão (%)" inputMode="decimal" value={form.commissionPercent}
                  onChange={(commissionPercent) => set({ commissionPercent })} placeholder="Ex.: 40"
                  hint="Pode ser ajustada por serviço na aba Serviços." />
                <div className="flex items-end">
                  <Toggle label={form.isActive ? 'Ativa na agenda' : 'Inativa'} checked={form.isActive}
                    onChange={(isActive) => set({ isActive })} />
                </div>
              </div>
              <TextField label="Observações internas" rows={2} value={form.notes}
                onChange={(notes) => set({ notes })} />
              <div className="flex flex-col-reverse sm:flex-row gap-3">
                <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={() => setEditing(null)}>Fechar</button>
                <button type="submit" className="btn-gold flex-1" disabled={busy}>
                  {busy ? 'Salvando…' : editing === 'new' ? 'Criar profissional' : 'Salvar dados'}
                </button>
              </div>
              {editing !== 'new' && (
                <div className="glass !p-4 flex flex-col gap-3">
                  <h4 className="font-bold">Acesso ao app</h4>
                  {editing.hasAccount ? (
                    <>
                      <p className="text-muted text-sm">
                        Conta ativa{editing.account?.email ? <>: <strong>{editing.account.email}</strong></> : ''}.
                        Ela entra só no escopo dela: agenda dela, agendamento manual
                        para as clientes dela e relatório dela.
                        {editing.account?.mustChangePassword
                          ? ' Ainda não trocou a senha temporária.'
                          : ''}
                      </p>
                      {tempPassword && (
                        <Notice kind="success">
                          Nova senha temporária (aparece só agora, repasse para ela):{' '}
                          <strong className="select-all">{tempPassword}</strong>
                        </Notice>
                      )}
                      <div className="flex flex-col sm:flex-row gap-3">
                        <button type="button" className="btn-ghost flex-1" disabled={busy}
                          onClick={() => void run(async () => {
                            const r = await resetProfessionalAccountPassword(editing.id);
                            setTempPassword(r.temporaryPassword);
                          }, 'Senha temporária gerada.')}>
                          Gerar nova senha temporária
                        </button>
                        <button type="button" className="btn-ghost flex-1" disabled={busy}
                          style={{ color: 'var(--danger)' }}
                          onClick={() => setDeactivatingAccount(true)}>
                          Desativar acesso
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p className="text-muted text-sm">
                        Sem conta, ela não entra na área administrativa. Crie o acesso
                        com o e-mail dela: o sistema gera uma senha temporária para você
                        repassar, e ela troca no primeiro login.
                      </p>
                      {tempPassword && (
                        <Notice kind="success">
                          Senha temporária (aparece só agora, repasse para ela):{' '}
                          <strong className="select-all">{tempPassword}</strong>
                        </Notice>
                      )}
                      <div className="flex flex-col sm:flex-row gap-3 sm:items-end">
                        <div className="flex-1">
                          <TextField label="E-mail da profissional" type="email" inputMode="email"
                            value={accountEmail} onChange={setAccountEmail}
                            placeholder="nome@email.com" />
                        </div>
                        <button type="button" className="btn-gold shrink-0" disabled={busy || !accountEmail.trim()}
                          onClick={() => void run(async () => {
                            const r = await createProfessionalAccount(editing.id, accountEmail.trim());
                            setTempPassword(r.temporaryPassword);
                            const detail = await fetchAdminProfessional(editing.id);
                            setEditing(detail.professional);
                            data.reload();
                          }, 'Acesso criado para a profissional.')}>
                          Criar acesso
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
              {editing !== 'new' && (
                <button type="button" className="text-sm underline cursor-pointer self-center inline-flex items-center gap-1 min-h-11 px-2"
                  style={{ color: 'var(--danger)' }} onClick={() => setDeleting(editing)}>
                  <Trash2 size={15} aria-hidden /> Remover profissional
                </button>
              )}
            </form>
          )}

          {tab === 'servicos' && editing !== 'new' && (
            <div className="flex flex-col gap-4">
              {!linksKnown && (
                <Notice kind="info">
                  O servidor ainda não informou os vínculos atuais desta profissional. Confira as marcações
                  antes de salvar — o que estiver marcado aqui passa a valer.
                </Notice>
              )}
              {services.length ? services.map((s) => {
                const link = links[String(s.id)] ?? { enabled: false, price: '', commission: '' };
                const update = (patch: Partial<LinkForm>) =>
                  setLinks((prev) => ({ ...prev, [String(s.id)]: { ...link, ...patch } }));
                return (
                  <div key={String(s.id)} className="glass !p-4"
                    style={link.enabled ? { borderColor: 'var(--accent)' } : undefined}>
                    <div className="flex items-center justify-between gap-3 flex-wrap">
                      <p className="font-semibold flex items-center gap-2">
                        <Scissors size={17} className="text-gold" aria-hidden /> {s.name}
                        <span className="text-muted text-sm font-normal">
                          {s.priceCents === null ? 'valor a definir' : money(s.priceCents)}
                        </span>
                      </p>
                      <Toggle label={link.enabled ? 'Habilitada' : 'Não realiza'} checked={link.enabled}
                        onChange={(enabled) => update({ enabled })} />
                    </div>
                    {link.enabled && (
                      <div className="grid sm:grid-cols-2 gap-3 mt-3">
                        <TextField label="Preço com ela (R$, opcional)" inputMode="decimal" value={link.price}
                          onChange={(price) => update({ price })} placeholder={centsToInput(s.priceCents) || 'valor a definir'}
                          hint="Vazio usa o preço do serviço." />
                        <TextField label="Comissão dela (%)" inputMode="decimal" value={link.commission}
                          onChange={(commission) => update({ commission })} placeholder="Padrão"
                          hint="Vazio usa a comissão padrão." />
                      </div>
                    )}
                  </div>
                );
              }) : (
                <EmptyState title="Nenhum serviço cadastrado"
                  text="Cadastre os serviços primeiro, depois habilite o que cada profissional realiza." />
              )}
              <button type="button" className="btn-gold" disabled={busy || !services.length}
                onClick={() => void saveLinks()}>
                {busy ? 'Salvando…' : 'Salvar serviços habilitados'}
              </button>
            </div>
          )}

          {tab === 'grade' && editing !== 'new' && (
            <div className="flex flex-col gap-3">
              <p className="text-muted text-sm">Horário de trabalho em cada dia da semana. Folgas e férias ficam na aba ao lado.</p>
              {scheduleLoading ? <Loading label="Carregando grade…" />
                : scheduleError ? <ErrorBox message={scheduleError} onRetry={() => { setScheduleError(''); void loadSchedule(); }} />
                : schedule ? (
                  <>
                    {schedule.map((day) => {
                      const update = (patch: Partial<WorkingDay>) =>
                        setSchedule((prev) => (prev ?? []).map((d) => (d.weekday === day.weekday ? { ...d, ...patch } : d)));
                      return (
                        <div key={day.weekday} className="glass !p-3.5 flex flex-col sm:flex-row sm:items-center gap-3">
                          <div className="sm:w-44 shrink-0">
                            <Toggle label={WEEKDAYS_LONG[day.weekday] ?? ''} checked={day.isActive}
                              onChange={(isActive) => update({ isActive })} />
                          </div>
                          {day.isActive ? (
                            <div className="flex items-center gap-2 flex-1">
                              <input type="time" aria-label={`Início ${WEEKDAYS_LONG[day.weekday]}`}
                                className="input-glass !min-h-11" value={day.startTime}
                                onChange={(e) => update({ startTime: e.target.value })} />
                              <span className="text-muted">até</span>
                              <input type="time" aria-label={`Fim ${WEEKDAYS_LONG[day.weekday]}`}
                                className="input-glass !min-h-11" value={day.endTime}
                                onChange={(e) => update({ endTime: e.target.value })} />
                            </div>
                          ) : <p className="text-muted text-sm">Não trabalha neste dia</p>}
                        </div>
                      );
                    })}
                    <button type="button" className="btn-gold mt-2" disabled={busy} onClick={() => void saveSchedule()}>
                      {busy ? 'Salvando…' : 'Salvar grade semanal'}
                    </button>
                  </>
                ) : null}
            </div>
          )}

          {tab === 'bloqueios' && editing !== 'new' && (
            <div className="flex flex-col gap-4">
              <form noValidate onSubmit={(e) => { e.preventDefault(); void addBlock(); }}
                className="glass !p-4 flex flex-col gap-3">
                <h4 className="font-bold flex items-center gap-2">
                  <CalendarOff size={18} className="text-gold" aria-hidden /> Novo bloqueio
                </h4>
                <div className="grid sm:grid-cols-3 gap-3">
                  <SelectField label="Tipo" value={blockForm.kind} options={BLOCK_KINDS}
                    onChange={(kind) => setBlockForm({ ...blockForm, kind })} />
                  <TextField label="Início" type="datetime-local" required value={blockForm.startsAt}
                    onChange={(startsAt) => setBlockForm({ ...blockForm, startsAt })} />
                  <TextField label="Fim" type="datetime-local" required value={blockForm.endsAt}
                    onChange={(endsAt) => setBlockForm({ ...blockForm, endsAt })} />
                </div>
                <TextField label="Motivo (opcional)" value={blockForm.reason}
                  onChange={(reason) => setBlockForm({ ...blockForm, reason })} />
                <button type="submit" className="btn-gold" disabled={busy}>
                  {busy ? 'Registrando…' : 'Bloquear período'}
                </button>
              </form>

              {blocksError ? <ErrorBox message={blocksError} onRetry={() => { setBlocksError(''); void loadBlocks(); }} />
                : blocks === null ? <Loading label="Carregando bloqueios…" />
                : blocks.length ? (
                  <div className="flex flex-col gap-3">
                    {blocks.map((b) => (
                      <div key={String(b.id)} className="glass !p-4 flex items-center gap-3">
                        <CalendarOff className="text-gold shrink-0" size={20} aria-hidden />
                        <div className="flex-1 min-w-0">
                          <p className="font-semibold">{blockKindLabel(b.kind)}
                            {b.professionalId === null && <span className="text-muted text-sm font-normal"> • salão inteiro</span>}
                          </p>
                          <p className="text-muted text-sm">{dateTime(b.startsAt)} até {dateTime(b.endsAt)}</p>
                          {b.reason && <p className="text-muted text-sm">{b.reason}</p>}
                        </div>
                        <button type="button" className="btn-ghost !min-h-11 !px-3 shrink-0"
                          aria-label="Remover bloqueio" onClick={() => setDeletingBlock(b)}>
                          <Trash2 size={16} aria-hidden />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <EmptyState title="Nenhum bloqueio"
                    text="Folgas, férias e pausas desta profissional aparecerão aqui." />
                )}
            </div>
          )}

          {tab === 'desempenho' && editing !== 'new' && (
            <ProfessionalReportDetail professionalId={editing.id} />
          )}
        </Modal>
      )}

      {deactivatingAccount && editing && editing !== 'new' && (
        <ConfirmDialog title="Desativar acesso da profissional?" danger busy={busy}
          text={`${editing.name} perde o acesso à área administrativa na hora (sessões encerradas e papel volta a cliente). O cadastro e o histórico dela continuam.`}
          confirmLabel="Sim, desativar acesso"
          onClose={() => setDeactivatingAccount(false)}
          onConfirm={() => void run(async () => {
            await deactivateProfessionalAccount(editing.id);
            setDeactivatingAccount(false);
            setTempPassword(null);
            const detail = await fetchAdminProfessional(editing.id);
            setEditing(detail.professional);
            data.reload();
          }, 'Acesso desativado.')} />
      )}
      {deleting && (
        <ConfirmDialog title="Remover profissional?" danger busy={busy}
          text={`"${deleting.name}" sai da agenda e do agendamento online. Atendimentos passados são preservados no histórico.`}
          confirmLabel="Sim, remover"
          onClose={() => setDeleting(null)} onConfirm={() => void doDeleteProfessional()} />
      )}
      {deletingBlock && (
        <ConfirmDialog title="Remover bloqueio?" danger busy={busy}
          text={`${blockKindLabel(deletingBlock.kind)} de ${dateTime(deletingBlock.startsAt)} até ${dateTime(deletingBlock.endsAt)}. O período volta a ficar livre para agendamento.`}
          confirmLabel="Sim, remover"
          onClose={() => setDeletingBlock(null)}
          onConfirm={() => void run(async () => {
            await deleteScheduleBlock(deletingBlock.id);
            setDeletingBlock(null);
            setBlocks(null); setBlocksError('');
            await loadBlocks();
          }, 'Bloqueio removido.')} />
      )}
      {toast}
    </div>
  );
}
