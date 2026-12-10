/**
 * Geração server-side do PDF final do documento (Fase 5), com pdf-lib.
 *
 * Identidade Black & Gold: fundo champagne claro, faixa preta com filete
 * dourado no topo, logo oficial do Erides Souza Estúdio + marca d'água central, tabelas legíveis e as duas assinaturas
 * (cliente + profissional/admin) embutidas como imagem PNG.
 *
 * Integridade: o PDF imprime o hash SHA-256 do conteúdo assinado pela
 * cliente (JSON canônico do snapshot). O hash dos BYTES do PDF final fica
 * em `documents.integrity_hash` (não pode ser impresso no próprio PDF sem
 * mudar os bytes). Assinatura eletrônica simples, sem ICP-Brasil.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib';
import { LOGO_PNG_BASE64, SALON_NAME } from './logo-asset.js';

export interface PdfConsent {
  kind: string;
  granted: boolean;
  termVersion: string | number | null;
  title?: string | null;
}

export interface PdfSignature {
  signerName: string;
  signerRole: string;
  signedAt: Date | string | null;
  signatureImage?: string | null;
  termVersion?: string | number | null;
  contentHash?: string | null;
}

export interface DocumentPdfInput {
  salonName: string;
  salonAddress?: string | null;
  salonPhone?: string | null;
  title: string;
  publicId: string;
  version?: number | null;
  client: {
    name: string;
    email?: string | null;
    phone?: string | null;
    whatsapp?: string | null;
    birthDate?: string | null;
    cpf?: string | null;
    address?: string | null;
    city?: string | null;
    state?: string | null;
    cep?: string | null;
  };
  answers?: Record<string, unknown> | null;
  nailConditions?: Record<string, unknown> | null;
  technique?: Record<string, unknown> | null;
  consents?: PdfConsent[];
  signatures?: PdfSignature[];
  /** Hash SHA-256 do conteúdo assinado pela cliente (impresso no PDF). */
  contentHash?: string | null;
  finalizedAt?: Date | string | null;
}

// ---------------------------------------------------------------------------
// Rótulos (contrato da ficha — mesmos campos do frontend)
// ---------------------------------------------------------------------------

const ANSWER_LABELS: Array<{ key: string; label: string; detailKey?: string }> = [
  { key: 'gestacao', label: 'Está gestante?' },
  { key: 'diabetes', label: 'Tem diabetes?' },
  { key: 'roeUnhas', label: 'Rói as unhas?' },
  { key: 'unhaEncravada', label: 'Tem unha encravada?' },
  { key: 'alergia', label: 'Tem alguma alergia?', detailKey: 'alergiaDetalhe' },
  { key: 'retiraCuticula', label: 'Retira a cutícula?' },
  { key: 'micose', label: 'Tem micose nas unhas?' },
  { key: 'medicamento', label: 'Usa algum medicamento?', detailKey: 'medicamentoDetalhe' },
  { key: 'atividadeFisica', label: 'Pratica atividade física?' },
  { key: 'piscinaPraia', label: 'Frequenta piscina ou praia?' },
];

const NAIL_CONDITION_LABELS: Record<string, string> = {
  nenhuma: 'Nenhuma',
  descamacao: 'Descamação',
  descolamento: 'Descolamento',
  manchas: 'Manchas',
  estrias: 'Estrias',
  outros: 'Outros',
};

const TECHNIQUE_LABELS: Record<string, string> = {
  gel: 'Gel',
  fibra_vidro: 'Fibra de vidro',
  acrigel: 'Acrigel',
  porcelana: 'Porcelana',
  outra: 'Outra',
};

const CONSENT_LABELS: Record<string, string> = {
  procedimento: 'Consentimento para o procedimento',
  foto_interna: 'Fotos para o prontuário interno',
  divulgacao_foto: 'Divulgação de fotos',
  divulgacao_comentario: 'Divulgação de avaliação/comentário',
  marketing: 'Comunicações de marketing',
};

const ROLE_LABELS: Record<string, string> = {
  cliente: 'Cliente',
  profissional: 'Profissional',
  admin: 'Administração do salão',
};

function answerText(value: unknown): string {
  if (value === 'sim') return 'Sim';
  if (value === 'nao') return 'Não';
  if (value === 'nao_sei') return 'Não sei informar';
  if (value == null || value === '') return '—';
  return String(value);
}

