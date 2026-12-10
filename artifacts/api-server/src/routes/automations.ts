/**
 * Rotas da Fase 7 (automações):
 * - Admin: GET/PUT /api/admin/automations[/settings], mensagens da fila
 *   (listar/retry/cancelar), templates (listar/editar/preview), execução
 *   manual POST /api/admin/automations/run e aniversariantes.
 * - Usuária logada: preferências de notificação e inscrições push em
 *   /api/me/notification-preferences e /api/me/push-subscriptions.
 *
 * Contrato de PUT settings: corpo `{ settings: {...} }` (não o objeto
 * direto). POST /run aceita `{ now?: ISO }` somente p/ admin (relógio
 * injetável de teste/operação, auditado). Cliente/profissional nas rotas
 * admin recebem 403.
 */
import { Router } from 'express';
import { z } from 'zod';
import {
  clientsTable,
  db,
  messageQueueTable,
  messageTemplatesTable,
  pushSubscriptionsTable,
  type MessageStatus,
} from '@workspace/db';
import { and, count, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { logAudit } from '../lib/audit.js';
import {
  applyNotificationPreferenceEffects,
  getAutomationSettings,
  getAutomationWorkerStatus,
  getMessageCounts,
  getNotificationPreferences,
  listBirthdays,
  normalizeAutomationSettings,
  normalizeNotificationPreferences,
  processMessageQueueOnce,
  purgeOldReadNotifications,
  renderTemplate,
  rescheduleFutureReminders,
  runBirthdaySweep,
  saveAutomationSettings,
  saveNotificationPreferences,
  type MessageRow,
  type TemplateRow,
} from '../lib/automations.js';
import { getChannelsStatus, vapidPublicKey } from '../lib/channels.js';
import { asyncHandler, badRequest, conflict, notFound } from '../lib/errors.js';
import { clientIp } from '../lib/session.js';
import { parseBody, parseIdParam, parseQuery } from '../lib/validation.js';
import { authUser, requireAdmin, requireAuth } from '../middlewares/auth.js';

export const automationsRouter = Router();

const hhmmSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Horário inválido: use HH:MM (ex.: 08:00).');

const automationSettingsSchema = z.object({
  reminders: z.object({
    enabled: z.boolean(),
    before24h: z.boolean(),
    sameDay: z.boolean(),
    sameDayTime: hhmmSchema,
    before2h: z.boolean(),
  }),
  birthday: z.object({
    enabled: z.boolean(),
    time: hhmmSchema,
  }),
  birthdayDiscount: z
    .object({
      enabled: z.boolean(),
      kind: z.enum(['percentual', 'valor_fixo', 'valor']),
      value: z.number().int().min(0).max(10_000_000),
      serviceIds: z.array(z.number().int().positive()).max(100),
      windowDaysBefore: z.number().int().min(0).max(60),
      windowDaysAfter: z.number().int().min(0).max(60),
      maxUsesPerClient: z.number().int().min(1).max(20),
    })
    .refine(
      (v) => v.kind !== 'percentual' || v.value <= 100,
      'Desconto percentual deve ser de 0 a 100.',
    ),
  // Retenção de notificações lidas: dias (1..3650); 0/null desliga.
  // Ausente preserva o valor atual (UI antiga não religa sem querer).
  notificationRetentionDays: z
    .number()
    .int('Retenção deve ser em dias inteiros.')
    .min(0)
    .max(3650)
    .nullable()
    .optional(),
  // Satisfação pós-atendimento: convite automático + janela de edição
  // da avaliação (dias). Ausente preserva o valor atual.
  reviews: z
    .object({
      enabled: z.boolean(),
      editWindowDays: z
        .number()
        .int('Janela de edição deve ser em dias inteiros.')
        .min(1, 'Janela de edição mínima é 1 dia.')
        .max(90, 'Janela de edição máxima é 90 dias.'),
    })
    .optional(),
});

function serializeTemplate(row: TemplateRow) {
  return {
    id: row.id,
    key: row.key,
    channel: row.channel,
    name: row.name,
    body: row.body,
    subject: row.subject,
    providerTemplateName: row.providerTemplateName,
    providerTemplateLanguage: row.providerTemplateLanguage,
    variables: row.variables,
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function serializeMessage(row: MessageRow, clientName: string | null) {
  return {
    id: row.id,
    channel: row.channel,
    recipient: row.recipient,
    subject: row.subject,
    body: row.body,
    templateKey: row.templateKey,
    category: row.category,
    status: row.status,
    scheduledAt: row.scheduledAt,
    nextAttemptAt: row.nextAttemptAt,
    sentAt: row.sentAt,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    lastError: row.lastError,
    providerMessageId: row.providerMessageId,
    appointmentId: row.appointmentId,
    clientId: row.clientId,
    clientName,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function messageWithClientName(id: number) {
  const [row] = await db
    .select({ message: messageQueueTable, clientName: clientsTable.name })
    .from(messageQueueTable)
    .leftJoin(clientsTable, eq(messageQueueTable.clientId, clientsTable.id))
    .where(eq(messageQueueTable.id, id))
    .limit(1);
  return row ? serializeMessage(row.message, row.clientName) : null;
}

// ---------------------------------------------------------------------------
// Admin: visão geral e configuração
// ---------------------------------------------------------------------------

automationsRouter.get(
  '/admin/automations',
  ...requireAdmin,
  asyncHandler(async (_req, res) => {
    const [{ settings }, counts] = await Promise.all([
      getAutomationSettings(db),
      getMessageCounts(),
    ]);
    const worker = getAutomationWorkerStatus();
    res.json({
      settings,
      channels: getChannelsStatus(),
      counts,
      worker: { enabled: worker.enabled, intervalMs: worker.intervalMs },
    });
  }),
);

automationsRouter.put(
  '/admin/automations/settings',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(z.object({ settings: automationSettingsSchema }), req);
    const current = await getAutomationSettings(db);
    const settings = await saveAutomationSettings(
      normalizeAutomationSettings({
        ...body.settings,
        notificationRetentionDays:
          body.settings.notificationRetentionDays === undefined
            ? current.settings.notificationRetentionDays
            : body.settings.notificationRetentionDays,
        reviews: body.settings.reviews ?? current.settings.reviews,
      }),
    );
    // Reagenda/cancela lembretes futuros conforme a nova configuração.
    const rescheduledAppointments = await rescheduleFutureReminders(new Date());
    await logAudit({
      userId: me.id,
      action: 'automations.settings_update',
      entity: 'salon_settings',
      entityId: 1,
      metadata: { settings, rescheduledAppointments },
      ip: clientIp(req),
    });
    res.json({ settings, rescheduledAppointments });
  }),
);

const runSchema = z.object({
  now: z
    .string()
    .refine((v) => !Number.isNaN(Date.parse(v)), 'now deve ser uma data ISO 8601 válida.')
    .optional(),
});

automationsRouter.post(
  '/admin/automations/run',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(runSchema, req);
    const now = body.now ? new Date(body.now) : new Date();
    const birthday = await runBirthdaySweep(now);
    // Sorteios automáticos vencidos no relógio informado (idempotente).
    const { runDueRaffleDraws } = await import('../lib/raffle-draw.js');
    const raffles = await runDueRaffleDraws(now);
    const queue = await processMessageQueueOnce(now);
    const notificationRetention = await purgeOldReadNotifications(now);
    await logAudit({
      userId: me.id,
      action: 'automations.run',
      entity: 'message_queue',
      metadata: { now: now.toISOString(), birthday, raffles, queue, notificationRetention },
      ip: clientIp(req),
    });
    res.json({ now: now.toISOString(), birthday, raffles, queue, notificationRetention });
  }),
);

automationsRouter.get(
  '/admin/birthdays',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const { days } = parseQuery(
      z.object({
        days: z.coerce.number().int().min(0).max(366).default(30),
      }),
      req,
    );
    res.json(await listBirthdays(days, new Date()));
  }),
);

