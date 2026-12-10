import { useMemo, useState } from 'react';
import {
  AlertTriangle, ArrowLeft, BadgeCheck, ClipboardList, FileSignature, Scale, ShieldCheck,
} from 'lucide-react';
import {
  downloadAdminDocumentPdf, fetchAdminAnamneses, fetchAdminAnamnesis, fetchAdminDocument,
  fetchAdminDocuments, fetchAdminTerms, fetchClientRecord, resendAdminDocument,
  updateAdminTerm, type AdminAnamnesisItem, type Consent, type ConsentKind,
  type DeliveryChannel, type Prontuario, type SalonDocument, type Term,
} from '../lib/api';
import { dateOnly, errMsg, maskPhone } from '../lib/format';
import {
  Avatar, EmptyState, ErrorBox, GlassCard, Loading, Modal, Notice, PageTitle,
  SearchInput, Tabs, TextField, useFetch, useToast,
} from '../components/ui';
import {
  AnswersSummary, CONSENT_DEFS, DocumentCard, DocumentDetail, RecordTimeline,
  RiskFlags, TechniqueComparison, documentTitle,
} from '../components/records';

/* ================= Anamneses (admin) ================= */

type AnamnesisFilter = 'todas' | 'validas' | 'vencidas' | 'inexistentes' | 'atencao';

