import { useState } from 'react';
import { CalendarCheck, Gift, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  contractPackage, createAdminPackage, deleteAdminPackage, fetchAdminClientPackages,
  fetchAdminPackages, fetchMyPackages, fetchPackages, patchAdminPackage,
  type Id, type MyPackage, type ServiceFull, type ServicePackage,
} from '../lib/api';
import { centsToInput, dateShort, errMsg, money, parseMoneyInput } from '../lib/format';
import {
  ConfirmDialog, EmptyState, ErrorBox, GlassCard, Loading, Modal, Notice, PageTitle,
  PhotoInput, SelectField, TextField, Toggle, useFetch, useToast,
} from '../components/ui';
import type { Navigate } from './Home';

function validityText(p: ServicePackage): string {
  return p.validityKind === 'dias_corridos'
    ? `Validade de ${p.validityDays ?? '?'} dias corridos a partir da ativação`
    : 'Validade no mês civil (renova a cada mês)';
}

function itemsText(p: ServicePackage): string {
  return p.items.map((i) => `${i.sessionsPerPeriod}x ${i.serviceName || 'serviço'}`).join(' + ');
}

const MY_STATUS: Record<string, string> = {
  aguardando_pagamento: 'Aguardando pagamento',
  ativo: 'Ativo',
  vencido: 'Vencido',
  cancelado: 'Cancelado',
  esgotado: 'Sessões esgotadas',
};

function MyPackageCard({ pkg, navigate }: { pkg: MyPackage; navigate: Navigate }) {
  return (
    <GlassCard>
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex-1 min-w-0">
          <h3 className="font-bold text-lg">{pkg.name}</h3>
          <p className="text-muted text-sm">
            {MY_STATUS[pkg.status] ?? pkg.status}
            {pkg.expiresAt ? ` • válido até ${dateShort(pkg.expiresAt.slice(0, 10))}` : ''}
          </p>
        </div>
        <span className="font-bold text-gold">{money(pkg.priceCents)}</span>
      </div>
      {pkg.status === 'aguardando_pagamento' && (
        <div className="mt-3">
          <Notice kind="info">
            Pagamento presencial no salão — assim que o admin der baixa no financeiro, seu
            pacote fica ativo. A sessão só é debitada quando o atendimento é concluído.
          </Notice>
        </div>
      )}
      <ul className="mt-3 flex flex-col gap-2">
        {pkg.items.map((i) => (
          <li key={String(i.serviceId)} className="flex items-center gap-3">
            <span className="flex-1 min-w-0">{i.serviceName || 'Serviço'}</span>
            <span className="text-muted text-sm">
              {i.used} de {i.sessionsPerPeriod} usadas
            </span>
            <span className="font-bold text-gold" aria-label={`Restam ${i.remaining} sessões`}>
              restam {i.remaining}
            </span>
          </li>
        ))}
      </ul>
      <button type="button" className="btn-gold mt-4 w-full sm:w-auto"
        onClick={() => navigate('agendar')}>
        <CalendarCheck size={18} aria-hidden /> Agendar usando o pacote
      </button>
    </GlassCard>
  );
}

