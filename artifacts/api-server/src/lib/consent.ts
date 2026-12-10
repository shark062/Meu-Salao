/**
 * Consentimentos separados e persistentes por cliente (LGPD + decisão
 * do Alex: autorização é pedida UMA vez, no ato do agendamento — não
 * ficar pedindo permissão toda hora).
 *
 * Kinds opcionais (nunca condição p/ agendar/atender):
 * - foto_interna: fotos antes/depois no prontuário interno.
 * - divulgacao_foto: divulgação das fotos do trabalho (galeria).
 * - divulgacao_comentario: divulgação de avaliação/comentário, com
 *   preferência de identidade ('name_photo' | 'anonymous').
 * - marketing: comunicações promocionais.
 * Procedimento continua no fluxo de anamnese/termo assinado.
 *
 * Semântica:
 * - O ÚLTIMO registro de cada kind decide o estado vigente.
 * - Nunca respondido (sem registro) != recusado: cliente antiga/
 *   importada tem needsConsentPrompt=true até responder uma vez;
 *   depois de responder (aceitar OU recusar), não repergunta.
 * - Admin/profissional NUNCA registra consentimento em nome da
 *   cliente: agendamento manual não cria registro; fica pendente p/
 *   ela responder no próximo agendamento/login/perfil.
 * - Revogar/recusar depois de autorizado: marketing cancela o
 *   promocional enfileirado; divulgacao_foto oculta (status hidden)
 *   as fotos aprovadas vinculadas; divulgacao_comentario despublica
 *   as avaliações publicadas. Reautorizar NÃO republica sozinho foto/
 *   comentário antigo — exige nova ação do admin (moderação/
 *   publicação). O histórico de registros nunca é apagado.
 * - Cada registro guarda data, versão do termo vigente e origem
 *   (agendamento/anamnese/perfil/revogacao).
 */
import {
  appointmentReviewsTable,
  consentsTable,
  db,
  galleryPhotosTable,
  termTextsTable,
  type ConsentKind,
  type ReviewPublishIdentity,
} from '@workspace/db';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { DbExecutor } from './availability.js';
import { cancelPromotionalMessagesForClient } from './automations.js';

export const ALL_CONSENT_KINDS: ConsentKind[] = [
  'procedimento',
  'foto_interna',
  'divulgacao_foto',
  'divulgacao_comentario',
  'marketing',
];

/** Kinds opcionais perguntados no agendamento/perfil (procedimento é da anamnese). */
export const OPTIONAL_CONSENT_KINDS: ConsentKind[] = [
  'foto_interna',
  'divulgacao_foto',
  'divulgacao_comentario',
  'marketing',
];

export type ConsentStatus = 'granted' | 'declined' | 'revoked' | 'never_answered';
export type ConsentRow = typeof consentsTable.$inferSelect;

export interface ConsentStateItem {
  kind: ConsentKind;
  status: ConsentStatus;
  /** Vigente agora (concedido e não revogado). */
  granted: boolean;
  /** Já respondeu alguma vez (aceitou, recusou ou revogou). */
  answered: boolean;
  identity: ReviewPublishIdentity | null;
  termVersion: string | null;
  /** Versão ativa do termo hoje (p/ exibir antes de responder). */
  activeTermVersion: number | null;
  grantedAt: Date | null;
  revokedAt: Date | null;
  source: string | null;
  updatedAt: Date | null;
}

export interface ConsentState {
  clientId: number;
  /** true enquanto algum kind opcional nunca foi respondido. */
  needsConsentPrompt: boolean;
  consents: ConsentStateItem[];
}

/** Aceita 'name_photo'/'anonymous' e os apelidos em português. */
export function normalizeIdentity(
  value: unknown,
): ReviewPublishIdentity | null {
  if (value === 'name_photo' || value === 'nome_foto') return 'name_photo';
  if (value === 'anonymous' || value === 'anonimo' || value === 'anônimo') {
    return 'anonymous';
  }
  return null;
}

async function latestConsentRows(
  executor: DbExecutor,
  clientId: number,
): Promise<Map<ConsentKind, ConsentRow>> {
  const rows = await executor
    .select()
    .from(consentsTable)
    .where(eq(consentsTable.clientId, clientId))
    .orderBy(desc(consentsTable.createdAt), desc(consentsTable.id));
  const byKind = new Map<ConsentKind, ConsentRow>();
  for (const row of rows) {
    if (!byKind.has(row.kind)) byKind.set(row.kind, row);
  }
  return byKind;
}

