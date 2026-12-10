import { useMemo, useState, type ReactNode } from 'react';
import {
  AlertTriangle, CalendarCheck, Camera, ClipboardList, Download, FileSignature,
  Hash, Mail, MessageCircle, RefreshCw, Scissors, ShieldCheck,
} from 'lucide-react';
import type {
  AnamnesisAnswers, ConsentKind, DeliveryChannel, NailCondition, NailConditions,
  Prontuario, SalonDocument, TechniqueKind, TechniqueRecord,
} from '../lib/api';
import { dateOnly, dateTime, statusLabel } from '../lib/format';
import { EmptyState, GlassCard, Notice, SelectField } from './ui';

/* ---------------- rótulos compartilhados da Fase 5 ---------------- */

export interface QuestionDef {
  key: keyof AnamnesisAnswers;
  label: string;
  short: string;
  allowUnknown: boolean;
  hint?: string;
}

export const QUESTIONS: QuestionDef[] = [
  { key: 'gestacao', label: 'Você está gestante?', short: 'Gestação', allowUnknown: true, hint: 'Alguns produtos pedem cuidado extra nessa fase.' },
  { key: 'diabetes', label: 'Você tem diabetes?', short: 'Diabetes', allowUnknown: true, hint: 'Ajuda a profissional a redobrar o cuidado com a pele e a cutícula.' },
  { key: 'alergia', label: 'Você tem alergia a algum produto de unhas?', short: 'Alergia a produtos', allowUnknown: true, hint: 'Gel, esmalte, acetona, látex… qualquer um que você já saiba.' },
  { key: 'micose', label: 'Você tem ou já teve micose nas unhas?', short: 'Micose', allowUnknown: true },
  { key: 'medicamento', label: 'Você usa algum medicamento contínuo?', short: 'Medicamento contínuo', allowUnknown: true, hint: 'Alguns remédios deixam a unha mais sensível.' },
  { key: 'roeUnhas', label: 'Você tem o hábito de roer as unhas?', short: 'Rói as unhas', allowUnknown: false },
  { key: 'unhaEncravada', label: 'Você costuma ter unha encravada?', short: 'Unha encravada', allowUnknown: false },
  { key: 'retiraCuticula', label: 'Você costuma retirar a cutícula?', short: 'Retira a cutícula', allowUnknown: false },
  { key: 'atividadeFisica', label: 'Você pratica atividade física com frequência?', short: 'Atividade física', allowUnknown: false, hint: 'Ajuda a escolher a técnica mais resistente para o seu dia a dia.' },
  { key: 'piscinaPraia', label: 'Você vai muito à piscina ou à praia?', short: 'Piscina / praia', allowUnknown: false, hint: 'Água e areia influenciam a durabilidade do alongamento.' },
];

export const NAIL_LABELS: Record<NailCondition, string> = {
  nenhuma: 'Nenhuma — minhas unhas estão saudáveis',
  descamacao: 'Descamação (a unha solta camadinhas)',
  descolamento: 'Descolamento (a unha se afasta da pele)',
  manchas: 'Manchas na unha',
  estrias: 'Estrias ou ondulações',
  outros: 'Outra condição',
};

export const CONSENT_DEFS: { kind: ConsentKind; label: string; short: string; optional: boolean; description: string }[] = [
  {
    kind: 'procedimento', label: 'Autorizo o procedimento', short: 'Procedimento', optional: false,
    description: 'Necessária para realizarmos o atendimento com segurança, com base nas suas respostas.',
  },
  {
    kind: 'foto_interna', label: 'Fotos para o meu prontuário', short: 'Foto interna (prontuário)', optional: true,
    description: 'Fotos do antes e depois guardadas só no seu prontuário, para acompanhar a evolução das suas unhas. Ninguém de fora vê.',
  },
  {
    kind: 'divulgacao_foto', label: 'Divulgação das fotos do meu atendimento', short: 'Divulgação de fotos', optional: true,
    description: 'Totalmente opcional: permite publicar fotos das suas unhas nas redes do salão. Recusar nunca impede nem muda o seu atendimento.',
  },
  {
    kind: 'marketing', label: 'Receber novidades e promoções', short: 'Marketing', optional: true,
    description: 'Mensagens sobre promoções, sorteios e novidades do salão. Você pode cancelar quando quiser.',
  },
];

