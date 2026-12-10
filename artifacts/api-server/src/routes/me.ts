/**
 * Rotas /api/me — dados da própria usuária.
 * Isolamento: cliente só acessa os próprios dados (via clients.userId e
 * notifications.userId); nunca os de outra pessoa.
 */
import { Router } from 'express';
import { z } from 'zod';
import {
  appointmentsTable,
  clientsTable,
  db,
  notificationsTable,
  professionalServicesTable,
  professionalsTable,
  servicesTable,
  userPreferencesTable,
  usersTable,
} from '@workspace/db';
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lt } from 'drizzle-orm';
import { logAudit } from '../lib/audit.js';
import { toDateOnly } from '../lib/dates.js';
import { asyncHandler, badRequest, forbidden, notFound, unauthorized } from '../lib/errors.js';
import { publicUser } from '../lib/serialize.js';
import { clientIp } from '../lib/session.js';
import {
  birthDateSchema,
  nameSchema,
  optionalCepSchema,
  optionalCpfSchema,
  optionalImageSchema,
  optionalPhoneBrSchema,
  optionalTextSchema,
  optionalUfSchema,
  optionalWhatsappBrSchema,
  parseBody,
  parseIdParam,
  themeSchema,
} from '../lib/validation.js';
import { authUser, requireAuth } from '../middlewares/auth.js';
import {
  activePromotions,
  activeServices,
  enrichAppointments,
  publicService,
} from './shared.js';

export const meRouter = Router();
meRouter.use('/me', requireAuth);

/** Cliente vinculada à usuária, ou null (admin/profissional sem vínculo). */
async function ownClient(userId: number) {
  const [client] = await db
    .select()
    .from(clientsTable)
    .where(eq(clientsTable.userId, userId))
    .limit(1);
  return client ?? null;
}

/**
 * Cadastro de profissional vinculado à conta (criado pelo admin).
 * Cliente comum recebe 403; profissional sem vínculo ativo, idem —
 * é a prova de escopo que o front usa p/ montar menu/agenda dela.
 */
meRouter.get(
  '/me/professional',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    if (me.role !== 'professional') {
      throw forbidden('Esta conta não é de profissional.');
    }
    const [professional] = await db
      .select()
      .from(professionalsTable)
      .where(
        and(
          eq(professionalsTable.userId, me.id),
          eq(professionalsTable.isActive, true),
        ),
      )
      .limit(1);
    if (!professional) {
      throw forbidden(
        'Sua conta de profissional não está vinculada a um cadastro ativo do salão.',
      );
    }
    const links = await db
      .select({ serviceId: professionalServicesTable.serviceId })
      .from(professionalServicesTable)
      .where(eq(professionalServicesTable.professionalId, professional.id));
    const services = links.length
      ? await db
          .select()
          .from(servicesTable)
          .where(
            and(
              inArray(servicesTable.id, links.map((l) => l.serviceId)),
              eq(servicesTable.isActive, true),
            ),
          )
          .orderBy(asc(servicesTable.name))
      : [];
    res.json({
      id: professional.id,
      name: professional.name,
      photoUrl: professional.photoUrl,
      specialties: professional.specialties,
      services: services.map(publicService),
    });
  }),
);

