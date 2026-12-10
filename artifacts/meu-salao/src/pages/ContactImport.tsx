import { useMemo, useState } from 'react';
import { BookUser, CheckCircle2, FileUp, TriangleAlert, Upload } from 'lucide-react';
import {
  importContacts, previewContactsImport,
  type ImportPreview, type ImportPreviewItem, type ImportResult,
} from '../lib/api';
import { errMsg, maskPhone } from '../lib/format';
import { EmptyState, ErrorBox, GlassCard, Loading, Notice, PageTitle } from '../components/ui';

/**
 * Importar contatos da agenda (admin/profissional).
 * Realidade honesta: o seletor nativo (Contact Picker API) existe no Chrome
 * Android; no Safari/iPhone ele NÃO existe — lá o caminho é exportar um
 * arquivo .vcf da agenda e importar aqui. Nada é prometido onde não há.
 */

interface ContactsManagerLike {
  select: (props: string[], opts: { multiple: boolean }) => Promise<
    { name?: string[]; tel?: string[]; email?: string[] }[]
  >;
}

function contactsManager(): ContactsManagerLike | null {
  const nav = navigator as Navigator & { contacts?: ContactsManagerLike };
  if ('contacts' in navigator && 'ContactsManager' in window && nav.contacts?.select) {
    return nav.contacts;
  }
  return null;
}

type Action = 'create' | 'update_missing' | 'skip';

const STATUS_LABEL: Record<ImportPreviewItem['status'], string> = {
  new: 'Novo',
  duplicate: 'Já é cliente',
  conflict: 'Conflito',
  invalid: 'Inválido',
};

function defaultAction(item: ImportPreviewItem): Action {
  if (item.status === 'new') return 'create';
  if (item.status === 'duplicate' || item.status === 'conflict') return 'update_missing';
  return 'skip';
}
const selectable = (item: ImportPreviewItem) => item.status !== 'invalid';

