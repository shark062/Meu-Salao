/**
 * Pesquisa de satisfação pós-atendimento (Fase 8 complementar).
 *
 * - Convite na conclusão do atendimento, idempotente: a linha única em
 *   appointment_review_invites trava duplicidade (re-concluir não
 *   duplica); notificação interna kind 'review.requested' p/ cliente
 *   com conta (respeita a preferência internal) e WhatsApp/e-mail na
 *   fila SOMENTE com consentimento de marketing vigente + preferência
 *   promocional do canal, dedupe `avaliacao:appointment:<id>:<canal>`,
 *   template editável 'avaliacao_atendimento'. Sem credencial do
 *   provedor a mensagem fica aguardando_configuracao no worker —
 *   nunca marcada como enviada.
 * - Uma avaliação por atendimento; janela de edição configurável em
 *   automações (reviews.editWindowDays, padrão 7 dias corridos a
 *   partir da criação da avaliação).
 * - Publicação/vitrine: exige publishConsent da própria avaliação;
 *   identidade name_photo também exige consentimento divulgacao_foto
 *   vigente na leitura (revogar tira da vitrine).
 */
import {
  appointmentReviewInvitesTable,
  appointmentReviewsTable,
  clientsTable,
  messageQueueTable,
  professionalsTable,
  servicesTable,
  usersTable,
  type MessageCategory,
} from '@workspace/db';
import { eq, inArray } from 'drizzle-orm';
import type { AppointmentRow, DbExecutor } from './availability.js';
import {
  createInternalNotifications,
  effectiveTemplate,
  firstNameOf,
  getAutomationSettings,
  getNotificationPreferences,
  loadTemplates,
  normalizeNotificationPreferences,
  type AppointmentNoticeContext,
} from './automations.js';
import {
  commentConsentMap,
  consentMap,
  hasCurrentConsent,
  type CommentConsentState,
} from './consent.js';
import { normalizePhoneBR } from './validation.js';

export const REVIEW_TEMPLATE_KEY = 'avaliacao_atendimento';
export type ReviewRow = typeof appointmentReviewsTable.$inferSelect;

export function reviewEditableUntil(review: ReviewRow, editWindowDays: number): Date {
  return new Date(review.createdAt.getTime() + editWindowDays * 86_400_000);
}

export function isReviewEditable(
  review: ReviewRow,
  editWindowDays: number,
  now: Date = new Date(),
): boolean {
  return now.getTime() <= reviewEditableUntil(review, editWindowDays).getTime();
}

/**
 * Dispara o convite de avaliação (uma única vez por atendimento).
 * Roda dentro da transação da transição p/ 'concluido' — inclusive na
 * re-conclusão idempotente, onde a trava unique impede duplicar.
 */
export async function ensureReviewInvite(
  executor: DbExecutor,
  appointment: AppointmentRow,
  context: AppointmentNoticeContext,
): Promise<void> {
  const { settings, salonName } = await getAutomationSettings(executor);
  if (!settings.reviews.enabled) return;

  const [existingReview] = await executor
    .select({ id: appointmentReviewsTable.id })
    .from(appointmentReviewsTable)
    .where(eq(appointmentReviewsTable.appointmentId, appointment.id))
    .limit(1);
  if (existingReview) return;

  const [invite] = await executor
    .insert(appointmentReviewInvitesTable)
    .values({ appointmentId: appointment.id, clientId: appointment.clientId })
    .onConflictDoNothing({ target: appointmentReviewInvitesTable.appointmentId })
    .returning({ id: appointmentReviewInvitesTable.id });
  if (!invite) return; // já convidada: re-concluir não duplica

  const [client] = await executor
    .select()
    .from(clientsTable)
    .where(eq(clientsTable.id, appointment.clientId))
    .limit(1);
  if (!client) return;

  // Notificação interna (cliente com conta).
  if (client.userId != null) {
    const created = await createInternalNotifications(executor, [client.userId], {
      kind: 'review.requested',
      title: 'Como foi seu atendimento?',
      body: `Conte para a gente como foi seu atendimento de ${context.serviceName} com ${context.professionalName}. Sua avaliação leva menos de um minutinho!`,
      data: {
        appointmentId: appointment.id,
        clientId: appointment.clientId,
        professionalId: appointment.professionalId,
        serviceId: appointment.serviceId,
      },
    });
    if (created[0]) {
      await executor
        .update(appointmentReviewInvitesTable)
        .set({ notificationId: created[0].id })
        .where(eq(appointmentReviewInvitesTable.id, invite.id));
    }
  }

  // WhatsApp/e-mail: só com consentimento de marketing vigente e
  // preferência promocional ligada no canal.
  const marketingOk = await hasCurrentConsent('marketing', client.id, executor);
  if (!marketingOk) return;
  const prefs =
    client.userId != null
      ? await getNotificationPreferences(executor, client.userId)
      : normalizeNotificationPreferences({});
  if (!prefs.promotional.enabled) return;

  const variables = {
    primeiro_nome: firstNameOf(context.clientName),
    servico: context.serviceName,
    profissional: context.professionalName,
    salao: salonName,
  };
  const templates = await loadTemplates(executor, [REVIEW_TEMPLATE_KEY]);
  const { body, subject } = effectiveTemplate(
    REVIEW_TEMPLATE_KEY,
    templates.get(REVIEW_TEMPLATE_KEY),
    variables,
  );

  const channels: Array<{ channel: 'whatsapp' | 'email'; recipient: string }> = [];
  const whatsappRaw = client.whatsapp?.trim() || client.phone?.trim() || null;
  const whatsapp = whatsappRaw ? normalizePhoneBR(whatsappRaw, true) : null;
  if (whatsapp && prefs.promotional.whatsapp) {
    channels.push({ channel: 'whatsapp', recipient: whatsapp });
  }
  const email = client.email?.trim().toLowerCase() || null;
  if (email && prefs.promotional.email) {
    channels.push({ channel: 'email', recipient: email });
  }

  for (const { channel, recipient } of channels) {
    await executor
      .insert(messageQueueTable)
      .values({
        channel,
        recipient,
        templateKey: REVIEW_TEMPLATE_KEY,
        subject,
        category: 'promocional' as MessageCategory,
        payload: {
          appointmentId: appointment.id,
          clientId: appointment.clientId,
          professionalId: appointment.professionalId,
          serviceId: appointment.serviceId,
          ...variables,
        },
        body,
        status: 'pendente',
        dedupeKey: `avaliacao:appointment:${appointment.id}:${channel}`,
        appointmentId: appointment.id,
        clientId: appointment.clientId,
      })
      .onConflictDoNothing({ target: messageQueueTable.dedupeKey });
  }
}

