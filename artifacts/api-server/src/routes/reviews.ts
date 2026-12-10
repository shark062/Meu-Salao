/**
 * Satisfação pós-atendimento (Fase 8 complementar).
 *
 * Cliente (conta vinculada à ficha):
 * - GET  /api/me/reviews/pending  concluídos sem avaliação ou editáveis
 * - GET  /api/me/reviews          avaliações próprias
 * - PUT  /api/me/reviews/:appointmentId {rating,comment?,publishConsent,
 *        publishIdentity?} — publishConsent opcional: ausente vale o
 *        consentimento persistente divulgacao_comentario (não
 *        repergunta); uma por atendimento, só atendimento próprio
 *        concluído (outra cliente 404); editar só dentro da janela
 *        configurável (automações reviews.editWindowDays, padrão 7 dias
 *        da criação); fora da janela 422; rating inválido 400.
 *        publishConsent=true sem identidade assume 'anonymous'
 *        (privacidade por padrão); revogar a autorização despublica.
 *
 * Admin:
 * - GET /api/admin/reviews?stars=&serviceId=&professionalId=&period=&from=&to=
 *   {items, summary:{count,average,distribution,lowRatingCount,
 *    byService,byProfessional}, period} — cliente 403.
 * - PATCH /api/admin/reviews/:id/publication {published} — publicar só
 *   com publishConsent + identidade (senão 422).
 * - GET /api/admin/reviews/:id/export — texto pronto p/ rede social +
 *   dados autorizados (a imagem Black & Gold é gerada no front);
 *   sem autorização/publicável 422, comentário não autorizado não vaza.
 *
 * Vitrine (autenticada): GET /api/reviews/showcase — só publicadas +
 * autorizadas pelo consentimento persistente divulgacao_comentario
 * (legado publishConsent só quando ela nunca respondeu; revogação
 * atual sempre vence e despublica). Identidade é a preferência
 * atual: anônimo sem nome/foto, name_photo com nome/avatar.
 */
import { Router } from 'express';
import { z } from 'zod';
import {
  appointmentReviewsTable,
  appointmentsTable,
  clientsTable,
  db,
  professionalsTable,
  servicesTable,
} from '@workspace/db';
import { and, desc, eq, gte, inArray, lt, type SQL } from 'drizzle-orm';
import { logAudit } from '../lib/audit.js';
import { getAutomationSettings } from '../lib/automations.js';
import { commentConsentMap } from '../lib/consent.js';
import { asyncHandler, notFound, unprocessable } from '../lib/errors.js';
import { resolvePeriod } from '../lib/financial.js';
import {
  effectiveReviewIdentity,
  isReviewEditable,
  isReviewPublishable,
  loadReviewContext,
  reviewEditableUntil,
  serializeReview,
  summarizeReviews,
  type ReviewRow,
} from '../lib/reviews.js';
import { clientIp } from '../lib/session.js';
import { parseBody, parseIdParam, parseQuery } from '../lib/validation.js';
import { authUser, requireAdmin, requireAuth } from '../middlewares/auth.js';

export const reviewsRouter = Router();

async function ownClient(userId: number) {
  const [client] = await db
    .select()
    .from(clientsTable)
    .where(eq(clientsTable.userId, userId))
    .limit(1);
  return client ?? null;
}

async function editWindowDays(): Promise<number> {
  const { settings } = await getAutomationSettings(db);
  return settings.reviews.editWindowDays;
}

// ---------------------------------------------------------------------------
// Cliente
// ---------------------------------------------------------------------------

