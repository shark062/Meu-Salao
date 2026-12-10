import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle, Camera, CheckCircle2, Download, PenLine, Sparkles, Trash2,
} from 'lucide-react';
import {
  downloadAdminDocumentPdf, fetchAdminAnamneses, fetchAppointmentDocument,
  finalizeAppointment, type Appointment, type SalonDocument, type TechniqueInput,
  type TechniqueKind,
} from '../lib/api';
import { dateLong, dateOnly, errMsg, isoToDateISO, resizeImage, todayISO } from '../lib/format';
import { GlassCard, Modal, Notice, TextField } from '../components/ui';
import { SignaturePad, type SignaturePadHandle } from '../components/SignaturePad';
import { TECHNIQUE_LABELS, techniqueLabel } from '../components/records';

const MAX_PHOTOS = 4;
const MAX_PHOTO_BYTES = 300 * 1024;

/** Comprime a foto até caber em ~300KB (mesmo espírito da foto de perfil). */
async function compressPhoto(file: File): Promise<string> {
  const attempts: [number, number][] = [[1280, 0.82], [1024, 0.78], [800, 0.72], [640, 0.65], [480, 0.6]];
  let last = '';
  for (const [size, quality] of attempts) {
    last = await resizeImage(file, size, quality);
    const approxBytes = Math.floor((last.length * 3) / 4);
    if (approxBytes <= MAX_PHOTO_BYTES) return last;
  }
  return last;
}

/**
 * Modal de finalização do atendimento (o coordenador liga na Agenda).
 * `onDone` é chamado ao fechar depois de finalizar com sucesso.
 */