export function ContactImportPage() {
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [actions, setActions] = useState<Record<number, Action>>({});
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);
  const nativePicker = useMemo(() => contactsManager(), []);

  function applyPreview(p: ImportPreview) {
    setPreview(p);
    setResult(null);
    setSelected(new Set(p.items.filter(selectable).map((i) => i.index)));
    setActions(Object.fromEntries(p.items.map((i) => [i.index, defaultAction(i)])));
  }

  async function fromNativePicker() {
    if (!nativePicker) return;
    setBusy('picker'); setError('');
    try {
      const picked = await nativePicker.select(['name', 'tel', 'email'], { multiple: true });
      if (!picked.length) { setBusy(''); return; }
      const contacts = picked.map((c) => ({
        name: (c.name ?? [])[0] ?? '',
        phones: c.tel ?? [],
        emails: c.email ?? [],
      }));
      applyPreview(await previewContactsImport({ source: 'contacts', contacts }));
    } catch (e) {
      setError(errMsg(e));
    } finally { setBusy(''); }
  }

  async function fromVcf(file: File | undefined) {
    if (!file) return;
    setBusy('vcf'); setError('');
    try {
      const vcfText = await file.text();
      if (!/BEGIN:VCARD/i.test(vcfText)) {
        throw new Error('Esse arquivo não parece um .vcf de contatos. Exporte a agenda como vCard (.vcf) e tente de novo.');
      }
      applyPreview(await previewContactsImport({ source: 'vcard', vcfText }));
    } catch (e) {
      setError(errMsg(e));
    } finally { setBusy(''); }
  }

  const items = preview?.items ?? [];
  const selectableItems = items.filter(selectable);
  const chosen = items.filter((i) => selected.has(i.index) && selectable(i)
    && (actions[i.index] ?? defaultAction(i)) !== 'skip');

  async function runImport() {
    if (!chosen.length || busy) return;
    setBusy('import'); setError('');
    try {
      const r = await importContacts(chosen.map((i) => ({
        name: i.name, phone: i.phone, whatsapp: i.whatsapp, email: i.email,
        action: actions[i.index] ?? defaultAction(i),
        existingClientId: i.existingClientId,
      })));
      setResult(r);
      setPreview(null);
      setSelected(new Set());
    } catch (e) {
      setError(errMsg(e));
    } finally { setBusy(''); }
  }

  const toggle = (item: ImportPreviewItem, on: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(item.index); else next.delete(item.index);
      return next;
    });
  };

  return (
    <div className="anim-rise">
      <PageTitle title="Importar contatos"
        subtitle="Traga clientes da agenda do celular, um a um ou todos de uma vez, conferindo antes de importar." />
      {error && <div className="mb-4"><ErrorBox message={error} /></div>}

      <div className="grid gap-4 md:grid-cols-2">
        <GlassCard>
          <h3 className="text-lg font-bold flex items-center gap-2">
            <BookUser className="text-gold" size={20} aria-hidden /> Da agenda do celular
          </h3>
          {nativePicker ? (
            <>
              <p className="text-muted text-sm mt-1">
                Este aparelho tem o seletor de contatos: escolha um ou vários e confira a lista
                antes de importar.
              </p>
              <button type="button" className="btn-gold mt-4" disabled={Boolean(busy)}
                onClick={() => void fromNativePicker()}>
                <BookUser size={17} aria-hidden />
                {busy === 'picker' ? 'Abrindo agenda…' : 'Importar da agenda'}
              </button>
            </>
          ) : (
            <p className="text-muted text-sm mt-1">
              Neste navegador o seletor nativo de contatos não está disponível (no iPhone/Safari
              ele não existe). Use a importação por arquivo .vcf ao lado — funciona em qualquer aparelho.
            </p>
          )}
        </GlassCard>

        <GlassCard>
          <h3 className="text-lg font-bold flex items-center gap-2">
            <FileUp className="text-gold" size={20} aria-hidden /> Arquivo .vcf da agenda
          </h3>
          <p className="text-muted text-sm mt-1">
            <strong>iPhone:</strong> Contatos → selecione os contatos (ou um grupo) → Compartilhar →
            salvar o arquivo .vcf. <strong>Android:</strong> Contatos → ⋮ → Exportar → arquivo .vcf.
            Depois escolha o arquivo aqui.
          </p>
          <label htmlFor="import-vcf" className="btn-gold mt-4 cursor-pointer !min-h-11">
            <Upload size={17} aria-hidden /> {busy === 'vcf' ? 'Lendo arquivo…' : 'Escolher arquivo .vcf'}
          </label>
          <input id="import-vcf" type="file" accept=".vcf,text/vcard,text/x-vcard" className="sr-only"
            aria-label="Arquivo de contatos .vcf"
            onChange={(e) => { void fromVcf(e.target.files?.[0]); e.target.value = ''; }} />
        </GlassCard>
      </div>

      {busy === 'picker' || busy === 'vcf' ? (
        <div className="mt-5"><Loading label="Conferindo contatos…" /></div>
      ) : null}

      {result && (
        <GlassCard className="mt-5">
          <h3 className="text-lg font-bold flex items-center gap-2">
            <CheckCircle2 className="text-gold" size={20} aria-hidden /> Importação concluída
          </h3>
          <p className="mt-2" role="status">
            <strong className="text-gold">{result.created}</strong> cliente(s) criada(s),{' '}
            <strong className="text-gold">{result.updated}</strong> atualizada(s) com dados que faltavam,{' '}
            <strong className="text-gold">{result.skipped}</strong> ignorada(s)
            {result.conflicts > 0 && <>, <strong>{result.conflicts}</strong> em conflito</>}
            {result.errors > 0 && <>, <strong>{result.errors}</strong> com erro</>}.
          </p>
        </GlassCard>
      )}

      {preview && (
        <section aria-label="Pré-visualização da importação" className="mt-6 flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-xl font-bold mr-2">Confira quem entra</h3>
            <span className="text-muted text-sm" role="status">
              {chosen.length} de {selectableItems.length} selecionado(s)
              {items.length !== selectableItems.length
                ? ` • ${items.length - selectableItems.length} inválido(s) bloqueado(s)` : ''}
            </span>
            <span className="flex-1" />
            <button type="button" className="btn-ghost !min-h-11 text-sm"
              onClick={() => setSelected(new Set(selectableItems.map((i) => i.index)))}>
              Selecionar todos
            </button>
            <button type="button" className="btn-ghost !min-h-11 text-sm"
              onClick={() => setSelected(new Set())}>
              Desmarcar todos
            </button>
          </div>

          {items.length === 0 ? (
            <EmptyState title="Nenhum contato no arquivo"
              text="Não encontramos contatos para importar. Confira o arquivo exportado da agenda." />
          ) : (
            <div className="flex flex-col gap-3">
              {items.map((item) => {
                const canSelect = selectable(item);
                const action = actions[item.index] ?? defaultAction(item);
                const contactLine = [item.whatsapp || item.phone ? maskPhone(item.whatsapp || item.phone) : '', item.email]
                  .filter(Boolean).join(' • ');
                return (
                  <GlassCard key={item.index} className={`!p-4 ${canSelect ? '' : 'opacity-70'}`}>
                    <div className="flex items-start gap-3">
                      <label className="flex items-center min-h-11 min-w-11 justify-center cursor-pointer">
                        <input type="checkbox" className="accent-[#C5A15B] w-6 h-6"
                          disabled={!canSelect}
                          checked={canSelect && selected.has(item.index)}
                          aria-label={`Selecionar ${item.name || 'contato sem nome'} para importar`}
                          onChange={(e) => toggle(item, e.target.checked)} />
                      </label>
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold">
                          {item.name || 'Sem nome'}
                          <span className={`ml-2 text-xs font-bold uppercase ${item.status === 'new' ? 'text-gold' : ''}`}
                            style={item.status === 'invalid' || item.status === 'conflict'
                              ? { color: 'var(--danger)' } : undefined}>
                            {STATUS_LABEL[item.status]}
                          </span>
                        </p>
                        {contactLine && <p className="text-muted text-sm">{contactLine}</p>}
                        {item.existingClientName && (
                          <p className="text-muted text-sm">Já cadastrada como {item.existingClientName}.</p>
                        )}
                        {item.conflicts.map((c) => (
                          <p key={c} className="text-sm flex items-center gap-1.5" style={{ color: 'var(--danger)' }}>
                            <TriangleAlert size={14} aria-hidden /> {c}
                          </p>
                        ))}
                        {item.errors.map((e) => (
                          <p key={e} className="text-sm" style={{ color: 'var(--danger)' }}>{e}</p>
                        ))}
                      </div>
                      {canSelect && (
                        <label className="shrink-0">
                          <span className="sr-only">Ação para {item.name || 'contato'}</span>
                          <select className="input-glass !w-auto !min-h-11 text-sm" value={action}
                            onChange={(e) => setActions({ ...actions, [item.index]: e.target.value as Action })}>
                            {item.status === 'new' && <option value="create">Criar cliente</option>}
                            {(item.status === 'duplicate' || item.status === 'conflict') && (
                              <option value="update_missing">Preencher faltantes</option>
                            )}
                            <option value="skip">Ignorar</option>
                          </select>
                        </label>
                      )}
                    </div>
                  </GlassCard>
                );
              })}
            </div>
          )}

          <button type="button" className="btn-gold self-start" disabled={!chosen.length || Boolean(busy)}
            onClick={() => void runImport()}>
            <Upload size={17} aria-hidden />
            {busy === 'import' ? 'Importando…'
              : chosen.length === 1 ? 'Importar 1 contato selecionado'
              : `Importar ${chosen.length} contatos selecionados`}
          </button>
          {!chosen.length && items.length > 0 && (
            <Notice kind="info">Selecione pelo menos um contato válido para importar.</Notice>
          )}
        </section>
      )}
    </div>
  );
}