reviewsRouter.get(
  '/me/reviews/pending',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const client = await ownClient(me.id);
    const windowDays = await editWindowDays();
    if (!client) {
      res.json({ items: [], editWindowDays: windowDays });
      return;
    }
    const completed = await db
      .select()
      .from(appointmentsTable)
      .where(
        and(
          eq(appointmentsTable.clientId, client.id),
          eq(appointmentsTable.status, 'concluido'),
        ),
      )
      .orderBy(desc(appointmentsTable.startsAt));
    const reviews = completed.length
      ? await db
          .select()
          .from(appointmentReviewsTable)
          .where(
            inArray(
              appointmentReviewsTable.appointmentId,
              completed.map((a) => a.id),
            ),
          )
      : [];
    const reviewByAppointment = new Map(reviews.map((r) => [r.appointmentId, r]));
    const context = await loadReviewContext(db, reviews);
    const serviceIds = [...new Set(completed.map((a) => a.serviceId))];
    const professionalIds = [...new Set(completed.map((a) => a.professionalId))];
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
    const serviceName = new Map(services.map((s) => [s.id, s.name]));
    const professionalName = new Map(professionals.map((p) => [p.id, p.name]));

    const items = completed
      .map((appointment) => {
        const review = reviewByAppointment.get(appointment.id) ?? null;
        const editable = review ? isReviewEditable(review, windowDays) : true;
        return {
          appointmentId: appointment.id,
          serviceId: appointment.serviceId,
          serviceName: serviceName.get(appointment.serviceId) ?? null,
          professionalId: appointment.professionalId,
          professionalName:
            professionalName.get(appointment.professionalId) ?? null,
          startsAt: appointment.startsAt,
          completedAt: appointment.completedAt,
          review: review ? serializeReview(review, context, windowDays) : null,
          editable,
          editableUntil: review ? reviewEditableUntil(review, windowDays) : null,
        };
      })
      // Pendente = sem avaliação OU ainda editável.
      .filter((item) => item.review == null || item.editable);
    res.json({ items, editWindowDays: windowDays });
  }),
);

reviewsRouter.get(
  '/me/reviews',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const client = await ownClient(me.id);
    const windowDays = await editWindowDays();
    if (!client) {
      res.json({ items: [], editWindowDays: windowDays });
      return;
    }
    const reviews = await db
      .select()
      .from(appointmentReviewsTable)
      .where(eq(appointmentReviewsTable.clientId, client.id))
      .orderBy(desc(appointmentReviewsTable.createdAt), desc(appointmentReviewsTable.id));
    const context = await loadReviewContext(db, reviews);
    res.json({
      items: reviews.map((r) => serializeReview(r, context, windowDays)),
      editWindowDays: windowDays,
    });
  }),
);

const putReviewSchema = z.object({
  rating: z
    .number({ message: 'Informe a avaliação de 1 a 5 estrelas.' })
    .int('A avaliação deve ser um número inteiro de estrelas.')
    .min(1, 'A avaliação mínima é 1 estrela.')
    .max(5, 'A avaliação máxima é 5 estrelas.'),
  comment: z
    .string()
    .trim()
    .max(1000, 'Comentário muito longo (máximo 1000 caracteres).')
    .transform((v) => (v === '' ? null : v))
    .optional()
    .nullable(),
  publishConsent: z.boolean().optional(),
  publishIdentity: z
    .enum(['name_photo', 'anonymous'], {
      message: 'Identidade de publicação inválida (name_photo ou anonymous).',
    })
    .optional()
    .nullable(),
});

reviewsRouter.put(
  '/me/reviews/:appointmentId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const appointmentId = parseIdParam(req, 'appointmentId');
    const body = parseBody(putReviewSchema, req);
    const client = await ownClient(me.id);
    if (!client) throw notFound('Atendimento não encontrado.');
    const windowDays = await editWindowDays();

    // Autorização persistente: sem publishConsent no corpo, vale o
    // consentimento divulgacao_comentario já respondido no
    // agendamento/perfil (não repergunta). Explícito no corpo é
    // opt-in/opt-out legado desta avaliação.
    const commentState = (
      await commentConsentMap([client.id], db)
    ).get(client.id) ?? { answered: false, granted: false, identity: null };
    const publishConsent =
      body.publishConsent !== undefined
        ? body.publishConsent === true
        : commentState.granted;
    const publishIdentity = publishConsent
      ? (body.publishIdentity ?? commentState.identity ?? 'anonymous')
      : null;

    const { review, created } = await db.transaction(async (tx) => {
      const [appointment] = await tx
        .select()
        .from(appointmentsTable)
        .where(eq(appointmentsTable.id, appointmentId))
        .limit(1)
        .for('update');
      // Outra cliente / inexistente / não concluído: 404 sem vazar.
      if (
        !appointment ||
        appointment.clientId !== client.id ||
        appointment.status !== 'concluido'
      ) {
        throw notFound('Atendimento não encontrado.');
      }
      const [existing] = await tx
        .select()
        .from(appointmentReviewsTable)
        .where(eq(appointmentReviewsTable.appointmentId, appointmentId))
        .limit(1);
      if (existing) {
        if (!isReviewEditable(existing, windowDays)) {
          throw unprocessable(
            `O prazo de edição da avaliação terminou (${windowDays} dias). Fale com o salão se precisar corrigir.`,
          );
        }
        const [updated] = await tx
          .update(appointmentReviewsTable)
          .set({
            rating: body.rating,
            comment: body.comment ?? null,
            publishConsent,
            publishIdentity,
            // Revogar a autorização despublica na hora.
            ...(publishConsent
              ? {}
              : { published: false, publishedAt: null }),
          })
          .where(eq(appointmentReviewsTable.id, existing.id))
          .returning();
        return { review: updated!, created: false };
      }
      const [inserted] = await tx
        .insert(appointmentReviewsTable)
        .values({
          appointmentId: appointment.id,
          clientId: appointment.clientId,
          professionalId: appointment.professionalId,
          serviceId: appointment.serviceId,
          rating: body.rating,
          comment: body.comment ?? null,
          publishConsent,
          publishIdentity,
          published: false,
        })
        .returning();
      return { review: inserted!, created: true };
    });

    await logAudit({
      userId: me.id,
      action: created ? 'review.create' : 'review.update',
      entity: 'appointment_reviews',
      entityId: review.id,
      metadata: {
        appointmentId,
        rating: review.rating,
        publishConsent: review.publishConsent,
        publishIdentity: review.publishIdentity,
      },
      ip: clientIp(req),
    });
    const context = await loadReviewContext(db, [review]);
    res
      .status(created ? 201 : 200)
      .json(serializeReview(review, context, windowDays));
  }),
);

