import { useState } from 'react';
import { Clock, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import {
  createAdminService, deleteAdminService, fetchAdminProfessionals, fetchAdminServices,
  patchAdminService, type Id, type ServiceFull,
} from '../lib/api';
import { centsToInput, duration, errMsg, money, parseMoneyInput } from '../lib/format';
import {
  Avatar, ConfirmDialog, EmptyState, ErrorBox, GlassCard, Loading, Modal, Notice, PageTitle,
  PhotoInput, SearchInput, TextField, Toggle, useFetch, useToast,
} from '../components/ui';
import { AdminPackagesSection } from './Packages';

interface ServiceForm {
  name: string; description: string; category: string; photoUrl: string | null;
  price: string; priceUndefined: boolean; durationMinutes: string; bufferMinutes: string;
  commissionPercent: string; isActive: boolean; professionalIds: Id[];
}

const emptyForm: ServiceForm = {
  name: '', description: '', category: '', photoUrl: null, price: '', priceUndefined: false,
  durationMinutes: '60', bufferMinutes: '0', commissionPercent: '', isActive: true, professionalIds: [],
};

function toForm(s: ServiceFull): ServiceForm {
  return {
    name: s.name, description: s.description ?? '', category: s.category ?? '',
    photoUrl: s.photoUrl ?? null, price: centsToInput(s.priceCents),
    priceUndefined: s.priceCents === null,
    durationMinutes: s.durationMinutes ? String(s.durationMinutes) : '60',
    bufferMinutes: s.bufferMinutes !== null && s.bufferMinutes !== undefined ? String(s.bufferMinutes) : '0',
    commissionPercent: s.commissionPercent !== null ? String(s.commissionPercent).replace('.', ',') : '',
    isActive: s.isActive, professionalIds: s.professionalIds,
  };
}

/** View admin `servicos`. */
export function ServicesAdminPage() {
  const { toast, show } = useToast();
  const data = useFetch(async () => {
    const [services, professionals] = await Promise.all([
      fetchAdminServices(),
      fetchAdminProfessionals().catch(() => ({ items: [], fromPublicList: false })),
    ]);
    return { services, professionals: professionals.items };
  });
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<ServiceFull | 'new' | null>(null);
  const [form, setForm] = useState<ServiceForm>(emptyForm);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [deleting, setDeleting] = useState<ServiceFull | null>(null);

  const services = data.data?.services.items ?? [];
  const professionals = data.data?.professionals ?? [];
  const filtered = services.filter((s) =>
    `${s.name} ${s.category ?? ''}`.toLowerCase().includes(search.trim().toLowerCase()));

  function open(s: ServiceFull | 'new') {
    setEditing(s);
    setForm(s === 'new' ? emptyForm : toForm(s));
    setErrors({}); setFormError('');
  }

  async function save() {
    const errs: Record<string, string> = {};
    if (form.name.trim().length < 2) errs['name'] = 'Informe o nome do serviço.';
    const priceCents = form.priceUndefined ? null : parseMoneyInput(form.price);
    if (!form.priceUndefined && priceCents === null) {
      errs['price'] = 'Informe o preço em reais (ex.: 80,00) ou marque "valor a definir".';
    }
    const dur = Number(form.durationMinutes);
    if (!Number.isInteger(dur) || dur <= 0 || dur > 24 * 60) errs['durationMinutes'] = 'Duração em minutos, maior que zero.';
    const buffer = Number(form.bufferMinutes || 0);
    if (!Number.isInteger(buffer) || buffer < 0 || buffer > 24 * 60) errs['bufferMinutes'] = 'Intervalo em minutos (0 ou mais).';
    let commission: number | null = null;
    if (form.commissionPercent.trim()) {
      commission = Number(form.commissionPercent.replace(',', '.'));
      if (!Number.isFinite(commission) || commission < 0 || commission > 100) {
        errs['commissionPercent'] = 'Comissão entre 0 e 100%.';
      }
    }
    setErrors(errs);
    if (Object.keys(errs).length) { setFormError('Confira os campos destacados e tente de novo.'); return; }

    const payload: Record<string, unknown> = {
      name: form.name.trim(),
      description: form.description.trim() || null,
      category: form.category.trim() || null,
      photoUrl: form.photoUrl,
      priceCents,
      durationMinutes: dur,
      bufferMinutes: buffer,
      commissionPercent: commission,
      isActive: form.isActive,
      professionalIds: form.professionalIds,
    };
    setBusy(true); setFormError('');
    try {
      if (editing === 'new') {
        await createAdminService(payload);
        show('Serviço criado com sucesso.');
      } else if (editing) {
        await patchAdminService(editing.id, payload);
        show('Serviço atualizado.');
      }
      setEditing(null);
      data.reload();
    } catch (e) {
      setFormError(errMsg(e));
    } finally { setBusy(false); }
  }

  async function doDelete() {
    if (!deleting) return;
    setBusy(true);
    try {
      await deleteAdminService(deleting.id);
      show('Serviço desativado. O histórico foi preservado.');
      setDeleting(null);
      data.reload();
    } catch (e) {
      show(errMsg(e), 'error');
    } finally { setBusy(false); }
  }

  async function reactivate(s: ServiceFull) {
    try {
      await patchAdminService(s.id, { isActive: true });
      show('Serviço reativado.');
      data.reload();
    } catch (e) { show(errMsg(e), 'error'); }
  }

  const set = (patch: Partial<ServiceForm>) => setForm((f) => ({ ...f, ...patch }));
  const toggleProfessional = (id: Id) => set({
    professionalIds: form.professionalIds.some((x) => String(x) === String(id))
      ? form.professionalIds.filter((x) => String(x) !== String(id))
      : [...form.professionalIds, id],
  });

  return (
    <div className="anim-rise">
      <PageTitle title="Serviços" subtitle="Preços, durações e quem realiza cada serviço." />
      {data.data?.services.fromPublicList && (
        <div className="mb-4">
          <Notice kind="info">
            A lista administrativa de serviços ainda não respondeu; mostrando apenas os serviços ativos.
            Serviços desativados podem não aparecer aqui.
          </Notice>
        </div>
      )}
      <div className="flex flex-col sm:flex-row gap-3 mb-5">
        <div className="flex-1"><SearchInput value={search} onChange={setSearch} label="Buscar serviço" /></div>
        <button type="button" className="btn-gold shrink-0" onClick={() => open('new')}>
          <Plus size={19} aria-hidden /> Novo serviço
        </button>
      </div>

      {data.loading ? <Loading label="Carregando serviços…" />
        : data.error ? <ErrorBox message={data.error} onRetry={data.reload} />
        : filtered.length ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((s) => (
              <GlassCard key={String(s.id)} className={`!p-0 overflow-hidden ${s.isActive ? '' : 'opacity-60'}`}>
                {s.photoUrl && <img src={s.photoUrl} alt="" className="w-full h-32 object-cover" loading="lazy" />}
                <div className="p-4">
                  <h3 className="font-semibold text-lg leading-snug flex items-center gap-2">
                    <Sparkles size={18} className="text-gold shrink-0" aria-hidden /> {s.name}
                  </h3>
                  {s.category && <p className="text-gold text-sm mt-0.5">{s.category}</p>}
                  {s.description && <p className="text-muted text-sm mt-1 line-clamp-2">{s.description}</p>}
                  <div className="flex items-center justify-between mt-3 flex-wrap gap-2">
                    <span className="text-gold font-bold text-lg">
                      {s.priceCents === null ? 'valor a definir' : money(s.priceCents)}
                    </span>
                    <span className="text-muted text-sm inline-flex items-center gap-1">
                      <Clock size={15} aria-hidden /> {duration(s.durationMinutes) || '—'}
                      {s.bufferMinutes ? ` + ${s.bufferMinutes} min de intervalo` : ''}
                    </span>
                  </div>
                  <p className="text-muted text-sm mt-1">
                    {s.commissionPercent !== null ? `Comissão ${String(s.commissionPercent).replace('.', ',')}%` : 'Sem comissão definida'}
                    {!s.isActive && <span className="font-bold uppercase ml-2" style={{ color: 'var(--danger)' }}>inativo</span>}
                  </p>
                  <div className="flex gap-2 mt-4">
                    <button type="button" className="btn-ghost !min-h-11 flex-1" onClick={() => open(s)}>
                      <Pencil size={16} aria-hidden /> Editar
                    </button>
                    {s.isActive
                      ? (
                        <button type="button" className="btn-ghost !min-h-11 !px-3" aria-label={`Desativar ${s.name}`}
                          onClick={() => setDeleting(s)}>
                          <Trash2 size={17} aria-hidden />
                        </button>
                      ) : (
                        <button type="button" className="btn-ghost !min-h-11 flex-1" onClick={() => void reactivate(s)}>
                          Reativar
                        </button>
                      )}
                  </div>
                </div>
              </GlassCard>
            ))}
          </div>
        ) : (
          <EmptyState title={search ? 'Nenhum serviço encontrado' : 'Nenhum serviço cadastrado'}
            text={search ? 'Tente outro nome ou limpe a busca.'
              : 'Cadastre o primeiro serviço para as clientes poderem agendar.'} />
        )}

      {editing && (
        <Modal wide onClose={() => setEditing(null)}
          title={editing === 'new' ? 'Novo serviço' : `Editar ${editing.name}`}>
          <form noValidate onSubmit={(e) => { e.preventDefault(); void save(); }} className="flex flex-col gap-4">
            {formError && <Notice kind="error">{formError}</Notice>}
            <PhotoInput name={form.name} src={form.photoUrl} label="Foto do serviço" size={72} maxSize={1024}
              onChange={(photoUrl) => set({ photoUrl })} />
            <div className="grid sm:grid-cols-2 gap-4">
              <TextField label="Nome do serviço" required value={form.name} error={errors['name']}
                onChange={(name) => set({ name })} placeholder="Ex.: Alongamento em gel" />
              <TextField label="Categoria" value={form.category}
                onChange={(category) => set({ category })} placeholder="Ex.: Unhas, Cabelo, Estética" />
            </div>
            <TextField label="Descrição" rows={2} value={form.description}
              onChange={(description) => set({ description })}
              placeholder="O que está incluído neste serviço?" />
            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <TextField label="Preço (R$)" inputMode="decimal" value={form.price} error={errors['price']}
                  onChange={(price) => set({ price, priceUndefined: false })} placeholder="80,00" />
                <div className="mt-2">
                  <Toggle label="Valor a definir" checked={form.priceUndefined}
                    onChange={(priceUndefined) => set({ priceUndefined })} />
                </div>
              </div>
              <TextField label="Comissão padrão (%)" inputMode="decimal" value={form.commissionPercent}
                error={errors['commissionPercent']} onChange={(commissionPercent) => set({ commissionPercent })}
                placeholder="Ex.: 30" hint="Pode ser ajustada por profissional." />
            </div>
            <div className="grid sm:grid-cols-2 gap-4">
              <TextField label="Duração (minutos)" type="number" inputMode="numeric" required
                value={form.durationMinutes} error={errors['durationMinutes']}
                onChange={(durationMinutes) => set({ durationMinutes })} />
              <TextField label="Intervalo após o atendimento (minutos)" type="number" inputMode="numeric"
                value={form.bufferMinutes} error={errors['bufferMinutes']}
                onChange={(bufferMinutes) => set({ bufferMinutes })}
                hint="Tempo de preparo/limpeza antes do próximo horário." />
            </div>

            <fieldset>
              <legend className="field-label">Profissionais habilitadas</legend>
              {professionals.length ? (
                <div className="grid sm:grid-cols-2 gap-2">
                  {professionals.map((p) => {
                    const checked = form.professionalIds.some((x) => String(x) === String(p.id));
                    return (
                      <button key={String(p.id)} type="button" aria-pressed={checked}
                        className="glass !p-3 flex items-center gap-3 text-left cursor-pointer"
                        style={checked ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 1px var(--accent)' } : undefined}
                        onClick={() => toggleProfessional(p.id)}>
                        <Avatar name={p.name} src={p.photoUrl} size={40} />
                        <span className="font-medium flex-1">{p.name}</span>
                        <span className="text-gold font-bold">{checked ? '✓' : ''}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="text-muted text-sm">
                  Nenhuma profissional cadastrada ainda. Cadastre em Profissionais e habilite os serviços por lá.
                </p>
              )}
              <p className="text-muted text-xs mt-2">
                Preço e comissão específicos de cada profissional são ajustados na tela de Profissionais.
              </p>
            </fieldset>

            <Toggle label={form.isActive ? 'Serviço ativo (visível para agendar)' : 'Serviço inativo'}
              checked={form.isActive} onChange={(isActive) => set({ isActive })} />

            <div className="flex flex-col-reverse sm:flex-row gap-3">
              <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={() => setEditing(null)}>Cancelar</button>
              <button type="submit" className="btn-gold flex-1" disabled={busy}>
                {busy ? 'Salvando…' : editing === 'new' ? 'Criar serviço' : 'Salvar serviço'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      <AdminPackagesSection services={services} />

      {deleting && (
        <ConfirmDialog title="Desativar serviço?" danger busy={busy}
          text={`"${deleting.name}" sai do agendamento das clientes. O histórico de atendimentos é preservado e você pode reativar depois.`}
          confirmLabel="Sim, desativar"
          onClose={() => setDeleting(null)} onConfirm={() => void doDelete()} />
      )}
      {toast}
    </div>
  );
}
