/**
 * Galeria de trabalhos (Fase 8 complementar).
 *
 * - POST /api/gallery (admin ou profissional com vínculo ativo;
 *   profissional só publica como si mesma) {serviceId, professionalId,
 *   appointmentId?, clientId?, imageUrl (data URL jpeg/png/webp
 *   ≤300KB, magic bytes), caption?, shape?, color?, technique?,
 *   noIdentifiableClient?, publishApproved?}
 *   Com cliente/atendimento vinculado: exige consentimento
 *   divulgacao_foto vigente daquela cliente (respondido uma vez no
 *   agendamento/perfil — não repergunta aqui); sem consentimento 422
 *   e nada gravado. Sem cliente vinculado: exige
 *   noIdentifiableClient=true, senão 422. Nasce pending p/ moderação;
 *   só admin pode nascer approved via publishApproved=true explícito
 *   (profissional enviando true continua pending — não aprova a
 *   própria). Cliente comum 403, sem login 401.
 * - GET /api/admin/gallery?status= (admin) {items} com nomes,
 *   consentimento atual e curtidas. Cliente/profissional 403.
 * - PATCH /api/admin/gallery/:id/moderation {status:'approved'|
 *   'hidden'|'removed'} (admin). Oculta/removida sai do feed.
 * - GET /api/gallery?serviceId=&professionalId=&sort=recent|likes
 *   (autenticada) -> ARRAY (vazio honesto []) só approved e, havendo
 *   cliente vinculada, com divulgacao_foto vigente. Cada foto traz
 *   professionalName, professionalPhotoUrl, professionalRating
 *   {average,count} (média real das avaliações dela; null/0 sem
 *   avaliações) e review: null OU {rating,comment,clientDisplayName,
 *   clientPhotoUrl} somente quando vinculada a atendimento avaliado
 *   E publicado E autorizado pelo consentimento persistente
 *   divulgacao_comentario vigente (legado publishConsent só se ela
 *   nunca respondeu; revogação retira). Anônimo => 'Cliente' + foto
 *   null; name_photo => nome e avatar reais. Sem autorização,
 *   review=null e o comentário não aparece em nenhum campo.
 *   serviceId presente p/ o botão agendar.
 * - POST/DELETE /api/gallery/:id/like — uma curtida por cliente,
 *   idempotente, só foto aprovada/visível (senão 404).
 *
 * Republicação: revogar divulgacao_foto oculta as fotos aprovadas
 * vinculadas (status hidden); reautorizar não republica sozinho —
 * admin remodera p/ approved.
 */
import { Router } from 'express';
import { z } from 'zod';
import {
  appointmentReviewsTable,
  appointmentsTable,
  clientsTable,
  db,
  galleryLikesTable,
  galleryPhotosTable,
  professionalsTable,
  servicesTable,
  type GalleryPhotoStatus,
} from '@workspace/db';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { logAudit } from '../lib/audit.js';
import { consentMap, hasCurrentConsent } from '../lib/consent.js';
import {
  asyncHandler,
  forbidden,
  notFound,
  unprocessable,
} from '../lib/errors.js';
import {
  effectiveReviewIdentity,
  isReviewPublishable,
  loadReviewContext,
} from '../lib/reviews.js';
import { clientIp } from '../lib/session.js';
import {
  optionalTextSchema,
  parseBody,
  parseIdParam,
  parseQuery,
  requiredDataUrlImageSchema,
} from '../lib/validation.js';
import {
  authUser,
  requireAdmin,
  requireAdminOrProfessional,
  requireAuth,
} from '../middlewares/auth.js';

export const galleryRouter = Router();

type PhotoRow = typeof galleryPhotosTable.$inferSelect;

const idSchema = z
  .union([z.number().int().positive(), z.string().regex(/^\d+$/).transform(Number)])
  .refine((v) => Number.isSafeInteger(v) && v > 0, 'Identificador inválido.');

async function ownClient(userId: number) {
  const [client] = await db
    .select()
    .from(clientsTable)
    .where(eq(clientsTable.userId, userId))
    .limit(1);
  return client ?? null;
}

// ---------------------------------------------------------------------------
// Publicação (admin/profissional)
// ---------------------------------------------------------------------------