// ---------------------------------------------------------------------------
// Admin: fila de mensagens
// ---------------------------------------------------------------------------

const MESSAGE_STATUSES = [
  'programada',
  'pendente',
  'enviada',
  'falha',
  'cancelada',
  'aguardando_configuracao',
] as const;

automationsRouter.get(
  '/admin/messages',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const query = parseQuery(
      z.object({
        status: z.enum(MESSAGE_STATUSES).optional(),
        channel: z.enum(['whatsapp', 'email', 'push']).optional(),
        category: z.enum(['transacional', 'promocional', 'interna']).optional(),
        q: z.string().trim().max(200).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      }),
      req,
    );
    const conditions: SQL[] = [];
    if (query.status) conditions.push(eq(messageQueueTable.status, query.status));
    if (query.channel) conditions.push(eq(messageQueueTable.channel, query.channel));
    if (query.category) conditions.push(eq(messageQueueTable.category, query.category));
    if (query.q) {
      const like = `%${query.q.replace(/[%_\\]/g, '\\$&')}%`;
      conditions.push(
        or(
          ilike(messageQueueTable.recipient, like),
          ilike(messageQueueTable.body, like),
          ilike(messageQueueTable.subject, like),
          ilike(clientsTable.name, like),
        )!,
      );
    }
    const where = conditions.length > 0 ? and(...conditions) : undefined;
    const [rows, totalRows, counts] = await Promise.all([
      db
        .select({ message: messageQueueTable, clientName: clientsTable.name })
        .from(messageQueueTable)
        .leftJoin(clientsTable, eq(messageQueueTable.clientId, clientsTable.id))
        .where(where)
        .orderBy(desc(messageQueueTable.createdAt), desc(messageQueueTable.id))
        .limit(query.limit)
        .offset(query.offset),
      db
        .select({ total: count() })
        .from(messageQueueTable)
        .leftJoin(clientsTable, eq(messageQueueTable.clientId, clientsTable.id))
        .where(where),
      getMessageCounts(),
    ]);
    res.json({
      messages: rows.map((row) => serializeMessage(row.message, row.clientName)),
      total: totalRows[0]?.total ?? 0,
      counts,
    });
  }),
);