export function FinalizeAppointmentModal({ appointment, onClose, onDone }: {
  appointment: Appointment;
  onClose: () => void;
  onDone?: (document: SalonDocument | null) => void;
}) {
  const [tecnica, setTecnica] = useState<TechniqueKind | ''>('');
  const [tecnicaOutra, setTecnicaOutra] = useState('');
  const [cor, setCor] = useState('');
  const [formato, setFormato] = useState('');
  const [detalhes, setDetalhes] = useState('');
  const [produtos, setProdutos] = useState('');
  const [observacoes, setObservacoes] = useState('');
  const [dataProcedimento, setDataProcedimento] = useState(
    () => isoToDateISO(appointment.startsAt) || todayISO());
  const [manutencaoPrevista, setManutencaoPrevista] = useState('');
  const [fotos, setFotos] = useState<string[]>([]);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [hasSignature, setHasSignature] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [anamnesisWarning, setAnamnesisWarning] = useState('');
  const [existingDoc, setExistingDoc] = useState<SalonDocument | null>(null);
  const [doneDoc, setDoneDoc] = useState<SalonDocument | null>(null);
  const [finished, setFinished] = useState(false);
  const padRef = useRef<SignaturePadHandle>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const clientLabel = appointment.clientName || 'a cliente';
  const canSubmit = Boolean(tecnica) && (tecnica !== 'outra' || Boolean(tecnicaOutra.trim()))
    && Boolean(dataProcedimento) && hasSignature && !busy && !finished;

  /* Avisos honestos antes de assinar: documento já existente e anamnese pendente. */
  useEffect(() => {
    let cancelled = false;
    fetchAppointmentDocument(appointment.id)
      .then((doc) => { if (!cancelled && doc) setExistingDoc(doc); })
      .catch(() => { /* sem documento prévio ou rota indisponível: segue o fluxo */ });
    if (appointment.clientId !== null && appointment.clientId !== undefined) {
      fetchAdminAnamneses()
        .then((items) => {
          if (cancelled) return;
          const item = items.find((i) => String(i.clientId) === String(appointment.clientId));
          if (item && !item.hasValid) {
            setAnamnesisWarning(item.exists
              ? `A anamnese de ${clientLabel} está vencida. Peça para ela renovar e assinar a ficha antes de finalizar — sem ficha vigente, o sistema pode recusar a finalização.`
              : `${clientLabel} ainda não assinou a anamnese. Peça para ela preencher e assinar em “Minha anamnese” antes de finalizar — sem a ficha assinada, o sistema pode recusar a finalização.`);
          }
        })
        .catch(() => { /* verificação é um aviso; a palavra final é do servidor ao finalizar */ });
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appointment.id, appointment.clientId]);

  async function onPhotos(files: FileList | null) {
    if (!files?.length) return;
    setError('');
    setPhotoBusy(true);
    try {
      const room = MAX_PHOTOS - fotos.length;
      const chosen = Array.from(files).slice(0, Math.max(room, 0));
      if (!chosen.length) {
        setError(`Você já adicionou ${MAX_PHOTOS} fotos, o máximo deste registro.`);
        return;
      }
      const compressed: string[] = [];
      for (const file of chosen) compressed.push(await compressPhoto(file));
      setFotos((prev) => [...prev, ...compressed].slice(0, MAX_PHOTOS));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setPhotoBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  function buildTechnique(): TechniqueInput | null {
    if (!tecnica) return null;
    const opt = (v: string) => (v.trim() ? v.trim() : undefined);
    return {
      tecnica,
      tecnicaOutra: tecnica === 'outra' ? opt(tecnicaOutra) : undefined,
      cor: opt(cor),
      formato: opt(formato),
      detalhes: opt(detalhes),
      produtosUtilizados: opt(produtos),
      observacoes: opt(observacoes),
      dataProcedimento,
      manutencaoPrevista: manutencaoPrevista || undefined,
      fotos: fotos.length ? fotos : undefined,
    };
  }

  async function submit() {
    const technique = buildTechnique();
    if (!technique) { setError('Escolha a técnica aplicada para finalizar.'); return; }
    if (technique.tecnica === 'outra' && !technique.tecnicaOutra) {
      setError('Você escolheu “Outra técnica” — escreva qual foi.');
      return;
    }
    if (!dataProcedimento) { setError('Informe a data do procedimento.'); return; }
    const signatureImage = padRef.current?.getDataUrl();
    if (!signatureImage) { setError('Falta a assinatura da profissional no quadro abaixo.'); return; }
    setBusy(true); setError('');
    try {
      const result = await finalizeAppointment(appointment.id, technique, signatureImage);
      setDoneDoc(result.document);
      setFinished(true);
    } catch (e) {
      const msg = errMsg(e);
      setError(/anamnese/i.test(msg)
        ? `Não foi possível finalizar: ${msg} Peça para ${clientLabel} assinar a anamnese em “Minha anamnese” e tente de novo.`
        : msg);
    } finally { setBusy(false); }
  }

  function close() {
    if (finished) onDone?.(doneDoc);
    onClose();
  }

  async function download(doc: SalonDocument) {
    setBusy(true);
    try { await downloadAdminDocumentPdf(doc.id); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(false); }
  }

  const preview = buildTechnique();

  return (
    <Modal wide title="Finalizar atendimento" onClose={close}>
      {finished ? (
        <div className="text-center anim-rise">
          <CheckCircle2 className="mx-auto mb-3 text-gold" size={52} aria-hidden />
          <p className="font-script text-3xl gold-text">atendimento registrado!</p>
          <h3 className="text-2xl font-bold mt-1">Documento assinado e guardado</h3>
          <p className="text-muted mt-3 max-w-md mx-auto">
            A técnica aplicada entrou no prontuário de {clientLabel}
            {manutencaoPrevista ? `, com manutenção prevista para ${dateOnly(manutencaoPrevista)}` : ''}.
            {doneDoc
              ? ' O documento final pode ser baixado agora ou reenviado à cliente em Documentos e assinaturas.'
              : ' O documento aparece em Documentos e assinaturas assim que for gerado.'}
          </p>
          {error && <div className="mt-4 text-left"><Notice kind="error">{error}</Notice></div>}
          <div className="flex flex-col sm:flex-row gap-3 mt-6">
            {doneDoc && (
              <button type="button" className="btn-ghost flex-1" disabled={busy}
                onClick={() => void download(doneDoc)}>
                <Download size={19} aria-hidden /> Baixar PDF
              </button>
            )}
            <button type="button" className="btn-gold flex-1" onClick={close}>Concluir</button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          <GlassCard className="!p-4">
            <p className="font-semibold">
              {appointment.serviceName || 'Atendimento'} • {clientLabel}
            </p>
            <p className="text-muted text-sm mt-0.5 capitalize">
              {appointment.startsAt ? dateLong(isoToDateISO(appointment.startsAt)) : ''}
              {appointment.professionalName ? ` • com ${appointment.professionalName}` : ''}
            </p>
          </GlassCard>

          {existingDoc && (
            <Notice kind="info">
              Este atendimento já tem um documento registrado ({existingDoc.status.replace(/_/g, ' ') || 'gerado'}).
              Finalizar de novo pode gerar uma nova versão — confira antes de assinar.
            </Notice>
          )}
          {anamnesisWarning && (
            <div className="rounded-2xl border p-4" role="alert"
              style={{ borderColor: 'var(--danger)', background: 'rgba(201,106,106,.10)' }}>
              <p className="font-bold flex items-center gap-2" style={{ color: 'var(--danger)' }}>
                <AlertTriangle size={18} aria-hidden /> Anamnese pendente
              </p>
              <p className="text-sm mt-1">{anamnesisWarning}</p>
            </div>
          )}
          {error && <Notice kind="error">{error}</Notice>}

          <div>
            <span className="field-label">Técnica aplicada *</span>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5" role="group" aria-label="Técnica aplicada">
              {(Object.keys(TECHNIQUE_LABELS) as TechniqueKind[]).map((kind) => {
                const selected = tecnica === kind;
                return (
                  <button key={kind} type="button" aria-pressed={selected}
                    className="min-h-14 rounded-2xl border px-3 py-2.5 font-bold cursor-pointer transition-all"
                    style={selected
                      ? { background: 'linear-gradient(135deg,#d8b66b,#c5a15b)', color: '#1c1608', borderColor: '#d8b66b', boxShadow: '0 8px 20px rgba(197,161,91,.4)' }
                      : { background: 'var(--glass-bg)', borderColor: 'var(--glass-border)', color: 'var(--text)' }}
                    onClick={() => setTecnica(kind)}>
                    {TECHNIQUE_LABELS[kind]}
                  </button>
                );
              })}
            </div>
            {tecnica === 'outra' && (
              <div className="mt-3 anim-rise">
                <TextField label="Qual técnica?" required value={tecnicaOutra} onChange={setTecnicaOutra}
                  placeholder="Ex.: molde F1, soft gel…" />
              </div>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <TextField label="Cor" value={cor} onChange={setCor} placeholder="Ex.: nude rosado, vermelho cereja…" />
            <TextField label="Formato" value={formato} onChange={setFormato}
              placeholder="Ex.: amendoado, quadrado, bailarina…" />
            <TextField label="Data do procedimento" required type="date"
              value={dataProcedimento} onChange={setDataProcedimento} />
            <TextField label="Manutenção prevista" type="date"
              value={manutencaoPrevista} onChange={setManutencaoPrevista}
              hint="A cliente vê esta data no prontuário dela." />
          </div>
          <TextField label="Produtos utilizados" value={produtos} onChange={setProdutos} rows={2}
            placeholder="Marcas e produtos usados (importante em caso de alergia futura)…" />
          <TextField label="Detalhes do procedimento" value={detalhes} onChange={setDetalhes} rows={2}
            placeholder="Comprimento, curvatura, decoração, blindagem…" />
          <TextField label="Observações" value={observacoes} onChange={setObservacoes} rows={2}
            placeholder="Como a unha reagiu, cuidados combinados com a cliente…" />

          <div>
            <span className="field-label">Fotos do resultado (opcional, até {MAX_PHOTOS})</span>
            <p className="text-muted text-xs mb-3">
              Só adicione fotos se a cliente autorizou foto no prontuário. As imagens são comprimidas
              automaticamente (máx. ~300KB cada).
            </p>
            {fotos.length > 0 && (
              <div className="flex flex-wrap gap-2.5 mb-3">
                {fotos.map((src, i) => (
                  <span key={i} className="relative">
                    <img src={src} alt={`Foto ${i + 1} do resultado`}
                      className="w-24 h-24 object-cover rounded-2xl border" style={{ borderColor: 'var(--glass-border)' }} />
                    <button type="button" aria-label={`Remover foto ${i + 1}`}
                      className="absolute -top-2 -right-2 w-8 h-8 rounded-full flex items-center justify-center cursor-pointer border"
                      style={{ background: 'var(--glass-bg-strong)', borderColor: 'var(--danger)', color: 'var(--danger)' }}
                      onClick={() => setFotos((prev) => prev.filter((_, j) => j !== i))}>
                      <Trash2 size={15} aria-hidden />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <button type="button" className="btn-ghost" disabled={photoBusy || fotos.length >= MAX_PHOTOS}
              onClick={() => fileRef.current?.click()}>
              <Camera size={18} aria-hidden />
              {photoBusy ? 'Comprimindo fotos…' : fotos.length >= MAX_PHOTOS ? 'Limite de fotos atingido' : 'Adicionar fotos'}
            </button>
            <input ref={fileRef} type="file" accept="image/*" multiple className="sr-only"
              aria-label="Escolher fotos do resultado"
              onChange={(e) => void onPhotos(e.target.files)} />
          </div>

          <GlassCard className="!p-4 sm:!p-5">
            <h3 className="font-bold text-lg mb-2 flex items-center gap-2">
              <Sparkles size={19} className="text-gold" aria-hidden /> Revisão do registro
            </h3>
            {preview ? (
              <dl className="grid gap-1.5 text-sm">
                <ReviewRow k="Técnica" v={techniqueLabel({ ...preview, id: null, appointmentId: null, clientId: null, professionalName: '', serviceName: '', createdAt: '', raw: {} })} />
                <ReviewRow k="Cor" v={preview.cor} />
                <ReviewRow k="Formato" v={preview.formato} />
                <ReviewRow k="Produtos" v={preview.produtosUtilizados} />
                <ReviewRow k="Data" v={dateOnly(preview.dataProcedimento)} />
                <ReviewRow k="Manutenção prevista" v={preview.manutencaoPrevista ? dateOnly(preview.manutencaoPrevista) : undefined} />
                <ReviewRow k="Fotos" v={fotos.length ? `${fotos.length} foto(s) anexada(s)` : 'Sem fotos'} />
              </dl>
            ) : (
              <p className="text-muted text-sm">Escolha a técnica aplicada para ver o resumo do registro.</p>
            )}
          </GlassCard>

          <div>
            <SignaturePad ref={padRef} onChange={setHasSignature}
              label="Assinatura da profissional"
              hint="Assine com o dedo, caneta ou mouse para validar o registro deste atendimento." />
            {!tecnica && <p className="text-muted text-sm mt-3">Escolha a técnica aplicada para liberar a finalização.</p>}
            {tecnica && !hasSignature && (
              <p className="text-muted text-sm mt-3">Desenhe a assinatura para liberar o botão de finalizar.</p>
            )}
          </div>

          <div className="flex flex-col-reverse sm:flex-row gap-3">
            <button type="button" className="btn-ghost sm:min-w-32" disabled={busy} onClick={close}>
              Cancelar
            </button>
            <button type="button" className="btn-gold flex-1 text-base" disabled={!canSubmit}
              onClick={() => void submit()}>
              <PenLine size={20} aria-hidden />
              {busy ? 'Finalizando e assinando…' : 'FINALIZAR ATENDIMENTO E ASSINAR'}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function ReviewRow({ k, v }: { k: string; v?: string }) {
  if (!v) return null;
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-muted">{k}</dt>
      <dd className="font-medium text-right whitespace-pre-wrap">{v}</dd>
    </div>
  );
}
