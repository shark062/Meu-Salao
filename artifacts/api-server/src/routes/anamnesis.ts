/**
 * Rotas da Fase 5 — anamnese, consentimentos, documentos/assinaturas,
 * prontuário e finalização de atendimento.
 *
 * Registrar no app.ts: `app.use('/api', anamnesisRouter)` (antes de
 * salon/admin genéricos, junto das demais rotas de módulo).
 *
 * LGPD: anamnese é dado sensível de saúde. Cliente só acessa os próprios
 * dados (outra cliente = 404); lista do admin nunca traz respostas (só
 * status + flags de risco); leitura da ficha por admin/profissional é
 * auditada (`anamnesis.read`); nada de respostas em log/notificação.
 * Assinatura sempre em nome do usuário autenticado (signerUserId = sessão).
 */
import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  anamnesisFormsTable,
  appointmentsTable,
  beautyRecordsTable,
  clientsTable,
  consentsTable,
  db,
  documentsTable,
  messageQueueTable,
  professionalsTable,
  salonSettingsTable,
  servicesTable,
  signaturesTable,
  termTextsTable,
  usersTable,
  type ConsentKind,
} from '@workspace/db';
import { and, desc, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import {
  CONSENT_KINDS,
  anamnesisStatusForClient,
  contentHashOf,
  getValidityMonths,
  latestSignedForm,
  riskFlagsFromAnswers,
  sha256HexOf,
  validityFromSignedAt,
  type ConsentKindValue,
} from '../lib/anamnesis.js';
import type { DbExecutor } from '../lib/availability.js';
import { logAudit } from '../lib/audit.js';
import { toDateOnly } from '../lib/dates.js';
import { ApiError, asyncHandler, badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { notifyAdmins, notifyClient } from '../lib/notify.js';
import { generateDocumentPdf, type PdfConsent, type PdfSignature } from '../lib/pdf.js';
import { clientIp } from '../lib/session.js';
import { base64DecodedBytes, dateOnlySchema, imageDimensionsOk, imageMagicMatches, parseBody, parseIdParam, sanitizeImageDataUrl } from '../lib/validation.js';
import { cancelPromotionalMessagesForClient } from '../lib/automations.js';
import {
  getConsentState,
  normalizeChoice,
  recordConsentChoices,
  type ConsentChoices,
} from '../lib/consent.js';
import { authUser, requireAdmin, requireAuth, requireRole } from '../middlewares/auth.js';

export const anamnesisRouter = Router();

type ClientRow = typeof clientsTable.$inferSelect;
type FormRow = typeof anamnesisFormsTable.$inferSelect;
type DocumentRow = typeof documentsTable.$inferSelect;
type ConsentRow = typeof consentsTable.$inferSelect;
type SignatureRow = typeof signaturesTable.$inferSelect;
type MessageRow = typeof messageQueueTable.$inferSelect;
type TermRow = typeof termTextsTable.$inferSelect;

const unprocessable = (message: string) => new ApiError(422, message);

// ---------------------------------------------------------------------------
// Schemas (contrato com o frontend)
// ---------------------------------------------------------------------------

const simNao = z.enum(['sim', 'nao'], { message: 'Resposta inválida: use sim ou nao.' });
const simNaoNaoSei = z.enum(['sim', 'nao', 'nao_sei'], {
  message: 'Resposta inválida: use sim, nao ou nao_sei.',
});
const detailText = z
  .string()
  .trim()
  .max(500, 'Detalhe muito longo (máximo 500 caracteres).')
  .optional()
  .nullable();

const answersShape = {
  gestacao: simNaoNaoSei,
  diabetes: simNaoNaoSei,
  roeUnhas: simNao,
  unhaEncravada: simNao,
  alergia: simNaoNaoSei,
  alergiaDetalhe: detailText,
  retiraCuticula: simNao,
  micose: simNaoNaoSei,
  medicamento: simNaoNaoSei,
  medicamentoDetalhe: detailText,
  atividadeFisica: simNao,
  piscinaPraia: simNao,
  observacoes: z
    .string()
    .trim()
    .max(1000, 'Observações muito longas (máximo 1000 caracteres).')
    .optional()
    .nullable(),
};

const answersSchema = z.object(answersShape).superRefine((answers, ctx) => {
  if (answers.alergia === 'sim' && !answers.alergiaDetalhe?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['alergiaDetalhe'],
      message: 'Informe a qual substância/produto você tem alergia.',
    });
  }
});
const answersPartialSchema = z.object(answersShape).partial();

const nailConditionEnum = z.enum(
  ['nenhuma', 'descamacao', 'descolamento', 'manchas', 'estrias', 'outros'],
  { message: 'Condição da lâmina inválida.' },
);
const nailConditionsSchema = z.object({
  condicoes: z.array(nailConditionEnum).max(6, 'Condições demais.'),
  outrosDescricao: detailText,
});
const nailConditionsPartialSchema = z.object({
  condicoes: z.array(nailConditionEnum).max(6, 'Condições demais.').optional(),
  outrosDescricao: detailText,
});

type NailConditions = z.infer<typeof nailConditionsSchema>;

/** Regras da lâmina: 'nenhuma' exclusiva; 'outros' exige descrição (422). */
function assertNailConditions(value: NailConditions, complete: boolean): void {
  const condicoes = [...new Set(value.condicoes)];
  if (complete && condicoes.length === 0) {
    throw unprocessable('Informe ao menos uma condição da lâmina ungueal (ou "nenhuma").');
  }
  if (condicoes.includes('nenhuma') && condicoes.length > 1) {
    throw unprocessable('"Nenhuma" não pode ser combinada com outra condição da lâmina.');
  }
  if (complete && condicoes.includes('outros') && !value.outrosDescricao?.trim()) {
    throw unprocessable('Descreva a condição da lâmina marcada como "outros".');
  }
}

const appointmentIdSchema = z
  .number({ message: 'Agendamento inválido.' })
  .int('Agendamento inválido.')
  .positive('Agendamento inválido.')
  .optional()
  .nullable();

const draftSchema = z.object({
  answers: answersPartialSchema.optional().default({}),
  nailConditions: nailConditionsPartialSchema.optional().default({}),
  appointmentId: appointmentIdSchema,
});

const submitSchema = z.object({
  answers: answersSchema,
  nailConditions: nailConditionsSchema,
  consents: z.object({
    procedimento: z.boolean({ message: 'Informe o consentimento do procedimento.' }),
    foto_interna: z.boolean({ message: 'Informe o consentimento de fotos internas.' }),
    divulgacao_foto: z.boolean({ message: 'Informe o consentimento de divulgação de fotos.' }),
    // Opcional p/ compatibilidade: a UI preenche a partir do estado
    // vigente (GET /me/consents); ausente = mantém a escolha atual.
    divulgacao_comentario: z
      .union([
        z.boolean(),
        z.object({
          granted: z.boolean(),
          identity: z.string().trim().max(20).optional().nullable(),
        }),
      ])
      .optional(),
    divulgacao_comentario_identity: z.string().trim().max(20).optional().nullable(),
    marketing: z.boolean({ message: 'Informe o consentimento de marketing.' }),
  }),
  signatureImage: z.string({ message: 'Assine a ficha para enviar.' }).min(1, 'Assine a ficha para enviar.'),
  appointmentId: appointmentIdSchema,
});

const techniqueSchema = z.object({
  tecnica: z.enum(['gel', 'fibra_vidro', 'acrigel', 'porcelana', 'outra'], {
    message: 'Técnica inválida.',
  }),
  tecnicaOutra: detailText,
  cor: detailText,
  formato: detailText,
  detalhes: z.string().trim().max(1000).optional().nullable(),
  produtosUtilizados: z.string().trim().max(1000).optional().nullable(),
  observacoes: z.string().trim().max(1000).optional().nullable(),
  dataProcedimento: dateOnlySchema,
  manutencaoPrevista: dateOnlySchema.optional().nullable(),
  fotos: z.array(z.string()).max(4, 'Máximo de 4 fotos por atendimento.').optional().default([]),
});

const finalizeSchema = z.object({
  technique: techniqueSchema,
  signatureImage: z.string({ message: 'Assine para finalizar o atendimento.' }).min(1),
});

const resendSchema = z.object({
  channel: z.enum(['whatsapp', 'email'], { message: 'Canal inválido: use whatsapp ou email.' }),
});