const createPhotoSchema = z.object({
  serviceId: idSchema,
  professionalId: idSchema,
  appointmentId: idSchema.optional().nullable(),
  clientId: idSchema.optional().nullable(),
  imageUrl: requiredDataUrlImageSchema('Foto da galeria'),
  caption: optionalTextSchema('Legenda', 500),
  shape: optionalTextSchema('Formato', 80),
  color: optionalTextSchema('Cor', 80),
  technique: optionalTextSchema('Técnica', 80),
  noIdentifiableClient: z.boolean().optional().default(false),
  publishApproved: z.boolean().optional().default(false),
});

galleryRouter.post(
  '/gallery',
  ...requireAdminOrProfessional,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(createPhotoSchema, req);

    if (me.role === 'professional') {
      const linked = req.linkedProfessional;
      if (!linked || linked.id !== body.professionalId) {
        throw forbidden(
          'Profissional só publica trabalhos como si mesma.',
        );
      }
    }

    const [[service], [professional]] = await Promise.all([
      db.select().from(servicesTable).where(eq(servicesTable.id, body.serviceId)).limit(1),
      db
        .select()
        .from(professionalsTable)
        .where(eq(professionalsTable.id, body.professionalId))
        .limit(1),
    ]);
    if (!service) throw notFound('Serviço não encontrado.');
    if (!professional) throw notFound('Profissional não encontrada.');

    let appointment: typeof appointmentsTable.$inferSelect | null = null;
    if (body.appointmentId != null) {
      const [row] = await db
        .select()
        .from(appointmentsTable)
        .where(eq(appointmentsTable.id, body.appointmentId))
        .limit(1);
      if (!row) throw notFound('Atendimento não encontrado.');
      appointment = row;
      if (
        appointment.serviceId !== body.serviceId ||
        appointment.professionalId !== body.professionalId
      ) {
        throw unprocessable(
          'Serviço/profissional não conferem com o atendimento vinculado.',
        );
      }
      if (body.clientId != null && appointment.clientId !== body.clientId) {
        throw unprocessable('Cliente não confere com o atendimento vinculado.');
      }
    }
    const clientId = body.clientId ?? appointment?.clientId ?? null;
    if (clientId != null) {
      const [client] = await db
        .select({ id: clientsTable.id })
        .from(clientsTable)
        .where(eq(clientsTable.id, clientId))
        .limit(1);
      if (!client) throw notFound('Cliente não encontrada.');
      const consent = await hasCurrentConsent('divulgacao_foto', clientId, db);
      if (!consent) {
        throw unprocessable(
          'A cliente não autorizou a divulgação de fotos do trabalho. Foto não publicada.',
        );
      }
    } else if (body.noIdentifiableClient !== true) {
      throw unprocessable(
        'Sem cliente vinculada, confirme que a foto não identifica nenhuma cliente (noIdentifiableClient).',
      );
    }

    const approvedNow = me.role === 'admin' && body.publishApproved === true;
    const [created] = await db
      .insert(galleryPhotosTable)
      .values({
        serviceId: body.serviceId,
        professionalId: body.professionalId,
        appointmentId: body.appointmentId ?? null,
        clientId,
        imageUrl: body.imageUrl,
        caption: body.caption ?? null,
        shape: body.shape ?? null,
        color: body.color ?? null,
        technique: body.technique ?? null,
        status: approvedNow ? 'approved' : 'pending',
        noIdentifiableClient: clientId == null && body.noIdentifiableClient === true,
        createdBy: me.id,
        moderatedBy: approvedNow ? me.id : null,
        moderatedAt: approvedNow ? new Date() : null,
      })
      .returning();
    await logAudit({
      userId: me.id,
      action: 'gallery.create',
      entity: 'gallery_photos',
      entityId: created!.id,
      metadata: {
        serviceId: body.serviceId,
        professionalId: body.professionalId,
        appointmentId: body.appointmentId ?? null,
        clientId,
        status: created!.status,
      },
      ip: clientIp(req),
    });
    const [item] = await serializePhotos([created!], null, { admin: true });
    res.status(201).json(item);
  }),
);