automationsRouter.post(
  '/admin/messages/:id/retry',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const [existing] = await db
      .select()
      .from(messageQueueTable)
      .where(eq(messageQueueTable.id, id))
      .limit(1);
    if (!existing) throw notFound('Mensagem não encontrada.');
    const retryable: MessageStatus[] = ['falha', 'cancelada', 'aguardando_configuracao'];
    if (!retryable.includes(existing.status)) {
      throw conflict(
        `Mensagem em status "${existing.status}" não pode ser reenfileirada; só falha, cancelada ou aguardando configuração.`,
      );
    }
    const now = new Date();
    const due = !existing.scheduledAt || existing.scheduledAt.getTime() <= now.getTime();
    const [updated] = await db
      .update(messageQueueTable)
      .set({
        // Histórico de tentativas (message_attempts) é mantido; o contador
        // da mensagem zera p/ um novo ciclo completo de tentativas.
        attempts: 0,
        status: due ? 'pendente' : 'programada',
        nextAttemptAt: due ? now : existing.scheduledAt,
        lastError: null,
        sentAt: null,
        providerMessageId: null,
        lockedAt: null,
        lockedBy: null,
      })
      .where(eq(messageQueueTable.id, id))
      .returning();
    if (!updated) throw notFound('Mensagem não encontrada.');
    await logAudit({
      userId: me.id,
      action: 'messages.retry',
      entity: 'message_queue',
      entityId: id,
      metadata: { fromStatus: existing.status, toStatus: updated.status },
      ip: clientIp(req),
    });
    res.json({ message: await messageWithClientName(id) });
  }),
);

automationsRouter.post(
  '/admin/messages/:id/cancel',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const [existing] = await db
      .select()
      .from(messageQueueTable)
      .where(eq(messageQueueTable.id, id))
      .limit(1);
    if (!existing) throw notFound('Mensagem não encontrada.');
    const cancellable: MessageStatus[] = [
      'programada',
      'pendente',
      'aguardando_configuracao',
    ];
    if (!cancellable.includes(existing.status)) {
      throw conflict(
        `Mensagem em status "${existing.status}" não pode ser cancelada.`,
      );
    }
    await db
      .update(messageQueueTable)
      .set({ status: 'cancelada', lockedAt: null, lockedBy: null, nextAttemptAt: null })
      .where(eq(messageQueueTable.id, id));
    await logAudit({
      userId: me.id,
      action: 'messages.cancel',
      entity: 'message_queue',
      entityId: id,
      metadata: { fromStatus: existing.status },
      ip: clientIp(req),
    });
    res.json({ message: await messageWithClientName(id) });
  }),
);

// ---------------------------------------------------------------------------
// Admin: templates
// ---------------------------------------------------------------------------