export function consentItemFromRow(
  kind: ConsentKind,
  row: ConsentRow | undefined,
  activeTermVersion: number | null = null,
): ConsentStateItem {
  if (!row) {
    return {
      kind,
      status: 'never_answered',
      granted: false,
      answered: false,
      identity: null,
      termVersion: null,
      activeTermVersion,
      grantedAt: null,
      revokedAt: null,
      source: null,
      updatedAt: null,
    };
  }
  const granted = row.granted && row.revokedAt == null;
  return {
    kind,
    status: granted ? 'granted' : row.revokedAt != null ? 'revoked' : 'declined',
    granted,
    answered: true,
    identity: row.identity ?? null,
    termVersion: row.termVersion,
    activeTermVersion,
    grantedAt: row.grantedAt,
    revokedAt: row.revokedAt,
    source: row.source,
    updatedAt: row.updatedAt,
  };
}

/** Estado atual completo (todos os kinds) + needsConsentPrompt. */
export async function getConsentState(
  executor: DbExecutor,
  clientId: number,
): Promise<ConsentState> {
  const [latest, terms] = await Promise.all([
    latestConsentRows(executor, clientId),
    executor
      .select()
      .from(termTextsTable)
      .where(eq(termTextsTable.isActive, true))
      .orderBy(desc(termTextsTable.version)),
  ]);
  const activeVersion = new Map<ConsentKind, number>();
  for (const term of terms) {
    if (!activeVersion.has(term.kind)) activeVersion.set(term.kind, term.version);
  }
  const consents = ALL_CONSENT_KINDS.map((kind) =>
    consentItemFromRow(kind, latest.get(kind), activeVersion.get(kind) ?? null),
  );
  return {
    clientId,
    needsConsentPrompt: consents.some(
      (item) =>
        OPTIONAL_CONSENT_KINDS.includes(item.kind) && !item.answered,
    ),
    consents,
  };
}

/** Mapa cliente -> consentimento vigente da finalidade (ausente = false). */
export async function consentMap(
  kind: ConsentKind,
  clientIds: number[],
  executor: DbExecutor = db,
): Promise<Map<number, boolean>> {
  const map = new Map<number, boolean>();
  const unique = [...new Set(clientIds)];
  if (unique.length === 0) return map;
  const rows = await executor
    .select()
    .from(consentsTable)
    .where(and(eq(consentsTable.kind, kind), inArray(consentsTable.clientId, unique)))
    .orderBy(desc(consentsTable.createdAt), desc(consentsTable.id));
  for (const row of rows) {
    if (!map.has(row.clientId)) {
      map.set(row.clientId, row.granted && row.revokedAt == null);
    }
  }
  for (const id of unique) {
    if (!map.has(id)) map.set(id, false);
  }
  return map;
}

export async function hasCurrentConsent(
  kind: ConsentKind,
  clientId: number,
  executor: DbExecutor = db,
): Promise<boolean> {
  const map = await consentMap(kind, [clientId], executor);
  return map.get(clientId) ?? false;
}

/**
 * Estado do consentimento de comentário por cliente (p/ vitrine/
 * galeria/exportação): answered distingue "nunca respondeu" (vale o
 * publishConsent legado da avaliação) de recusado/revogado (vence
 * sempre e oculta).
 */
export interface CommentConsentState {
  answered: boolean;
  granted: boolean;
  identity: ReviewPublishIdentity | null;
}

export async function commentConsentMap(
  clientIds: number[],
  executor: DbExecutor = db,
): Promise<Map<number, CommentConsentState>> {
  const map = new Map<number, CommentConsentState>();
  const unique = [...new Set(clientIds)];
  if (unique.length === 0) return map;
  const rows = await executor
    .select()
    .from(consentsTable)
    .where(
      and(
        eq(consentsTable.kind, 'divulgacao_comentario'),
        inArray(consentsTable.clientId, unique),
      ),
    )
    .orderBy(desc(consentsTable.createdAt), desc(consentsTable.id));
  for (const row of rows) {
    if (!map.has(row.clientId)) {
      map.set(row.clientId, {
        answered: true,
        granted: row.granted && row.revokedAt == null,
        identity: row.identity ?? null,
      });
    }
  }
  for (const id of unique) {
    if (!map.has(id)) {
      map.set(id, { answered: false, granted: false, identity: null });
    }
  }
  return map;
}