export const TECHNIQUE_LABELS: Record<TechniqueKind, string> = {
  gel: 'Gel',
  fibra_vidro: 'Fibra de vidro',
  acrigel: 'Acrigel',
  porcelana: 'Porcelana',
  outra: 'Outra técnica',
};

export function techniqueLabel(t: TechniqueRecord): string {
  return t.tecnica === 'outra' && t.tecnicaOutra ? t.tecnicaOutra : TECHNIQUE_LABELS[t.tecnica];
}

export const RISK_LABELS: Record<string, string> = {
  alergia: 'Alergia relatada',
  diabetes: 'Diabetes relatada',
  gestacao: 'Gestação relatada',
  micose: 'Micose relatada',
  medicamento: 'Medicamento contínuo',
  unha_encravada: 'Unha encravada',
  unhaEncravada: 'Unha encravada',
};

export function answerLabel(v: string | undefined): string {
  if (v === 'sim') return 'Sim';
  if (v === 'nao') return 'Não';
  if (v === 'nao_sei') return 'Não sei informar';
  return 'Não respondido';
}

export function RiskFlags({ flags, title = 'Pontos de atenção' }: { flags: string[]; title?: string }) {
  if (!flags.length) return null;
  return (
    <div className="rounded-2xl border p-3.5" role="note"
      style={{ borderColor: 'var(--danger)', background: 'rgba(201,106,106,.10)' }}>
      <p className="font-bold flex items-center gap-2 text-sm" style={{ color: 'var(--danger)' }}>
        <AlertTriangle size={17} aria-hidden /> {title}
      </p>
      <div className="flex flex-wrap gap-2 mt-2">
        {flags.map((f) => (
          <span key={f} className="rounded-full px-3 py-1 text-xs font-bold border"
            style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }}>
            {RISK_LABELS[f] ?? f.replace(/_/g, ' ')}
          </span>
        ))}
      </div>
      <p className="text-muted text-xs mt-2">Sinalização a partir das respostas da cliente — não é diagnóstico. Avalie antes do procedimento.</p>
    </div>
  );
}