meRouter.get(
  '/me/home',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const now = new Date();

    // Performance: tudo que não depende entre si vai em paralelo (antes eram
    // ~12 round-trips sequenciais ao banco nesta tela).
    const [client, services, completed, promotions] = await Promise.all([
      ownClient(me.id),
      activeServices(),
      db
        .select({ serviceId: appointmentsTable.serviceId, total: count() })
        .from(appointmentsTable)
        .where(eq(appointmentsTable.status, 'concluido'))
        .groupBy(appointmentsTable.serviceId),
      activePromotions(4), // a home exibe no máximo 4
    ]);

    let nextAppointment = null;
    let recentAppointments: Awaited<ReturnType<typeof enrichAppointments>> = [];
    if (client) {
      const [[next], recent] = await Promise.all([
        db
          .select()
          .from(appointmentsTable)
          .where(
            and(
              eq(appointmentsTable.clientId, client.id),
              gte(appointmentsTable.startsAt, now),
              inArray(appointmentsTable.status, ['aguardando_confirmacao', 'confirmado']),
            ),
          )
          .orderBy(asc(appointmentsTable.startsAt))
          .limit(1),
        db
          .select()
          .from(appointmentsTable)
          .where(
            and(eq(appointmentsTable.clientId, client.id), lt(appointmentsTable.startsAt, now)),
          )
          .orderBy(desc(appointmentsTable.startsAt))
          .limit(5),
      ]);
      // Um único enrich em lote p/ próximo + recentes (antes: dois).
      const enriched = await enrichAppointments([...(next ? [next] : []), ...recent]);
      nextAppointment = next ? (enriched[0] ?? null) : null;
      recentAppointments = next ? enriched.slice(1) : enriched;
    }

    // Populares: contagem real de concluídos; sem dados, catálogo ativo na ordem.
    const completedByService = new Map(completed.map((row) => [row.serviceId, row.total]));
    const popularServices = [...services]
      .sort(
        (a, b) =>
          (completedByService.get(b.id) ?? 0) - (completedByService.get(a.id) ?? 0),
      )
      .slice(0, 6)
      .map((service) => ({
        ...publicService(service),
        completedCount: completedByService.get(service.id) ?? 0,
      }));

    res.json({
      nextAppointment,
      popularServices,
      promotions,
      recentAppointments,
    });
  }),
);

// GET /me/appointments (com filtros próximos/histórico) e as escritas da
// agenda vivem em routes/appointments.ts (Fase 4).

// ---------------------------------------------------------------------------
// Notificações (só as próprias)
// ---------------------------------------------------------------------------

function serializeNotification(row: typeof notificationsTable.$inferSelect) {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    data: row.data,
    readAt: row.readAt,
    isRead: row.readAt != null,
    createdAt: row.createdAt,
  };
}

const notificationsQuery = z.object({
  // Vitrines resumidas (home) pedem poucas; padrão mantém o teto histórico.
  limit: z.coerce.number().int().min(1).max(100).default(100),
});

meRouter.get(
  '/me/notifications',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const parsed = notificationsQuery.safeParse(req.query);
    const limit = parsed.success ? parsed.data.limit : 100;
    const rows = await db
      .select()
      .from(notificationsTable)
      .where(eq(notificationsTable.userId, me.id))
      .orderBy(desc(notificationsTable.createdAt))
      .limit(limit);
    res.json(rows.map(serializeNotification));
  }),
);

meRouter.get(
  '/me/notifications/unread-count',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const [row] = await db
      .select({ total: count() })
      .from(notificationsTable)
      .where(
        and(eq(notificationsTable.userId, me.id), isNull(notificationsTable.readAt)),
      );
    const total = row?.total ?? 0;
    res.json({ count: total, unreadCount: total });
  }),
);

meRouter.post(
  '/me/notifications/read-all',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const updated = await db
      .update(notificationsTable)
      .set({ readAt: new Date() })
      .where(
        and(eq(notificationsTable.userId, me.id), isNull(notificationsTable.readAt)),
      )
      .returning({ id: notificationsTable.id });
    res.json({ ok: true, updated: updated.length, unreadCount: 0 });
  }),
);

const clearNotificationsSchema = z.object({
  scope: z.enum(['read', 'all'], {
    message: 'Informe scope: "read" (só lidas) ou "all" (todas).',
  }),
});

/**
 * Limpar notificações (Fase 8): apaga só as do próprio usuário da sessão
 * (nunca aceita userId do corpo). 'read' = só lidas; 'all' = lidas e não
 * lidas. O dedupe de anúncio de promoção vive em promotion_announcements
 * e sobrevive à limpeza (notification_id vira NULL, a linha fica).
 */
meRouter.post(
  '/me/notifications/clear',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const { scope } = parseBody(clearNotificationsSchema, req);
    const deleted = await db
      .delete(notificationsTable)
      .where(
        scope === 'read'
          ? and(
              eq(notificationsTable.userId, me.id),
              isNotNull(notificationsTable.readAt),
            )
          : eq(notificationsTable.userId, me.id),
      )
      .returning({ id: notificationsTable.id });
    const [row] = await db
      .select({ total: count() })
      .from(notificationsTable)
      .where(
        and(eq(notificationsTable.userId, me.id), isNull(notificationsTable.readAt)),
      );
    res.json({ ok: true, deleted: deleted.length, unreadCount: row?.total ?? 0 });
  }),
);

