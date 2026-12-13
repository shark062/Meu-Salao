import { useEffect, useMemo, useRef, useState } from 'react';
import { BookUser, CheckCircle2, TriangleAlert, Upload } from 'lucide-react';
import {
  importContacts, previewContactsImport,
  type ImportPreview, type ImportPreviewItem, type ImportResult,
} from '../lib/api';
import { errMsg, maskPhone } from '../lib/format';
import {
  EXPORT_STEPS, chromeIntentUrl, chunkContacts, contactsFileAccept,
  decodeContactsFile, detectContactPicker, detectPlatform,
  parseContactsCsv, pickContacts, pickerProperties, prepareVcfBatches,
  resolveImportRoute,
} from '../lib/contact-import-client';
import { EmptyState, ErrorBox, GlassCard, Loading, Notice, PageTitle } from '../components/ui';

/**
 * Importar contatos da agenda (admin/profissional) — um botão só.
 * A detecção é automática e invisível: com seletor nativo (Chrome/Edge/
 * Samsung no Android) abre a agenda; sem ele (Safari/iPhone, Firefox,
 * computador) abre direto o arquivo .vcf/.csv exportado da agenda.
 * Ajuda de exportação só atrás do link discreto "como exportar?".
 */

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

/**
 * Mescla pré-visualizações de vários lotes numa lista só, reindexando e
 * marcando duplicados entre lotes (o servidor deduplica dentro do lote;
 * entre lotes, quem repete telefone/e-mail vira duplicado ignorável).
 */
function mergePreviews(previews: ImportPreview[]): ImportPreview {
  if (previews.length === 1) return previews[0]!;
  const items: ImportPreviewItem[] = [];
  const seen = new Set<string>();
  for (const preview of previews) {
    for (const item of preview.items) {
      const merged = { ...item, index: items.length };
      const keys = [item.whatsapp, item.phone, item.email]
        .filter(Boolean)
        .map((v) => v.replace(/\D/g, '') || v.toLowerCase());
      if (merged.status === 'new' && keys.some((k) => seen.has(k))) {
        merged.status = 'duplicate';
        merged.errors = [...item.errors, 'Duplicado de outro contato da agenda.'];
      }
      keys.forEach((k) => seen.add(k));
      items.push(merged);
    }
  }
  return { items, summary: { total: items.length } };
}

