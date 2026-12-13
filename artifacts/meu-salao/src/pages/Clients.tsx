import { useEffect, useState } from 'react';
import { BookUser, CheckSquare, ChevronLeft, ChevronRight, History, MessageCircle, Plus, Trash2, UserRound, X } from 'lucide-react';
import { api } from '../lib/api';
import {
  createAdminClient, fetchAdminClient, fetchAdminClients, fetchClientHistory, patchAdminClient,
  type ClientRecord, type HistoryEntry,
} from '../lib/api';
import { dateOnly, dateTime, errMsg, maskCpf, maskPhone } from '../lib/format';
import {
  Avatar, EmptyState, ErrorBox, GlassCard, Loading, Modal, Notice, PageTitle, SearchInput,
  Tabs, useToast,
} from '../components/ui';
import {
  ClientFormFields, clientFormToPayload, clientToForm, emptyClientForm, validateClientForm,
  type ClientFormState,
} from './Profile';

/** View admin `clientes`. */
export function ClientsAdminPage({ navigate }: { navigate?: (view: string) => void }) {
  const { toast, show } = useToast();
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<ClientRecord[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);

  const [editing, setEditing] = useState<ClientRecord | 'new' | null>(null);
  const [form, setForm] = useState<ClientFormState>(emptyClientForm);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [formBusy, setFormBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [detailTab, setDetailTab] = useState<'ficha' | 'historico'>('ficha');
  const [history, setHistory] = useState<HistoryEntry[] | null>(null);
  const [historyError, setHistoryError] = useState('');
  const [historyLoading, setHistoryLoading] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [linkRequests, setLinkRequests] = useState<Array<{
    id: number; userName: string; userEmail: string;
    clientName: string; clientEmail: string | null; clientWhatsapp: string | null;
  }>>([]);

  useEffect(() => {
    api<typeof linkRequests>('/api/admin/client-link-requests')
      .then(setLinkRequests)
      .catch(() => setLinkRequests([]));
  }, [tick]);

  async function resolveLink(id: number, approve: boolean) {
    try {
      await api(`/api/admin/client-link-requests/${id}/${approve ? 'approve' : 'reject'}`, { method: 'POST', body: {} });
      show(approve ? 'Conta vinculada à ficha da cliente.' : 'Pedido de vínculo recusado.');
      setTick((t) => t + 1);
    } catch (e) { show(errMsg(e), 'error'); }
  }

  useEffect(() => {
    const id = window.setTimeout(() => { setDebounced(search.trim()); setPage(1); }, 350);
    return () => window.clearTimeout(id);
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError('');
    fetchAdminClients(debounced, page)
      .then((r) => {
        if (cancelled) return;
        setItems(r.items); setTotal(r.total); setHasMore(r.hasMore); setLoading(false);
      })
      .catch((e: unknown) => {
        if (!cancelled) { setError(errMsg(e)); setLoading(false); }
      });
    return () => { cancelled = true; };
  }, [debounced, page, tick]);

  async function openClient(c: ClientRecord) {
    setDetailTab('ficha'); setHistory(null); setHistoryError(''); setFormError(''); setFormErrors({});
    setEditing(c);
    setForm(clientToForm(c));
    if (c.id === null) return;
    try {
      const full = await fetchAdminClient(c.id);
      setEditing(full);
      setForm(clientToForm(full));
    } catch {
      // Mantém os dados da lista; o erro aparece se tentar salvar/histórico.
    }
  }

  async function openHistory() {
    setDetailTab('historico');
    if (!editing || editing === 'new' || editing.id === null || history !== null) return;
    setHistoryLoading(true); setHistoryError('');
    try {
      setHistory(await fetchClientHistory(editing.id));
    } catch (e) {
      setHistoryError(errMsg(e));
    } finally { setHistoryLoading(false); }
  }

  async function save() {
    const errs = validateClientForm(form);
    setFormErrors(errs);
    if (Object.keys(errs).length) {
      setFormError('Confira os campos destacados e tente de novo.');
      return;
    }
    setFormBusy(true); setFormError('');
    try {
      const payload = clientFormToPayload(form, {
        includeActive: true,
        originalPreferences: editing !== 'new' && editing ? editing.preferences : undefined,
      });
      if (editing === 'new') {
        await createAdminClient(payload);
        show('Cliente cadastrada com sucesso.');
      } else if (editing && editing.id !== null) {
        await patchAdminClient(editing.id, payload);
        show('Ficha da cliente atualizada.');
      }
      setEditing(null);
      setTick((t) => t + 1);
    } catch (e) {
      setFormError(errMsg(e));
    } finally { setFormBusy(false); }
  }

  async function toggleActive(c: ClientRecord) {
    if (c.id === null) return;
    try {
      await patchAdminClient(c.id, { isActive: !c.isActive });
      show(c.isActive ? 'Cliente desativada.' : 'Cliente reativada.');
      setTick((t) => t + 1);
      if (editing !== 'new' && editing?.id === c.id) {
        setEditing({ ...editing, isActive: !c.isActive });
        setForm((f) => ({ ...f, isActive: !c.isActive }));
      }
    } catch (e) {
      show(errMsg(e), 'error');
    }
  }

  function toggleSelected(id: number, on: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id); else next.delete(id);
      return next;
    });
  }

  async function deleteSelected() {
    if (!selectedIds.size || deleting) return;
    setDeleting(true);
    try {
      const r = await api<{ deleted: number; deactivated: number }>(
        '/api/admin/clients/bulk-delete',
        { method: 'POST', body: { ids: [...selectedIds] } },
      );
      show(
        `${r.deleted} cliente(s) apagada(s)` +
        (r.deactivated
          ? `; ${r.deactivated} com histórico/conta foram desativadas (histórico preservado).`
          : '.'),
      );
      setConfirmDelete(false);
      setSelectedIds(new Set());
      setSelectMode(false);
      setTick((t) => t + 1);
    } catch (e) {
      show(errMsg(e), 'error');
    } finally { setDeleting(false); }
  }

  return (
    <div className="anim-rise">
      <PageTitle title="Clientes"
        subtitle={total !== null ? `${total} cliente${total === 1 ? '' : 's'} cadastrada${total === 1 ? '' : 's'}.` : 'Cadastro completo das suas clientes.'} />
      <div className="flex flex-col sm:flex-row gap-3 mb-5">
        <div className="flex-1">
          <SearchInput value={search} onChange={setSearch} label="Buscar por nome, telefone ou e-mail" />
        </div>
        <button type="button" className="btn-gold shrink-0"
          onClick={() => {
            setEditing('new'); setForm(emptyClientForm); setFormErrors({}); setFormError('');
            setDetailTab('ficha'); setHistory(null);
          }}>
          <Plus size={19} aria-hidden /> Nova cliente
        </button>
        {navigate && (
          <button type="button" className="btn-ghost shrink-0" onClick={() => navigate('importar-contatos')}>
            <BookUser size={18} aria-hidden /> Importar contatos
          </button>
        )}
        <button type="button" className="btn-ghost shrink-0"
          onClick={() => { setSelectMode((v) => !v); setSelectedIds(new Set()); }}>
          {selectMode ? <X size={18} aria-hidden /> : <CheckSquare size={18} aria-hidden />}
          {selectMode ? 'Cancelar seleção' : 'Selecionar'}
        </button>
      </div>

      {selectMode && (
        <div className="flex flex-wrap items-center gap-2 mb-5">
          <span className="text-muted text-sm" role="status">
            {selectedIds.size} selecionada(s) nesta página
          </span>
          <button type="button" className="btn-ghost !min-h-11 text-sm"
            onClick={() => setSelectedIds(new Set(items.flatMap((c) => c.id === null ? [] : [Number(c.id)])))}>
            Selecionar todas da página
          </button>
          <button type="button" className="btn-ghost !min-h-11 text-sm"
            onClick={() => setSelectedIds(new Set())}>
            Desmarcar
          </button>
          <span className="flex-1" />
          <button type="button" className="btn-ghost !min-h-11 text-sm"
            disabled={!selectedIds.size}
            style={{ color: 'var(--danger)' }}
            onClick={() => setConfirmDelete(true)}>
            <Trash2 size={16} aria-hidden /> Apagar selecionadas ({selectedIds.size})
          </button>
        </div>
      )}

      {linkRequests.length > 0 && (
        <GlassCard className="!p-4 mb-5">
          <h3 className="font-bold">Vínculos aguardando confirmação</h3>
          <p className="text-muted text-sm mt-1">
            Conta nova com o mesmo e-mail de uma ficha já cadastrada. Confirme só se tiver
            certeza de que é a mesma pessoa — o histórico da ficha passa para a conta.
          </p>
          <ul className="flex flex-col gap-3 mt-3">
            {linkRequests.map((r) => (
              <li key={r.id} className="flex flex-col sm:flex-row sm:items-center gap-3">
                <span className="flex-1 text-sm">
                  <strong>{r.userName}</strong> ({r.userEmail}) → ficha de{' '}
                  <strong>{r.clientName}</strong>
                  {r.clientWhatsapp ? ` • ${maskPhone(r.clientWhatsapp)}` : ''}
                </span>
                <span className="flex gap-2">
                  <button type="button" className="btn-gold !min-h-11" onClick={() => void resolveLink(r.id, true)}>
                    Confirmar vínculo
                  </button>
                  <button type="button" className="btn-ghost !min-h-11" onClick={() => void resolveLink(r.id, false)}>
                    Recusar
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </GlassCard>
      )}

      {loading ? <Loading label="Carregando clientes…" />
        : error ? <ErrorBox message={error} onRetry={() => setTick((t) => t + 1)} />
        : items.length ? (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {items.map((c) => (
                <GlassCard key={String(c.id)} className={`!p-4 glass-hover ${c.isActive ? '' : 'opacity-60'}`}>
                  {selectMode && c.id !== null && (
                    <label className="flex items-center gap-2 min-h-11 cursor-pointer mb-1">
                      <input type="checkbox" className="accent-[#C5A15B] w-6 h-6"
                        checked={selectedIds.has(Number(c.id))}
                        aria-label={`Selecionar ${c.name} para apagar`}
                        onChange={(e) => toggleSelected(Number(c.id), e.target.checked)} />
                      <span className="text-sm text-muted">Selecionar para apagar</span>
                    </label>
                  )}
                  <button type="button" className="w-full text-left cursor-pointer"
                    onClick={() => void openClient(c)} aria-label={`Abrir ficha de ${c.name}`}>
                    <span className="flex items-center gap-3">
                      <Avatar name={c.name} src={c.avatarUrl} size={52} />
                      <span className="min-w-0">
                        <span className="font-semibold block truncate">{c.name}</span>
                        <span className="text-muted text-sm block truncate">
                          {maskPhone(c.whatsapp || c.phone) || c.email || 'Sem contato cadastrado'}
                        </span>
                        {!c.isActive && <span className="text-xs font-bold uppercase" style={{ color: 'var(--danger)' }}>desativada</span>}
                      </span>
                    </span>
                  </button>
                  <div className="flex gap-2 mt-3">
                    {(c.whatsapp || c.phone) && (
                      <a className="btn-ghost !min-h-11 !py-1.5 flex-1 text-sm" target="_blank" rel="noreferrer"
                        href={`https://wa.me/${(c.whatsapp || c.phone).replace(/\D/g, '').replace(/^(\d{10,11})$/, '55$1')}`}>
                        <MessageCircle size={16} aria-hidden /> WhatsApp
                      </a>
                    )}
                    <button type="button" className="btn-ghost !min-h-11 !py-1.5 flex-1 text-sm"
                      onClick={() => void openClient(c)}>
                      <UserRound size={16} aria-hidden /> Ficha
                    </button>
                  </div>
                </GlassCard>
              ))}
            </div>
            {(page > 1 || hasMore) && (
              <div className="flex items-center justify-center gap-3 mt-6">
                <button type="button" className="btn-ghost !min-h-11" disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}>
                  <ChevronLeft size={18} aria-hidden /> Anterior
                </button>
                <span className="text-muted text-sm">Página {page}{total !== null ? ` • ${total} clientes` : ''}</span>
                <button type="button" className="btn-ghost !min-h-11" disabled={!hasMore}
                  onClick={() => setPage((p) => p + 1)}>
                  Próxima <ChevronRight size={18} aria-hidden />
                </button>
              </div>
            )}
          </>
        ) : (
          <EmptyState title={debounced ? 'Nenhuma cliente encontrada' : 'Nenhuma cliente ainda'}
            text={debounced
              ? 'Tente outro nome, telefone ou e-mail — ou limpe a busca.'
              : 'Cadastre a primeira cliente no botão Nova cliente. Ela também entra aqui ao criar conta no app.'} />
        )}

      {editing && (
        <Modal wide onClose={() => setEditing(null)}
          title={editing === 'new' ? 'Nova cliente' : `Ficha de ${editing.name}`}>
          {editing !== 'new' && (
            <div className="mb-5">
              <Tabs label="Ficha ou histórico" value={detailTab}
                onChange={(t) => { if (t === 'historico') void openHistory(); else setDetailTab('ficha'); }}
                options={[
                  { value: 'ficha', label: 'Ficha completa' },
                  { value: 'historico', label: 'Histórico de alterações' },
                ]} />
            </div>
          )}

          {detailTab === 'ficha' ? (
            <form noValidate onSubmit={(e) => { e.preventDefault(); void save(); }} className="flex flex-col gap-4">
              {formError && <Notice kind="error">{formError}</Notice>}
              {editing !== 'new' && (
                <div className="flex items-center gap-4 flex-wrap">
                  <Avatar name={editing.name} src={editing.avatarUrl} size={64} />
                  <div className="text-sm text-muted">
                    {editing.cpf && <p>CPF {maskCpf(editing.cpf)}</p>}
                    {editing.birthDate && <p>Nascimento {dateOnly(editing.birthDate)}</p>}
                    {editing.createdAt && <p>Cliente desde {dateOnly(editing.createdAt)}</p>}
                    {editing.userId !== null && <p className="text-gold font-semibold">Tem conta no app</p>}
                  </div>
                </div>
              )}
              <ClientFormFields form={form} setForm={setForm} errors={formErrors} showActive />
              <div className="flex flex-col-reverse sm:flex-row gap-3">
                <button type="button" className="btn-ghost flex-1" disabled={formBusy}
                  onClick={() => setEditing(null)}>Cancelar</button>
                <button type="submit" className="btn-gold flex-1" disabled={formBusy}>
                  {formBusy ? 'Salvando…' : editing === 'new' ? 'Cadastrar cliente' : 'Salvar ficha'}
                </button>
              </div>
              {editing !== 'new' && editing.id !== null && (
                <button type="button" className="text-sm underline cursor-pointer self-center min-h-11 inline-flex items-center px-2"
                  style={{ color: editing.isActive ? 'var(--danger)' : 'var(--success)' }}
                  onClick={() => void toggleActive(editing)}>
                  {editing.isActive ? 'Desativar cliente' : 'Reativar cliente'}
                </button>
              )}
            </form>
          ) : (
            <div>
              {historyLoading ? <Loading label="Carregando histórico…" />
                : historyError ? <ErrorBox message={historyError} onRetry={() => { setHistory(null); void openHistory(); }} />
                : history && history.length ? (
                  <ol className="flex flex-col gap-3">
                    {history.map((h) => (
                      <li key={h.id} className="glass !p-4 flex gap-3">
                        <History className="text-gold shrink-0 mt-0.5" size={19} aria-hidden />
                        <div className="min-w-0">
                          <p className="font-semibold">{h.title}</p>
                          {h.description && <p className="text-muted text-sm mt-0.5 break-words">{h.description}</p>}
                          <p className="text-muted text-xs mt-1">
                            {[dateTime(h.createdAt), h.actorName && `por ${h.actorName}`].filter(Boolean).join(' • ')}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <EmptyState title="Sem alterações registradas"
                    text="Quando a ficha desta cliente for alterada, o registro aparecerá aqui." />
                )}
            </div>
          )}
        </Modal>
      )}
      {confirmDelete && (
        <Modal onClose={() => setConfirmDelete(false)} title="Apagar clientes selecionadas?">
          <p className="text-muted">
            {selectedIds.size} cliente(s) serão apagadas de uma vez. Quem tiver
            agendamento ou conta no app não é apagada de verdade: é desativada
            e o histórico fica preservado.
          </p>
          <div className="flex flex-col-reverse sm:flex-row gap-3 mt-5">
            <button type="button" className="btn-ghost flex-1" disabled={deleting}
              onClick={() => setConfirmDelete(false)}>Cancelar</button>
            <button type="button" className="btn-gold flex-1" disabled={deleting}
              onClick={() => void deleteSelected()}>
              {deleting ? 'Apagando…' : `Apagar ${selectedIds.size} cliente(s)`}
            </button>
          </div>
        </Modal>
      )}
      {toast}
    </div>
  );
}