meRouter.post(
  '/me/notifications/:id/read',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const [updated] = await db
      .update(notificationsTable)
      .set({ readAt: new Date() })
      .where(and(eq(notificationsTable.id, id), eq(notificationsTable.userId, me.id)))
      .returning();
    // Não encontrada ou de outra usuária: 404 (não vaza existência).
    if (!updated) throw notFound('Notificação não encontrada.');
    res.json({ ok: true, notification: serializeNotification(updated) });
  }),
);

// ---------------------------------------------------------------------------
// Preferências (tema pessoal por usuária)
// ---------------------------------------------------------------------------

meRouter.get(
  '/me/preferences',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const [row] = await db
      .select()
      .from(userPreferencesTable)
      .where(eq(userPreferencesTable.userId, me.id))
      .limit(1);
    res.json({
      theme: row?.theme ?? null,
      avatarPromptDismissedAt: row?.avatarPromptDismissedAt ?? null,
    });
  }),
);

const preferencesSchema = z.object({ theme: themeSchema });

/**
 * Dispensa o convite de foto de perfil (persistente na conta, Fase 8).
 * Front: mostrar o convite só se avatarUrl vazio E
 * avatarPromptDismissedAt null (GET /me/preferences ou /me/profile).
 */
meRouter.post(
  '/me/avatar-prompt/dismiss',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const now = new Date();
    await db
      .insert(userPreferencesTable)
      .values({ userId: me.id, avatarPromptDismissedAt: now })
      .onConflictDoUpdate({
        target: userPreferencesTable.userId,
        set: { avatarPromptDismissedAt: now },
      });
    res.json({ ok: true, avatarPromptDismissedAt: now });
  }),
);

meRouter.put(
  '/me/preferences',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const { theme } = parseBody(preferencesSchema, req);
    await db
      .insert(userPreferencesTable)
      .values({ userId: me.id, theme })
      .onConflictDoUpdate({ target: userPreferencesTable.userId, set: { theme } });
    res.json({ theme });
  }),
);

// ---------------------------------------------------------------------------
// Meu perfil (/me/profile) — ficha da própria usuária.
// Junta a conta (users) com a ficha de cliente vinculada (clients), quando
// houver. Nome/telefone/WhatsApp/nascimento sincronizam nos dois lados;
// a foto fica em users.avatar_url como data URL jpeg/png/webp de até
// 300 KB (front comprime antes; backend confere). Armazenamento definitivo
// (S3/disco persistente) é fase de publicação.
// E-mail de login, observações internas e ativar/desativar NÃO são
// editáveis por aqui.
// ---------------------------------------------------------------------------

type ClientRow = typeof clientsTable.$inferSelect;
type UserRow = typeof usersTable.$inferSelect;

function serializeProfile(user: UserRow, client: ClientRow | null) {
  return {
    userId: user.id,
    clientId: client?.id ?? null,
    role: user.role,
    name: client?.name ?? user.name,
    email: user.email,
    phone: client?.phone ?? user.phone,
    whatsapp: client?.whatsapp ?? user.whatsapp,
    birthDate: toDateOnly(client?.birthDate ?? user.birthDate),
    avatarUrl: user.avatarUrl,
    cpf: client?.cpf ?? null,
    rg: client?.rg ?? null,
    address: client?.address ?? null,
    cep: client?.cep ?? null,
    city: client?.city ?? null,
    state: client?.state ?? null,
    occupation: client?.occupation ?? null,
    referredBy: client?.referredBy ?? null,
    preferences: client?.preferences ?? {},
    isActive: client?.isActive ?? user.isActive,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

async function ownUser(userId: number): Promise<UserRow> {
  const [user] = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);
  if (!user) throw unauthorized();
  return user;
}

meRouter.get(
  '/me/profile',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const [user, client, prefs] = await Promise.all([
      ownUser(me.id),
      ownClient(me.id),
      db
        .select({ avatarPromptDismissedAt: userPreferencesTable.avatarPromptDismissedAt })
        .from(userPreferencesTable)
        .where(eq(userPreferencesTable.userId, me.id))
        .limit(1),
    ]);
    res.json({
      profile: {
        ...serializeProfile(user, client),
        avatarPromptDismissedAt: prefs[0]?.avatarPromptDismissedAt ?? null,
      },
      user: publicUser(user),
    });
  }),
);