// ---------------------------------------------------------------------------
// Vitrine (autenticada)
// ---------------------------------------------------------------------------

reviewsRouter.get(
  '/reviews/showcase',
  requireAuth,
  asyncHandler(async (_req, res) => {
    const windowDays = await editWindowDays();
    const published = await db
      .select()
      .from(appointmentReviewsTable)
      .where(eq(appointmentReviewsTable.published, true))
      .orderBy(desc(appointmentReviewsTable.publishedAt), desc(appointmentReviewsTable.id));
    const context = await loadReviewContext(db, published);
    const visible = published.filter((review) =>
      isReviewPublishable(
        review,
        context.commentConsent.get(review.clientId) ?? {
          answered: false,
          granted: false,
          identity: null,
        },
      ),
    );
    const items = visible.map((review) => {
      const identity = effectiveReviewIdentity(
        review,
        context.commentConsent.get(review.clientId) ?? {
          answered: false,
          granted: false,
          identity: null,
        },
      );
      const anonymous = identity === 'anonymous';
      return {
        id: review.id,
        rating: review.rating,
        stars: review.rating,
        comment: review.comment,
        serviceId: review.serviceId,
        serviceName: context.serviceName.get(review.serviceId) ?? null,
        professionalId: review.professionalId,
        professionalName: context.professionalName.get(review.professionalId) ?? null,
        publishIdentity: identity,
        clientDisplayName: anonymous
          ? 'Cliente'
          : (context.clientName.get(review.clientId) ?? null),
        clientPhotoUrl: anonymous
          ? null
          : (context.clientPhotoUrl.get(review.clientId) ?? null),
        publishedAt: review.publishedAt,
        createdAt: review.createdAt,
      };
    });
    const summary = summarizeReviews(visible, context);
    res.json({
      items,
      summary: {
        count: summary.count,
        average: summary.average,
        distribution: summary.distribution,
      },
      editWindowDays: windowDays,
    });
  }),
);

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

const adminReviewsQuery = z.object({
  stars: z.coerce.number().int().min(1).max(5).optional(),
  serviceId: z.coerce.number().int().positive().optional(),
  professionalId: z.coerce.number().int().positive().optional(),
  period: z.string().trim().max(20).optional(),
  from: z.string().trim().max(10).optional(),
  to: z.string().trim().max(10).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});