automationsRouter.get(
  '/admin/message-templates',
  ...requireAdmin,
  asyncHandler(async (_req, res) => {
    const rows = await db
      .select()
      .from(messageTemplatesTable)
      .orderBy(messageTemplatesTable.key);
    res.json({ templates: rows.map(serializeTemplate) });
  }),
);

const previewSchema = z.object({
  body: z.string().max(4000),
  subject: z.string().max(300).optional().nullable(),
  variables: z
    .record(z.string(), z.union([z.string(), z.number()]))
    .default({}),
});

// Preview ANTES da rota :key (ordem de registro).
automationsRouter.post(
  '/admin/message-templates/preview',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(previewSchema, req);
    const variables = Object.fromEntries(
      Object.entries(body.variables).map(([key, value]) => [key, String(value)]),
    );
    res.json({
      body: renderTemplate(body.body, variables),
      subject: body.subject ? renderTemplate(body.subject, variables) : null,
    });
  }),
);

const templateUpdateSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    body: z.string().trim().min(1).max(4000).optional(),
    subject: z.string().trim().max(300).nullable().optional(),
    providerTemplateName: z
      .string()
      .trim()
      .max(200)
      .nullable()
      .optional()
      .transform((v) => (v === '' ? null : v)),
    providerTemplateLanguage: z
      .string()
      .trim()
      .regex(/^[a-z]{2}(_[A-Z]{2})?$/, 'Idioma do template inválido (ex.: pt_BR).')
      .optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nada para atualizar.');

automationsRouter.put(
  '/admin/message-templates/:key',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const key = String(req.params.key ?? '');
    if (!/^[a-z0-9_]{2,60}$/.test(key)) throw badRequest('Chave de template inválida.');
    const body = parseBody(templateUpdateSchema, req);
    const [updated] = await db
      .update(messageTemplatesTable)
      .set(body)
      .where(eq(messageTemplatesTable.key, key))
      .returning();
    if (!updated) throw notFound('Template não encontrado.');
    await logAudit({
      userId: me.id,
      action: 'message_templates.update',
      entity: 'message_templates',
      entityId: key,
      metadata: { fields: Object.keys(body) },
      ip: clientIp(req),
    });
    res.json({ template: serializeTemplate(updated) });
  }),
);

// ---------------------------------------------------------------------------
// Usuária logada: preferências e push
// ---------------------------------------------------------------------------

async function pushStatusFor(userId: number) {
  const channels = getChannelsStatus();
  const [subscription] = await db
    .select({ id: pushSubscriptionsTable.id })
    .from(pushSubscriptionsTable)
    .where(
      and(
        eq(pushSubscriptionsTable.userId, userId),
        eq(pushSubscriptionsTable.isActive, true),
      ),
    )
    .limit(1);
  return {
    configured: channels.push.configured,
    publicKey: vapidPublicKey(),
    subscribed: subscription != null,
  };
}

automationsRouter.get(
  '/me/notification-preferences',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const [preferences, push] = await Promise.all([
      getNotificationPreferences(db, me.id),
      pushStatusFor(me.id),
    ]);
    res.json({ preferences, push });
  }),
);

const preferencesSchema = z.object({
  preferences: z.object({
    transactional: z
      .object({
        enabled: z.boolean().optional(),
        whatsapp: z.boolean().optional(),
        email: z.boolean().optional(),
        push: z.boolean().optional(),
        internal: z.boolean().optional(),
      })
      .optional(),
    promotional: z
      .object({
        enabled: z.boolean().optional(),
        whatsapp: z.boolean().optional(),
        email: z.boolean().optional(),
        push: z.boolean().optional(),
      })
      .optional(),
  }),
});

automationsRouter.put(
  '/me/notification-preferences',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(preferencesSchema, req);
    const current = await getNotificationPreferences(db, me.id);
    const preferences = await saveNotificationPreferences(
      me.id,
      normalizeNotificationPreferences(body.preferences, current),
    );
    const effects = await applyNotificationPreferenceEffects(me.id, preferences, new Date());
    await logAudit({
      userId: me.id,
      action: 'notification_preferences.update',
      entity: 'user_preferences',
      entityId: me.id,
      metadata: { preferences, ...effects },
      ip: clientIp(req),
    });
    res.json({ preferences, push: await pushStatusFor(me.id), ...effects });
  }),
);