/** View cliente `pacotes`: meu pacote + vitrine para contratar/renovar. */
export function PackagesPage({ navigate }: { navigate: Navigate }) {
  const { toast, show } = useToast();
  const data = useFetch(async () => {
    const [mine, catalog] = await Promise.all([fetchMyPackages(), fetchPackages()]);
    return { mine, catalog: catalog.filter((p) => p.isActive) };
  });
  const [confirming, setConfirming] = useState<ServicePackage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function contract() {
    if (!confirming) return;
    setBusy(true); setError('');
    try {
      await contractPackage(confirming.id);
      show('Pacote contratado! Pague presencialmente no salão para ativar.');
      setConfirming(null);
      data.reload();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  }

  return (
    <div className="anim-rise">
      <PageTitle title="Pacotes" subtitle="Mão, pé ou os dois — sessões no mês com valor fechado." />
      {error && <div className="mb-4"><ErrorBox message={error} /></div>}
      {data.loading ? <Loading label="Carregando pacotes…" />
        : data.error ? <ErrorBox message={data.error} onRetry={data.reload} />
        : data.data && (
          <>
            <h3 className="text-lg font-bold mb-3">Meu pacote</h3>
            {data.data.mine.length ? (
              <div className="grid gap-4 md:grid-cols-2">
                {data.data.mine.map((p) => (
                  <MyPackageCard key={String(p.id)} pkg={p} navigate={navigate} />
                ))}
              </div>
            ) : (
              <EmptyState title="Você ainda não tem pacote"
                text="Contrate um pacote abaixo e suas sessões do mês ficam garantidas com valor fechado." />
            )}
            <h3 className="text-lg font-bold mt-8 mb-3">
              {data.data.mine.length ? 'Contratar outro ou renovar' : 'Pacotes disponíveis'}
            </h3>
            {data.data.catalog.length ? (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {data.data.catalog.map((p) => (
                  <GlassCard key={String(p.id)} className="!p-0 overflow-hidden flex flex-col">
                    {p.photoUrl && <img src={p.photoUrl} alt="" className="w-full h-40 object-cover" />}
                    <div className="p-5 flex flex-col flex-1">
                      <h4 className="font-bold text-lg">{p.name}</h4>
                      {p.description && <p className="text-muted text-sm mt-1">{p.description}</p>}
                      <p className="mt-2 font-medium">{itemsText(p)}</p>
                      <p className="text-muted text-sm mt-1">{validityText(p)}</p>
                      <p className="text-2xl font-bold text-gold mt-3">{money(p.priceCents)}</p>
                      <button type="button" className="btn-gold mt-4 w-full mt-auto"
                        onClick={() => setConfirming(p)}>
                        Contratar pacote
                      </button>
                    </div>
                  </GlassCard>
                ))}
              </div>
            ) : (
              <EmptyState title="Nenhum pacote disponível"
                text="O salão ainda não cadastrou pacotes ativos." />
            )}
          </>
        )}
      {confirming && (
        <ConfirmDialog title={`Contratar "${confirming.name}"?`} busy={busy}
          text={`${itemsText(confirming)} por ${money(confirming.priceCents)}. ${validityText(confirming)}. Pagamento presencial no salão, sem pagar online: o pacote fica aguardando pagamento e ativa quando o admin der baixa no financeiro. Cada sessão é debitada só ao concluir o atendimento.`}
          confirmLabel="Sim, contratar"
          onClose={() => setConfirming(null)} onConfirm={() => void contract()} />
      )}
      {toast}
    </div>
  );
}

/* ---------------- admin: cadastro de pacotes + vendidos ---------------- */

interface PackageForm {
  name: string; description: string; photoUrl: string | null; price: string;
  validityKind: 'mes_civil' | 'dias_corridos'; validityDays: string;
  sessions: Record<string, string>; isActive: boolean; noShowConsumesSession: boolean;
}

const emptyPackageForm: PackageForm = {
  name: '', description: '', photoUrl: null, price: '',
  validityKind: 'mes_civil', validityDays: '30', sessions: {},
  isActive: true, noShowConsumesSession: false,
};

/** Seção Pacotes dentro do cadastro de serviços do admin. */
export function AdminPackagesSection({ services }: { services: ServiceFull[] }) {
  const { toast, show } = useToast();
  const data = useFetch(async () => {
    const [packages, sold] = await Promise.all([
      fetchAdminPackages(),
      fetchAdminClientPackages().catch(() => []),
    ]);
    return { packages, sold };
  });
  const [editing, setEditing] = useState<ServicePackage | 'new' | null>(null);
  const [form, setForm] = useState<PackageForm>(emptyPackageForm);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [deleting, setDeleting] = useState<ServicePackage | null>(null);

  function open(p: ServicePackage | 'new') {
    setEditing(p);
    setFormError('');
    setForm(p === 'new' ? emptyPackageForm : {
      name: p.name, description: p.description, photoUrl: p.photoUrl,
      price: centsToInput(p.priceCents), validityKind: p.validityKind,
      validityDays: p.validityDays ? String(p.validityDays) : '30',
      sessions: Object.fromEntries(p.items.map((i) => [String(i.serviceId), String(i.sessionsPerPeriod)])),
      isActive: p.isActive, noShowConsumesSession: p.noShowConsumesSession,
    });
  }

  async function save() {
    const priceCents = parseMoneyInput(form.price);
    const items = services
      .map((s) => ({ serviceId: s.id, sessionsPerPeriod: Number(form.sessions[String(s.id)] || 0) }))
      .filter((i) => i.sessionsPerPeriod > 0);
    if (form.name.trim().length < 2) { setFormError('Informe o nome do pacote.'); return; }
    if (priceCents === null) { setFormError('Informe o valor do pacote em reais (ex.: 180,00).'); return; }
    if (!items.length) { setFormError('Informe quantas sessões de ao menos um serviço (só mão, só pé ou os dois).'); return; }
    if (form.validityKind === 'dias_corridos' && !(Number(form.validityDays) > 0)) {
      setFormError('Informe a validade em dias corridos.'); return;
    }
    const body: Record<string, unknown> = {
      name: form.name.trim(), description: form.description.trim() || null,
      photoUrl: form.photoUrl, priceCents, validityKind: form.validityKind,
      validityDays: form.validityKind === 'dias_corridos' ? Number(form.validityDays) : null,
      items, isActive: form.isActive, noShowConsumesSession: form.noShowConsumesSession,
    };
    setBusy(true); setFormError('');
    try {
      if (editing === 'new') { await createAdminPackage(body); show('Pacote criado.'); }
      else if (editing) { await patchAdminPackage(editing.id, body); show('Pacote atualizado.'); }
      setEditing(null);
      data.reload();
    } catch (e) { setFormError(errMsg(e)); } finally { setBusy(false); }
  }

  const sold = data.data?.sold ?? [];
  const soldRevenue = sold.reduce((sum, p) => sum + (p.revenueCents || 0), 0);

  return (
    <section aria-label="Pacotes de serviços" className="mt-10">
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <h3 className="text-xl font-bold flex-1">Pacotes</h3>
        <button type="button" className="btn-gold" onClick={() => open('new')}>
          <Plus size={18} aria-hidden /> Novo pacote
        </button>
      </div>
      {data.loading ? <Loading label="Carregando pacotes…" />
        : data.error ? <ErrorBox message={data.error} onRetry={data.reload} />
        : data.data && (
          <>
            {data.data.packages.length ? (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {data.data.packages.map((p) => (
                  <GlassCard key={String(p.id)}>
                    <div className="flex items-start gap-2">
                      <h4 className="font-bold flex-1 min-w-0">{p.name}</h4>
                      <span className="text-xs font-bold" style={{ color: p.isActive ? 'var(--success)' : 'var(--muted)' }}>
                        {p.isActive ? 'Ativo' : 'Inativo'}
                      </span>
                    </div>
                    <p className="mt-1 font-medium">{itemsText(p)}</p>
                    <p className="text-muted text-sm mt-1">{validityText(p)}</p>
                    <p className="text-muted text-sm">
                      Falta da cliente {p.noShowConsumesSession ? 'consome' : 'não consome'} sessão.
                    </p>
                    <p className="text-xl font-bold text-gold mt-2">{money(p.priceCents)}</p>
                    <div className="flex gap-2 mt-3">
                      <button type="button" className="btn-ghost flex-1" onClick={() => open(p)}>
                        <Pencil size={16} aria-hidden /> Editar
                      </button>
                      <button type="button" className="btn-ghost" aria-label={`Excluir pacote ${p.name}`}
                        onClick={() => setDeleting(p)}>
                        <Trash2 size={16} aria-hidden />
                      </button>
                    </div>
                  </GlassCard>
                ))}
              </div>
            ) : (
              <EmptyState title="Nenhum pacote cadastrado"
                text="Crie pacotes só mão, só pé ou mão+pé, com sessões no mês e valor fechado." />
            )}

            <h4 className="text-lg font-bold mt-8 mb-3">Pacotes vendidos</h4>
            {sold.length ? (
              <>
                <p className="text-muted text-sm mb-3">
                  {sold.length} pacote{sold.length > 1 ? 's' : ''} vendido{sold.length > 1 ? 's' : ''}
                  {soldRevenue > 0 ? ` • receita ${money(soldRevenue)}` : ''}
                </p>
                <div className="grid gap-3 md:grid-cols-2">
                  {sold.map((p) => (
                    <GlassCard key={String(p.id)} className="!p-4">
                      <div className="flex flex-wrap gap-2 items-start">
                        <p className="font-semibold flex-1 min-w-0">{p.clientName || 'Cliente'} — {p.name}</p>
                        <span className="text-muted text-sm">{MY_STATUS[p.status] ?? p.status}</span>
                      </div>
                      <p className="text-muted text-sm mt-1">
                        {p.items.map((i) => `${i.serviceName}: ${i.used}/${i.sessionsPerPeriod} usadas (restam ${i.remaining})`).join(' • ')}
                        {p.expiresAt ? ` • até ${dateShort(p.expiresAt.slice(0, 10))}` : ''}
                      </p>
                    </GlassCard>
                  ))}
                </div>
              </>
            ) : (
              <p className="text-muted">Nenhum pacote vendido ainda.</p>
            )}
          </>
        )}

      {editing && (
        <Modal title={editing === 'new' ? 'Novo pacote' : 'Editar pacote'} onClose={() => setEditing(null)}>
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            {formError && <Notice kind="error">{formError}</Notice>}
            <PhotoInput label="Foto do pacote (opcional)" name={form.name || "Pacote"} src={form.photoUrl}
              onChange={(photoUrl) => setForm({ ...form, photoUrl })} />
            <TextField label="Nome do pacote" required value={form.name}
              onChange={(name) => setForm({ ...form, name })} placeholder="Ex.: Mão + Pé do mês" />
            <TextField label="Descrição (opcional)" rows={2} value={form.description}
              onChange={(description) => setForm({ ...form, description })} />
            <TextField label="Valor do pacote (R$)" required inputMode="decimal" value={form.price}
              onChange={(price) => setForm({ ...form, price })} placeholder="Ex.: 180,00" />
            <fieldset>
              <legend className="field-label">Sessões por serviço no período</legend>
              <p className="text-muted text-sm mb-2">
                Preencha só mão, só pé ou os dois — deixe zero no que não entra no pacote.
              </p>
              <div className="flex flex-col gap-3">
                {services.filter((s) => s.isActive).map((s) => (
                  <TextField key={String(s.id)} label={`Sessões de ${s.name}`} type="number"
                    inputMode="numeric"
                    value={form.sessions[String(s.id)] ?? ''}
                    onChange={(v) => setForm({
                      ...form, sessions: { ...form.sessions, [String(s.id)]: v },
                    })} placeholder="0" />
                ))}
              </div>
            </fieldset>
            <SelectField label="Validade" value={form.validityKind}
              onChange={(v) => setForm({ ...form, validityKind: v as PackageForm['validityKind'] })}
              options={[
                { value: 'mes_civil', label: 'Mês civil (sessões renovam a cada mês)' },
                { value: 'dias_corridos', label: 'Dias corridos a partir da ativação' },
              ]} />
            {form.validityKind === 'dias_corridos' && (
              <TextField label="Validade em dias" type="number" inputMode="numeric"
                value={form.validityDays}
                onChange={(validityDays) => setForm({ ...form, validityDays })} />
            )}
            <Toggle label="Falta da cliente consome uma sessão" checked={form.noShowConsumesSession}
              onChange={(noShowConsumesSession) => setForm({ ...form, noShowConsumesSession })} />
            <Toggle label={form.isActive ? 'Pacote ativo (visível para contratar)' : 'Pacote inativo'}
              checked={form.isActive} onChange={(isActive) => setForm({ ...form, isActive })} />
            <div className="flex flex-col-reverse sm:flex-row gap-3">
              <button type="button" className="btn-ghost flex-1" disabled={busy}
                onClick={() => setEditing(null)}>Cancelar</button>
              <button type="submit" className="btn-gold flex-1" disabled={busy}>
                {busy ? 'Salvando…' : editing === 'new' ? 'Criar pacote' : 'Salvar pacote'}
              </button>
            </div>
          </form>
        </Modal>
      )}
      {deleting && (
        <ConfirmDialog title="Excluir pacote?" danger busy={busy}
          text={`"${deleting.name}" sai da vitrine. Pacotes já vendidos e o histórico são preservados.`}
          confirmLabel="Sim, excluir" onClose={() => setDeleting(null)}
          onConfirm={() => {
            setBusy(true);
            deleteAdminPackage(deleting.id)
              .then(() => { show('Pacote excluído.'); setDeleting(null); data.reload(); })
              .catch((e) => setFormError(errMsg(e)))
              .finally(() => setBusy(false));
          }} />
      )}
      {toast}
    </section>
  );
}