// ---------------------------------------------------------------------------
// Serialização com enriquecimento (profissional, média, review, likes)
// ---------------------------------------------------------------------------

interface PhotoReview {
  rating: number;
  comment: string | null;
  clientDisplayName: string;
  clientPhotoUrl: string | null;
}

async function serializePhotos(
  photos: PhotoRow[],
  viewerClientId: number | null,
  options: { admin?: boolean } = {},
) {
  if (photos.length === 0) return [];
  const serviceIds = [...new Set(photos.map((p) => p.serviceId))];
  const professionalIds = [...new Set(photos.map((p) => p.professionalId))];
  const clientIds = [
    ...new Set(photos.map((p) => p.clientId).filter((id): id is number => id != null)),
  ];
  const appointmentIds = [
    ...new Set(
      photos.map((p) => p.appointmentId).filter((id): id is number => id != null),
    ),
  ];
  const photoIds = photos.map((p) => p.id);

  const [services, professionals, likes, reviews, photoConsent] =
    await Promise.all([
      db
        .select({ id: servicesTable.id, name: servicesTable.name })
        .from(servicesTable)
        .where(inArray(servicesTable.id, serviceIds)),
      db.select().from(professionalsTable).where(inArray(professionalsTable.id, professionalIds)),
      db
        .select()
        .from(galleryLikesTable)
        .where(inArray(galleryLikesTable.photoId, photoIds)),
      appointmentIds.length
        ? db
            .select()
            .from(appointmentReviewsTable)
            .where(inArray(appointmentReviewsTable.appointmentId, appointmentIds))
        : Promise.resolve([]),
      consentMap('divulgacao_foto', clientIds, db),
    ]);

  // Média real de satisfação por profissional (todas as avaliações dela).
  const professionalReviews = await db
    .select({
      professionalId: appointmentReviewsTable.professionalId,
      rating: appointmentReviewsTable.rating,
    })
    .from(appointmentReviewsTable)
    .where(inArray(appointmentReviewsTable.professionalId, professionalIds));
  const ratingByProfessional = new Map<number, { sum: number; count: number }>();
  for (const review of professionalReviews) {
    const entry = ratingByProfessional.get(review.professionalId) ?? {
      sum: 0,
      count: 0,
    };
    entry.sum += review.rating;
    entry.count++;
    ratingByProfessional.set(review.professionalId, entry);
  }

  // Review da foto: só publicado + autorizado (consentimento
  // persistente de comentário; legado só se nunca respondeu).
  const reviewContext = await loadReviewContext(db, reviews);
  const reviewByAppointment = new Map(reviews.map((r) => [r.appointmentId, r]));
  const photoReview = (photo: PhotoRow): PhotoReview | null => {
    if (photo.appointmentId == null) return null;
    const review = reviewByAppointment.get(photo.appointmentId);
    if (!review || !review.published) return null;
    const commentState = reviewContext.commentConsent.get(review.clientId) ?? {
      answered: false,
      granted: false,
      identity: null,
    };
    if (!isReviewPublishable(review, commentState)) return null;
    const identity = effectiveReviewIdentity(review, commentState);
    const anonymous = identity === 'anonymous';
    return {
      rating: review.rating,
      comment: review.comment,
      clientDisplayName: anonymous
        ? 'Cliente'
        : (reviewContext.clientName.get(review.clientId) ?? 'Cliente'),
      clientPhotoUrl: anonymous
        ? null
        : (reviewContext.clientPhotoUrl.get(review.clientId) ?? null),
    };
  };

  const serviceName = new Map(services.map((s) => [s.id, s.name]));
  const professionalById = new Map(professionals.map((p) => [p.id, p]));
  const likesByPhoto = new Map<number, number>();
  const likedByMe = new Set<number>();
  for (const like of likes) {
    likesByPhoto.set(like.photoId, (likesByPhoto.get(like.photoId) ?? 0) + 1);
    if (viewerClientId != null && like.clientId === viewerClientId) {
      likedByMe.add(like.photoId);
    }
  }

  // Nome da cliente só p/ admin (feed nunca expõe identidade além do
  // review autorizado).
  let clientName = new Map<number, string>();
  if (options.admin && clientIds.length) {
    const clients = await db
      .select({ id: clientsTable.id, name: clientsTable.name })
      .from(clientsTable)
      .where(inArray(clientsTable.id, clientIds));
    clientName = new Map(clients.map((c) => [c.id, c.name]));
  }

  return photos.map((photo) => {
    const professional = professionalById.get(photo.professionalId);
    const rating = ratingByProfessional.get(photo.professionalId);
    const base = {
      id: photo.id,
      imageUrl: photo.imageUrl,
      caption: photo.caption,
      shape: photo.shape,
      color: photo.color,
      technique: photo.technique,
      status: photo.status,
      serviceId: photo.serviceId,
      serviceName: serviceName.get(photo.serviceId) ?? null,
      professionalId: photo.professionalId,
      professionalName: professional?.name ?? null,
      professionalPhotoUrl: professional?.photoUrl ?? null,
      professionalRating: {
        average: rating ? Math.round((rating.sum / rating.count) * 100) / 100 : null,
        count: rating?.count ?? 0,
      },
      review: photoReview(photo),
      likesCount: likesByPhoto.get(photo.id) ?? 0,
      likedByMe: likedByMe.has(photo.id),
      createdAt: photo.createdAt,
      updatedAt: photo.updatedAt,
    };
    if (!options.admin) return base;
    return {
      ...base,
      appointmentId: photo.appointmentId,
      clientId: photo.clientId,
      clientName:
        photo.clientId != null ? (clientName.get(photo.clientId) ?? null) : null,
      noIdentifiableClient: photo.noIdentifiableClient,
      photoConsentCurrent:
        photo.clientId != null ? (photoConsent.get(photo.clientId) ?? false) : null,
      createdBy: photo.createdBy,
      moderatedBy: photo.moderatedBy,
      moderatedAt: photo.moderatedAt,
    };
  });
}