export function AnswersSummary({ answers, nailConditions }: {
  answers: AnamnesisAnswers; nailConditions?: NailConditions | null;
}) {
  return (
    <div>
      <dl className="grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
        {QUESTIONS.map((q) => (
          <div key={q.key} className="flex items-baseline justify-between gap-3 border-b pb-2"
            style={{ borderColor: 'var(--glass-border)' }}>
            <dt className="text-muted text-sm">{q.short}</dt>
            <dd className="font-semibold text-right">
              {answerLabel(answers[q.key] as string | undefined)}
              {q.key === 'alergia' && answers.alergiaDetalhe && (
                <span className="block text-xs font-normal text-gold">{answers.alergiaDetalhe}</span>
              )}
              {q.key === 'medicamento' && answers.medicamentoDetalhe && (
                <span className="block text-xs font-normal text-gold">{answers.medicamentoDetalhe}</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {nailConditions && (
        <div className="mt-4">
          <p className="text-muted text-sm mb-1.5">Condição da lâmina ungueal</p>
          {nailConditions.condicoes.length ? (
            <div className="flex flex-wrap gap-2">
              {nailConditions.condicoes.map((c) => (
                <span key={c} className="rounded-full px-3 py-1 text-xs font-semibold border"
                  style={{ borderColor: 'var(--accent)', color: 'var(--accent-ink)', background: 'rgba(197,161,91,.12)' }}>
                  {c === 'nenhuma' ? 'Nenhuma' : NAIL_LABELS[c].split(' (')[0]}
                </span>
              ))}
              {nailConditions.outrosDescricao && (
                <span className="text-sm text-muted self-center">“{nailConditions.outrosDescricao}”</span>
              )}
            </div>
          ) : <p className="text-sm">Não informado</p>}
        </div>
      )}
      {answers.observacoes && (
        <div className="mt-4">
          <p className="text-muted text-sm mb-1">Observações da cliente</p>
          <p className="text-sm whitespace-pre-wrap">{answers.observacoes}</p>
        </div>
      )}
    </div>
  );
}

/* ---------------- documento: status, entrega, detalhe ---------------- */

export function isDocumentFinalized(doc: SalonDocument): boolean {
  const s = doc.status.toLowerCase();
  return Boolean(doc.finalizedAt) || ['finalizado', 'finalizada', 'concluido', 'completed', 'finalized', 'assinado', 'signed'].includes(s);
}

export function documentStatusLabel(doc: SalonDocument): string {
  if (isDocumentFinalized(doc)) return 'Finalizado';
  const s = doc.status.toLowerCase();
  if (s.includes('profissional') || s.includes('aguardando')) return 'Aguardando assinatura da profissional';
  return doc.status ? doc.status.replace(/_/g, ' ') : 'Aguardando assinatura da profissional';
}

export function deliveryStatusLabel(status: string): string {
  const s = status.toLowerCase();
  if (!s) return 'Aguardando configuração de envio';
  if (['sent', 'enviada', 'enviado', 'delivered', 'entregue'].includes(s)) return 'Enviada';
  if (['pending', 'pendente', 'queued', 'na_fila', 'processing'].includes(s)) return 'Pendente de envio';
  if (['failed', 'falha', 'falhou', 'error', 'erro'].includes(s)) return 'Falha no envio';
  if (s.includes('config')) return 'Aguardando configuração de envio';
  return status.replace(/_/g, ' ');
}

export function documentTitle(doc: SalonDocument): string {
  if (doc.title) return doc.title;
  const k = doc.kind.toLowerCase();
  if (k.includes('anamnese')) return 'Ficha de anamnese assinada';
  if (k.includes('atendimento') || k.includes('tecnica') || k.includes('procedimento')) return 'Registro do atendimento';
  return 'Documento do salão';
}

function StatusPill({ children, gold = false, danger = false }: { children: ReactNode; gold?: boolean; danger?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold uppercase tracking-wide border"
      style={gold
        ? { background: 'linear-gradient(135deg,#d8b66b,#c5a15b)', color: '#1c1608', borderColor: '#d8b66b' }
        : danger
          ? { color: 'var(--danger)', borderColor: 'var(--danger)' }
          : { color: 'var(--accent-ink)', borderColor: 'var(--accent)', background: 'rgba(197,161,91,.14)' }}>
      {children}
    </span>
  );
}

export function DocumentCard({ doc, busy, onOpen, onDownload, onResend }: {
  doc: SalonDocument;
  busy?: boolean;
  onOpen: (doc: SalonDocument) => void;
  onDownload: (doc: SalonDocument) => void;
  onResend: (doc: SalonDocument, channel: DeliveryChannel) => void;
}) {
  const finalized = isDocumentFinalized(doc);
  const delivery = deliveryStatusLabel(doc.deliveryStatus);
  return (
    <GlassCard className="glass-hover">
      <div className="flex items-start gap-3.5">
        <span aria-hidden className="gold-ring rounded-2xl w-12 h-12 shrink-0 flex items-center justify-center"
          style={{ background: 'linear-gradient(135deg,#292929,#171717)' }}>
          <FileSignature className="text-gold" size={24} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="font-bold text-lg leading-snug">{documentTitle(doc)}</h3>
          {doc.clientName && <p className="text-muted text-sm">{doc.clientName}</p>}
          <p className="text-muted text-sm">
            {doc.createdAt ? `Gerado em ${dateTime(doc.createdAt)}` : 'Data não informada'}
            {doc.finalizedAt ? ` • finalizado em ${dateOnly(doc.finalizedAt)}` : ''}
          </p>
          <div className="flex flex-wrap gap-2 mt-2.5">
            <StatusPill gold={finalized}>{documentStatusLabel(doc)}</StatusPill>
            <StatusPill danger={delivery === 'Falha no envio'}>Envio: {delivery}</StatusPill>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap gap-2.5 mt-4">
        <button type="button" className="btn-ghost flex-1 min-w-36" onClick={() => onOpen(doc)}>
          Ver detalhes
        </button>
        {finalized && (
          <button type="button" className="btn-gold flex-1 min-w-36" disabled={busy} onClick={() => onDownload(doc)}>
            <Download size={18} aria-hidden /> Baixar PDF
          </button>
        )}
      </div>
      {finalized && (
        <div className="flex flex-wrap items-center gap-2.5 mt-3">
          <span className="text-muted text-sm inline-flex items-center gap-1.5">
            <RefreshCw size={15} aria-hidden /> Reenviar cópia:
          </span>
          <button type="button" className="btn-ghost !min-h-11" disabled={busy} onClick={() => onResend(doc, 'whatsapp')}>
            <MessageCircle size={17} aria-hidden /> WhatsApp
          </button>
          <button type="button" className="btn-ghost !min-h-11" disabled={busy} onClick={() => onResend(doc, 'email')}>
            <Mail size={17} aria-hidden /> E-mail
          </button>
        </div>
      )}
    </GlassCard>
  );
}

export function DocumentDetail({ doc, busy, onDownload, onResend }: {
  doc: SalonDocument;
  busy?: boolean;
  onDownload: (doc: SalonDocument) => void;
  onResend: (doc: SalonDocument, channel: DeliveryChannel) => void;
}) {
  const finalized = isDocumentFinalized(doc);
  return (
    <div className="flex flex-col gap-5">
      <div>
        <div className="flex flex-wrap gap-2">
          <StatusPill gold={finalized}>{documentStatusLabel(doc)}</StatusPill>
          <StatusPill danger={deliveryStatusLabel(doc.deliveryStatus) === 'Falha no envio'}>
            Envio: {deliveryStatusLabel(doc.deliveryStatus)}
          </StatusPill>
        </div>
        <dl className="grid gap-2 mt-4 text-sm">
          {doc.clientName && (
            <div className="flex justify-between gap-4"><dt className="text-muted">Cliente</dt><dd className="font-semibold text-right">{doc.clientName}</dd></div>
          )}
          <div className="flex justify-between gap-4"><dt className="text-muted">Gerado em</dt><dd className="font-semibold text-right">{doc.createdAt ? dateTime(doc.createdAt) : '—'}</dd></div>
          {doc.finalizedAt && (
            <div className="flex justify-between gap-4"><dt className="text-muted">Finalizado em</dt><dd className="font-semibold text-right">{dateTime(doc.finalizedAt)}</dd></div>
          )}
        </dl>
        {doc.hash && (
          <p className="text-xs mt-3 break-all rounded-xl border p-3" style={{ borderColor: 'var(--glass-border)' }}>
            <Hash size={14} className="inline mr-1 text-gold" aria-hidden />
            <span className="text-muted">Código de verificação (hash): </span>
            <span className="font-mono">{doc.hash}</span>
          </p>
        )}
      </div>

      <div>
        <h4 className="font-bold mb-2 flex items-center gap-2">
          <ShieldCheck size={18} className="text-gold" aria-hidden /> Assinaturas
        </h4>
        {doc.signatures.length ? (
          <ul className="flex flex-col gap-2">
            {doc.signatures.map((s, i) => (
              <li key={String(s.id ?? i)} className="glass !rounded-2xl px-4 py-3 flex flex-wrap justify-between gap-2">
                <span className="font-semibold">
                  {s.name || 'Assinante'}
                  <span className="text-muted font-normal text-sm"> • {roleLabel(s.role)}</span>
                </span>
                <span className="text-muted text-sm">{s.signedAt ? dateTime(s.signedAt) : 'data não informada'}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted text-sm">
            {finalized ? 'Assinaturas registradas no PDF final.' : 'Ainda aguardando a assinatura da profissional para finalizar.'}
          </p>
        )}
      </div>

      <div>
        <h4 className="font-bold mb-2">Envios</h4>
        {doc.deliveries.length ? (
          <ul className="flex flex-col gap-2">
            {doc.deliveries.map((d, i) => (
              <li key={String(d.id ?? i)} className="glass !rounded-2xl px-4 py-3 text-sm">
                <div className="flex flex-wrap justify-between gap-2">
                  <span className="font-semibold capitalize">{d.channel === 'whatsapp' ? 'WhatsApp' : d.channel === 'email' ? 'E-mail' : d.channel || 'Envio'}</span>
                  <span>{deliveryStatusLabel(d.status)}</span>
                </div>
                <p className="text-muted text-xs mt-1">
                  {(d.sentAt || d.createdAt) ? dateTime(d.sentAt || d.createdAt) : ''}
                  {d.error ? ` • ${d.error}` : ''}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <Notice kind="info">
            Nenhum envio registrado ainda. {finalized
              ? 'Use os botões abaixo para enviar uma cópia por WhatsApp ou e-mail.'
              : 'O envio acontece depois que o documento é finalizado.'}
          </Notice>
        )}
      </div>

      {finalized && (
        <div className="flex flex-col sm:flex-row gap-2.5">
          <button type="button" className="btn-gold flex-1" disabled={busy} onClick={() => onDownload(doc)}>
            <Download size={18} aria-hidden /> Baixar PDF
          </button>
          <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={() => onResend(doc, 'whatsapp')}>
            <MessageCircle size={17} aria-hidden /> Reenviar no WhatsApp
          </button>
          <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={() => onResend(doc, 'email')}>
            <Mail size={17} aria-hidden /> Reenviar por e-mail
          </button>
        </div>
      )}
    </div>
  );
}

function roleLabel(role: string): string {
  const r = role.toLowerCase();
  if (r.includes('client')) return 'cliente';
  if (r.includes('prof')) return 'profissional';
  if (r.includes('admin')) return 'salão';
  return role.replace(/_/g, ' ') || 'assinatura';
}

/* ---------------- prontuário: linha do tempo + comparação ---------------- */

interface TimelineEvent {
  key: string;
  date: string;
  icon: ReactNode;
  title: string;
  body: ReactNode;
}

export function RecordTimeline({ record, emptyText }: { record: Prontuario; emptyText?: string }) {
  const events = useMemo<TimelineEvent[]>(() => {
    const list: TimelineEvent[] = [];
    for (const a of record.appointments) {
      list.push({
        key: `appt-${a.id}`,
        date: a.startsAt,
        icon: <CalendarCheck size={18} className="text-gold" aria-hidden />,
        title: a.serviceName || 'Atendimento',
        body: (
          <p className="text-muted text-sm">
            {a.professionalName ? `com ${a.professionalName} • ` : ''}
            {statusLabel(a.status) || a.status}
            {a.notes ? <span className="block mt-1">{a.notes}</span> : null}
          </p>
        ),
      });
    }
    for (const t of record.records) {
      list.push({
        key: `tech-${t.id ?? t.dataProcedimento}`,
        date: t.dataProcedimento || t.createdAt,
        icon: <Scissors size={18} className="text-gold" aria-hidden />,
        title: `Técnica aplicada: ${techniqueLabel(t)}`,
        body: <TechniqueDetails t={t} />,
      });
    }
    for (const d of record.documents) {
      list.push({
        key: `doc-${d.id}`,
        date: d.finalizedAt || d.createdAt,
        icon: <FileSignature size={18} className="text-gold" aria-hidden />,
        title: documentTitle(d),
        body: <p className="text-muted text-sm">{documentStatusLabel(d)} • envio: {deliveryStatusLabel(d.deliveryStatus).toLowerCase()}</p>,
      });
    }
    for (const f of record.anamneses) {
      list.push({
        key: `anam-${f.id ?? f.signedAt}`,
        date: f.signedAt || f.createdAt,
        icon: <ClipboardList size={18} className="text-gold" aria-hidden />,
        title: 'Ficha de anamnese assinada',
        body: (
          <p className="text-muted text-sm">
            {f.validUntil ? `Válida até ${dateOnly(f.validUntil)}.` : 'Validade conforme o documento assinado.'}
          </p>
        ),
      });
    }
    return list.filter((e) => e.date).sort((a, b) => b.date.localeCompare(a.date));
  }, [record]);

  if (!events.length) {
    return (
      <EmptyState title="Prontuário começando agora"
        text={emptyText ?? 'Assim que houver atendimentos, técnicas registradas e documentos assinados, tudo aparece aqui em ordem, como um diário das suas unhas.'} />
    );
  }
  return (
    <ol className="relative flex flex-col gap-4 pl-1">
      {events.map((e) => (
        <li key={e.key} className="flex gap-3.5">
          <div className="flex flex-col items-center">
            <span aria-hidden className="gold-ring rounded-full w-10 h-10 shrink-0 flex items-center justify-center"
              style={{ background: 'linear-gradient(135deg,#292929,#171717)' }}>{e.icon}</span>
            <span aria-hidden className="flex-1 w-px mt-1" style={{ background: 'linear-gradient(180deg,var(--accent),transparent)' }} />
          </div>
          <GlassCard className="flex-1 !p-4 sm:!p-5 mb-1">
            <p className="text-gold text-xs font-bold uppercase tracking-wide">{dateOnly(e.date)}</p>
            <h3 className="font-bold text-lg leading-snug mt-0.5">{e.title}</h3>
            <div className="mt-1.5">{e.body}</div>
          </GlassCard>
        </li>
      ))}
    </ol>
  );
}

export function TechniqueDetails({ t }: { t: TechniqueRecord }) {
  const rows: [string, string | undefined][] = [
    ['Cor', t.cor], ['Formato', t.formato], ['Detalhes', t.detalhes],
    ['Produtos utilizados', t.produtosUtilizados], ['Observações', t.observacoes],
    ['Profissional', t.professionalName || undefined],
    ['Manutenção prevista', t.manutencaoPrevista ? dateOnly(t.manutencaoPrevista) : undefined],
  ];
  const shown = rows.filter(([, v]) => v);
  return (
    <div>
      {shown.length > 0 && (
        <dl className="grid gap-1.5 text-sm">
          {shown.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4">
              <dt className="text-muted">{k}</dt>
              <dd className="font-medium text-right whitespace-pre-wrap">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {t.fotos && t.fotos.length > 0 && (
        <div className="mt-3">
          <p className="text-muted text-xs mb-2 inline-flex items-center gap-1.5">
            <Camera size={14} aria-hidden /> Fotos autorizadas do atendimento
          </p>
          <div className="flex flex-wrap gap-2">
            {t.fotos.map((src, i) => (
              <img key={i} src={src} alt={`Foto ${i + 1} do atendimento de ${dateOnly(t.dataProcedimento)}`}
                className="w-24 h-24 object-cover rounded-2xl border" style={{ borderColor: 'var(--glass-border)' }} loading="lazy" />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Comparação simples entre dois registros de técnica (quando há 2+). */
export function TechniqueComparison({ records }: { records: TechniqueRecord[] }) {
  const sorted = useMemo(
    () => [...records].sort((a, b) => (b.dataProcedimento || '').localeCompare(a.dataProcedimento || '')),
    [records],
  );
  const [aId, setAId] = useState('');
  const [bId, setBId] = useState('');
  if (sorted.length < 2) return null;
  const label = (t: TechniqueRecord, i: number) =>
    `${dateOnly(t.dataProcedimento) || 'Sem data'} — ${techniqueLabel(t)}${t.cor ? ` • ${t.cor}` : ''} (#${i + 1})`;
  const options = sorted.map((t, i) => ({ value: String(i), label: label(t, i) }));
  const a = sorted[Number(aId || 0)] ?? sorted[0]!;
  const b = sorted[Number(bId || 1)] ?? sorted[1]!;
  const rows: [string, (t: TechniqueRecord) => string][] = [
    ['Data', (t) => dateOnly(t.dataProcedimento) || '—'],
    ['Técnica', (t) => techniqueLabel(t)],
    ['Cor', (t) => t.cor || '—'],
    ['Formato', (t) => t.formato || '—'],
    ['Produtos', (t) => t.produtosUtilizados || '—'],
    ['Detalhes', (t) => t.detalhes || '—'],
    ['Manutenção prevista', (t) => (t.manutencaoPrevista ? dateOnly(t.manutencaoPrevista) : '—')],
  ];
  return (
    <GlassCard>
      <h3 className="text-xl font-bold mb-1">Comparar atendimentos</h3>
      <p className="text-muted text-sm mb-4">Veja lado a lado o que mudou entre duas técnicas registradas.</p>
      <div className="grid gap-3 sm:grid-cols-2 mb-4">
        <SelectField label="Primeiro registro" value={aId || '0'} onChange={setAId} options={options} />
        <SelectField label="Segundo registro" value={bId || '1'} onChange={setBId} options={options} />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm min-w-[420px]">
          <thead>
            <tr className="text-left">
              <th className="text-muted font-semibold py-2 pr-3">Item</th>
              <th className="font-bold py-2 pr-3 text-gold">{dateOnly(a.dataProcedimento)}</th>
              <th className="font-bold py-2">{dateOnly(b.dataProcedimento)}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([k, get]) => (
              <tr key={k} className="border-t" style={{ borderColor: 'var(--glass-border)' }}>
                <td className="text-muted py-2.5 pr-3">{k}</td>
                <td className="py-2.5 pr-3 font-medium">{get(a)}</td>
                <td className="py-2.5 font-medium">{get(b)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(a.fotos?.length || b.fotos?.length) ? (
        <div className="grid grid-cols-2 gap-3 mt-4">
          {[a, b].map((t, i) => (
            <div key={i} className="flex flex-wrap gap-2">
              {(t.fotos ?? []).map((src, j) => (
                <img key={j} src={src} alt={`Foto do atendimento de ${dateOnly(t.dataProcedimento)}`}
                  className="w-20 h-20 object-cover rounded-xl border" style={{ borderColor: 'var(--glass-border)' }} loading="lazy" />
              ))}
              {!t.fotos?.length && <p className="text-muted text-xs">Sem fotos neste registro.</p>}
            </div>
          ))}
        </div>
      ) : null}
    </GlassCard>
  );
}