// ---------------------------------------------------------------------------
// Serialização / vitrine / resumo
// ---------------------------------------------------------------------------

export interface ReviewContext {
  clientName: Map<number, string>;
  clientPhotoUrl: Map<number, string | null>;
  serviceName: Map<number, string>;
  professionalName: Map<number, string>;
  /** Consentimento divulgacao_foto vigente por cliente. */
  photoConsent: Map<number, boolean>;
  /** Consentimento persistente divulgacao_comentario por cliente. */
  commentConsent: Map<number, CommentConsentState>;
}

export async function loadReviewContext(
  executor: DbExecutor,
  reviews: ReviewRow[],
): Promise<ReviewContext> {
  const clientIds = [...new Set(reviews.map((r) => r.clientId))];
  const serviceIds = [...new Set(reviews.map((r) => r.serviceId))];
  const professionalIds = [...new Set(reviews.map((r) => r.professionalId))];
  const [clients, services, professionals, photoConsent, commentConsent] =
    await Promise.all([
    clientIds.length
      ? executor.select().from(clientsTable).where(inArray(clientsTable.id, clientIds))
      : Promise.resolve([]),
    serviceIds.length
      ? executor
          .select({ id: servicesTable.id, name: servicesTable.name })
          .from(servicesTable)
          .where(inArray(servicesTable.id, serviceIds))
      : Promise.resolve([]),
    professionalIds.length
      ? executor
          .select({ id: professionalsTable.id, name: professionalsTable.name })
          .from(professionalsTable)
          .where(inArray(professionalsTable.id, professionalIds))
      : Promise.resolve([]),
      consentMap('divulgacao_foto', clientIds, executor),
      commentConsentMap(clientIds, executor),
    ]);
  const userIds = clients
    .map((c) => c.userId)
    .filter((id): id is number => id != null);
  const users = userIds.length
    ? await executor
        .select({ id: usersTable.id, avatarUrl: usersTable.avatarUrl })
        .from(usersTable)
        .where(inArray(usersTable.id, userIds))
    : [];
  const avatarByUser = new Map(users.map((u) => [u.id, u.avatarUrl]));
  return {
    clientName: new Map(clients.map((c) => [c.id, c.name])),
    clientPhotoUrl: new Map(
      clients.map((c) => [
        c.id,
        c.userId != null ? (avatarByUser.get(c.userId) ?? null) : null,
      ]),
    ),
    serviceName: new Map(services.map((s) => [s.id, s.name])),
    professionalName: new Map(professionals.map((p) => [p.id, p.name])),
    photoConsent,
    commentConsent,
  };
}

/**
 * Avaliação pode ser divulgada (vitrine/galeria/exportação)?
 * Governa o consentimento PERSISTENTE divulgacao_comentario:
 * - respondeu e autorizou (vigente): publicável, identidade é a
 *   preferência atual dela (sem reperguntar a cada avaliação);
 * - respondeu recusando/revogou: NÃO publicável — revogação atual
 *   sempre vence, mesmo com publishConsent legado na avaliação;
 * - nunca respondeu: vale o publishConsent legado da própria
 *   avaliação (compatibilidade), com a identidade gravada nela.
 * A foto do trabalho (galeria) continua governada por
 * divulgacao_foto; nome/avatar na avaliação, pela identidade do
 * consentimento de comentário.
 */