reviewsRouter.get(
  '/admin/reviews',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const query = parseQuery(adminReviewsQuery, req);
    const conditions: SQL[] = [];
    if (query.stars != null) {
      conditions.push(eq(appointmentReviewsTable.rating, query.stars));
    }
    if (query.serviceId != null) {
      conditions.push(eq(appointmentReviewsTable.serviceId, query.serviceId));
    }
    if (query.professionalId != null) {
      conditions.push(
        eq(appointmentReviewsTable.professionalId, query.professionalId),
      );
    }
    let period: { key: string; from: string; to: string; label: string } | null =
      null;
    if (query.period || query.from || query.to) {
      const resolved = resolvePeriod({
        period: query.period ?? 'custom',
        from: query.from,
        to: query.to,
      });
      period = {
        key: resolved.key,
        from: resolved.from,
        to: resolved.to,
        label: resolved.label,
      };
      conditions.push(gte(appointmentReviewsTable.createdAt, resolved.start));
      conditions.push(lt(appointmentReviewsTable.createdAt, resolved.end));
    }
    const rows = await db
      .select()
      .from(appointmentReviewsTable)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(appointmentReviewsTable.createdAt), desc(appointmentReviewsTable.id));
    const context = await loadReviewContext(db, rows);
    const windowDays = await editWindowDays();
    res.json({
      items: rows
        .slice(query.offset, query.offset + query.limit)
        .map((r) => serializeReview(r, context, windowDays)),
      total: rows.length,
      summary: summarizeReviews(rows, context),
      period,
    });
  }),
);

async function reviewOr404(id: number): Promise<ReviewRow> {
  const [review] = await db
    .select()
    .from(appointmentReviewsTable)
    .where(eq(appointmentReviewsTable.id, id))
    .limit(1);
  if (!review) throw notFound('Avaliação não encontrada.');
  return review;
}

const publicationSchema = z.object({
  published: z.boolean({ message: 'Informe published (true ou false).' }),
});

reviewsRouter.patch(
  '/admin/reviews/:id/publication',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const body = parseBody(publicationSchema, req);
    const review = await reviewOr404(id);
    if (body.published) {
      const context = await loadReviewContext(db, [review]);
      const publishable = isReviewPublishable(
        review,
        context.commentConsent.get(review.clientId) ?? {
          answered: false,
          granted: false,
          identity: null,
        },
      );
      if (!publishable) {
        throw unprocessable(
          'A cliente não autorizou (ou revogou) a divulgação de comentários. Publicação recusada.',
        );
      }
    }
    const [updated] = await db
      .update(appointmentReviewsTable)
      .set({
        published: body.published,
        publishedAt: body.published ? (review.publishedAt ?? new Date()) : null,
      })
      .where(eq(appointmentReviewsTable.id, id))
      .returning();
    await logAudit({
      userId: me.id,
      action: body.published ? 'review.publish' : 'review.unpublish',
      entity: 'appointment_reviews',
      entityId: id,
      metadata: { appointmentId: review.appointmentId },
      ip: clientIp(req),
    });
    const context = await loadReviewContext(db, [updated!]);
    res.json(serializeReview(updated!, context, await editWindowDays()));
  }),
);

reviewsRouter.get(
  '/admin/reviews/:id/export',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const review = await reviewOr404(id);
    const context = await loadReviewContext(db, [review]);
    const commentState = context.commentConsent.get(review.clientId) ?? {
      answered: false,
      granted: false,
      identity: null,
    };
    if (!isReviewPublishable(review, commentState)) {
      throw unprocessable(
        'Avaliação sem autorização de divulgação de comentário vigente. Exportação recusada.',
      );
    }
    const { salonName } = await getAutomationSettings(db);
    const identity = effectiveReviewIdentity(review, commentState);
    const anonymous = identity === 'anonymous';
    const clientDisplayName = anonymous
      ? 'Cliente'
      : (context.clientName.get(review.clientId) ?? 'Cliente');
    const clientPhotoUrl = anonymous
      ? null
      : (context.clientPhotoUrl.get(review.clientId) ?? null);
    const serviceName = context.serviceName.get(review.serviceId) ?? null;
    const professionalName =
      context.professionalName.get(review.professionalId) ?? null;
    const starsText = '★'.repeat(review.rating) + '☆'.repeat(5 - review.rating);
    const lines = [
      starsText,
      ...(review.comment ? [`“${review.comment}”`] : []),
      `— ${clientDisplayName}`,
      [serviceName, professionalName ? `com ${professionalName}` : null, salonName]
        .filter(Boolean)
        .join(' · '),
    ];
    res.json({
      reviewId: review.id,
      rating: review.rating,
      starsText,
      comment: review.comment,
      clientDisplayName,
      clientPhotoUrl,
      publishIdentity: identity,
      serviceId: review.serviceId,
      serviceName,
      professionalId: review.professionalId,
      professionalName,
      salonName,
      published: review.published,
      text: lines.join('\n'),
    });
  }),
);