const termUpdateSchema = z.object({
  title: z.string().trim().min(3, 'Informe o título do termo.').max(200, 'Título muito longo.'),
  body: z.string().trim().min(20, 'Informe o texto do termo.').max(20_000, 'Texto do termo muito longo.'),
});

// ---------------------------------------------------------------------------
// Validação de imagens (assinatura PNG / fotos)
// ---------------------------------------------------------------------------

const MAX_SIGNATURE_BYTES = 500 * 1024;
const MAX_PHOTO_BYTES = 300 * 1024;

/** Assinatura: data URL PNG real (magic bytes), até 500 KB decodificados. */
function assertSignatureImage(value: string): string {
  const match = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(value.trim());
  if (!match?.[1]) {
    throw badRequest('Assinatura inválida: envie a imagem PNG da assinatura desenhada.');
  }
  if (base64DecodedBytes(match[1]) > MAX_SIGNATURE_BYTES) {
    throw badRequest('Assinatura muito grande: o limite é 500 KB.');
  }
  const bytes = Buffer.from(match[1], 'base64');
  const pngMagic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 8 || pngMagic.some((byte, i) => bytes[i] !== byte)) {
    throw badRequest('Assinatura inválida: o arquivo não é um PNG válido.');
  }
  // Metadados fora também da assinatura (auditoria 2026-12-12, M5).
  return `data:image/png;base64,${sanitizeImageDataUrl('png', match[1])}`;
}

function assertPhotos(fotos: string[]): string[] {
  for (const foto of fotos) {
    const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(foto.trim());
    if (!match?.[2]) {
      throw badRequest('Foto inválida: envie imagens JPEG, PNG ou WebP em data URL.');
    }
    if (base64DecodedBytes(match[2]) > MAX_PHOTO_BYTES) {
      throw badRequest('Foto muito grande: o limite é 300 KB por foto.');
    }
    if (!imageMagicMatches(match[1] as string, match[2]) || !imageDimensionsOk(match[1] as string, match[2])) {
      throw badRequest('Foto inválida: o conteúdo não é uma imagem JPEG, PNG ou WebP válida.');
    }
  }
  // EXIF/GPS/XMP removidos de todos os formatos antes de gravar (M5).
  return fotos.map((foto) => {
    const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(foto.trim())!;
    return `data:image/${match[1]};base64,${sanitizeImageDataUrl(match[1] as string, match[2] as string)}`;
  });
}

// ---------------------------------------------------------------------------
// Serializadores e consultas compartilhadas
// ---------------------------------------------------------------------------

function serializeForm(form: FormRow) {
  return {
    id: form.id,
    clientId: form.clientId,
    appointmentId: form.appointmentId,
    version: form.version,
    answers: form.answers,
    nailConditions: form.nailConditions,
    technique: form.technique,
    status: form.status,
    signedAt: form.signedAt,
    createdAt: form.createdAt,
    updatedAt: form.updatedAt,
  };
}

function serializeConsent(consent: ConsentRow) {
  const granted = consent.granted && consent.revokedAt == null;
  return {
    id: consent.id,
    kind: consent.kind,
    granted,
    status: granted ? 'granted' : consent.revokedAt != null ? 'revoked' : 'declined',
    identity: consent.identity ?? null,
    source: consent.source ?? null,
    termVersion: consent.termVersion,
    grantedAt: consent.grantedAt,
    revokedAt: consent.revokedAt,
    anamnesisId: consent.anamnesisId,
    createdAt: consent.createdAt,
  };
}