export function ContactImportPage() {
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [actions, setActions] = useState<Record<number, Action>>({});
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);
  const [notice, setNotice] = useState('');
  const [pickerGone, setPickerGone] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [visibleCount, setVisibleCount] = useState(100);
  const platform = useMemo(
    () => detectPlatform(navigator.userAgent, navigator.maxTouchPoints),
    [],
  );
  const fileRef = useRef<HTMLInputElement>(null);
  const picker = useMemo(
    () => detectContactPicker(
      navigator as Navigator & { contacts?: unknown },
      window.isSecureContext,
    ),
    [],
  );
  const route = resolveImportRoute(picker, pickerGone);
  const nativePicker = route === 'native' && picker.kind === 'available'
    ? picker.manager
    : null;
  const [pickerProps, setPickerProps] = useState<string[] | null>(null);

  // Consulta as propriedades suportadas já na abertura da tela: entre
  // o toque e o select não pode haver await, senão a ativação do
  // usuário expira e o navegador bloqueia a abertura da agenda.
  useEffect(() => {
    if (picker.kind !== 'available') return;
    let alive = true;
    void pickerProperties(picker.manager).then((props) => {
      if (alive) setPickerProps(props);
    });
    return () => { alive = false; };
  }, [picker]);

  function applyPreview(p: ImportPreview) {
    setVisibleCount(100);
    setPreview(p);
    setResult(null);
    setSelected(new Set(p.items.filter(selectable).map((i) => i.index)));
    setActions(Object.fromEntries(p.items.map((i) => [i.index, defaultAction(i)])));
  }

  async function fromNativePicker() {
    if (!nativePicker) return;
    // pickContacts chama o select de forma síncrona (ativação do toque);
    // só depois mexemos no estado da tela.
    const outcomePromise = pickContacts(nativePicker, pickerProps ?? undefined);
    setBusy('picker'); setError(''); setNotice('');
    const outcome = await outcomePromise;
    try {
      if (outcome.kind === 'picked') {
        // Seleção grande (agenda inteira) vai em lotes de 1000, igual
        // ao arquivo: a API recusa lote maior que isso de uma vez.
        const previews: ImportPreview[] = [];
        for (const batch of chunkContacts(outcome.contacts)) {
          previews.push(await previewContactsImport({
            source: 'contacts', contacts: batch,
          }));
        }
        applyPreview(mergePreviews(previews));
        if (previews.length > 1) {
          setNotice(`Agenda grande: ${outcome.contacts.length} contatos conferidos em ${previews.length} partes, numa lista só aqui embaixo.`);
        }
      } else if (outcome.kind === 'retry') {
        setPickerProps(outcome.properties);
        setNotice(outcome.message);
      } else if (outcome.kind === 'empty') {
        setNotice('Nenhum contato foi selecionado. Toque em "Importar contatos" e escolha um ou vários.');
      } else if (outcome.kind === 'cancelled') {
        setNotice('Seleção cancelada — nenhum contato foi importado.');
      } else {
        // Bloqueado ou não suportado: o botão continua tentando abrir
        // a agenda no próximo toque (nunca cai em fotos/vídeos).
        setPickerGone(true);
        setError(outcome.message);
      }
    } catch (e) {
      setError(errMsg(e));
    } finally { setBusy(''); }
  }

  /**
   * Botão único: com seletor nativo abre a agenda; no Android sem
   * seletor (Samsung Internet etc.) abre o site no Chrome, que é quem
   * acessa a agenda — nunca o seletor de fotos/vídeos. Arquivo só
   * pelo link explícito abaixo do botão.
   */
  function handleImportClick() {
    if (busy) return;
    if (route === 'native') void fromNativePicker();
    else if (platform === 'android') {
      window.location.href = chromeIntentUrl(window.location.host);
    } else fileRef.current?.click();
  }

  async function fromFile(file: File | undefined) {
    if (!file) return;
    setBusy('vcf'); setError(''); setNotice('');
    try {
      const text = decodeContactsFile(await file.arrayBuffer());
      if (/BEGIN:VCARD/i.test(text)) {
        const { batches, totalCards } = prepareVcfBatches(text);
        if (totalCards === 0) {
          throw new Error('Não encontramos contatos nesse arquivo. Exporte a agenda como vCard (.vcf) e tente de novo.');
        }
        const previews: ImportPreview[] = [];
        for (const batch of batches) {
          previews.push(await previewContactsImport({ source: 'vcard', vcfText: batch }));
        }
        applyPreview(mergePreviews(previews));
        if (batches.length > 1) {
          setNotice(`Agenda grande: ${totalCards} contatos conferidos em ${batches.length} partes, numa lista só aqui embaixo.`);
        }
        return;
      }
      const csvContacts = parseContactsCsv(text);
      if (csvContacts && csvContacts.length > 0) {
        const previews: ImportPreview[] = [];
        for (const batch of chunkContacts(csvContacts)) {
          previews.push(await previewContactsImport({
            source: 'contacts', contacts: batch,
          }));
        }
        applyPreview(mergePreviews(previews));
        return;
      }
      throw new Error(
        'Esse arquivo não parece uma agenda de contatos (.vcf ou .csv). ' +
        'Toque em "como exportar?" para ver como gerar o arquivo da agenda.',
      );
    } catch (e) {
      setError(errMsg(e));
    } finally { setBusy(''); }
  }

  const items = preview?.items ?? [];
  const selectableItems = items.filter(selectable);
  const chosen = items.filter((i) => selected.has(i.index) && selectable(i)
    && (actions[i.index] ?? defaultAction(i)) !== 'skip');

  async function runImport(all = false) {
    // Multisseleção (checkboxes) ou todos os válidos de uma vez.
    const toImport = all
      ? selectableItems.filter(
          (i) => (actions[i.index] ?? defaultAction(i)) !== 'skip',
        )
      : chosen;
    if (!toImport.length || busy) return;
    if (all) setSelected(new Set(selectableItems.map((i) => i.index)));
    setBusy('import'); setError('');
    try {
      // Importação final também em lotes de 1000 (limite da API),
      // somando os contadores de todos os lotes.
      const items = toImport.map((i) => ({
        name: i.name, phone: i.phone, whatsapp: i.whatsapp, email: i.email,
        action: actions[i.index] ?? defaultAction(i),
        existingClientId: i.existingClientId,
      }));
      const r: ImportResult = {
        created: 0, updated: 0, skipped: 0, conflicts: 0, errors: 0, results: [],
      };
      for (const batch of chunkContacts(items)) {
        const part = await importContacts(batch);
        r.created += part.created;
        r.updated += part.updated;
        r.skipped += part.skipped;
        r.conflicts += part.conflicts;
        r.errors += part.errors;
        r.results = [...r.results, ...part.results];
      }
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
      {notice && <div className="mb-4"><Notice kind="info">{notice}</Notice></div>}

      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); void fromFile(e.dataTransfer.files?.[0]); }}
      >
      <GlassCard>
        <div className="flex flex-col items-center text-center py-2">
          <button type="button" className="btn-gold !min-h-14 !px-8 text-base"
            disabled={Boolean(busy)} onClick={handleImportClick}>
            <BookUser size={19} aria-hidden />
            Importar contatos
          </button>
          {platform === 'android' && picker.kind !== 'available' && (
            <p className="text-muted text-sm mt-3">
              Este navegador não abre a agenda direto. Toque em "Importar
              contatos" para abrir no Chrome e importar da agenda.
            </p>
          )}
          {route === 'file' && platform !== 'android' && (
            <p className="text-muted text-sm mt-3">
              Neste aparelho, escolha o arquivo de contatos exportado da agenda.
            </p>
          )}
          <button type="button"
            className="text-gold text-sm underline underline-offset-4 mt-1 min-h-11 px-2"
            onClick={() => fileRef.current?.click()}>
            ou usar arquivo exportado (.vcf/.csv)
          </button>
          <button type="button"
            className="text-gold text-sm underline underline-offset-4 min-h-11 px-2"
            aria-expanded={showHelp}
            onClick={() => setShowHelp((v) => !v)}>
            como exportar?
          </button>
          {showHelp && (
            <div className="text-left mt-1 max-w-md">
              <p className="font-semibold text-sm">{EXPORT_STEPS[platform].title}</p>
              <ol className="text-muted text-sm mt-1 list-decimal pl-5 flex flex-col gap-1">
                {EXPORT_STEPS[platform].steps.map((step) => <li key={step}>{step}</li>)}
              </ol>
            </div>
          )}
          <p className="text-muted text-xs mt-2">
            Diagnóstico: agenda={picker.kind} · aparelho={platform} ·{' '}
            {/SamsungBrowser/i.test(navigator.userAgent)
              ? 'Samsung Internet'
              : /Chrome/i.test(navigator.userAgent) ? 'Chrome' : 'outro navegador'}
            {' · '}
            {window.matchMedia('(display-mode: standalone)').matches
              ? 'app instalado' : 'navegador'}
          </p>
        </div>
        {/* accept vCard/CSV: sem ele o Android abre fotos/vídeos em vez
            dos documentos. Só no iPhone fica sem accept (.vcf cinza). */}
        <input ref={fileRef} type="file" className="sr-only"
          accept={contactsFileAccept(platform)}
          aria-label="Arquivo de contatos .vcf ou .csv"
          onChange={(e) => { void fromFile(e.target.files?.[0]); e.target.value = ''; }} />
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
              {items.slice(0, visibleCount).map((item) => {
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

          {items.length > visibleCount && (
            <button type="button" className="btn-ghost self-start !min-h-11"
              onClick={() => setVisibleCount((v) => v + 200)}>
              Mostrar mais contatos ({visibleCount} de {items.length} na tela —
              a seleção vale para todos)
            </button>
          )}
          <div className="flex flex-wrap gap-3">
          <button type="button" className="btn-gold" disabled={!chosen.length || Boolean(busy)}
            onClick={() => void runImport()}>
            <Upload size={17} aria-hidden />
            {busy === 'import' ? 'Importando…'
              : chosen.length === 1 ? 'Importar 1 contato selecionado'
              : `Importar ${chosen.length} contatos selecionados`}
          </button>
          <button type="button" className="btn-ghost !min-h-11"
            disabled={!selectableItems.length || Boolean(busy)}
            onClick={() => void runImport(true)}>
            <Upload size={17} aria-hidden />
            {busy === 'import' ? 'Importando…'
              : `Importar todos (${selectableItems.length})`}
          </button>
          </div>
          {!chosen.length && items.length > 0 && (
            <Notice kind="info">Selecione pelo menos um contato válido para importar.</Notice>
          )}
        </section>
      )}
    </div>
  );
}