export function isReviewPublishable(
  review: ReviewRow,
  commentConsent: CommentConsentState,
): boolean {
  if (commentConsent.answered) return commentConsent.granted;
  return review.publishConsent && review.publishIdentity != null;
}

/** Identidade efetiva de divulgação (preferência atual > legado > anônimo). */
export function effectiveReviewIdentity(
  review: ReviewRow,
  commentConsent: CommentConsentState,
): 'name_photo' | 'anonymous' {
  if (commentConsent.answered && commentConsent.granted) {
    return commentConsent.identity ?? review.publishIdentity ?? 'anonymous';
  }
  return review.publishIdentity ?? 'anonymous';
}

export function serializeReview(
  review: ReviewRow,
  context: ReviewContext,
  editWindowDays: number,
) {
  return {
    id: review.id,
    appointmentId: review.appointmentId,
    clientId: review.clientId,
    clientName: context.clientName.get(review.clientId) ?? null,
    clientPhotoUrl: context.clientPhotoUrl.get(review.clientId) ?? null,
    serviceId: review.serviceId,
    serviceName: context.serviceName.get(review.serviceId) ?? null,
    professionalId: review.professionalId,
    professionalName: context.professionalName.get(review.professionalId) ?? null,
    rating: review.rating,
    stars: review.rating,
    comment: review.comment,
    publishConsent: review.publishConsent,
    publishIdentity: review.publishIdentity,
    published: review.published,
    publishedAt: review.publishedAt,
    lowRating: review.rating <= 2,
    photoConsentCurrent: context.photoConsent.get(review.clientId) ?? false,
    commentConsent: context.commentConsent.get(review.clientId) ?? {
      answered: false,
      granted: false,
      identity: null,
    },
    effectiveIdentity: effectiveReviewIdentity(
      review,
      context.commentConsent.get(review.clientId) ?? {
        answered: false,
        granted: false,
        identity: null,
      },
    ),
    publishable: isReviewPublishable(
      review,
      context.commentConsent.get(review.clientId) ?? {
        answered: false,
        granted: false,
        identity: null,
      },
    ),
    editable: isReviewEditable(review, editWindowDays),
    editableUntil: reviewEditableUntil(review, editWindowDays),
    createdAt: review.createdAt,
    updatedAt: review.updatedAt,
  };
}

export interface ReviewSummary {
  count: number;
  average: number | null;
  distribution: Record<'1' | '2' | '3' | '4' | '5', number>;
  lowRatingCount: number;
  byService: Array<{
    serviceId: number;
    serviceName: string | null;
    count: number;
    average: number;
  }>;
  byProfessional: Array<{
    professionalId: number;
    professionalName: string | null;
    count: number;
    average: number;
  }>;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Resumo conferível a partir das avaliações filtradas. */
export function summarizeReviews(
  reviews: ReviewRow[],
  context: ReviewContext,
): ReviewSummary {
  const distribution: ReviewSummary['distribution'] = {
    '1': 0,
    '2': 0,
    '3': 0,
    '4': 0,
    '5': 0,
  };
  let sum = 0;
  let lowRatingCount = 0;
  const byService = new Map<number, { count: number; sum: number }>();
  const byProfessional = new Map<number, { count: number; sum: number }>();
  for (const review of reviews) {
    distribution[String(review.rating) as keyof typeof distribution]++;
    sum += review.rating;
    if (review.rating <= 2) lowRatingCount++;
    const svc = byService.get(review.serviceId) ?? { count: 0, sum: 0 };
    svc.count++;
    svc.sum += review.rating;
    byService.set(review.serviceId, svc);
    const prof = byProfessional.get(review.professionalId) ?? { count: 0, sum: 0 };
    prof.count++;
    prof.sum += review.rating;
    byProfessional.set(review.professionalId, prof);
  }
  return {
    count: reviews.length,
    average: reviews.length ? round2(sum / reviews.length) : null,
    distribution,
    lowRatingCount,
    byService: [...byService.entries()]
      .map(([serviceId, v]) => ({
        serviceId,
        serviceName: context.serviceName.get(serviceId) ?? null,
        count: v.count,
        average: round2(v.sum / v.count),
      }))
      .sort((a, b) => b.count - a.count || a.serviceId - b.serviceId),
    byProfessional: [...byProfessional.entries()]
      .map(([professionalId, v]) => ({
        professionalId,
        professionalName: context.professionalName.get(professionalId) ?? null,
        count: v.count,
        average: round2(v.sum / v.count),
      }))
      .sort((a, b) => b.count - a.count || a.professionalId - b.professionalId),
  };
}