// ---------------------------------------------------------------------------
// Registro de escolhas + efeitos da revogação/recusa
// ---------------------------------------------------------------------------

export type ConsentChoice =
  | boolean
  | { granted: boolean; identity?: string | null };

export type ConsentChoices = Partial<Record<ConsentKind, ConsentChoice>>;

export function normalizeChoice(
  choice: ConsentChoice,
): { granted: boolean; identity: ReviewPublishIdentity | null } {
  if (typeof choice === 'boolean') return { granted: choice, identity: null };
  return {
    granted: choice.granted === true,
    identity: normalizeIdentity(choice.identity),
  };
}

/**
 * Efeitos imediatos de recusar/revogar (chamado em toda transição p/
 * granted=false registrada pela própria cliente):
 * - marketing: cancela promocional enfileirado;
 * - divulgacao_foto: fotos aprovadas vinculadas viram hidden (não
 *   voltam sozinhas ao reautorizar; admin remodera);
 * - divulgacao_comentario: avaliações publicadas são despublicadas
 *   (não voltam sozinhas; admin republica após nova autorização).
 */
export async function applyConsentWithdrawalEffects(
  executor: DbExecutor,
  clientId: number,
  kindsWithdrawn: ConsentKind[],
): Promise<{ cancelledPromotional: number; hiddenPhotos: number; unpublishedReviews: number }> {
  const result = { cancelledPromotional: 0, hiddenPhotos: 0, unpublishedReviews: 0 };
  if (kindsWithdrawn.includes('marketing')) {
    result.cancelledPromotional = await cancelPromotionalMessagesForClient(
      executor,
      clientId,
    );
  }
  if (kindsWithdrawn.includes('divulgacao_foto')) {
    const hidden = await executor
      .update(galleryPhotosTable)
      .set({ status: 'hidden', moderatedAt: new Date(), moderatedBy: null })
      .where(
        and(
          eq(galleryPhotosTable.clientId, clientId),
          eq(galleryPhotosTable.status, 'approved'),
        ),
      )
      .returning({ id: galleryPhotosTable.id });
    result.hiddenPhotos = hidden.length;
  }
  if (kindsWithdrawn.includes('divulgacao_comentario')) {
    const unpublished = await executor
      .update(appointmentReviewsTable)
      .set({ published: false, publishedAt: null })
      .where(
        and(
          eq(appointmentReviewsTable.clientId, clientId),
          eq(appointmentReviewsTable.published, true),
        ),
      )
      .returning({ id: appointmentReviewsTable.id });
    result.unpublishedReviews = unpublished.length;
  }
  return result;
}

/**
 * Registra as escolhas da PRÓPRIA cliente (novo registro por kind
 * informado, com versão ativa do termo, data e origem; histórico
 * preservado). Kinds não informados não são tocados. Recusa de kind
 * antes autorizado dispara os efeitos de retirada.
 * Retorna os kinds efetivamente registrados.
 */