/** View admin `anamneses`. */
export function AnamnesesAdminPage() {
  const list = useFetch(fetchAdminAnamneses);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<AnamnesisFilter>('todas');
  const [detail, setDetail] = useState<{
    item: AdminAnamnesisItem; consents: Consent[]; riskFlags: string[];
  } | null>(null);
  const [detailLoading, setDetailLoading] = useState('');
  const [detailError, setDetailError] = useState('');
  const [recordFor, setRecordFor] = useState<{ name: string; record: Prontuario } | null>(null);
  const [recordLoading, setRecordLoading] = useState('');
  const { toast, show } = useToast();

  const items = useMemo(() => {
    const all = list.data ?? [];
    const q = search.trim().toLowerCase();
    return all.filter((i) => {
      if (q && !`${i.clientName} ${i.email} ${i.phone}`.toLowerCase().includes(q)) return false;
      if (filter === 'validas') return i.hasValid;
      if (filter === 'vencidas') return i.expired && !i.hasValid;
      if (filter === 'inexistentes') return !i.exists;
      if (filter === 'atencao') return i.riskFlags.length > 0;
      return true;
    });
  }, [list.data, search, filter]);

  const counts = useMemo(() => {
    const all = list.data ?? [];
    return {
      validas: all.filter((i) => i.hasValid).length,
      vencidas: all.filter((i) => i.expired && !i.hasValid).length,
      inexistentes: all.filter((i) => !i.exists).length,
      atencao: all.filter((i) => i.riskFlags.length > 0).length,
    };
  }, [list.data]);

  async function openDetail(item: AdminAnamnesisItem) {
    // :id é o id devolvido pela lista; clientId é o fallback se a lista não trouxer id próprio.
    const detailId = item.id ?? item.clientId;
    if (detailId === null || detailId === undefined || detailId === '') {
      show('Esta cliente ainda não tem ficha para abrir.', 'error');
      return;
    }
    setDetailLoading(String(item.id ?? item.clientId));
    setDetailError('');
    try {
      const result = await fetchAdminAnamnesis(detailId);
      setDetail({
        item: { ...item, ...result.item, form: result.form ?? item.form },
        consents: result.consents,
        riskFlags: result.riskFlags,
      });
    } catch (e) {
      setDetailError(errMsg(e));
      setDetail({ item, consents: [], riskFlags: item.riskFlags });
    } finally { setDetailLoading(''); }
  }

  async function openRecord(item: AdminAnamnesisItem) {
    if (item.clientId === null || item.clientId === undefined || item.clientId === '') {
      show('Não foi possível identificar a cliente para abrir o prontuário.', 'error');
      return;
    }
    setRecordLoading(String(item.clientId));
    try {
      const record = await fetchClientRecord(item.clientId);
      setRecordFor({ name: item.clientName || record.clientName || 'Cliente', record });
    } catch (e) {
      show(errMsg(e), 'error');
    } finally { setRecordLoading(''); }
  }

  if (recordFor) {
    return (
      <div className="anim-rise max-w-3xl mx-auto">
        <button type="button" className="btn-ghost mb-4" onClick={() => setRecordFor(null)}>
          <ArrowLeft size={18} aria-hidden /> Voltar às anamneses
        </button>
        <PageTitle title={`Prontuário de ${recordFor.name}`}
          subtitle="Atendimentos, técnicas, produtos, fotos autorizadas, documentos e anamneses." />
        <div className="flex flex-col gap-5">
          <TechniqueComparison records={recordFor.record.records} />
          <RecordTimeline record={recordFor.record}
            emptyText="Esta cliente ainda não tem atendimentos, técnicas ou documentos registrados." />
        </div>
      </div>
    );
  }

  return (
    <div className="anim-rise max-w-4xl mx-auto">
      <PageTitle title="Anamneses"
        subtitle="Fichas das clientes, validade e pontos de atenção antes de cada procedimento." />
      {toast}
      {list.loading ? <Loading label="Carregando anamneses…" />
        : list.error || !list.data
          ? <ErrorBox message={list.error || 'Não foi possível carregar as anamneses.'} onRetry={list.reload} />
          : (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
                <CountCard label="Válidas" value={counts.validas} />
                <CountCard label="Vencidas" value={counts.vencidas} danger={counts.vencidas > 0} />
                <CountCard label="Sem ficha" value={counts.inexistentes} danger={counts.inexistentes > 0} />
                <CountCard label="Com atenção" value={counts.atencao} danger={counts.atencao > 0} />
              </div>
              <div className="flex flex-col gap-3 mb-5">
                <SearchInput value={search} onChange={setSearch} label="Buscar cliente por nome, e-mail ou telefone" />
                <Tabs label="Filtrar anamneses" value={filter} onChange={setFilter}
                  options={[
                    { value: 'todas', label: 'Todas' },
                    { value: 'validas', label: 'Válidas' },
                    { value: 'vencidas', label: 'Vencidas' },
                    { value: 'inexistentes', label: 'Sem ficha' },
                    { value: 'atencao', label: 'Com atenção' },
                  ]} />
              </div>
              {items.length ? (
                <div className="flex flex-col gap-4">
                  {items.map((item, idx) => (
                    <GlassCard key={String(item.id ?? item.clientId ?? idx)} className="glass-hover">
                      <div className="flex items-start gap-3.5 flex-wrap">
                        <Avatar name={item.clientName} size={52} />
                        <div className="flex-1 min-w-52">
                          <h3 className="font-bold text-lg leading-snug">{item.clientName || 'Cliente sem nome'}</h3>
                          <p className="text-muted text-sm">
                            {[item.email, item.phone ? maskPhone(item.phone) : ''].filter(Boolean).join(' • ') || 'Sem contato informado'}
                          </p>
                          <p className="text-muted text-sm mt-0.5">
                            {item.signedAt ? `Assinada em ${dateOnly(item.signedAt)}` : 'Nunca assinou'}
                            {item.validUntil ? ` • válida até ${dateOnly(item.validUntil)}` : ''}
                          </p>
                        </div>
                        <AnamnesisStatusPill item={item} />
                      </div>
                      {item.riskFlags.length > 0 && (
                        <div className="mt-4"><RiskFlags flags={item.riskFlags} /></div>
                      )}
                      <div className="flex flex-wrap gap-2.5 mt-4">
                        <button type="button" className="btn-gold flex-1 min-w-44"
                          disabled={!item.exists || detailLoading === String(item.id)}
                          onClick={() => void openDetail(item)}>
                          <ClipboardList size={18} aria-hidden />
                          {detailLoading === String(item.id) ? 'Abrindo ficha…' : item.exists ? 'Abrir ficha completa' : 'Sem ficha assinada'}
                        </button>
                        <button type="button" className="btn-ghost flex-1 min-w-44"
                          disabled={recordLoading === String(item.clientId)}
                          onClick={() => void openRecord(item)}>
                          <FileSignature size={18} aria-hidden />
                          {recordLoading === String(item.clientId) ? 'Abrindo prontuário…' : 'Prontuário da cliente'}
                        </button>
                      </div>
                    </GlassCard>
                  ))}
                </div>
              ) : (
                <EmptyState title="Nenhuma cliente neste filtro"
                  text="Ajuste a busca ou o filtro para ver outras fichas." />
              )}
            </>
          )}

      {detail && (
        <Modal wide title={`Anamnese de ${detail.item.clientName || 'cliente'}`}
          onClose={() => setDetail(null)}>
          <div className="flex flex-col gap-5">
            {detailError && (
              <Notice kind="error">
                Não conseguimos carregar a ficha completa ({detailError}). Mostrando o resumo da lista.
              </Notice>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <AnamnesisStatusPill item={detail.item} />
              <p className="text-muted text-sm">
                {detail.item.signedAt ? `Assinada em ${dateOnly(detail.item.signedAt)}` : ''}
                {detail.item.validUntil ? ` • válida até ${dateOnly(detail.item.validUntil)}` : ''}
              </p>
            </div>
            <RiskFlags flags={detail.riskFlags} />
            {detail.item.form ? (
              <AnswersSummary answers={detail.item.form.answers}
                nailConditions={detail.item.form.nailConditions} />
            ) : (
              <p className="text-muted">Respostas não disponíveis nesta consulta.</p>
            )}
            {detail.consents.length > 0 && (
              <div>
                <h4 className="font-bold mb-2 flex items-center gap-2">
                  <ShieldCheck size={18} className="text-gold" aria-hidden /> Autorizações da cliente
                </h4>
                <ul className="flex flex-col gap-2 text-sm">
                  {CONSENT_DEFS.map((def) => {
                    const c = detail.consents.find((x) => x.kind === def.kind);
                    const granted = c?.granted === true && !c.revokedAt;
                    return (
                      <li key={def.kind} className="glass !rounded-2xl px-4 py-3 flex justify-between gap-4">
                        <span className="text-muted">{def.short}</span>
                        <span className="font-semibold text-right">
                          {granted ? `Autorizado${c?.termVersion ? ` (termo v${c.termVersion})` : ''}`
                            : c?.revokedAt ? `Revogado em ${dateOnly(c.revokedAt)}` : 'Não autorizado'}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            <p className="text-muted text-xs">
              A abertura desta ficha é registrada em auditoria pelo sistema.
            </p>
            <button type="button" className="btn-ghost"
              disabled={recordLoading === String(detail.item.clientId)}
              onClick={() => { const item = detail.item; setDetail(null); void openRecord(item); }}>
              <FileSignature size={18} aria-hidden /> Ver prontuário completo da cliente
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function CountCard({ label, value, danger = false }: { label: string; value: number; danger?: boolean }) {
  return (
    <GlassCard className="!p-4 text-center">
      <p className="text-3xl font-bold" style={danger ? { color: 'var(--danger)' } : undefined}>
        <span className={danger ? '' : 'gold-text'}>{value}</span>
      </p>
      <p className="text-muted text-sm mt-0.5">{label}</p>
    </GlassCard>
  );
}

function AnamnesisStatusPill({ item }: { item: AdminAnamnesisItem }) {
  const label = item.hasValid ? 'Válida' : item.expired ? 'Vencida' : item.exists ? 'Assinada' : 'Inexistente';
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold uppercase tracking-wide border"
      style={item.hasValid
        ? { background: 'linear-gradient(135deg,#d8b66b,#c5a15b)', color: '#1c1608', borderColor: '#d8b66b' }
        : { color: 'var(--danger)', borderColor: 'var(--danger)', background: 'rgba(201,106,106,.10)' }}>
      {item.hasValid ? <BadgeCheck size={15} aria-hidden /> : <AlertTriangle size={15} aria-hidden />}
      {label}
    </span>
  );
}

/* ================= Documentos e assinaturas (admin) + termos ================= */

type DocsTab = 'documentos' | 'termos';

/** View admin `documentos-admin` (documentos + editor de termos em abas). */
export function DocumentsAdminPage() {
  const [tab, setTab] = useState<DocsTab>('documentos');
  const { toast, show } = useToast();
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState('');
  const [detail, setDetail] = useState<SalonDocument | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const documents = useFetch(fetchAdminDocuments);

  const items = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (documents.data ?? []).filter((d) =>
      !q || `${documentTitle(d)} ${d.clientName} ${d.status}`.toLowerCase().includes(q));
  }, [documents.data, search]);

  async function openDetail(doc: SalonDocument) {
    setDetail(doc);
    setDetailLoading(true);
    try { setDetail(await fetchAdminDocument(doc.id)); }
    catch (e) { show(`Mostrando o resumo salvo: ${errMsg(e)}`, 'error'); }
    finally { setDetailLoading(false); }
  }

  async function download(doc: SalonDocument) {
    setBusyId(String(doc.id));
    try {
      await downloadAdminDocumentPdf(doc.id);
      show('PDF baixado.');
    } catch (e) { show(errMsg(e), 'error'); }
    finally { setBusyId(''); }
  }

  async function resend(doc: SalonDocument, channel: DeliveryChannel) {
    setBusyId(String(doc.id));
    try {
      const updated = await resendAdminDocument(doc.id, channel);
      show(channel === 'whatsapp' ? 'Reenvio registrado para o WhatsApp da cliente.' : 'Reenvio registrado para o e-mail da cliente.');
      if (updated && detail && String(detail.id) === String(doc.id)) setDetail(updated);
      documents.reload();
    } catch (e) { show(errMsg(e), 'error'); }
    finally { setBusyId(''); }
  }

  return (
    <div className="anim-rise max-w-4xl mx-auto">
      <PageTitle title="Documentos e assinaturas"
        subtitle="Todos os documentos gerados, com status de assinatura e de envio para as clientes." />
      {toast}
      <Tabs label="Documentos ou termos" value={tab} onChange={setTab}
        options={[
          { value: 'documentos', label: 'Documentos' },
          { value: 'termos', label: 'Textos dos termos' },
        ]} />
      <div className="mt-5">
        {tab === 'termos' ? <TermsAdminSection /> : (
          documents.loading ? <Loading label="Carregando documentos…" />
            : documents.error || !documents.data
              ? <ErrorBox message={documents.error || 'Não foi possível carregar os documentos.'} onRetry={documents.reload} />
              : (
                <>
                  <div className="mb-5">
                    <SearchInput value={search} onChange={setSearch}
                      label="Buscar por cliente, documento ou status" />
                  </div>
                  {items.length ? (
                    <div className="flex flex-col gap-4">
                      {items.map((doc) => (
                        <DocumentCard key={String(doc.id)} doc={doc}
                          busy={busyId === String(doc.id)}
                          onOpen={(d) => void openDetail(d)}
                          onDownload={(d) => void download(d)}
                          onResend={(d, c) => void resend(d, c)} />
                      ))}
                    </div>
                  ) : (
                    <EmptyState title="Nenhum documento encontrado"
                      text={search
                        ? 'Nenhum documento combina com essa busca. Tente outro nome ou limpe a busca.'
                        : 'Assim que as clientes assinarem anamneses e os atendimentos forem finalizados, os documentos aparecem aqui.'} />
                  )}
                </>
              )
        )}
      </div>

      {detail && (
        <Modal wide title={documentTitle(detail)} onClose={() => setDetail(null)}>
          {detailLoading
            ? <Loading label="Carregando assinaturas e envios…" />
            : (
              <DocumentDetail doc={detail} busy={busyId === String(detail.id)}
                onDownload={(d) => void download(d)}
                onResend={(d, c) => void resend(d, c)} />
            )}
        </Modal>
      )}
    </div>
  );
}

/** Editor dos 4 textos de termo (salvar gera nova versão no backend). */
export function TermsAdminSection() {
  const terms = useFetch(fetchAdminTerms);
  const { toast, show } = useToast();

  return (
    <div>
      {toast}
      <div className="rounded-2xl border p-4 mb-5" role="alert"
        style={{ borderColor: 'var(--danger)', background: 'rgba(201,106,106,.10)' }}>
        <p className="font-bold flex items-center gap-2" style={{ color: 'var(--danger)' }}>
          <Scale size={19} aria-hidden /> Revisão jurídica necessária
        </p>
        <p className="text-sm mt-1.5">
          Estes textos são modelos de trabalho. Antes de operar comercialmente, faça a revisão
          jurídica completa dos quatro termos (procedimento, foto interna, divulgação de fotos e
          marketing) com um advogado. Ao salvar, uma <strong>nova versão</strong> do termo é criada —
          assinaturas anteriores continuam vinculadas à versão que a cliente leu.
        </p>
      </div>
      {terms.loading ? <Loading label="Carregando os textos dos termos…" />
        : terms.error || !terms.data
          ? <ErrorBox message={terms.error || 'Não foi possível carregar os termos.'} onRetry={terms.reload} />
          : (
            <div className="flex flex-col gap-4">
              {CONSENT_DEFS.map((def) => (
                <TermEditor key={def.kind} kind={def.kind} fallbackLabel={def.label}
                  optional={def.optional}
                  term={terms.data!.find((t) => t.kind === def.kind)}
                  onSaved={(msg) => { show(msg); terms.reload(); }}
                  onError={(msg) => show(msg, 'error')} />
              ))}
            </div>
          )}
    </div>
  );
}

function TermEditor({ kind, fallbackLabel, optional, term, onSaved, onError }: {
  kind: ConsentKind;
  fallbackLabel: string;
  optional: boolean;
  term: Term | undefined;
  onSaved: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [title, setTitle] = useState(term?.title ?? fallbackLabel);
  const [body, setBody] = useState(term?.body ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dirty = title !== (term?.title ?? fallbackLabel) || body !== (term?.body ?? '');

  async function save() {
    if (!title.trim() || !body.trim()) {
      setError('Título e texto do termo são obrigatórios para salvar uma nova versão.');
      return;
    }
    setBusy(true); setError('');
    try {
      const saved = await updateAdminTerm(kind, { title: title.trim(), body: body.trim() });
      onSaved(`Termo “${saved.title || title}” salvo${saved.version ? ` como versão ${saved.version}` : ' em nova versão'}.`);
    } catch (e) {
      setError(errMsg(e));
      onError(errMsg(e));
    } finally { setBusy(false); }
  }

  return (
    <GlassCard>
      <div className="flex items-start justify-between gap-3 flex-wrap mb-4">
        <div>
          <h3 className="text-lg font-bold">{fallbackLabel}</h3>
          <p className="text-muted text-sm">
            {optional ? 'Autorização opcional da cliente.' : 'Autorização necessária para assinar.'}
            {term?.version ? ` Versão atual: v${term.version}.` : ' Ainda sem versão cadastrada.'}
          </p>
        </div>
        {dirty && (
          <span className="rounded-full px-3 py-1 text-xs font-bold uppercase tracking-wide border"
            style={{ color: 'var(--accent-ink)', borderColor: 'var(--accent)', background: 'rgba(197,161,91,.14)' }}>
            Alterações não salvas
          </span>
        )}
      </div>
      <div className="flex flex-col gap-4">
        <TextField label="Título do termo" required value={title} onChange={setTitle} />
        <TextField label="Texto completo do termo" required rows={8} value={body} onChange={setBody}
          placeholder="Escreva o texto que a cliente vai ler antes de autorizar…" />
        {error && <Notice kind="error">{error}</Notice>}
        <button type="button" className="btn-gold self-start" disabled={busy || !dirty}
          onClick={() => void save()}>
          {busy ? 'Salvando nova versão…' : 'Salvar como nova versão'}
        </button>
      </div>
    </GlassCard>
  );
}