function formatDateTime(value: Date | string | null | undefined): string {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

function formatDateOnly(value: unknown): string {
  if (typeof value !== 'string' || !value) return '—';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return value;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

/** Helvetica (WinAnsi) não tem alguns glifos: normaliza p/ equivalentes seguros. */
function safeText(value: string): string {
  return value
    .replace(/[–—]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/•/g, '-')
    .replace(/…/g, '...')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '');
}

function displaySalonName(value: string | null | undefined): string {
  const name = value?.trim();
  // Nome provisório antigo nunca aparece no documento do cliente.
  return !name || name === 'Meu Salão' ? SALON_NAME : name;
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

const PAGE_W = 595.28; // A4
const PAGE_H = 841.89;
const MARGIN = 48;
const CONTENT_W = PAGE_W - MARGIN * 2;
const BLACK = rgb(0.05, 0.05, 0.06);
const GOLD = rgb(0.72, 0.55, 0.18);
const GOLD_LIGHT = rgb(0.85, 0.7, 0.35);
const CHAMPAGNE = rgb(0.98, 0.95, 0.88);
const INK = rgb(0.13, 0.12, 0.1);
const MUTED = rgb(0.42, 0.39, 0.33);
const ROW_ALT = rgb(0.95, 0.91, 0.82);
const WHITE = rgb(1, 1, 1);

interface Ctx {
  doc: PDFDocument;
  page: PDFPage;
  y: number;
  regular: PDFFont;
  bold: PDFFont;
  italic: PDFFont;
  input: DocumentPdfInput;
  pageNumber: number;
  logo: PDFImage;
  /** Rodapé alternativo (relatório financeiro); padrão = documento assinado. */
  footerLines?: string[];
}

function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of safeText(text).split('\n')) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth || !line) {
        line = candidate;
      } else {
        lines.push(line);
        line = word;
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

function drawHeader(ctx: Ctx): void {
  const { page, input } = ctx;
  page.drawRectangle({ x: 0, y: 0, width: PAGE_W, height: PAGE_H, color: CHAMPAGNE });
  // Marca d'água: logo oficial centralizada e translúcida atrás do conteúdo,
  // em todas as páginas (relatórios, termos e prontuário).
  const wmSize = 440;
  page.drawImage(ctx.logo, {
    x: (PAGE_W - wmSize) / 2,
    y: (PAGE_H - wmSize) / 2 - 20,
    width: wmSize,
    height: wmSize,
    opacity: 0.22,
  });
  // Faixa preta + filete dourado
  page.drawRectangle({ x: 0, y: PAGE_H - 92, width: PAGE_W, height: 92, color: BLACK });
  page.drawRectangle({ x: 0, y: PAGE_H - 96, width: PAGE_W, height: 4, color: GOLD });
  // Logo oficial na faixa preta do cabeçalho
  page.drawImage(ctx.logo, { x: MARGIN - 6, y: PAGE_H - 88, width: 80, height: 80 });
  page.drawText(safeText(displaySalonName(input.salonName)), {
    x: MARGIN + 82,
    y: PAGE_H - 42,
    size: 19,
    font: ctx.bold,
    color: WHITE,
  });
  const subtitle = [input.salonAddress, input.salonPhone].filter(Boolean).join('  |  ');
  if (subtitle) {
    page.drawText(safeText(subtitle), {
      x: MARGIN + 82,
      y: PAGE_H - 60,
      size: 9,
      font: ctx.regular,
      color: GOLD_LIGHT,
    });
  }
  ctx.y = PAGE_H - 128;
}

function drawFooter(ctx: Ctx): void {
  const { page, input } = ctx;
  page.drawLine({
    start: { x: MARGIN, y: 52 },
    end: { x: PAGE_W - MARGIN, y: 52 },
    thickness: 0.7,
    color: GOLD,
  });
  const lines = ctx.footerLines ?? [
    'Documento assinado eletronicamente (assinatura eletrônica simples, sem certificação ICP-Brasil).',
    `Identificador do documento: ${input.publicId}  |  Página ${ctx.pageNumber}`,
  ];
  lines.forEach((line, index) => {
    const text = safeText(line);
    page.drawText(text, {
      x: (PAGE_W - ctx.regular.widthOfTextAtSize(text, 7.5)) / 2,
      y: 40 - index * 11,
      size: 7.5,
      font: ctx.regular,
      color: MUTED,
    });
  });
}

function newPage(ctx: Ctx): void {
  drawFooter(ctx);
  ctx.page = ctx.doc.addPage([PAGE_W, PAGE_H]);
  ctx.pageNumber += 1;
  drawHeader(ctx);
}

function ensureSpace(ctx: Ctx, needed: number): void {
  if (ctx.y - needed < 72) newPage(ctx);
}

function sectionTitle(ctx: Ctx, title: string): void {
  ensureSpace(ctx, 34);
  ctx.y -= 10;
  ctx.page.drawRectangle({
    x: MARGIN,
    y: ctx.y - 4,
    width: 4,
    height: 15,
    color: GOLD,
  });
  ctx.page.drawText(safeText(title.toUpperCase()), {
    x: MARGIN + 12,
    y: ctx.y,
    size: 11,
    font: ctx.bold,
    color: BLACK,
  });
  ctx.y -= 20;
}

function paragraph(ctx: Ctx, text: string, size = 9.5, font?: PDFFont, color = INK): void {
  const useFont = font ?? ctx.regular;
  for (const line of wrapText(text, useFont, size, CONTENT_W)) {
    ensureSpace(ctx, size + 5);
    if (line) {
      ctx.page.drawText(line, { x: MARGIN, y: ctx.y, size, font: useFont, color });
    }
    ctx.y -= size + 4.5;
  }
}

/** Linha de tabela pergunta/resposta (duas colunas, zebra suave). */
function tableRow(ctx: Ctx, left: string, right: string, alt: boolean): void {
  const leftW = CONTENT_W * 0.58;
  const rightW = CONTENT_W * 0.42 - 12;
  const leftLines = wrapText(left, ctx.regular, 9.5, leftW - 12);
  const rightLines = wrapText(right, ctx.bold, 9.5, rightW);
  const rows = Math.max(leftLines.length, rightLines.length, 1);
  const height = rows * 13 + 7;
  ensureSpace(ctx, height + 2);
  if (alt) {
    ctx.page.drawRectangle({
      x: MARGIN,
      y: ctx.y - height + 12,
      width: CONTENT_W,
      height,
      color: ROW_ALT,
    });
  }
  leftLines.forEach((line, i) => {
    ctx.page.drawText(line, {
      x: MARGIN + 8,
      y: ctx.y - i * 13,
      size: 9.5,
      font: ctx.regular,
      color: INK,
    });
  });
  rightLines.forEach((line, i) => {
    ctx.page.drawText(line, {
      x: MARGIN + leftW + 8,
      y: ctx.y - i * 13,
      size: 9.5,
      font: ctx.bold,
      color: BLACK,
    });
  });
  ctx.y -= height;
}

async function drawSignature(ctx: Ctx, signature: PdfSignature): Promise<void> {
  ensureSpace(ctx, 118);
  const boxW = CONTENT_W;
  const boxH = 104;
  const top = ctx.y;
  ctx.page.drawRectangle({
    x: MARGIN,
    y: top - boxH,
    width: boxW,
    height: boxH,
    borderColor: GOLD,
    borderWidth: 0.8,
    color: WHITE,
  });

  let embedded = false;
  const image = signature.signatureImage ?? '';
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(image.trim());
  if (match?.[1]) {
    try {
      const png = await ctx.doc.embedPng(Buffer.from(match[1], 'base64'));
      const maxW = 220;
      const maxH = 52;
      const scale = Math.min(maxW / png.width, maxH / png.height, 1);
      ctx.page.drawImage(png, {
        x: MARGIN + 16,
        y: top - 16 - png.height * scale,
        width: png.width * scale,
        height: png.height * scale,
      });
      embedded = true;
    } catch {
      embedded = false;
    }
  }
  if (!embedded) {
    ctx.page.drawText('(assinatura registrada eletronicamente)', {
      x: MARGIN + 16,
      y: top - 38,
      size: 9,
      font: ctx.italic,
      color: MUTED,
    });
  }

  const role = ROLE_LABELS[signature.signerRole] ?? signature.signerRole;
  const info = [
    `${signature.signerName} — ${role}`,
    `Assinado em ${formatDateTime(signature.signedAt)}` +
      (signature.termVersion != null ? `  |  Versão do termo: ${signature.termVersion}` : ''),
  ];
  if (signature.contentHash) {
    info.push(`Hash do conteúdo nesta assinatura (SHA-256): ${signature.contentHash}`);
  }
  info.forEach((line, i) => {
    const size = i === 0 ? 10 : 8;
    const font = i === 0 ? ctx.bold : ctx.regular;
    wrapText(line, font, size, boxW - 32).forEach((wrapped) => {
      ctx.page.drawText(wrapped, {
        x: MARGIN + 16,
        y: top - 78 - i * 13,
        size,
        font,
        color: i === 0 ? BLACK : MUTED,
      });
    });
  });
  ctx.y = top - boxH - 14;
}

// ---------------------------------------------------------------------------
// Documento
// ---------------------------------------------------------------------------

export async function generateDocumentPdf(input: DocumentPdfInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(safeText(input.title));
  doc.setAuthor(safeText(displaySalonName(input.salonName)));
  doc.setSubject('Ficha de anamnese e termo de consentimento');
  doc.setCreator(SALON_NAME);

  const ctx: Ctx = {
    doc,
    page: doc.addPage([PAGE_W, PAGE_H]),
    y: 0,
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    italic: await doc.embedFont(StandardFonts.HelveticaOblique),
    input,
    pageNumber: 1,
    logo: await doc.embedPng(Buffer.from(LOGO_PNG_BASE64, 'base64')),
  };
  drawHeader(ctx);

  // Título
  for (const line of wrapText(input.title, ctx.bold, 16, CONTENT_W)) {
    ctx.page.drawText(line, { x: MARGIN, y: ctx.y, size: 16, font: ctx.bold, color: BLACK });
    ctx.y -= 21;
  }
  paragraph(
    ctx,
    `Documento ${input.publicId}` +
      (input.version != null ? `  |  Versão ${input.version}` : '') +
      (input.finalizedAt ? `  |  Finalizado em ${formatDateTime(input.finalizedAt)}` : ''),
    8.5,
    ctx.regular,
    MUTED,
  );
  ctx.y -= 4;

  // Dados da cliente
  sectionTitle(ctx, 'Dados da cliente');
  const c = input.client;
  const addressLine = [c.address, c.city, c.state, c.cep ? `CEP ${c.cep}` : null]
    .filter(Boolean)
    .join(', ');
  const clientRows: Array<[string, string]> = [
    ['Nome', c.name || '—'],
    ['E-mail', c.email || '—'],
    ['Telefone / WhatsApp', c.whatsapp || c.phone || '—'],
    ['Data de nascimento', formatDateOnly(c.birthDate)],
    ['CPF', c.cpf || '—'],
    ['Endereço', addressLine || '—'],
  ];
  clientRows.forEach(([label, value], i) => tableRow(ctx, label, value, i % 2 === 1));

  // Anamnese
  sectionTitle(ctx, 'Ficha de anamnese');
  const answers = input.answers ?? {};
  ANSWER_LABELS.forEach(({ key, label, detailKey }, i) => {
    let value = answerText(answers[key]);
    const detail = detailKey ? answers[detailKey] : null;
    if (typeof detail === 'string' && detail.trim()) value += ` — ${detail.trim()}`;
    tableRow(ctx, label, value, i % 2 === 1);
  });
  if (typeof answers.observacoes === 'string' && answers.observacoes.trim()) {
    ctx.y -= 4;
    paragraph(ctx, `Observações: ${answers.observacoes.trim()}`);
  }

  // Condições da lâmina
  sectionTitle(ctx, 'Condições da lâmina ungueal');
  const nail = input.nailConditions ?? {};
  const condicoes = Array.isArray(nail.condicoes) ? nail.condicoes : [];
  const condicoesText =
    condicoes.length > 0
      ? condicoes
          .map((item) => NAIL_CONDITION_LABELS[String(item)] ?? String(item))
          .join(', ')
      : '—';
  tableRow(ctx, 'Condições observadas', condicoesText, false);
  if (typeof nail.outrosDescricao === 'string' && nail.outrosDescricao.trim()) {
    tableRow(ctx, 'Outros (descrição)', nail.outrosDescricao.trim(), true);
  }

  // Técnica aplicada
  if (input.technique) {
    sectionTitle(ctx, 'Técnica aplicada no atendimento');
    const t = input.technique;
    const tecnicaKey = typeof t.tecnica === 'string' ? t.tecnica : '';
    const tecnica =
      tecnicaKey === 'outra' && typeof t.tecnicaOutra === 'string' && t.tecnicaOutra.trim()
        ? `Outra — ${t.tecnicaOutra.trim()}`
        : (TECHNIQUE_LABELS[tecnicaKey] ?? tecnicaKey ?? '—');
    const rows: Array<[string, string]> = [
      ['Técnica', tecnica || '—'],
      ['Data do procedimento', formatDateOnly(t.dataProcedimento)],
      ['Manutenção prevista', formatDateOnly(t.manutencaoPrevista)],
    ];
    if (typeof t.cor === 'string' && t.cor.trim()) rows.push(['Cor', t.cor.trim()]);
    if (typeof t.formato === 'string' && t.formato.trim()) {
      rows.push(['Formato', t.formato.trim()]);
    }
    if (typeof t.produtosUtilizados === 'string' && t.produtosUtilizados.trim()) {
      rows.push(['Produtos utilizados', t.produtosUtilizados.trim()]);
    }
    if (typeof t.detalhes === 'string' && t.detalhes.trim()) {
      rows.push(['Detalhes', t.detalhes.trim()]);
    }
    if (typeof t.observacoes === 'string' && t.observacoes.trim()) {
      rows.push(['Observações do atendimento', t.observacoes.trim()]);
    }
    rows.forEach(([label, value], i) => tableRow(ctx, label, value, i % 2 === 1));
  }

  // Consentimentos
  sectionTitle(ctx, 'Consentimentos');
  const consents = input.consents ?? [];
  if (consents.length === 0) {
    paragraph(ctx, 'Nenhum consentimento registrado neste documento.');
  } else {
    consents.forEach((consent, i) => {
      const label = consent.title || CONSENT_LABELS[consent.kind] || consent.kind;
      const value =
        `${consent.granted ? 'Aceito' : 'Recusado'}` +
        (consent.termVersion != null ? ` (termo v${consent.termVersion})` : '');
      tableRow(ctx, label, value, i % 2 === 1);
    });
  }
  ctx.y -= 4;
  paragraph(
    ctx,
    'Os consentimentos são independentes: recusar fotos ou marketing não impede o procedimento. ' +
      'Cada consentimento pode ser revogado a qualquer tempo, com efeito futuro.',
    8.5,
    ctx.italic,
    MUTED,
  );

  // Assinaturas
  sectionTitle(ctx, 'Assinaturas');
  const signatures = input.signatures ?? [];
  if (signatures.length === 0) {
    paragraph(ctx, 'Nenhuma assinatura registrada.');
  }
  for (const signature of signatures) {
    await drawSignature(ctx, signature);
  }

  // Integridade
  sectionTitle(ctx, 'Integridade e identificação');
  tableRow(ctx, 'Identificador público do documento', input.publicId, false);
  if (input.contentHash) {
    paragraph(
      ctx,
      `Hash SHA-256 do conteúdo assinado pela cliente (JSON canônico do snapshot): ${input.contentHash}`,
      8,
      ctx.regular,
      MUTED,
    );
  }
  paragraph(
    ctx,
    'O hash SHA-256 dos bytes deste PDF final fica registrado no sistema (documents.integrity_hash) ' +
      'e permite verificar se o arquivo foi alterado depois da finalização. As assinaturas foram ' +
      'coletadas eletronicamente no sistema do salão, com registro de data/hora, IP e versão dos termos; ' +
      'trata-se de assinatura eletrônica simples, sem certificação ICP-Brasil.',
    8.5,
    ctx.regular,
    MUTED,
  );

  drawFooter(ctx);
  return doc.save();
}

// ---------------------------------------------------------------------------
// Relatório financeiro (Fase 6) — mesma identidade Black & Gold
// ---------------------------------------------------------------------------

export interface FinancialPdfInput {
  salonName: string;
  salonAddress?: string | null;
  salonPhone?: string | null;
  title: string;
  periodLabel: string;
  generatedAt: Date;
  /** Indicadores do resumo: [rótulo, valor já formatado]. */
  summaryRows: Array<[string, string]>;
  /** Tabela principal (fluxo de caixa ou lançamentos do período). */
  tableTitle: string;
  tableHeaders: string[];
  tableRows: string[][];
  /** Larguras relativas das colunas (soma livre; normalizada). */
  columnWeights: number[];
  notes?: string[];
}

function truncateToWidth(text: string, font: PDFFont, size: number, maxWidth: number): string {
  let value = safeText(text);
  if (font.widthOfTextAtSize(value, size) <= maxWidth) return value;
  while (value.length > 1 && font.widthOfTextAtSize(`${value}...`, size) > maxWidth) {
    value = value.slice(0, -1);
  }
  return `${value}...`;
}

export async function generateFinancialPdf(input: FinancialPdfInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(safeText(input.title));
  doc.setAuthor(safeText(displaySalonName(input.salonName)));
  doc.setSubject('Relatório financeiro');
  doc.setCreator(SALON_NAME);

  const ctx: Ctx = {
    doc,
    page: doc.addPage([PAGE_W, PAGE_H]),
    y: 0,
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    italic: await doc.embedFont(StandardFonts.HelveticaOblique),
    input: {
      salonName: input.salonName,
      salonAddress: input.salonAddress,
      salonPhone: input.salonPhone,
      title: input.title,
      publicId: 'financeiro',
      client: { name: '' },
    },
    pageNumber: 1,
    logo: await doc.embedPng(Buffer.from(LOGO_PNG_BASE64, 'base64')),
    footerLines: [
      `Relatório financeiro gerado em ${formatDateTime(input.generatedAt)} (America/Sao_Paulo).`,
      'Valores em reais (R$). Caixa calculado das baixas; pendente não entra em caixa.',
    ],
  };
  drawHeader(ctx);

  for (const line of wrapText(input.title, ctx.bold, 16, CONTENT_W)) {
    ctx.page.drawText(line, { x: MARGIN, y: ctx.y, size: 16, font: ctx.bold, color: BLACK });
    ctx.y -= 21;
  }
  paragraph(
    ctx,
    `Período: ${input.periodLabel}  |  Gerado em ${formatDateTime(input.generatedAt)}`,
    9,
    ctx.regular,
    MUTED,
  );
  ctx.y -= 4;

  if (input.summaryRows.length > 0) {
    sectionTitle(ctx, 'Resumo do período');
    input.summaryRows.forEach(([label, value], index) => {
      tableRow(ctx, label, value, index % 2 === 1);
    });
    ctx.y -= 6;
  }

  sectionTitle(ctx, input.tableTitle);
  const totalWeight = input.columnWeights.reduce((sum, w) => sum + w, 0) || 1;
  const colWidths = input.columnWeights.map((w) => (CONTENT_W * w) / totalWeight);
  const colX: number[] = [];
  colWidths.reduce((x, w) => {
    colX.push(x);
    return x + w;
  }, MARGIN);

  const drawTableHeader = () => {
    ensureSpace(ctx, 22);
    ctx.page.drawRectangle({
      x: MARGIN,
      y: ctx.y - 5,
      width: CONTENT_W,
      height: 18,
      color: BLACK,
    });
    input.tableHeaders.forEach((header, i) => {
      ctx.page.drawText(
        truncateToWidth(header.toUpperCase(), ctx.bold, 7.5, (colWidths[i] ?? 40) - 8),
        { x: (colX[i] ?? MARGIN) + 4, y: ctx.y, size: 7.5, font: ctx.bold, color: GOLD_LIGHT },
      );
    });
    ctx.y -= 20;
  };

  if (input.tableRows.length === 0) {
    paragraph(ctx, 'Nenhum lançamento no período.', 9.5, ctx.italic, MUTED);
  } else {
    drawTableHeader();
    input.tableRows.forEach((row, rowIndex) => {
      if (ctx.y - 16 < 72) {
        newPage(ctx);
        drawTableHeader();
      }
      if (rowIndex % 2 === 1) {
        ctx.page.drawRectangle({
          x: MARGIN,
          y: ctx.y - 4,
          width: CONTENT_W,
          height: 15,
          color: ROW_ALT,
        });
      }
      row.forEach((cell, i) => {
        const isLast = i === row.length - 1;
        const font = isLast ? ctx.bold : ctx.regular;
        const text = truncateToWidth(cell, font, 8.5, (colWidths[i] ?? 40) - 8);
        const x = isLast
          ? (colX[i] ?? MARGIN) + (colWidths[i] ?? 40) - 4 - font.widthOfTextAtSize(text, 8.5)
          : (colX[i] ?? MARGIN) + 4;
        ctx.page.drawText(text, { x, y: ctx.y, size: 8.5, font, color: INK });
      });
      ctx.y -= 15;
    });
  }

  for (const note of input.notes ?? []) {
    ctx.y -= 4;
    paragraph(ctx, note, 8.5, ctx.regular, MUTED);
  }

  drawFooter(ctx);
  return doc.save();
}