/** Foto visível no feed: approved + consentimento de foto vigente (se vinculada). */
async function visiblePhotos(photos: PhotoRow[]): Promise<PhotoRow[]> {
  const clientIds = [
    ...new Set(photos.map((p) => p.clientId).filter((id): id is number => id != null)),
  ];
  const consent = await consentMap('divulgacao_foto', clientIds, db);
  return photos.filter(
    (photo) =>
      photo.status === 'approved' &&
      (photo.clientId == null || (consent.get(photo.clientId) ?? false)),
  );
}

// ---------------------------------------------------------------------------
// Feed da cliente
// ---------------------------------------------------------------------------

const feedQuery = z.object({
  serviceId: z.coerce.number().int().positive().optional(),
  professionalId: z.coerce.number().int().positive().optional(),
  sort: z.enum(['recent', 'likes']).default('recent'),
  // Paginação: foto é base64 na resposta — página pequena, "ver mais" no front.
  // Padrão mantém o teto histórico (200) p/ clientes antigos.
  limit: z.coerce.number().int().min(1).max(200).default(200),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});

galleryRouter.get(
  '/gallery',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const query = parseQuery(feedQuery, req);
    const conditions = [eq(galleryPhotosTable.status, 'approved')];
    if (query.serviceId != null) {
      conditions.push(eq(galleryPhotosTable.serviceId, query.serviceId));
    }
    if (query.professionalId != null) {
      conditions.push(eq(galleryPhotosTable.professionalId, query.professionalId));
    }
    const rows = await db
      .select()
      .from(galleryPhotosTable)
      .where(and(...conditions))
      .orderBy(desc(galleryPhotosTable.createdAt), desc(galleryPhotosTable.id))
      // Folga p/ fotos barradas pelo consentimento não encurtarem a página.
      .limit(Math.min(query.offset + query.limit + 200, 1000));
    const visible = (await visiblePhotos(rows)).slice(query.offset, query.offset + query.limit);
    const client = await ownClient(me.id);
    const items = await serializePhotos(visible, client?.id ?? null);
    if (query.sort === 'likes') {
      items.sort(
        (a, b) =>
          b.likesCount - a.likesCount ||
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() ||
          b.id - a.id,
      );
    }
    res.json(items);
  }),
);

// ---------------------------------------------------------------------------
// Curtidas (uma por cliente, idempotente)
// ---------------------------------------------------------------------------