export async function recordConsentChoices(
  executor: DbExecutor,
  input: {
    clientId: number;
    choices: ConsentChoices;
    source: 'agendamento' | 'anamnese' | 'perfil';
    ip?: string | null;
    userAgent?: string | null;
    anamnesisId?: number | null;
    /** Só kinds opcionais por padrão; anamnese inclui procedimento. */
    allowProcedimento?: boolean;
  },
): Promise<ConsentKind[]> {
  const allowed = input.allowProcedimento
    ? ALL_CONSENT_KINDS
    : OPTIONAL_CONSENT_KINDS;
  const entries = allowed
    .filter((kind) => input.choices[kind] !== undefined)
    .map((kind) => ({ kind, ...normalizeChoice(input.choices[kind]!) }));
  if (entries.length === 0) return [];

  const [latest, terms] = await Promise.all([
    latestConsentRows(executor, input.clientId),
    executor
      .select()
      .from(termTextsTable)
      .where(eq(termTextsTable.isActive, true))
      .orderBy(desc(termTextsTable.version)),
  ]);
  const activeVersion = new Map<ConsentKind, number>();
  for (const term of terms) {
    if (!activeVersion.has(term.kind)) activeVersion.set(term.kind, term.version);
  }

  const now = new Date();
  const withdrawn: ConsentKind[] = [];
  for (const entry of entries) {
    const previous = latest.get(entry.kind);
    const wasGranted =
      previous != null && previous.granted && previous.revokedAt == null;
    if (wasGranted && !entry.granted) withdrawn.push(entry.kind);
    // Identidade: só divulgacao_comentario; concedendo sem informar,
    // mantém a preferência anterior ou assume anônimo (privacidade).
    const identity =
      entry.kind === 'divulgacao_comentario' && entry.granted
        ? (entry.identity ?? previous?.identity ?? 'anonymous')
        : null;
    await executor.insert(consentsTable).values({
      clientId: input.clientId,
      anamnesisId: input.anamnesisId ?? null,
      kind: entry.kind,
      granted: entry.granted,
      termVersion: String(activeVersion.get(entry.kind) ?? 1),
      identity,
      source: input.source,
      grantedAt: entry.granted ? now : null,
      revokedAt: null,
      ip: input.ip ?? null,
      userAgent: input.userAgent ?? null,
    });
  }
  if (withdrawn.length > 0) {
    await applyConsentWithdrawalEffects(executor, input.clientId, withdrawn);
  }
  return entries.map((e) => e.kind);
}

/**
 * Revoga um kind (perfil): carimba revoked_at no registro vigente
 * (histórico do aceite preservado) e aplica os efeitos de retirada.
 * Nunca respondido/recusado: nada a revogar (retorna o estado atual).
 */
export async function revokeConsent(
  executor: DbExecutor,
  clientId: number,
  kind: ConsentKind,
): Promise<{ revoked: boolean; effects: Awaited<ReturnType<typeof applyConsentWithdrawalEffects>> }> {
  const latest = await latestConsentRows(executor, clientId);
  const current = latest.get(kind);
  const empty = { cancelledPromotional: 0, hiddenPhotos: 0, unpublishedReviews: 0 };
  if (!current || !current.granted || current.revokedAt != null) {
    return { revoked: false, effects: empty };
  }
  const now = new Date();
  await executor
    .update(consentsTable)
    .set({ revokedAt: now, source: 'revogacao', updatedAt: now })
    .where(eq(consentsTable.id, current.id));
  const effects = await applyConsentWithdrawalEffects(executor, clientId, [kind]);
  return { revoked: true, effects };
}

const consentChoiceSchema = z.union([
  z.boolean(),
  z.object({
    granted: z.boolean({ message: 'Informe granted (true ou false).' }),
    identity: z.string().trim().max(20).optional().nullable(),
  }),
]);

const consentChoicesObjectSchema = z.object({
  foto_interna: consentChoiceSchema.optional(),
  divulgacao_foto: consentChoiceSchema.optional(),
  divulgacao_comentario: consentChoiceSchema.optional(),
  marketing: consentChoiceSchema.optional(),
});

/**
 * Corpo de escolhas de consentimento (perfil e ato da reserva):
 * aceita {consents:{...}}, {choices:{...}} ou kinds na raiz.
 * divulgacao_comentario pode ser boolean ou {granted, identity}.
 */
export const consentChoicesBodySchema = z
  .object({
    consents: consentChoicesObjectSchema.optional(),
    choices: consentChoicesObjectSchema.optional(),
    foto_interna: consentChoiceSchema.optional(),
    divulgacao_foto: consentChoiceSchema.optional(),
    divulgacao_comentario: consentChoiceSchema.optional(),
    marketing: consentChoiceSchema.optional(),
  })
  .transform((body): ConsentChoices => {
    const merged: Record<string, unknown> = {
      ...(body.consents ?? {}),
      ...(body.choices ?? {}),
    };
    const root = body as Record<string, unknown>;
    for (const kind of OPTIONAL_CONSENT_KINDS) {
      if (root[kind] !== undefined) merged[kind] = root[kind];
    }
    return merged as ConsentChoices;
  });