// Allowlist de provedores Web Push (anti-SSRF): o servidor faz POST
// para o endpoint, então host arbitrário é proibido. localhost só fora
// de produção (testes locais).
const PUSH_HOST_SUFFIXES = [
  '.googleapis.com', // FCM
  '.push.services.mozilla.com', // Mozilla autopush
  '.notify.windows.com', // WNS
  '.push.apple.com', // Apple
];
export function isAllowedPushEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol === 'http:') {
      return process.env.NODE_ENV !== 'production' && (host === 'localhost' || host === '127.0.0.1');
    }
    if (url.protocol !== 'https:') return false;
    if (host === 'fcm.googleapis.com' || host === 'updates.push.services.mozilla.com') return true;
    return PUSH_HOST_SUFFIXES.some((s) => host.endsWith(s));
  } catch { return false; }
}

const pushSubscriptionSchema = z.object({
  endpoint: z
    .string()
    .trim()
    .max(2000)
    .refine((value) => isAllowedPushEndpoint(value), 'Endpoint push inválido: serviço de push não reconhecido.'),
  keys: z.object({
    p256dh: z.string().trim().min(20).max(500),
    auth: z.string().trim().min(10).max(500),
  }),
  userAgent: z.string().trim().max(500).optional().nullable(),
});

automationsRouter.post(
  '/me/push-subscriptions',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(pushSubscriptionSchema, req);
    // Endpoint de outra conta não muda de dono sem prova de posse.
    const [existingSub] = await db.select({ userId: pushSubscriptionsTable.userId })
      .from(pushSubscriptionsTable)
      .where(eq(pushSubscriptionsTable.endpoint, body.endpoint)).limit(1);
    if (existingSub && existingSub.userId !== me.id) {
      throw badRequest('Este aparelho já está inscrito para outra conta.');
    }
    // Endpoint é único: reassinar no mesmo aparelho atualiza as chaves.
    const [subscription] = await db
      .insert(pushSubscriptionsTable)
      .values({
        userId: me.id,
        endpoint: body.endpoint,
        p256dh: body.keys.p256dh,
        auth: body.keys.auth,
        userAgent: body.userAgent ?? req.get('user-agent') ?? null,
        isActive: true,
        failureCount: 0,
      })
      .onConflictDoUpdate({
        target: pushSubscriptionsTable.endpoint,
        set: {
          userId: me.id,
          p256dh: body.keys.p256dh,
          auth: body.keys.auth,
          userAgent: body.userAgent ?? req.get('user-agent') ?? null,
          isActive: true,
          failureCount: 0,
        },
      })
      .returning();
    if (!subscription) throw new Error('upsert push subscription sem retorno');
    await logAudit({
      userId: me.id,
      action: 'push_subscriptions.subscribe',
      entity: 'push_subscriptions',
      entityId: subscription.id,
      ip: clientIp(req),
    });
    res.status(201).json({
      subscription: {
        id: subscription.id,
        endpoint: subscription.endpoint,
        isActive: subscription.isActive,
      },
      push: await pushStatusFor(me.id),
    });
  }),
);

automationsRouter.delete(
  '/me/push-subscriptions',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(z.object({ endpoint: z.string().trim().min(1).max(2000) }), req);
    const removed = await db
      .delete(pushSubscriptionsTable)
      .where(
        and(
          eq(pushSubscriptionsTable.endpoint, body.endpoint),
          eq(pushSubscriptionsTable.userId, me.id),
        ),
      )
      .returning({ id: pushSubscriptionsTable.id });
    // Também cancela push pendente p/ esse endpoint.
    await db
      .update(messageQueueTable)
      .set({ status: 'cancelada', lockedAt: null, lockedBy: null, nextAttemptAt: null })
      .where(
        and(
          eq(messageQueueTable.channel, 'push'),
          eq(messageQueueTable.recipient, body.endpoint),
          sql`${messageQueueTable.status} IN ('programada', 'pendente', 'aguardando_configuracao')`,
        ),
      );
    await logAudit({
      userId: me.id,
      action: 'push_subscriptions.unsubscribe',
      entity: 'push_subscriptions',
      entityId: removed[0]?.id ?? null,
      metadata: { removed: removed.length > 0 },
      ip: clientIp(req),
    });
    res.json({ ok: true, removed: removed.length > 0, push: await pushStatusFor(me.id) });
  }),
);