async function visiblePhotoOr404(id: number): Promise<PhotoRow> {
  const [photo] = await db
    .select()
    .from(galleryPhotosTable)
    .where(eq(galleryPhotosTable.id, id))
    .limit(1);
  if (!photo || photo.status !== 'approved') {
    throw notFound('Foto não encontrada.');
  }
  if (photo.clientId != null) {
    const consent = await hasCurrentConsent('divulgacao_foto', photo.clientId, db);
    if (!consent) throw notFound('Foto não encontrada.');
  }
  return photo;
}

async function likeResponse(photoId: number, clientId: number) {
  const likes = await db
    .select()
    .from(galleryLikesTable)
    .where(eq(galleryLikesTable.photoId, photoId));
  return {
    photoId,
    likesCount: likes.length,
    likedByMe: likes.some((like) => like.clientId === clientId),
  };
}

galleryRouter.post(
  '/gallery/:id/like',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const client = await ownClient(me.id);
    if (!client) {
      throw forbidden('Curtir é para clientes com cadastro vinculado.');
    }
    await visiblePhotoOr404(id);
    await db
      .insert(galleryLikesTable)
      .values({ photoId: id, clientId: client.id })
      .onConflictDoNothing({
        target: [galleryLikesTable.photoId, galleryLikesTable.clientId],
      });
    res.json(await likeResponse(id, client.id));
  }),
);

galleryRouter.delete(
  '/gallery/:id/like',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const client = await ownClient(me.id);
    if (!client) {
      throw forbidden('Curtir é para clientes com cadastro vinculado.');
    }
    await visiblePhotoOr404(id);
    await db
      .delete(galleryLikesTable)
      .where(
        and(
          eq(galleryLikesTable.photoId, id),
          eq(galleryLikesTable.clientId, client.id),
        ),
      );
    res.json(await likeResponse(id, client.id));
  }),
);

// ---------------------------------------------------------------------------
// Moderação (admin)
// ---------------------------------------------------------------------------

const adminGalleryQuery = z.object({
  status: z.enum(['pending', 'approved', 'hidden', 'removed']).optional(),
});

galleryRouter.get(
  '/admin/gallery',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const query = parseQuery(adminGalleryQuery, req);
    const rows = await db
      .select()
      .from(galleryPhotosTable)
      .where(
        query.status ? eq(galleryPhotosTable.status, query.status) : undefined,
      )
      .orderBy(desc(galleryPhotosTable.createdAt), desc(galleryPhotosTable.id));
    res.json({ items: await serializePhotos(rows, null, { admin: true }) });
  }),
);

const moderationSchema = z.object({
  status: z.enum(['approved', 'hidden', 'removed'], {
    message: 'Status de moderação inválido (approved, hidden ou removed).',
  }),
});

galleryRouter.patch(
  '/admin/gallery/:id/moderation',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const body = parseBody(moderationSchema, req);
    const [photo] = await db
      .select()
      .from(galleryPhotosTable)
      .where(eq(galleryPhotosTable.id, id))
      .limit(1);
    if (!photo) throw notFound('Foto não encontrada.');
    // Aprovar foto vinculada exige consentimento vigente também na
    // moderação (pode ter sido revogado depois do envio).
    if (body.status === 'approved' && photo.clientId != null) {
      const consent = await hasCurrentConsent(
        'divulgacao_foto',
        photo.clientId,
        db,
      );
      if (!consent) {
        throw unprocessable(
          'A cliente não autorizou (ou revogou) a divulgação de fotos. Aprovação recusada.',
        );
      }
    }
    const [updated] = await db
      .update(galleryPhotosTable)
      .set({
        status: body.status as GalleryPhotoStatus,
        moderatedBy: me.id,
        moderatedAt: new Date(),
      })
      .where(eq(galleryPhotosTable.id, id))
      .returning();
    await logAudit({
      userId: me.id,
      action: 'gallery.moderate',
      entity: 'gallery_photos',
      entityId: id,
      metadata: { from: photo.status, to: body.status },
      ip: clientIp(req),
    });
    const [item] = await serializePhotos([updated!], null, { admin: true });
    res.json(item);
  }),
);