function serializeDocumentSummary(doc: DocumentRow) {
  return {
    id: doc.id,
    publicId: doc.publicId,
    clientId: doc.clientId,
    appointmentId: doc.appointmentId,
    anamnesisId: doc.anamnesisId,
    kind: doc.kind,
    title: doc.title,
    version: doc.version,
    status: doc.status,
    integrityHash: doc.integrityHash,
    supersedesId: doc.supersedesId,
    hasPdf: doc.pdfData != null && doc.pdfData.length > 0,
    finalizedAt: doc.finalizedAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function serializeDelivery(row: MessageRow) {
  const payload = (row.payload ?? {}) as Record<string, unknown>;
  return {
    id: row.id,
    documentId: typeof payload.documentId === 'number' ? payload.documentId : null,
    channel: row.channel,
    recipient: row.recipient,
    templateKey: row.templateKey,
    status: row.status,
    attempts: row.attempts,
    lastError: row.lastError,
    scheduledAt: row.scheduledAt,
    sentAt: row.sentAt,
    createdAt: row.createdAt,
  };
}

async function ownClient(executor: DbExecutor, userId: number): Promise<ClientRow | null> {
  const [client] = await executor
    .select()
    .from(clientsTable)
    .where(eq(clientsTable.userId, userId))
    .limit(1);
  return client ?? null;
}

/** Cliente da conta; cria o cadastro vinculado se ainda não existir. */
async function ensureOwnClient(user: { id: number; name: string; email: string; phone: string | null; whatsapp: string | null; birthDate: string | null }): Promise<ClientRow> {
  const existing = await ownClient(db, user.id);
  if (existing) return existing;
  const [created] = await db
    .insert(clientsTable)
    .values({
      userId: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      whatsapp: user.whatsapp,
      birthDate: user.birthDate,
    })
    .returning();
  if (!created) throw new ApiError(500, 'Não foi possível criar o cadastro de cliente.');
  return created;
}

function prefillFor(client: ClientRow | null, user: ReturnType<typeof authUser>) {
  return {
    name: client?.name ?? user.name,
    email: client?.email ?? user.email,
    phone: client?.phone ?? user.phone,
    whatsapp: client?.whatsapp ?? user.whatsapp,
    birthDate: toDateOnly(client?.birthDate ?? user.birthDate),
    address: client?.address ?? null,
    city: client?.city ?? null,
    state: client?.state ?? null,
    cep: client?.cep ?? null,
    cpf: client?.cpf ?? null,
  };
}

/** Consentimento vigente = registro mais recente de cada kind. */
async function currentConsents(
  executor: DbExecutor,
  clientId: number,
): Promise<ConsentRow[]> {
  const rows = await executor
    .select()
    .from(consentsTable)
    .where(eq(consentsTable.clientId, clientId))
    .orderBy(desc(consentsTable.id));
  const byKind = new Map<string, ConsentRow>();
  for (const row of rows) {
    if (!byKind.has(row.kind)) byKind.set(row.kind, row);
  }
  return CONSENT_KINDS.map((kind) => byKind.get(kind)).filter(
    (row): row is ConsentRow => row != null,
  );
}

function consentIsGranted(consents: ConsentRow[], kind: ConsentKindValue): boolean {
  const consent = consents.find((row) => row.kind === kind);
  return consent != null && consent.granted && consent.revokedAt == null;
}

async function activeTerms(executor: DbExecutor): Promise<Map<ConsentKindValue, TermRow>> {
  const rows = await executor
    .select()
    .from(termTextsTable)
    .where(eq(termTextsTable.isActive, true))
    .orderBy(desc(termTextsTable.version));
  const byKind = new Map<ConsentKindValue, TermRow>();
  for (const row of rows) {
    if (!byKind.has(row.kind)) byKind.set(row.kind, row);
  }
  return byKind;
}

async function assertOwnAppointment(
  executor: DbExecutor,
  appointmentId: number,
  clientId: number,
): Promise<void> {
  const [appointment] = await executor
    .select({ id: appointmentsTable.id })
    .from(appointmentsTable)
    .where(
      and(
        eq(appointmentsTable.id, appointmentId),
        eq(appointmentsTable.clientId, clientId),
      ),
    )
    .limit(1);
  if (!appointment) throw notFound('Agendamento não encontrado.');
}

/** Profissional vinculado à conta, ou null. */
async function ownProfessional(executor: DbExecutor, userId: number) {
  const [professional] = await executor
    .select()
    .from(professionalsTable)
    .where(and(eq(professionalsTable.userId, userId), eq(professionalsTable.isActive, true)))
    .limit(1);
  return professional ?? null;
}

/** true se a profissional da conta atende a cliente (tem agendamento com ela). */
async function professionalAttendsClient(
  executor: DbExecutor,
  userId: number,
  clientId: number,
): Promise<boolean> {
  const professional = await ownProfessional(executor, userId);
  if (!professional) return false;
  const [appointment] = await executor
    .select({ id: appointmentsTable.id })
    .from(appointmentsTable)
    .where(
      and(
        eq(appointmentsTable.clientId, clientId),
        eq(appointmentsTable.professionalId, professional.id),
        ne(appointmentsTable.status, 'cancelado'),
        // Janela de acesso: atendimento recente ou próximo (LGPD).
        gte(appointmentsTable.startsAt, new Date(Date.now() - 730 * 86400000)),
        lte(appointmentsTable.startsAt, new Date(Date.now() + 180 * 86400000)),
      ),
    )
    .limit(1);
  return appointment != null;
}

// ---------------------------------------------------------------------------
// Entregas (message_queue) — estado honesto, nunca "enviada" sem canal
// ---------------------------------------------------------------------------

function channelConfigured(channel: 'whatsapp' | 'email'): boolean {
  if (channel === 'whatsapp') return Boolean(process.env.WHATSAPP_TOKEN?.trim());
  return Boolean(process.env.SMTP_HOST?.trim() && process.env.EMAIL_FROM?.trim());
}

function channelConfigError(channel: 'whatsapp' | 'email'): string {
  return channel === 'whatsapp'
    ? 'WhatsApp não configurado no servidor (defina WHATSAPP_TOKEN e os dados da conta Meta). A entrega ficou aguardando configuração e NÃO foi enviada.'
    : 'E-mail não configurado no servidor (defina SMTP_HOST e EMAIL_FROM). A entrega ficou aguardando configuração e NÃO foi enviada.';
}

async function enqueueDocumentDelivery(
  executor: DbExecutor,
  input: {
    doc: DocumentRow;
    client: ClientRow;
    channel: 'whatsapp' | 'email';
    recipient: string;
    dedupeKey: string;
  },
): Promise<MessageRow | null> {
  const configured = channelConfigured(input.channel);
  const firstName = input.client.name.trim().split(/\s+/)[0] ?? input.client.name;
  const values = {
    channel: input.channel,
    recipient: input.recipient,
    templateKey: 'documento_assinado',
    payload: {
      documentId: input.doc.id,
      publicId: input.doc.publicId,
      clientId: input.client.id,
      appointmentId: input.doc.appointmentId,
      primeiro_nome: firstName,
    },
    body:
      `Oi, ${firstName}! Seu documento "${input.doc.title}" foi assinado e finalizado ` +
      `(identificador ${input.doc.publicId}). Você pode baixar o PDF na sua área do salão, ` +
      'em Documentos. Qualquer dúvida, é só chamar a gente por aqui.',
    // Sem credencial: aguardando_configuracao. Com credencial: pendente na
    // fila (o worker da fase de automações envia). Nunca 'enviada' aqui.
    status: configured ? ('pendente' as const) : ('aguardando_configuracao' as const),
    lastError: configured ? null : channelConfigError(input.channel),
    dedupeKey: input.dedupeKey,
    appointmentId: input.doc.appointmentId,
    clientId: input.client.id,
  };
  const [inserted] = await executor
    .insert(messageQueueTable)
    .values(values)
    .onConflictDoNothing({ target: messageQueueTable.dedupeKey })
    .returning();
  if (inserted) return inserted;
  const [existing] = await executor
    .select()
    .from(messageQueueTable)
    .where(eq(messageQueueTable.dedupeKey, input.dedupeKey))
    .limit(1);
  return existing ?? null;
}

async function deliveriesForDocument(documentId: number) {
  const rows = await db
    .select()
    .from(messageQueueTable)
    .where(sql`${messageQueueTable.payload} ->> 'documentId' = ${String(documentId)}`)
    .orderBy(desc(messageQueueTable.id));
  return rows.map(serializeDelivery);
}

async function documentDetail(doc: DocumentRow, viewerUserId: number) {
  const [signatureRows, deliveries] = await Promise.all([
    db
      .select()
      .from(signaturesTable)
      .where(eq(signaturesTable.documentId, doc.id))
      .orderBy(signaturesTable.id),
    deliveriesForDocument(doc.id),
  ]);
  const signerIds = [...new Set(signatureRows.map((row) => row.signerUserId))];
  const signerNames = new Map<number, string>();
  if (signerIds.length > 0) {
    const users = await db
      .select({ id: usersTable.id, name: usersTable.name })
      .from(usersTable)
      .where(inArray(usersTable.id, signerIds));
    for (const user of users) signerNames.set(user.id, user.name);
  }
  return {
    ...serializeDocumentSummary(doc),
    content: doc.content,
    signatures: signatureRows.map((row: SignatureRow) => ({
      id: row.id,
      signerUserId: row.signerUserId,
      signerName: row.signerName ?? signerNames.get(row.signerUserId) ?? null,
      signerRole: row.signerRole,
      signedAt: row.signedAt,
      termVersion: row.termVersion,
      contentHash: row.contentHash,
      // Imagem da assinatura só para a própria pessoa que assinou.
      signatureImage: row.signerUserId === viewerUserId ? row.signatureImage : null,
    })),
    deliveries,
  };
}

async function sendDocumentPdf(
  req: Request,
  res: Response,
  doc: DocumentRow,
  viewerUserId: number,
): Promise<void> {
  if (!doc.pdfData) {
    throw conflict(
      'O PDF ainda não foi gerado: o documento aguarda a assinatura da profissional para ser finalizado.',
    );
  }
  await logAudit({
    userId: viewerUserId,
    action: 'document.pdf_download',
    entity: 'documents',
    entityId: doc.id,
    metadata: { publicId: doc.publicId, clientId: doc.clientId },
    ip: clientIp(req),
  });
  const bytes = Buffer.from(doc.pdfData, 'base64');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Length', String(bytes.length));
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="documento-${doc.publicId}.pdf"`,
  );
  if (doc.integrityHash) res.setHeader('X-Document-SHA256', doc.integrityHash);
  res.send(bytes);
}

async function resendDocument(
  req: Request,
  res: Response,
  doc: DocumentRow,
  client: ClientRow,
  actorUserId: number,
): Promise<void> {
  const body = parseBody(resendSchema, req);
  if (!doc.pdfData || (doc.status !== 'finalizado' && doc.status !== 'substituido')) {
    throw conflict(
      'Só é possível reenviar documento finalizado (com PDF gerado). Este ainda aguarda assinaturas.',
    );
  }
  const recipient =
    body.channel === 'whatsapp'
      ? client.whatsapp?.trim() || client.phone?.trim() || null
      : client.email?.trim() || null;
  if (!recipient) {
    throw unprocessable(
      body.channel === 'whatsapp'
        ? 'A cliente não tem WhatsApp/telefone cadastrado para receber o documento.'
        : 'A cliente não tem e-mail cadastrado para receber o documento.',
    );
  }
  const delivery = await enqueueDocumentDelivery(db, {
    doc,
    client,
    channel: body.channel,
    recipient,
    dedupeKey: `documento_reenvio:${doc.id}:${body.channel}:${randomUUID()}`,
  });
  await logAudit({
    userId: actorUserId,
    action: 'document.resend',
    entity: 'documents',
    entityId: doc.id,
    metadata: { channel: body.channel, status: delivery?.status ?? null },
    ip: clientIp(req),
  });
  res.status(201).json(delivery ? serializeDelivery(delivery) : null);
}

// ---------------------------------------------------------------------------
// Prontuário (compartilhado: própria cliente, admin, profissional que atende)
// ---------------------------------------------------------------------------

async function buildRecord(clientId: number) {
  const [forms, docs, records, completed, consents, months] = await Promise.all([
    db
      .select()
      .from(anamnesisFormsTable)
      .where(eq(anamnesisFormsTable.clientId, clientId))
      .orderBy(desc(anamnesisFormsTable.id)),
    db
      .select()
      .from(documentsTable)
      .where(eq(documentsTable.clientId, clientId))
      .orderBy(desc(documentsTable.id)),
    db
      .select()
      .from(beautyRecordsTable)
      .where(eq(beautyRecordsTable.clientId, clientId))
      .orderBy(desc(beautyRecordsTable.id)),
    db
      .select()
      .from(appointmentsTable)
      .where(
        and(
          eq(appointmentsTable.clientId, clientId),
          eq(appointmentsTable.status, 'concluido'),
        ),
      )
      .orderBy(desc(appointmentsTable.startsAt)),
    currentConsents(db, clientId),
    getValidityMonths(db),
  ]);

  const serviceIds = [...new Set(completed.map((row) => row.serviceId))];
  const professionalIds = [...new Set(completed.map((row) => row.professionalId))];
  const [services, professionals] = await Promise.all([
    serviceIds.length
      ? db
          .select({ id: servicesTable.id, name: servicesTable.name })
          .from(servicesTable)
          .where(inArray(servicesTable.id, serviceIds))
      : Promise.resolve([]),
    professionalIds.length
      ? db
          .select({ id: professionalsTable.id, name: professionalsTable.name })
          .from(professionalsTable)
          .where(inArray(professionalsTable.id, professionalIds))
      : Promise.resolve([]),
  ]);
  const serviceName = new Map(services.map((row) => [row.id, row.name]));
  const professionalName = new Map(professionals.map((row) => [row.id, row.name]));
  const signed = forms.find((form) => form.status === 'assinada') ?? null;

  return {
    clientId,
    anamnesisStatus: validityFromSignedAt(signed?.signedAt ?? null, months),
    riskFlags: riskFlagsFromAnswers(signed?.answers),
    anamneses: forms.map(serializeForm),
    consents: consents.map(serializeConsent),
    documents: docs.map(serializeDocumentSummary),
    records: records.map((row) => ({
      id: row.id,
      clientId: row.clientId,
      appointmentId: row.appointmentId,
      professionalId: row.professionalId,
      professionalName:
        row.professionalId != null ? (professionalName.get(row.professionalId) ?? null) : null,
      kind: row.kind,
      title: row.title,
      description: row.description,
      productsUsed: row.productsUsed,
      photos: row.photos,
      nextMaintenanceDate: toDateOnly(row.nextMaintenanceDate),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
    appointments: completed.map((row) => ({
      id: row.id,
      clientId: row.clientId,
      professionalId: row.professionalId,
      professionalName: professionalName.get(row.professionalId) ?? null,
      serviceId: row.serviceId,
      serviceName: serviceName.get(row.serviceId) ?? null,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      status: row.status,
      priceCents: row.priceCents,
      notes: row.notes,
      createdAt: row.createdAt,
    })),
  };
}

// ---------------------------------------------------------------------------
// Cliente: anamnese própria
// ---------------------------------------------------------------------------

const clientOnly = [requireAuth, requireRole('client')] as const;

anamnesisRouter.get(
  '/me/anamnesis',
  ...clientOnly,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const client = await ownClient(db, me.id);
    if (!client) {
      res.json({
        form: null,
        draft: null,
        status: { hasValid: false, expired: false, signedAt: null, validUntil: null },
        prefill: prefillFor(null, me),
        consents: [],
        riskFlags: [],
      });
      return;
    }
    const [signed, drafts, consents, months] = await Promise.all([
      latestSignedForm(db, client.id),
      db
        .select()
        .from(anamnesisFormsTable)
        .where(
          and(
            eq(anamnesisFormsTable.clientId, client.id),
            eq(anamnesisFormsTable.status, 'rascunho'),
          ),
        )
        .orderBy(desc(anamnesisFormsTable.updatedAt), desc(anamnesisFormsTable.id))
        .limit(1),
      currentConsents(db, client.id),
      getValidityMonths(db),
    ]);
    const validity = validityFromSignedAt(signed?.signedAt ?? null, months);
    res.json({
      form: signed ? serializeForm(signed) : null,
      draft: drafts[0] ? serializeForm(drafts[0]) : null,
      status: {
        hasValid: validity.hasValid,
        expired: validity.expired,
        signedAt: validity.signedAt,
        validUntil: validity.validUntil,
      },
      prefill: prefillFor(client, me),
      consents: consents.map(serializeConsent),
      // Prefill: estado persistente vigente (não reperguntar o que já
      // foi respondido no agendamento/perfil).
      consentState: await getConsentState(db, client.id),
      needsConsentPrompt: (await getConsentState(db, client.id))
        .needsConsentPrompt,
      riskFlags: riskFlagsFromAnswers(signed?.answers),
    });
  }),
);

anamnesisRouter.put(
  '/me/anamnesis/draft',
  ...clientOnly,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(draftSchema, req);
    if (body.nailConditions.condicoes) {
      assertNailConditions(
        { condicoes: body.nailConditions.condicoes, outrosDescricao: body.nailConditions.outrosDescricao },
        false,
      );
    }
    const client = await ensureOwnClient(me);
    if (body.appointmentId != null) {
      await assertOwnAppointment(db, body.appointmentId, client.id);
    }
    const [existing] = await db
      .select()
      .from(anamnesisFormsTable)
      .where(
        and(
          eq(anamnesisFormsTable.clientId, client.id),
          eq(anamnesisFormsTable.status, 'rascunho'),
        ),
      )
      .orderBy(desc(anamnesisFormsTable.updatedAt), desc(anamnesisFormsTable.id))
      .limit(1);

    // Salvamento automático: mescla o parcial sobre o rascunho atual.
    const answers = { ...(existing?.answers ?? {}), ...body.answers };
    const nailConditions = {
      ...((existing?.nailConditions ?? {}) as Record<string, unknown>),
      ...body.nailConditions,
    };
    let draft: FormRow;
    if (existing) {
      const [updated] = await db
        .update(anamnesisFormsTable)
        .set({
          answers,
          nailConditions,
          appointmentId: body.appointmentId ?? existing.appointmentId,
          updatedAt: new Date(),
        })
        .where(eq(anamnesisFormsTable.id, existing.id))
        .returning();
      draft = updated as FormRow;
    } else {
      const signed = await latestSignedForm(db, client.id);
      const [created] = await db
        .insert(anamnesisFormsTable)
        .values({
          clientId: client.id,
          appointmentId: body.appointmentId ?? null,
          version: (signed?.version ?? 0) + 1,
          answers,
          nailConditions,
          status: 'rascunho',
        })
        .returning();
      draft = created as FormRow;
    }
    res.json(serializeForm(draft));
  }),
);

anamnesisRouter.post(
  '/me/anamnesis/submit',
  ...clientOnly,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(submitSchema, req);
    assertNailConditions(body.nailConditions, true);
    if (!body.consents.procedimento) {
      throw unprocessable(
        'Para assinar a ficha é preciso aceitar o consentimento do procedimento. ' +
          'Os demais consentimentos (fotos e marketing) são opcionais e independentes.',
      );
    }
    const signatureImage = assertSignatureImage(body.signatureImage);
    const client = await ensureOwnClient(me);
    if (body.appointmentId != null) {
      await assertOwnAppointment(db, body.appointmentId, client.id);
    }
    const ip = clientIp(req);
    const userAgent = req.get('user-agent')?.slice(0, 512) ?? null;
    const now = new Date();

    const result = await db.transaction(async (tx) => {
      const terms = await activeTerms(tx);
      for (const kind of CONSENT_KINDS) {
        if (!terms.has(kind)) {
          throw new ApiError(
            503,
            'Termos de consentimento não configurados no servidor. Fale com o salão.',
          );
        }
      }
      const previousSigned = await latestSignedForm(tx, client.id);
      const version = (previousSigned?.version ?? 0) + 1;

      const [form] = await tx
        .insert(anamnesisFormsTable)
        .values({
          clientId: client.id,
          appointmentId: body.appointmentId ?? null,
          version,
          answers: body.answers,
          nailConditions: {
            condicoes: [...new Set(body.nailConditions.condicoes)],
            outrosDescricao: body.nailConditions.outrosDescricao ?? null,
          },
          status: 'assinada',
          signedAt: now,
        })
        .returning();
      const signedForm = form as FormRow;

      // Consentimentos separados, com a versão vigente de cada termo.
      // divulgacao_comentario ausente preserva a escolha persistente
      // atual (sem novo registro e sem reperguntar); presente, grava
      // novo registro refletindo a escolha da ficha assinada.
      const stateBefore = await getConsentState(tx, client.id);
      const choices: ConsentChoices = {
        procedimento: body.consents.procedimento,
        foto_interna: body.consents.foto_interna,
        divulgacao_foto: body.consents.divulgacao_foto,
        marketing: body.consents.marketing,
      };
      if (body.consents.divulgacao_comentario !== undefined) {
        const normalized = normalizeChoice(body.consents.divulgacao_comentario);
        choices.divulgacao_comentario = {
          granted: normalized.granted,
          identity:
            normalized.identity ??
            body.consents.divulgacao_comentario_identity ??
            null,
        };
      }
      await recordConsentChoices(tx, {
        clientId: client.id,
        choices,
        source: 'anamnese',
        ip,
        userAgent,
        anamnesisId: signedForm.id,
        allowProcedimento: true,
      });
      const stateAfter = await getConsentState(tx, client.id);
      const consentRows = CONSENT_KINDS.map((kind) => {
        const item = stateAfter.consents.find((c) => c.kind === kind);
        const before = stateBefore.consents.find((c) => c.kind === kind);
        return {
          kind,
          granted: item?.granted ?? false,
          answered: item?.answered ?? false,
          identity: item?.identity ?? before?.identity ?? null,
          termVersion: String(terms.get(kind)?.version ?? 1),
        };
      });

      const content: Record<string, unknown> = {
        kind: 'termo_anamnese',
        version,
        client: { id: client.id, ...prefillFor(client, me) },
        anamnesisId: signedForm.id,
        appointmentId: body.appointmentId ?? null,
        answers: body.answers,
        nailConditions: signedForm.nailConditions,
        consents: consentRows,
        terms: CONSENT_KINDS.map((kind) => {
          const term = terms.get(kind) as TermRow;
          return { kind, title: term.title, version: term.version, body: term.body };
        }),
        signedAt: now.toISOString(),
      };
      const hash = contentHashOf(content);

      // Documento anterior vigente vira 'substituido'; o novo aponta p/ ele.
      const previousDocs = await tx
        .select()
        .from(documentsTable)
        .where(
          and(
            eq(documentsTable.clientId, client.id),
            eq(documentsTable.kind, 'termo_anamnese'),
            inArray(documentsTable.status, ['aguardando_assinaturas', 'finalizado']),
          ),
        )
        .orderBy(desc(documentsTable.id));
      const supersedes = previousDocs[0] ?? null;

      const [doc] = await tx
        .insert(documentsTable)
        .values({
          clientId: client.id,
          appointmentId: body.appointmentId ?? null,
          anamnesisId: signedForm.id,
          kind: 'termo_anamnese',
          title: 'Ficha de anamnese e termo de consentimento',
          content,
          version,
          status: 'aguardando_assinaturas',
          supersedesId: supersedes?.id ?? null,
        })
        .returning();
      const document = doc as DocumentRow;

      if (previousDocs.length > 0) {
        await tx
          .update(documentsTable)
          .set({ status: 'substituido', updatedAt: now })
          .where(
            inArray(
              documentsTable.id,
              previousDocs.map((row) => row.id),
            ),
          );
      }

      await tx.insert(signaturesTable).values({
        documentId: document.id,
        signerUserId: me.id,
        signerRole: 'cliente',
        signerName: client.name,
        signatureImage,
        signedAt: now,
        ip,
        userAgent,
        termVersion: String(terms.get('procedimento')?.version ?? 1),
        contentHash: hash,
      });

      // Consome o rascunho.
      await tx
        .delete(anamnesisFormsTable)
        .where(
          and(
            eq(anamnesisFormsTable.clientId, client.id),
            eq(anamnesisFormsTable.status, 'rascunho'),
          ),
        );

      await notifyAdmins(tx, {
        kind: 'anamnesis.signed',
        title: 'Ficha de anamnese assinada',
        body: `${client.name} preencheu e assinou a ficha de anamnese (versão ${version}). O documento aguarda a assinatura da profissional no atendimento.`,
        data: { clientId: client.id, anamnesisId: signedForm.id, documentId: document.id },
      });

      return { form: signedForm, document };
    });

    await logAudit({
      userId: me.id,
      action: 'anamnesis.submit',
      entity: 'anamnesis_forms',
      entityId: result.form.id,
      metadata: {
        clientId: client.id,
        version: result.form.version,
        documentId: result.document.id,
      },
      ip,
    });
    res.status(201).json({
      form: serializeForm(result.form),
      document: {
        id: result.document.id,
        publicId: result.document.publicId,
        kind: result.document.kind,
        title: result.document.title,
        version: result.document.version,
        status: result.document.status,
      },
    });
  }),
);

anamnesisRouter.post(
  '/me/consents/:kind/revoke',
  ...clientOnly,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const kindParam = req.params.kind;
    const kind = Array.isArray(kindParam) ? kindParam[0] : kindParam;
    if (!(CONSENT_KINDS as readonly string[]).includes(kind ?? '')) {
      throw notFound('Consentimento não encontrado.');
    }
    const client = await ownClient(db, me.id);
    if (!client) throw notFound('Consentimento não encontrado.');
    const current = (await currentConsents(db, client.id)).find(
      (row) => row.kind === kind,
    );
    if (!current) throw notFound('Consentimento não encontrado.');
    if (current.revokedAt != null || !current.granted) {
      res.json(serializeConsent(current));
      return;
    }
    const [updated] = await db
      .update(consentsTable)
      .set({ revokedAt: new Date(), updatedAt: new Date() })
      .where(eq(consentsTable.id, current.id))
      .returning();
    // Revogar marketing cancela na hora o promocional já enfileirado
    // (o worker também recheca o consentimento antes de enviar).
    const cancelledPromotional =
      kind === 'marketing' ? await cancelPromotionalMessagesForClient(db, client.id) : 0;
    await logAudit({
      userId: me.id,
      action: 'consent.revoke',
      entity: 'consents',
      entityId: current.id,
      metadata: { clientId: client.id, kind, cancelledPromotional },
      ip: clientIp(req),
    });
    res.json(serializeConsent(updated as ConsentRow));
  }),
);

// ---------------------------------------------------------------------------
// Cliente: documentos e prontuário próprios
// ---------------------------------------------------------------------------

async function ownDocumentOr404(clientId: number, documentId: number): Promise<DocumentRow> {
  const [doc] = await db
    .select()
    .from(documentsTable)
    .where(
      and(eq(documentsTable.id, documentId), eq(documentsTable.clientId, clientId)),
    )
    .limit(1);
  if (!doc) throw notFound('Documento não encontrado.');
  return doc;
}

anamnesisRouter.get(
  '/me/documents',
  ...clientOnly,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const client = await ownClient(db, me.id);
    if (!client) {
      res.json([]);
      return;
    }
    const docs = await db
      .select()
      .from(documentsTable)
      .where(eq(documentsTable.clientId, client.id))
      .orderBy(desc(documentsTable.id));
    res.json(docs.map(serializeDocumentSummary));
  }),
);

anamnesisRouter.get(
  '/me/documents/:id',
  ...clientOnly,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const client = await ownClient(db, me.id);
    if (!client) throw notFound('Documento não encontrado.');
    const doc = await ownDocumentOr404(client.id, parseIdParam(req));
    res.json(await documentDetail(doc, me.id));
  }),
);

anamnesisRouter.get(
  '/me/documents/:id/pdf',
  ...clientOnly,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const client = await ownClient(db, me.id);
    if (!client) throw notFound('Documento não encontrado.');
    const doc = await ownDocumentOr404(client.id, parseIdParam(req));
    await sendDocumentPdf(req, res, doc, me.id);
  }),
);

anamnesisRouter.post(
  '/me/documents/:id/resend',
  ...clientOnly,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const client = await ownClient(db, me.id);
    if (!client) throw notFound('Documento não encontrado.');
    const doc = await ownDocumentOr404(client.id, parseIdParam(req));
    await resendDocument(req, res, doc, client, me.id);
  }),
);

// Documento assinado é imutável: PATCH/PUT recusados explicitamente (409).
for (const method of ['patch', 'put'] as const) {
  anamnesisRouter[method](
    '/me/documents/:id',
    ...clientOnly,
    asyncHandler(async (req, _res) => {
      const me = authUser(req);
      const client = await ownClient(db, me.id);
      if (!client) throw notFound('Documento não encontrado.');
      await ownDocumentOr404(client.id, parseIdParam(req));
      throw conflict(
        'Documento assinado é imutável e não pode ser alterado. Para corrigir informações, preencha e assine uma nova versão da ficha.',
      );
    }),
  );
}

anamnesisRouter.get(
  '/me/record',
  ...clientOnly,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const client = await ownClient(db, me.id);
    if (!client) {
      res.json({
        clientId: null,
        anamneses: [],
        documents: [],
        records: [],
        appointments: [],
        consents: [],
        riskFlags: [],
      });
      return;
    }
    res.json(await buildRecord(client.id));
  }),
);

// ---------------------------------------------------------------------------
// Termos de consentimento
// ---------------------------------------------------------------------------

function serializeTerm(term: TermRow) {
  return {
    id: term.id,
    kind: term.kind,
    title: term.title,
    body: term.body,
    version: term.version,
    isActive: term.isActive,
    createdBy: term.createdBy,
    createdAt: term.createdAt,
    updatedAt: term.updatedAt,
  };
}

anamnesisRouter.get(
  '/terms',
  requireAuth,
  asyncHandler(async (_req, res) => {
    const terms = await activeTerms(db);
    res.json(
      CONSENT_KINDS.map((kind) => terms.get(kind))
        .filter((term): term is TermRow => term != null)
        .map((term) => ({
          kind: term.kind,
          title: term.title,
          body: term.body,
          version: term.version,
        })),
    );
  }),
);

anamnesisRouter.get(
  '/admin/terms',
  ...requireAdmin,
  asyncHandler(async (_req, res) => {
    const rows = await db
      .select()
      .from(termTextsTable)
      .orderBy(termTextsTable.kind, desc(termTextsTable.version));
    res.json({
      terms: rows.filter((row) => row.isActive).map(serializeTerm),
      history: rows.map(serializeTerm),
    });
  }),
);

anamnesisRouter.put(
  '/admin/terms/:kind',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const kindParam = req.params.kind;
    const kind = Array.isArray(kindParam) ? kindParam[0] : kindParam;
    if (!(CONSENT_KINDS as readonly string[]).includes(kind ?? '')) {
      throw notFound('Termo não encontrado.');
    }
    const body = parseBody(termUpdateSchema, req);
    const created = await db.transaction(async (tx) => {
      const existing = await tx
        .select()
        .from(termTextsTable)
        .where(eq(termTextsTable.kind, kind as ConsentKind))
        .orderBy(desc(termTextsTable.version));
      const nextVersion = (existing[0]?.version ?? 0) + 1;
      await tx
        .update(termTextsTable)
        .set({ isActive: false, updatedAt: new Date() })
        .where(eq(termTextsTable.kind, kind as ConsentKind));
      const [term] = await tx
        .insert(termTextsTable)
        .values({
          kind: kind as ConsentKind,
          version: nextVersion,
          title: body.title,
          body: body.body,
          isActive: true,
          createdBy: me.id,
        })
        .returning();
      return term as TermRow;
    });
    await logAudit({
      userId: me.id,
      action: 'terms.update',
      entity: 'term_texts',
      entityId: created.id,
      metadata: { kind, version: created.version },
      ip: clientIp(req),
    });
    res.json(serializeTerm(created));
  }),
);

// ---------------------------------------------------------------------------
// Admin/profissional: anamneses, documentos, prontuário
// ---------------------------------------------------------------------------

anamnesisRouter.get(
  '/admin/anamneses',
  ...requireAdmin,
  asyncHandler(async (_req, res) => {
    const [clients, forms, months] = await Promise.all([
      db.select().from(clientsTable).orderBy(clientsTable.name),
      db
        .select()
        .from(anamnesisFormsTable)
        .orderBy(desc(anamnesisFormsTable.id)),
      getValidityMonths(db),
    ]);
    const signedByClient = new Map<number, FormRow>();
    const draftByClient = new Map<number, FormRow>();
    for (const form of forms) {
      if (form.status === 'assinada' && !signedByClient.has(form.clientId)) {
        signedByClient.set(form.clientId, form);
      }
      if (form.status === 'rascunho' && !draftByClient.has(form.clientId)) {
        draftByClient.set(form.clientId, form);
      }
    }
    // Lista SEM respostas: só status, validade e flags de risco.
    res.json(
      clients.map((client) => {
        const signed = signedByClient.get(client.id) ?? null;
        const draft = draftByClient.get(client.id) ?? null;
        const validity = validityFromSignedAt(signed?.signedAt ?? null, months);
        return {
          clientId: client.id,
          clientName: client.name,
          clientEmail: client.email,
          clientPhone: client.phone,
          clientWhatsapp: client.whatsapp,
          client: {
            id: client.id,
            name: client.name,
            email: client.email,
            phone: client.phone,
            whatsapp: client.whatsapp,
          },
          anamnesisId: signed?.id ?? draft?.id ?? null,
          formId: signed?.id ?? draft?.id ?? null,
          version: signed?.version ?? null,
          status: signed
            ? validity.expired
              ? 'expirada'
              : 'assinada'
            : draft
              ? 'rascunho'
              : 'sem_ficha',
          hasValid: validity.hasValid,
          expired: validity.expired,
          signedAt: validity.signedAt,
          validUntil: validity.validUntil,
          riskFlags: riskFlagsFromAnswers(signed?.answers),
        };
      }),
    );
  }),
);

anamnesisRouter.get(
  '/admin/anamneses/:id',
  requireAuth,
  requireRole('admin', 'professional'),
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const formId = parseIdParam(req);
    const [form] = await db
      .select()
      .from(anamnesisFormsTable)
      .where(eq(anamnesisFormsTable.id, formId))
      .limit(1);
    if (!form) throw notFound('Ficha de anamnese não encontrada.');
    if (me.role === 'professional') {
      const attends = await professionalAttendsClient(db, me.id, form.clientId);
      if (!attends) throw notFound('Ficha de anamnese não encontrada.');
    }
    const [client] = await db
      .select()
      .from(clientsTable)
      .where(eq(clientsTable.id, form.clientId))
      .limit(1);
    const [consents, months, docs] = await Promise.all([
      currentConsents(db, form.clientId),
      getValidityMonths(db),
      db
        .select()
        .from(documentsTable)
        .where(eq(documentsTable.anamnesisId, form.id))
        .orderBy(desc(documentsTable.id)),
    ]);
    // Leitura de dado sensível: sempre auditada (sem respostas no metadata).
    await logAudit({
      userId: me.id,
      action: 'anamnesis.read',
      entity: 'anamnesis_forms',
      entityId: form.id,
      metadata: { clientId: form.clientId, version: form.version, role: me.role },
      ip: clientIp(req),
    });
    const validity = validityFromSignedAt(form.signedAt, months);
    res.json({
      ...serializeForm(form),
      client: client
        ? {
            id: client.id,
            name: client.name,
            email: client.email,
            phone: client.phone,
            whatsapp: client.whatsapp,
            birthDate: toDateOnly(client.birthDate),
          }
        : null,
      consents: consents.map(serializeConsent),
      documents: docs.map(serializeDocumentSummary),
      riskFlags: riskFlagsFromAnswers(form.answers),
      hasValid: validity.hasValid,
      expired: validity.expired,
      validUntil: validity.validUntil,
    });
  }),
);

async function adminDocumentOr404(documentId: number): Promise<DocumentRow> {
  const [doc] = await db
    .select()
    .from(documentsTable)
    .where(eq(documentsTable.id, documentId))
    .limit(1);
  if (!doc) throw notFound('Documento não encontrado.');
  return doc;
}

anamnesisRouter.get(
  '/admin/documents',
  ...requireAdmin,
  asyncHandler(async (_req, res) => {
    // Lista sem pdf_data/content (pesados/sensíveis): só metadados.
    const docs = await db
      .select({
        id: documentsTable.id, publicId: documentsTable.publicId,
        clientId: documentsTable.clientId, appointmentId: documentsTable.appointmentId,
        anamnesisId: documentsTable.anamnesisId, kind: documentsTable.kind,
        title: documentsTable.title, version: documentsTable.version,
        status: documentsTable.status, integrityHash: documentsTable.integrityHash,
        supersedesId: documentsTable.supersedesId,
        hasPdf: sql<boolean>`${documentsTable.pdfData} is not null and length(${documentsTable.pdfData}) > 0`,
        finalizedAt: documentsTable.finalizedAt,
        createdAt: documentsTable.createdAt, updatedAt: documentsTable.updatedAt,
      })
      .from(documentsTable)
      .orderBy(desc(documentsTable.id))
      .limit(500);
    const clientIds = [...new Set(docs.map((doc) => doc.clientId))];
    const clients = clientIds.length
      ? await db
          .select({ id: clientsTable.id, name: clientsTable.name })
          .from(clientsTable)
          .where(inArray(clientsTable.id, clientIds))
      : [];
    const clientName = new Map(clients.map((row) => [row.id, row.name]));
    res.json(
      docs.map((doc) => ({
        ...doc,
        clientName: clientName.get(doc.clientId) ?? null,
      })),
    );
  }),
);

anamnesisRouter.get(
  '/admin/documents/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const doc = await adminDocumentOr404(parseIdParam(req));
    const [client] = await db
      .select({ id: clientsTable.id, name: clientsTable.name })
      .from(clientsTable)
      .where(eq(clientsTable.id, doc.clientId))
      .limit(1);
    await logAudit({
      userId: me.id,
      action: 'document.read',
      entity: 'documents',
      entityId: doc.id,
      metadata: { clientId: doc.clientId },
      ip: clientIp(req),
    });
    res.json({
      ...(await documentDetail(doc, me.id)),
      clientName: client?.name ?? null,
    });
  }),
);

anamnesisRouter.get(
  '/admin/documents/:id/pdf',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const doc = await adminDocumentOr404(parseIdParam(req));
    await sendDocumentPdf(req, res, doc, me.id);
  }),
);

anamnesisRouter.post(
  '/admin/documents/:id/resend',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const doc = await adminDocumentOr404(parseIdParam(req));
    const [client] = await db
      .select()
      .from(clientsTable)
      .where(eq(clientsTable.id, doc.clientId))
      .limit(1);
    if (!client) throw notFound('Cliente do documento não encontrada.');
    await resendDocument(req, res, doc, client, me.id);
  }),
);

for (const method of ['patch', 'put'] as const) {
  anamnesisRouter[method](
    '/admin/documents/:id',
    ...requireAdmin,
    asyncHandler(async (req, _res) => {
      await adminDocumentOr404(parseIdParam(req));
      throw conflict(
        'Documento assinado é imutável e não pode ser alterado. Correções exigem nova versão assinada pela cliente.',
      );
    }),
  );
}

anamnesisRouter.get(
  '/records/:clientId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const clientId = parseIdParam(req, 'clientId');
    const [client] = await db
      .select()
      .from(clientsTable)
      .where(eq(clientsTable.id, clientId))
      .limit(1);
    if (!client) throw notFound('Prontuário não encontrado.');

    const isOwn = client.userId === me.id;
    if (!isOwn) {
      if (me.role === 'admin') {
        // ok, com auditoria abaixo
      } else if (me.role === 'professional') {
        const attends = await professionalAttendsClient(db, me.id, clientId);
        if (!attends) throw notFound('Prontuário não encontrado.');
      } else {
        throw notFound('Prontuário não encontrado.');
      }
      await logAudit({
        userId: me.id,
        action: 'record.read',
        entity: 'clients',
        entityId: clientId,
        metadata: { role: me.role },
        ip: clientIp(req),
      });
    }
    res.json({
      client: {
        id: client.id,
        name: client.name,
        email: client.email,
        phone: client.phone,
        whatsapp: client.whatsapp,
        birthDate: toDateOnly(client.birthDate),
      },
      ...(await buildRecord(clientId)),
    });
  }),
);

// ---------------------------------------------------------------------------
// Finalizar atendimento e assinar (profissional do agendamento ou admin)
// ---------------------------------------------------------------------------

anamnesisRouter.post(
  '/appointments/:id/finalize',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    if (me.role === 'client') {
      throw forbidden('A cliente não pode finalizar o atendimento nem assinar pela profissional.');
    }
    const appointmentId = parseIdParam(req);
    const body = parseBody(finalizeSchema, req);
    const technique = body.technique;
    if (technique.tecnica === 'outra' && !technique.tecnicaOutra?.trim()) {
      throw unprocessable('Informe qual é a técnica aplicada (campo tecnicaOutra).');
    }
    const fotos = assertPhotos(technique.fotos ?? []);
    const signatureImage = assertSignatureImage(body.signatureImage);
    const ip = clientIp(req);
    const userAgent = req.get('user-agent')?.slice(0, 512) ?? null;
    const now = new Date();

    const result = await db.transaction(async (tx) => {
      const [appointment] = await tx
        .select()
        .from(appointmentsTable)
        .where(eq(appointmentsTable.id, appointmentId))
        .limit(1)
        .for('update');
      if (!appointment) throw notFound('Agendamento não encontrado.');

      const professional = await ownProfessional(tx, me.id);
      const isAdmin = me.role === 'admin';
      if (!isAdmin && (!professional || professional.id !== appointment.professionalId)) {
        throw forbidden(
          'Somente a profissional deste atendimento (ou a administração) pode finalizar e assinar.',
        );
      }
      const signerRole = isAdmin ? ('admin' as const) : ('profissional' as const);
      const signerName = professional?.name ?? me.name;

      const [client] = await tx
        .select()
        .from(clientsTable)
        .where(eq(clientsTable.id, appointment.clientId))
        .limit(1);
      if (!client) throw notFound('Cliente do agendamento não encontrada.');

      // Documento aguardando assinaturas: prefere o deste agendamento.
      const waiting = await tx
        .select()
        .from(documentsTable)
        .where(
          and(
            eq(documentsTable.clientId, client.id),
            eq(documentsTable.kind, 'termo_anamnese'),
            eq(documentsTable.status, 'aguardando_assinaturas'),
          ),
        )
        .orderBy(desc(documentsTable.id))
        .for('update');
      const doc =
        waiting.find((row) => row.appointmentId === appointment.id) ?? waiting[0] ?? null;
      if (!doc) {
        const [finalized] = await tx
          .select({ id: documentsTable.id })
          .from(documentsTable)
          .where(
            and(
              eq(documentsTable.clientId, client.id),
              eq(documentsTable.kind, 'termo_anamnese'),
              eq(documentsTable.status, 'finalizado'),
            ),
          )
          .orderBy(desc(documentsTable.id))
          .limit(1);
        if (finalized) {
          throw conflict(
            'Este atendimento/documento já foi finalizado e assinado. A finalização não pode ser repetida.',
          );
        }
        throw unprocessable(
          'A cliente ainda não assinou a ficha de anamnese. Peça para ela preencher e assinar antes de finalizar o atendimento.',
        );
      }

      const form =
        doc.anamnesisId != null
          ? ((
              await tx
                .select()
                .from(anamnesisFormsTable)
                .where(eq(anamnesisFormsTable.id, doc.anamnesisId))
                .limit(1)
            )[0] ?? null)
          : await latestSignedForm(tx, client.id);
      if (!form || form.status !== 'assinada') {
        throw unprocessable(
          'Não há ficha de anamnese assinada para esta cliente. Peça para ela preencher e assinar antes de finalizar.',
        );
      }

      // Fotos só com consentimento de foto interna vigente.
      const consents = await currentConsents(tx, client.id);
      if (fotos.length > 0 && !consentIsGranted(consents, 'foto_interna')) {
        throw unprocessable(
          'A cliente não autorizou fotos para o prontuário interno (consentimento foto_interna). Remova as fotos para finalizar.',
        );
      }

      const techniqueData: Record<string, unknown> = {
        tecnica: technique.tecnica,
        tecnicaOutra: technique.tecnicaOutra ?? null,
        cor: technique.cor ?? null,
        formato: technique.formato ?? null,
        detalhes: technique.detalhes ?? null,
        produtosUtilizados: technique.produtosUtilizados ?? null,
        observacoes: technique.observacoes ?? null,
        dataProcedimento: technique.dataProcedimento,
        manutencaoPrevista: technique.manutencaoPrevista ?? null,
        fotos,
      };

      await tx
        .update(anamnesisFormsTable)
        .set({
          technique: techniqueData,
          appointmentId: form.appointmentId ?? appointment.id,
          updatedAt: now,
        })
        .where(eq(anamnesisFormsTable.id, form.id));

      const [service] = await tx
        .select({ name: servicesTable.name })
        .from(servicesTable)
        .where(eq(servicesTable.id, appointment.serviceId))
        .limit(1);
      const [appointmentProfessional] = await tx
        .select({ name: professionalsTable.name })
        .from(professionalsTable)
        .where(eq(professionalsTable.id, appointment.professionalId))
        .limit(1);

      const [record] = await tx
        .insert(beautyRecordsTable)
        .values({
          clientId: client.id,
          appointmentId: appointment.id,
          professionalId: appointment.professionalId,
          kind: 'atendimento',
          title: service?.name ? `Atendimento — ${service.name}` : 'Atendimento',
          description:
            [technique.detalhes, technique.observacoes].filter(Boolean).join('\n') || null,
          productsUsed: technique.produtosUtilizados?.trim()
            ? [{ descricao: technique.produtosUtilizados.trim() }]
            : [],
          photos: fotos,
          nextMaintenanceDate: technique.manutencaoPrevista ?? null,
        })
        .returning();

      // Conteúdo final = snapshot assinado pela cliente + técnica.
      const previousContent = (doc.content ?? {}) as Record<string, unknown>;
      const finalContent: Record<string, unknown> = {
        ...previousContent,
        technique: techniqueData,
        appointmentId: appointment.id,
        beautyRecordId: record?.id ?? null,
        finalizedAt: now.toISOString(),
        finalizedBy: { userId: me.id, name: signerName, role: signerRole },
      };
      const finalContentHash = contentHashOf(finalContent);

      const consentSnapshot = Array.isArray(previousContent.consents)
        ? (previousContent.consents as PdfConsent[])
        : consents.map((consent) => ({
            kind: consent.kind,
            granted: consent.granted && consent.revokedAt == null,
            termVersion: consent.termVersion,
          }));
      const procedimentoVersion =
        consentSnapshot.find((consent) => consent.kind === 'procedimento')?.termVersion ??
        null;

      await tx.insert(signaturesTable).values({
        documentId: doc.id,
        signerUserId: me.id,
        signerRole,
        signerName,
        signatureImage,
        signedAt: now,
        ip,
        userAgent,
        termVersion: procedimentoVersion != null ? String(procedimentoVersion) : null,
        contentHash: finalContentHash,
      });

      const existingSignatures = await tx
        .select()
        .from(signaturesTable)
        .where(eq(signaturesTable.documentId, doc.id))
        .orderBy(signaturesTable.id);
      const clientSignature = existingSignatures.find(
        (row) => row.signerRole === 'cliente',
      );

      const [settings] = await tx
        .select()
        .from(salonSettingsTable)
        .where(eq(salonSettingsTable.id, 1))
        .limit(1);

      const pdfSignatures: PdfSignature[] = existingSignatures.map((row) => ({
        signerName: row.signerName ?? (row.signerRole === 'cliente' ? client.name : signerName),
        signerRole: row.signerRole,
        signedAt: row.signedAt,
        signatureImage: row.signatureImage,
        termVersion: row.termVersion,
        contentHash: row.contentHash,
      }));

      const pdfBytes = await generateDocumentPdf({
        salonName: settings?.salonName ?? 'Erides Souza Estúdio',
        salonAddress: settings?.address ?? null,
        salonPhone: settings?.whatsapp ?? settings?.phone ?? null,
        title: doc.title,
        publicId: doc.publicId,
        version: doc.version,
        client: {
          name: client.name,
          email: client.email,
          phone: client.phone,
          whatsapp: client.whatsapp,
          birthDate: toDateOnly(client.birthDate),
          cpf: client.cpf,
          address: client.address,
          city: client.city,
          state: client.state,
          cep: client.cep,
        },
        answers: form.answers,
        nailConditions: form.nailConditions,
        technique: techniqueData,
        consents: consentSnapshot,
        signatures: pdfSignatures,
        contentHash: clientSignature?.contentHash ?? finalContentHash,
        finalizedAt: now,
      });
      const integrityHash = sha256HexOf(pdfBytes);

      const [updatedDoc] = await tx
        .update(documentsTable)
        .set({
          status: 'finalizado',
          finalizedAt: now,
          appointmentId: appointment.id,
          content: finalContent,
          pdfData: Buffer.from(pdfBytes).toString('base64'),
          integrityHash,
          updatedAt: now,
        })
        .where(eq(documentsTable.id, doc.id))
        .returning();
      const finalizedDoc = updatedDoc as DocumentRow;

      // Entregas com estado honesto (aguardando_configuracao sem credencial).
      const deliveries: MessageRow[] = [];
      const whatsapp = client.whatsapp?.trim() || client.phone?.trim() || null;
      if (whatsapp) {
        const delivery = await enqueueDocumentDelivery(tx, {
          doc: finalizedDoc,
          client,
          channel: 'whatsapp',
          recipient: whatsapp,
          dedupeKey: `documento_finalizado:${finalizedDoc.id}:whatsapp`,
        });
        if (delivery) deliveries.push(delivery);
      }
      const email = client.email?.trim() || null;
      if (email) {
        const delivery = await enqueueDocumentDelivery(tx, {
          doc: finalizedDoc,
          client,
          channel: 'email',
          recipient: email,
          dedupeKey: `documento_finalizado:${finalizedDoc.id}:email`,
        });
        if (delivery) deliveries.push(delivery);
      }

      await notifyClient(tx, client.id, {
        kind: 'document.finalized',
        title: 'Documento finalizado',
        body:
          `Seu atendimento${service?.name ? ` de ${service.name}` : ''} foi finalizado e o documento ` +
          'assinado já está disponível para download em Documentos.',
        data: {
          documentId: finalizedDoc.id,
          publicId: finalizedDoc.publicId,
          appointmentId: appointment.id,
          clientId: client.id,
        },
      });

      return {
        document: finalizedDoc,
        record: record ?? null,
        formId: form.id,
        clientId: client.id,
        professionalName: appointmentProfessional?.name ?? signerName,
        deliveries,
      };
    });

    await logAudit({
      userId: me.id,
      action: 'appointment.finalize_sign',
      entity: 'documents',
      entityId: result.document.id,
      metadata: {
        appointmentId,
        clientId: result.clientId,
        anamnesisId: result.formId,
        integrityHash: result.document.integrityHash,
      },
      ip,
    });

    res.json({
      document: serializeDocumentSummary(result.document),
      record: result.record
        ? {
            id: result.record.id,
            kind: result.record.kind,
            title: result.record.title,
            appointmentId: result.record.appointmentId,
            professionalId: result.record.professionalId,
            professionalName: result.professionalName,
            nextMaintenanceDate: toDateOnly(result.record.nextMaintenanceDate),
            photos: result.record.photos,
            createdAt: result.record.createdAt,
          }
        : null,
      deliveries: result.deliveries.map(serializeDelivery),
    });
  }),
);

anamnesisRouter.get(
  '/appointments/:id/document',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const appointmentId = parseIdParam(req);
    const [appointment] = await db
      .select()
      .from(appointmentsTable)
      .where(eq(appointmentsTable.id, appointmentId))
      .limit(1);
    if (!appointment) throw notFound('Agendamento não encontrado.');

    if (me.role === 'client') {
      const client = await ownClient(db, me.id);
      if (!client || client.id !== appointment.clientId) {
        throw notFound('Agendamento não encontrado.');
      }
    } else if (me.role === 'professional') {
      const professional = await ownProfessional(db, me.id);
      if (!professional || professional.id !== appointment.professionalId) {
        throw notFound('Agendamento não encontrado.');
      }
    }

    const docs = await db
      .select()
      .from(documentsTable)
      .where(
        and(
          eq(documentsTable.clientId, appointment.clientId),
          eq(documentsTable.kind, 'termo_anamnese'),
        ),
      )
      .orderBy(desc(documentsTable.id));
    const doc =
      docs.find((row) => row.appointmentId === appointment.id) ??
      docs.find((row) => row.status === 'aguardando_assinaturas') ??
      docs.find((row) => row.status === 'finalizado') ??
      null;
    const status = await anamnesisStatusForClient(db, appointment.clientId);
    res.json({
      appointmentId: appointment.id,
      clientId: appointment.clientId,
      document: doc ? serializeDocumentSummary(doc) : null,
      anamnesis: {
        hasValid: status.hasValid,
        expired: status.expired,
        signedAt: status.signedAt,
        validUntil: status.validUntil,
        riskFlags: status.riskFlags,
      },
    });
  }),
);