const updateProfileSchema = z
  .object({
    name: nameSchema.optional(),
    phone: optionalPhoneBrSchema,
    whatsapp: optionalWhatsappBrSchema,
    birthDate: birthDateSchema,
    avatarUrl: optionalImageSchema('Foto de perfil'),
    cpf: optionalCpfSchema,
    rg: optionalTextSchema('RG', 30),
    address: optionalTextSchema('Endereço', 300),
    cep: optionalCepSchema,
    city: optionalTextSchema('Cidade', 120),
    state: optionalUfSchema,
    occupation: optionalTextSchema('Profissão', 120),
    preferences: z
      .record(z.string(), z.unknown())
      .refine((v) => JSON.stringify(v).length <= 16_384, 'Preferências muito grandes.')
      .optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'Nada para atualizar.');

const CLIENT_ONLY_FIELDS = [
  'cpf',
  'rg',
  'address',
  'cep',
  'city',
  'state',
  'occupation',
  'preferences',
] as const;

meRouter.patch(
  '/me/profile',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(updateProfileSchema, req);
    const user = await ownUser(me.id);
    const existingClient = await ownClient(me.id);

    const hasClientOnlyFields = CLIENT_ONLY_FIELDS.some((field) => field in body);
    if (hasClientOnlyFields && !existingClient && user.role !== 'client') {
      throw badRequest('Sua conta não tem ficha de cliente para guardar esses dados.');
    }

    const { user: updatedUser, client: updatedClient } = await db.transaction(
      async (tx) => {
        const userPatch: Record<string, unknown> = {};
        if (body.name !== undefined) userPatch.name = body.name;
        if (body.phone !== undefined) userPatch.phone = body.phone;
        if (body.whatsapp !== undefined) userPatch.whatsapp = body.whatsapp;
        if (body.birthDate !== undefined) userPatch.birthDate = body.birthDate;
        if (body.avatarUrl !== undefined) userPatch.avatarUrl = body.avatarUrl;

        let nextUser = user;
        if (Object.keys(userPatch).length > 0) {
          const [row] = await tx
            .update(usersTable)
            .set(userPatch)
            .where(eq(usersTable.id, me.id))
            .returning();
          if (!row) throw unauthorized();
          nextUser = row;
        }

        const clientPatch: Record<string, unknown> = {};
        if (body.name !== undefined) clientPatch.name = body.name;
        if (body.phone !== undefined) clientPatch.phone = body.phone;
        if (body.whatsapp !== undefined) clientPatch.whatsapp = body.whatsapp;
        if (body.birthDate !== undefined) clientPatch.birthDate = body.birthDate;
        for (const field of CLIENT_ONLY_FIELDS) {
          if (body[field] !== undefined) clientPatch[field] = body[field];
        }

        // Profissional vinculada: foto da conta e do cadastro são a mesma.
        if (body.avatarUrl !== undefined) {
          await tx
            .update(professionalsTable)
            .set({ photoUrl: body.avatarUrl })
            .where(eq(professionalsTable.userId, me.id));
        }

        let nextClient = existingClient;
        if (existingClient && Object.keys(clientPatch).length > 0) {
          const [row] = await tx
            .update(clientsTable)
            .set(clientPatch)
            .where(eq(clientsTable.id, existingClient.id))
            .returning();
          nextClient = row ?? existingClient;
        } else if (!existingClient && user.role === 'client') {
          // Cliente sem ficha vinculada (dado antigo/inconsistente): cria a
          // ficha dela agora, vinculada à conta — nunca a de outra pessoa.
          const [row] = await tx
            .insert(clientsTable)
            .values({
              userId: me.id,
              name: nextUser.name,
              email: nextUser.email,
              phone: nextUser.phone,
              whatsapp: nextUser.whatsapp,
              birthDate: nextUser.birthDate,
              ...clientPatch,
            })
            .returning();
          nextClient = row ?? null;
        }
        return { user: nextUser, client: nextClient };
      },
    );

    await logAudit({
      userId: me.id,
      action: 'profile.update',
      entity: 'users',
      entityId: me.id,
      // Só os nomes dos campos — foto e CPF não vão para a auditoria.
      metadata: { fields: Object.keys(body) },
      ip: clientIp(req),
    });
    res.json({
      profile: serializeProfile(updatedUser, updatedClient),
      user: publicUser(updatedUser),
    });
  }),
);
