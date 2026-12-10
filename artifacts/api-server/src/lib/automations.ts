/**
 * Automações da Fase 7: configuração (lembretes/aniversário), preferências
 * de notificação, templates renderizáveis, lembretes de agendamento, fila
 * de mensagens com worker (claim atômico, retry exponencial, tentativas
 * registradas), aniversários com consentimento e notificações internas
 * com push opcional.
 *
 * Regras de honestidade:
 * - Sem credencial do canal, a mensagem vira `aguardando_configuracao`
 *   (nunca `enviada`), sem contar tentativa de envio; quando o canal é
 *   configurado, o worker volta a processá-la.
 * - `providerMessageId` só é gravado com confirmação do provedor.
 * - Lembrete cujo horário já passou (ou agendamento encerrado) é cancelado,
 *   nunca enviado atrasado.
 * - Aniversário é promocional: exige consentimento de marketing vigente
 *   (granted e não revogado) e preferência promocional ligada.
 * - Lembrete é transacional: não exige marketing, mas respeita a
 *   preferência transacional/canal da cliente (sem conta = ligado).
 *
 * Relógio injetável p/ testes: processMessageQueueOnce(now),
 * runBirthdaySweep(now) e scheduleAppointmentReminders(..., now). O
 * endpoint admin POST /api/admin/automations/run aceita `now` opcional
 * (somente admin, auditado); cliente nunca controla o relógio.
 */
import { randomUUID } from 'node:crypto';
import { safeErrorMessage } from './errors.js';
import {
  appointmentsTable,
  clientsTable,
  consentsTable,
  db,
  messageAttemptsTable,
  messageQueueTable,
  messageTemplatesTable,
  notificationsTable,
  professionalsTable,
  pushSubscriptionsTable,
  salonSettingsTable,
  servicesTable,
  userPreferencesTable,
  usersTable,
  type MessageCategory,
  type MessageChannel,
  type MessageStatus,
} from '@workspace/db';
import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import {
  formatLocalTime,
  localDateOnly,
  localMinutesOfDay,
  parseTimeToMinutes,
  SALON_TIMEZONE,
  zonedLocalToUtc,
  type AppointmentRow,
  type DbExecutor,
} from './availability.js';
import {
  channelNotConfiguredError,
  getChannelsStatus,
  sendEmailMessage,
  sendPushMessage,
  sendWhatsapp,
  type SendResult,
} from './channels.js';

export type MessageRow = typeof messageQueueTable.$inferSelect;
export type TemplateRow = typeof messageTemplatesTable.$inferSelect;

const UNSENT_STATUSES: MessageStatus[] = [
  'programada',
  'pendente',
  'aguardando_configuracao',
];
export const REMINDER_TEMPLATE_KEYS = ['lembrete_24h', 'lembrete_dia', 'lembrete_2h'] as const;

// ---------------------------------------------------------------------------
// Configuração de automações (salon_settings.automation_settings)
// ---------------------------------------------------------------------------

export interface AutomationSettings {
  reminders: {
    enabled: boolean;
    before24h: boolean;
    sameDay: boolean;
    /** 'HH:MM' local (America/Sao_Paulo) do lembrete no dia. */
    sameDayTime: string;
    before2h: boolean;
  };
  birthday: {
    enabled: boolean;
    /** 'HH:MM' local do envio no aniversário. */
    time: string;
  };
  birthdayDiscount: {
    enabled: boolean;
    /** 'percentual': value 0–100; 'valor_fixo': value em centavos. */
    kind: 'percentual' | 'valor_fixo';
    value: number;
    /** Serviços elegíveis; [] = todos. */
    serviceIds: number[];
    windowDaysBefore: number;
    windowDaysAfter: number;
    maxUsesPerClient: number;
  };
  /**
   * Retenção de notificações internas LIDAS (Fase 8): o worker apaga as
   * lidas há mais de X dias (por read_at). null = desligado. Não lidas
   * nunca são apagadas automaticamente. Padrão 90 dias.
   */
  notificationRetentionDays: number | null;
  /**
   * Pesquisa de satisfação pós-atendimento (Fase 8 complementar):
   * `enabled` liga/desliga o convite automático na conclusão;
   * `editWindowDays` é a janela (dias corridos a partir da criação da
   * avaliação) em que a cliente pode editar a própria avaliação.
   * Padrão: ligado, 7 dias.
   */
  reviews: {
    enabled: boolean;
    editWindowDays: number;
  };
}

export const DEFAULT_AUTOMATION_SETTINGS: AutomationSettings = {
  reminders: {
    enabled: true,
    before24h: true,
    sameDay: true,
    sameDayTime: '08:00',
    before2h: true,
  },
  birthday: { enabled: true, time: '09:00' },
  birthdayDiscount: {
    enabled: false,
    kind: 'percentual',
    value: 0,
    serviceIds: [],
    windowDaysBefore: 0,
    windowDaysAfter: 7,
    maxUsesPerClient: 1,
  },
  notificationRetentionDays: 90,
  reviews: { enabled: true, editWindowDays: 7 },
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function intClamped(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

export function isValidHHMM(value: unknown): value is string {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function hhmmOr(value: unknown, fallback: string): string {
  return isValidHHMM(value) ? value : fallback;
}

/** Normaliza o jsonb salvo (tolerante: campo ausente/inválido = padrão). */
export function normalizeAutomationSettings(raw: unknown): AutomationSettings {
  const root = asRecord(raw);
  const reminders = asRecord(root.reminders);
  const birthday = asRecord(root.birthday);
  const discount = asRecord(root.birthdayDiscount);
  const reviews = asRecord(root.reviews);
  const d = DEFAULT_AUTOMATION_SETTINGS;
  const kind =
    discount.kind === 'valor_fixo' || discount.kind === 'valor'
      ? 'valor_fixo'
      : 'percentual';
  const serviceIds = Array.isArray(discount.serviceIds)
    ? [
        ...new Set(
          discount.serviceIds
            .map((v) => Number(v))
            .filter((v) => Number.isInteger(v) && v > 0),
        ),
      ].slice(0, 100)
    : [];
  return {
    reminders: {
      enabled: boolOr(reminders.enabled, d.reminders.enabled),
      before24h: boolOr(reminders.before24h, d.reminders.before24h),
      sameDay: boolOr(reminders.sameDay, d.reminders.sameDay),
      sameDayTime: hhmmOr(reminders.sameDayTime, d.reminders.sameDayTime),
      before2h: boolOr(reminders.before2h, d.reminders.before2h),
    },
    birthday: {
      enabled: boolOr(birthday.enabled, d.birthday.enabled),
      time: hhmmOr(birthday.time, d.birthday.time),
    },
    birthdayDiscount: {
      enabled: boolOr(discount.enabled, d.birthdayDiscount.enabled),
      kind,
      value:
        kind === 'percentual'
          ? intClamped(discount.value, 0, 0, 100)
          : intClamped(discount.value, 0, 0, 10_000_000),
      serviceIds,
      windowDaysBefore: intClamped(discount.windowDaysBefore, 0, 0, 60),
      windowDaysAfter: intClamped(discount.windowDaysAfter, 7, 0, 60),
      maxUsesPerClient: intClamped(discount.maxUsesPerClient, 1, 1, 20),
    },
    notificationRetentionDays:
      root.notificationRetentionDays === null || root.notificationRetentionDays === 0
        ? null
        : intClamped(root.notificationRetentionDays, 90, 1, 3650),
    reviews: {
      enabled: boolOr(reviews.enabled, d.reviews.enabled),
      editWindowDays: intClamped(reviews.editWindowDays, d.reviews.editWindowDays, 1, 90),
    },
  };
}

export async function getAutomationSettings(
  executor: DbExecutor = db,
): Promise<{ settings: AutomationSettings; salonName: string }> {
  const [row] = await executor
    .select()
    .from(salonSettingsTable)
    .where(eq(salonSettingsTable.id, 1))
    .limit(1);
  return {
    settings: normalizeAutomationSettings(row?.automationSettings ?? {}),
    salonName: row?.salonName ?? 'Erides Souza Estúdio',
  };
}

export async function saveAutomationSettings(
  settings: AutomationSettings,
): Promise<AutomationSettings> {
  const normalized = normalizeAutomationSettings(settings);
  await db
    .insert(salonSettingsTable)
    .values({ id: 1, automationSettings: { ...normalized } })
    .onConflictDoUpdate({
      target: salonSettingsTable.id,
      set: { automationSettings: { ...normalized } },
    });
  return normalized;
}

// ---------------------------------------------------------------------------
// Preferências de notificação (user_preferences.notification_preferences)
// ---------------------------------------------------------------------------

export interface NotificationPreferences {
  transactional: {
    enabled: boolean;
    whatsapp: boolean;
    email: boolean;
    push: boolean;
    internal: boolean;
  };
  promotional: {
    enabled: boolean;
    whatsapp: boolean;
    email: boolean;
    push: boolean;
  };
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  transactional: { enabled: true, whatsapp: true, email: true, push: true, internal: true },
  promotional: { enabled: true, whatsapp: true, email: true, push: true },
};

export function normalizeNotificationPreferences(
  raw: unknown,
  base: NotificationPreferences = DEFAULT_NOTIFICATION_PREFERENCES,
): NotificationPreferences {
  const root = asRecord(raw);
  const t = asRecord(root.transactional);
  const p = asRecord(root.promotional);
  return {
    transactional: {
      enabled: boolOr(t.enabled, base.transactional.enabled),
      whatsapp: boolOr(t.whatsapp, base.transactional.whatsapp),
      email: boolOr(t.email, base.transactional.email),
      push: boolOr(t.push, base.transactional.push),
      internal: boolOr(t.internal, base.transactional.internal),
    },
    promotional: {
      enabled: boolOr(p.enabled, base.promotional.enabled),
      whatsapp: boolOr(p.whatsapp, base.promotional.whatsapp),
      email: boolOr(p.email, base.promotional.email),
      push: boolOr(p.push, base.promotional.push),
    },
  };
}

export async function getNotificationPreferences(
  executor: DbExecutor,
  userId: number,
): Promise<NotificationPreferences> {
  const [row] = await executor
    .select({ prefs: userPreferencesTable.notificationPreferences })
    .from(userPreferencesTable)
    .where(eq(userPreferencesTable.userId, userId))
    .limit(1);
  return normalizeNotificationPreferences(row?.prefs ?? {});
}

export async function preferencesForUsers(
  executor: DbExecutor,
  userIds: number[],
): Promise<Map<number, NotificationPreferences>> {
  const map = new Map<number, NotificationPreferences>();
  if (userIds.length === 0) return map;
  const rows = await executor
    .select()
    .from(userPreferencesTable)
    .where(inArray(userPreferencesTable.userId, userIds));
  for (const row of rows) {
    map.set(row.userId, normalizeNotificationPreferences(row.notificationPreferences));
  }
  for (const id of userIds) {
    if (!map.has(id)) map.set(id, normalizeNotificationPreferences({}));
  }
  return map;
}

export async function saveNotificationPreferences(
  userId: number,
  preferences: NotificationPreferences,
): Promise<NotificationPreferences> {
  const normalized = normalizeNotificationPreferences(preferences);
  await db
    .insert(userPreferencesTable)
    .values({ userId, notificationPreferences: { ...normalized } })
    .onConflictDoUpdate({
      target: userPreferencesTable.userId,
      set: { notificationPreferences: { ...normalized } },
    });
  return normalized;
}

// ---------------------------------------------------------------------------
// Templates: padrões, renderização e variáveis
// ---------------------------------------------------------------------------

export interface DefaultTemplate {
  name: string;
  body: string;
  subject: string;
  variables: string[];
}

/** Espelha o seed de lib/db (usado quando o template está inativo/ausente). */
export const DEFAULT_MESSAGE_TEMPLATES: Record<string, DefaultTemplate> = {
  lembrete_24h: {
    name: 'Lembrete 24h antes',
    body: '{saudacao}, {primeiro_nome}! 💅 Passando para lembrar do seu horário amanhã, {data}, às {horario}: {servico} com {profissional}, aqui no {salao}. Se precisar remarcar, é só responder por aqui. Te esperamos!',
    subject: 'Lembrete: seu horário é amanhã 💅',
    variables: ['saudacao', 'primeiro_nome', 'data', 'horario', 'servico', 'profissional', 'salao'],
  },
  lembrete_dia: {
    name: 'Lembrete no dia',
    body: '{saudacao}, {primeiro_nome}! ✨ Hoje é dia de cuidar de você: seu horário de {servico} com {profissional} é hoje, {data}, às {horario}, aqui no {salao}. Chegue alguns minutinhos antes para relaxar. Até já!',
    subject: 'Hoje é dia do seu horário ✨',
    variables: ['saudacao', 'primeiro_nome', 'servico', 'profissional', 'data', 'horario', 'salao'],
  },
  lembrete_2h: {
    name: 'Lembrete 2h antes',
    body: '{saudacao}, {primeiro_nome}! Seu horário de {servico} com {profissional} é daqui a pouquinho, hoje às {horario}, aqui no {salao}. Já estamos preparando tudo para te receber. 💖',
    subject: 'Seu horário é daqui a pouquinho 💖',
    variables: ['saudacao', 'primeiro_nome', 'servico', 'profissional', 'horario', 'salao'],
  },
  aniversario: {
    name: 'Aniversário',
    body: '{saudacao}, {primeiro_nome}! Feliz aniversário! 🎉 Que seu novo ano venha cheio de saúde, alegria e unhas lindas. Passe aqui no {salao} para comemorar com a gente — você merece esse mimo!',
    subject: 'Feliz aniversário! 🎉',
    variables: ['saudacao', 'primeiro_nome', 'salao'],
  },
  promocao_nova: {
    name: 'Promoção nova',
    body: 'Oi, {primeiro_nome}! 🎉 Tem promoção nova no {salao}: {promocao}. {descricao} {validade} Aproveite e garanta seu horário!',
    subject: 'Promoção nova no {salao}: {promocao}',
    variables: ['primeiro_nome', 'promocao', 'descricao', 'validade', 'salao'],
  },
  avaliacao_atendimento: {
    name: 'Avaliação do atendimento',
    body: 'Oi, {primeiro_nome}! 💅 Obrigada pela visita ao {salao}. Como foi seu atendimento de {servico} com {profissional}? Sua avaliação ajuda a gente a cuidar ainda melhor de você: abra o aplicativo do salão e conte como foi. Leva menos de um minutinho!',
    subject: 'Como foi seu atendimento no {salao}? 💅',
    variables: ['primeiro_nome', 'servico', 'profissional', 'salao'],
  },
  documento_assinado: {
    name: 'Documento assinado',
    body: 'Oi, {primeiro_nome}! Seu documento foi assinado com sucesso e já está guardado com segurança aqui no {salao}. Qualquer dúvida, é só chamar a gente por aqui. Obrigada pela confiança! 💅',
    subject: 'Seu documento foi assinado 💅',
    variables: ['primeiro_nome', 'salao'],
  },
};

export type TemplateVariables = Record<string, string>;

/** Substitui {variavel}; placeholder sem valor fica visível (não inventa). */
export function renderTemplate(text: string, variables: TemplateVariables): string {
  return text.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) =>
    key in variables ? variables[key]! : match,
  );
}

export function firstNameOf(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

/** Saudação pelo horário LOCAL de envio programado. */
export function greetingFor(date: Date): string {
  const minutes = localMinutesOfDay(date);
  if (minutes < 12 * 60) return 'Bom dia';
  if (minutes < 18 * 60) return 'Boa tarde';
  return 'Boa noite';
}

const localDateFormatter = new Intl.DateTimeFormat('pt-BR', {
  timeZone: SALON_TIMEZONE,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

/** '15/12/2026' no fuso do salão. */
export function formatLocalDate(date: Date): string {
  return localDateFormatter.format(date);
}

export async function loadTemplates(
  executor: DbExecutor,
  keys: string[],
): Promise<Map<string, TemplateRow>> {
  const rows = await executor
    .select()
    .from(messageTemplatesTable)
    .where(inArray(messageTemplatesTable.key, keys));
  return new Map(rows.map((row) => [row.key, row]));
}

/** Corpo/assunto efetivos: template ativo do banco, senão o padrão do código. */
export function effectiveTemplate(
  key: string,
  row: TemplateRow | undefined,
  variables: TemplateVariables,
): { body: string; subject: string } {
  const fallback = DEFAULT_MESSAGE_TEMPLATES[key];
  if (row?.isActive) {
    return {
      body: renderTemplate(row.body, variables),
      subject: renderTemplate(row.subject ?? fallback?.subject ?? 'Erides Souza Estúdio', variables),
    };
  }
  return {
    body: renderTemplate(fallback?.body ?? '', variables),
    subject: renderTemplate(fallback?.subject ?? 'Erides Souza Estúdio', variables),
  };
}

// ---------------------------------------------------------------------------
// Notificações internas (+ push enfileirado quando configurado)
// ---------------------------------------------------------------------------

export interface InternalNotificationInput {
  kind: string;
  title: string;
  body?: string | null;
  data?: Record<string, unknown>;
}

export interface InternalNotificationOptions {
  /** Evento crítico de admin: ignora a preferência "internal" desligada. */
  critical?: boolean;
  category?: 'transacional' | 'promocional';
}

/**
 * Cria notificações internas respeitando a preferência do usuário e, se o
 * VAPID estiver configurado e houver inscrição ativa + preferência push,
 * enfileira o push (dedupe por notificação+inscrição) na mesma transação.
 * Sem VAPID, nenhum push é fingido.
 */
export async function createInternalNotifications(
  executor: DbExecutor,
  userIds: Array<number | null | undefined>,
  input: InternalNotificationInput,
  options: InternalNotificationOptions = {},
): Promise<Array<typeof notificationsTable.$inferSelect>> {
  const unique = [...new Set(userIds.filter((id): id is number => id != null))];
  if (unique.length === 0) return [];
  const category = options.category ?? 'transacional';
  const prefsMap = await preferencesForUsers(executor, unique);
  const recipients = unique.filter((userId) => {
    if (options.critical) return true;
    const prefs = prefsMap.get(userId)!;
    if (!prefs.transactional.internal) return false;
    if (category === 'promocional' && !prefs.promotional.enabled) return false;
    return true;
  });
  if (recipients.length === 0) return [];

  const created = await executor
    .insert(notificationsTable)
    .values(
      recipients.map((userId) => ({
        userId,
        kind: input.kind,
        title: input.title,
        body: input.body ?? null,
        data: input.data ?? {},
      })),
    )
    .returning();

  if (getChannelsStatus().push.configured) {
    for (const notification of created) {
      const prefs = prefsMap.get(notification.userId)!;
      const pushPrefs = category === 'promocional' ? prefs.promotional : prefs.transactional;
      if (!pushPrefs.enabled || !pushPrefs.push) continue;
      const subscriptions = await executor
        .select()
        .from(pushSubscriptionsTable)
        .where(
          and(
            eq(pushSubscriptionsTable.userId, notification.userId),
            eq(pushSubscriptionsTable.isActive, true),
          ),
        );
      for (const subscription of subscriptions) {
        await executor
          .insert(messageQueueTable)
          .values({
            channel: 'push',
            recipient: subscription.endpoint,
            templateKey: null,
            subject: input.title,
            category: category === 'promocional' ? 'promocional' : 'interna',
            payload: {
              notificationId: notification.id,
              userId: notification.userId,
              subscriptionId: subscription.id,
              kind: input.kind,
              title: input.title,
              ...(input.data ?? {}),
            },
            body: input.body ?? input.title,
            status: 'pendente',
            dedupeKey: `push:notification:${notification.id}:subscription:${subscription.id}`,
          })
          .onConflictDoNothing({ target: messageQueueTable.dedupeKey });
      }
    }
  }
  return created;
}

// ---------------------------------------------------------------------------
// Lembretes de agendamento (24h / no dia / 2h)
// ---------------------------------------------------------------------------

export interface AppointmentNoticeContext {
  clientName: string;
  professionalName: string;
  serviceName: string;
}

interface ChannelChoice {
  channel: MessageChannel;
  recipient: string;
  subscriptionId?: number;
}

async function chooseClientChannel(
  executor: DbExecutor,
  client: typeof clientsTable.$inferSelect,
  prefs: NotificationPreferences,
  category: 'transacional' | 'promocional',
): Promise<ChannelChoice | null> {
  const allowed = category === 'promocional' ? prefs.promotional : prefs.transactional;
  if (!allowed.enabled) return null;
  const whatsapp = client.whatsapp?.trim() || client.phone?.trim() || null;
  if (whatsapp && allowed.whatsapp) return { channel: 'whatsapp', recipient: whatsapp };
  if (client.email?.trim() && allowed.email) {
    return { channel: 'email', recipient: client.email.trim() };
  }
  if (allowed.push && client.userId != null) {
    const [subscription] = await executor
      .select()
      .from(pushSubscriptionsTable)
      .where(
        and(
          eq(pushSubscriptionsTable.userId, client.userId),
          eq(pushSubscriptionsTable.isActive, true),
        ),
      )
      .orderBy(desc(pushSubscriptionsTable.updatedAt))
      .limit(1);
    if (subscription) {
      return {
        channel: 'push',
        recipient: subscription.endpoint,
        subscriptionId: subscription.id,
      };
    }
  }
  return null;
}

export interface QueuedClientMessage {
  queued: boolean;
  channel: 'whatsapp' | 'email' | null;
  messageId: number | null;
  /** Por que não enfileirou (consentimento/preferência/contato/dedupe). */
  reason: string | null;
}

/**
 * Enfileira UMA mensagem externa promocional (WhatsApp ou e-mail) para a
 * cliente, só com consentimento de marketing vigente + preferência
 * promocional do canal ligada + contato válido. Sem isso, nada é
 * enfileirado nem simulado — o motivo volta para quem chamou registrar.
 * Sem credencial do canal, a fila fica `aguardando_configuracao` pelo
 * worker (nunca "enviada"). Dedupe por `dedupeKey` (idempotente).
 */
export async function queueClientPromotionalMessage(
  executor: DbExecutor,
  client: typeof clientsTable.$inferSelect,
  input: {
    body: string;
    subject: string;
    dedupeKey: string;
    payload?: Record<string, unknown>;
  },
): Promise<QueuedClientMessage> {
  const consent = await marketingConsentMap([client.id], executor);
  if (!consent.get(client.id)) {
    return { queued: false, channel: null, messageId: null, reason: 'sem_consentimento_marketing' };
  }
  const prefs =
    client.userId != null
      ? await getNotificationPreferences(executor, client.userId)
      : normalizeNotificationPreferences({});
  if (!prefs.promotional.enabled) {
    return { queued: false, channel: null, messageId: null, reason: 'preferencia_promocional_desligada' };
  }
  const choice = await chooseClientChannel(executor, client, prefs, 'promocional');
  if (!choice || choice.channel === 'push') {
    return { queued: false, channel: null, messageId: null, reason: 'sem_whatsapp_ou_email_valido' };
  }
  const inserted = await executor
    .insert(messageQueueTable)
    .values({
      channel: choice.channel,
      recipient: choice.recipient,
      templateKey: null,
      subject: input.subject,
      category: 'promocional',
      payload: { clientId: client.id, ...(input.payload ?? {}) },
      body: input.body,
      status: 'pendente',
      dedupeKey: input.dedupeKey,
      clientId: client.id,
    })
    .onConflictDoNothing({ target: messageQueueTable.dedupeKey })
    .returning({ id: messageQueueTable.id });
  if (inserted.length === 0) {
    return { queued: false, channel: choice.channel, messageId: null, reason: 'ja_enfileirada' };
  }
  return { queued: true, channel: choice.channel, messageId: inserted[0]!.id, reason: null };
}

/** Cancela lembretes ainda não enviados do agendamento (só lembretes). */
export async function cancelAppointmentReminders(
  executor: DbExecutor,
  appointmentId: number,
): Promise<void> {
  await executor
    .update(messageQueueTable)
    .set({ status: 'cancelada', lockedAt: null, lockedBy: null, nextAttemptAt: null })
    .where(
      and(
        eq(messageQueueTable.appointmentId, appointmentId),
        inArray(messageQueueTable.templateKey, [...REMINDER_TEMPLATE_KEYS]),
        inArray(messageQueueTable.status, UNSENT_STATUSES),
      ),
    );
}

/** Cancela mensagens promocionais ainda não enviadas da cliente (revogação LGPD). */
export async function cancelPromotionalMessagesForClient(
  executor: DbExecutor,
  clientId: number,
): Promise<number> {
  const cancelled = await executor
    .update(messageQueueTable)
    .set({ status: 'cancelada', lockedAt: null, lockedBy: null, nextAttemptAt: null })
    .where(
      and(
        eq(messageQueueTable.clientId, clientId),
        eq(messageQueueTable.category, 'promocional'),
        inArray(messageQueueTable.status, UNSENT_STATUSES),
      ),
    )
    .returning({ id: messageQueueTable.id });
  return cancelled.length;
}

async function cancelReminderByDedupe(executor: DbExecutor, dedupeKey: string): Promise<void> {
  await executor
    .update(messageQueueTable)
    .set({ status: 'cancelada', lockedAt: null, lockedBy: null, nextAttemptAt: null })
    .where(
      and(
        eq(messageQueueTable.dedupeKey, dedupeKey),
        inArray(messageQueueTable.status, UNSENT_STATUSES),
      ),
    );
}

/**
 * (Re)agenda os lembretes conforme a configuração atual: cria/atualiza os
 * desejados e cancela os que deixaram de valer (config desligada, horário
 * já passado após remarcação, preferência desligada, sem canal).
 * Lembrete já ENVIADO não é reenviado após remarcação (dedupe estável); a
 * notificação interna de remarcação cobre o aviso.
 */
export async function scheduleAppointmentReminders(
  executor: DbExecutor,
  appointment: AppointmentRow,
  context: AppointmentNoticeContext,
  now: Date = new Date(),
): Promise<void> {
  if (appointment.status !== 'aguardando_confirmacao' && appointment.status !== 'confirmado') {
    await cancelAppointmentReminders(executor, appointment.id);
    return;
  }
  const { settings, salonName } = await getAutomationSettings(executor);
  const client = await executor
    .select()
    .from(clientsTable)
    .where(eq(clientsTable.id, appointment.clientId))
    .limit(1)
    .then((rows) => rows[0] ?? null);
  if (!client) return;
  const prefs =
    client.userId != null
      ? await getNotificationPreferences(executor, client.userId)
      : normalizeNotificationPreferences({});
  const choice = settings.reminders.enabled
    ? await chooseClientChannel(executor, client, prefs, 'transacional')
    : null;
  const templates = await loadTemplates(executor, [...REMINDER_TEMPLATE_KEYS]);

  const sameDayMinutes = parseTimeToMinutes(settings.reminders.sameDayTime) ?? 8 * 60;
  const desired: Array<{ key: (typeof REMINDER_TEMPLATE_KEYS)[number]; enabled: boolean; scheduledAt: Date }> = [
    {
      key: 'lembrete_24h',
      enabled: settings.reminders.enabled && settings.reminders.before24h,
      scheduledAt: new Date(appointment.startsAt.getTime() - 24 * 60 * 60 * 1000),
    },
    {
      key: 'lembrete_dia',
      enabled: settings.reminders.enabled && settings.reminders.sameDay,
      scheduledAt: zonedLocalToUtc(localDateOnly(appointment.startsAt), sameDayMinutes),
    },
    {
      key: 'lembrete_2h',
      enabled: settings.reminders.enabled && settings.reminders.before2h,
      scheduledAt: new Date(appointment.startsAt.getTime() - 2 * 60 * 60 * 1000),
    },
  ];

  for (const reminder of desired) {
    const dedupeKey = `${reminder.key}:appointment:${appointment.id}`;
    const valid =
      reminder.enabled &&
      choice != null &&
      reminder.scheduledAt.getTime() > now.getTime() &&
      reminder.scheduledAt.getTime() < appointment.startsAt.getTime();
    if (!valid || !choice) {
      await cancelReminderByDedupe(executor, dedupeKey);
      continue;
    }
    const variables: TemplateVariables = {
      primeiro_nome: firstNameOf(context.clientName),
      saudacao: greetingFor(reminder.scheduledAt),
      data: formatLocalDate(appointment.startsAt),
      horario: formatLocalTime(appointment.startsAt),
      servico: context.serviceName,
      profissional: context.professionalName,
      salao: salonName,
    };
    const { body, subject } = effectiveTemplate(
      reminder.key,
      templates.get(reminder.key),
      variables,
    );
    const values = {
      channel: choice.channel,
      recipient: choice.recipient,
      templateKey: reminder.key,
      subject,
      category: 'transacional' as MessageCategory,
      payload: {
        appointmentId: appointment.id,
        clientId: appointment.clientId,
        professionalId: appointment.professionalId,
        serviceId: appointment.serviceId,
        startsAt: appointment.startsAt.toISOString(),
        ...(choice.subscriptionId
          ? { subscriptionId: choice.subscriptionId, userId: client.userId, title: subject }
          : {}),
        ...variables,
      },
      body,
      status: 'programada' as MessageStatus,
      scheduledAt: reminder.scheduledAt,
      nextAttemptAt: null,
      dedupeKey,
      appointmentId: appointment.id,
      clientId: appointment.clientId,
    };
    const staleLockBefore = new Date(now.getTime() - lockTimeoutMs());
    await executor
      .insert(messageQueueTable)
      .values(values)
      .onConflictDoUpdate({
        target: messageQueueTable.dedupeKey,
        set: {
          channel: values.channel,
          recipient: values.recipient,
          subject: values.subject,
          category: values.category,
          payload: values.payload,
          body: values.body,
          status: 'programada',
          scheduledAt: values.scheduledAt,
          nextAttemptAt: null,
          lockedAt: null,
          lockedBy: null,
          appointmentId: values.appointmentId,
          clientId: values.clientId,
          // Ressuscita cancelada/falha com tentativas zeradas; preserva o
          // histórico de tentativas de uma programada/pendente em retry.
          attempts: sql`CASE WHEN ${messageQueueTable.status} IN ('falha', 'cancelada') THEN 0 ELSE ${messageQueueTable.attempts} END`,
          lastError: sql`CASE WHEN ${messageQueueTable.status} IN ('falha', 'cancelada') THEN NULL ELSE ${messageQueueTable.lastError} END`,
          sentAt: sql`CASE WHEN ${messageQueueTable.status} IN ('falha', 'cancelada') THEN NULL ELSE ${messageQueueTable.sentAt} END`,
          providerMessageId: sql`CASE WHEN ${messageQueueTable.status} IN ('falha', 'cancelada') THEN NULL ELSE ${messageQueueTable.providerMessageId} END`,
        },
        // Nunca ressuscita lembrete já enviado nem mexe em envio em curso.
        setWhere: sql`${messageQueueTable.status} <> 'enviada' AND (${messageQueueTable.lockedAt} IS NULL OR ${messageQueueTable.lockedAt} < ${staleLockBefore})`,
      });
  }
}

/**
 * Reagenda lembretes de todos os agendamentos futuros ativos (ao salvar a
 * configuração de automações). Retorna quantos agendamentos foram varridos.
 */
export async function rescheduleFutureReminders(
  now: Date = new Date(),
  limit = 1000,
): Promise<number> {
  const appointments = await db
    .select()
    .from(appointmentsTable)
    .where(
      and(
        gt(appointmentsTable.startsAt, now),
        inArray(appointmentsTable.status, ['aguardando_confirmacao', 'confirmado']),
      ),
    )
    .orderBy(asc(appointmentsTable.startsAt))
    .limit(limit);
  if (appointments.length === 0) return 0;
  const [clients, professionals, services] = await Promise.all([
    db
      .select({ id: clientsTable.id, name: clientsTable.name })
      .from(clientsTable)
      .where(inArray(clientsTable.id, [...new Set(appointments.map((a) => a.clientId))])),
    db
      .select({ id: professionalsTable.id, name: professionalsTable.name })
      .from(professionalsTable)
      .where(
        inArray(professionalsTable.id, [...new Set(appointments.map((a) => a.professionalId))]),
      ),
    db
      .select({ id: servicesTable.id, name: servicesTable.name })
      .from(servicesTable)
      .where(inArray(servicesTable.id, [...new Set(appointments.map((a) => a.serviceId))])),
  ]);
  const clientName = new Map(clients.map((c) => [c.id, c.name]));
  const professionalName = new Map(professionals.map((p) => [p.id, p.name]));
  const serviceName = new Map(services.map((s) => [s.id, s.name]));
  for (const appointment of appointments) {
    await scheduleAppointmentReminders(
      db,
      appointment,
      {
        clientName: clientName.get(appointment.clientId) ?? 'Cliente',
        professionalName: professionalName.get(appointment.professionalId) ?? '',
        serviceName: serviceName.get(appointment.serviceId) ?? '',
      },
      now,
    );
  }
  return appointments.length;
}

/**
 * Efeitos de salvar preferências: cancela mensagens futuras das categorias/
 * canais desligados e reagenda lembretes (troca de canal/restauração).
 */
export async function applyNotificationPreferenceEffects(
  userId: number,
  prefs: NotificationPreferences,
  now: Date = new Date(),
): Promise<{ cancelled: number; rescheduledAppointments: number }> {
  const [client] = await db
    .select()
    .from(clientsTable)
    .where(eq(clientsTable.userId, userId))
    .limit(1);
  let rescheduledAppointments = 0;
  if (client) {
    const appointments = await db
      .select()
      .from(appointmentsTable)
      .where(
        and(
          eq(appointmentsTable.clientId, client.id),
          gt(appointmentsTable.startsAt, now),
          inArray(appointmentsTable.status, ['aguardando_confirmacao', 'confirmado']),
        ),
      )
      .orderBy(asc(appointmentsTable.startsAt))
      .limit(100);
    for (const appointment of appointments) {
      const [professional] = await db
        .select({ name: professionalsTable.name })
        .from(professionalsTable)
        .where(eq(professionalsTable.id, appointment.professionalId))
        .limit(1);
      const [service] = await db
        .select({ name: servicesTable.name })
        .from(servicesTable)
        .where(eq(servicesTable.id, appointment.serviceId))
        .limit(1);
      await scheduleAppointmentReminders(
        db,
        appointment,
        {
          clientName: client.name,
          professionalName: professional?.name ?? '',
          serviceName: service?.name ?? '',
        },
        now,
      );
      rescheduledAppointments++;
    }
  }

  let cancelled = 0;
  const cancelWhere = async (condition: ReturnType<typeof and>) => {
    const rows = await db
      .update(messageQueueTable)
      .set({ status: 'cancelada', lockedAt: null, lockedBy: null, nextAttemptAt: null })
      .where(condition)
      .returning({ id: messageQueueTable.id });
    cancelled += rows.length;
  };
  if (client) {
    for (const category of ['transacional', 'promocional'] as const) {
      const allowed = category === 'transacional' ? prefs.transactional : prefs.promotional;
      if (!allowed.enabled) {
        await cancelWhere(
          and(
            eq(messageQueueTable.clientId, client.id),
            eq(messageQueueTable.category, category),
            inArray(messageQueueTable.status, UNSENT_STATUSES),
          ),
        );
      } else {
        for (const channel of ['whatsapp', 'email', 'push'] as const) {
          if (!allowed[channel]) {
            await cancelWhere(
              and(
                eq(messageQueueTable.clientId, client.id),
                eq(messageQueueTable.category, category),
                eq(messageQueueTable.channel, channel),
                inArray(messageQueueTable.status, UNSENT_STATUSES),
              ),
            );
          }
        }
      }
    }
  }
  if (!prefs.transactional.enabled || !prefs.transactional.push) {
    await cancelWhere(
      and(
        eq(messageQueueTable.channel, 'push'),
        eq(messageQueueTable.category, 'interna'),
        sql`${messageQueueTable.payload} ->> 'userId' = ${String(userId)}`,
        inArray(messageQueueTable.status, UNSENT_STATUSES),
      ),
    );
  }
  return { cancelled, rescheduledAppointments };
}

// ---------------------------------------------------------------------------
// Fila: claim, envio, retry e worker
// ---------------------------------------------------------------------------

function envInt(name: string, fallback: number, min: number, max: number): number {
  const n = Number(process.env[name]);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

export function workerIntervalMs(): number {
  return envInt('AUTOMATION_WORKER_INTERVAL_MS', 60_000, 1_000, 3_600_000);
}

export function workerEnabled(): boolean {
  const raw = process.env.AUTOMATION_WORKER_ENABLED?.trim().toLowerCase();
  return raw !== 'false' && raw !== '0';
}

function lockTimeoutMs(): number {
  return envInt('AUTOMATION_LOCK_TIMEOUT_MS', 5 * 60_000, 10_000, 3_600_000);
}

function retryDelayMs(attemptNumber: number): number {
  const base = envInt('AUTOMATION_RETRY_BASE_MS', 60_000, 100, 3_600_000);
  const max = envInt('AUTOMATION_RETRY_MAX_MS', 3_600_000, base, 86_400_000);
  return Math.min(max, base * 2 ** Math.max(0, attemptNumber - 1));
}

function configRetryMs(): number {
  return envInt('AUTOMATION_CONFIG_RETRY_MS', 15 * 60_000, 1_000, 86_400_000);
}

export interface QueueProcessSummary {
  claimed: number;
  sent: number;
  failed: number;
  retryScheduled: number;
  waitingConfiguration: number;
  cancelled: number;
}

async function claimDueMessages(
  now: Date,
  limit: number,
  workerId: string,
): Promise<MessageRow[]> {
  const status = getChannelsStatus();
  const configuredChannels = (Object.keys(status) as MessageChannel[]).filter(
    (channel) => status[channel].configured,
  );
  const waitingCondition =
    configuredChannels.length > 0
      ? sql`OR (status = 'aguardando_configuracao' AND channel IN (${sql.join(
          configuredChannels.map((c) => sql`${c}`),
          sql`, `,
        )}))`
      : sql``;
  const lockExpiredBefore = new Date(now.getTime() - lockTimeoutMs());
  const result = (await db.execute(sql`
    WITH due AS (
      SELECT id FROM message_queue
       WHERE (status IN ('programada', 'pendente') ${waitingCondition})
         AND (scheduled_at IS NULL OR scheduled_at <= ${now})
         AND (next_attempt_at IS NULL OR next_attempt_at <= ${now})
         AND (locked_at IS NULL OR locked_at <= ${lockExpiredBefore})
       ORDER BY COALESCE(next_attempt_at, scheduled_at, created_at), id
       LIMIT ${limit}
       FOR UPDATE SKIP LOCKED
    )
    UPDATE message_queue mq
       SET locked_at = ${now}, locked_by = ${workerId}, updated_at = now()
      FROM due
     WHERE mq.id = due.id
    RETURNING mq.id
  `)) as unknown as { rows: Array<{ id: number }> };
  const ids = result.rows.map((row) => row.id);
  if (ids.length === 0) return [];
  const rows = await db
    .select()
    .from(messageQueueTable)
    .where(inArray(messageQueueTable.id, ids));
  const order = new Map(ids.map((id, index) => [id, index]));
  return rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

function payloadVariables(payload: Record<string, unknown>): TemplateVariables {
  const variables: TemplateVariables = {};
  for (const [key, value] of Object.entries(payload)) {
    if (typeof value === 'string' || typeof value === 'number') {
      variables[key] = String(value);
    }
  }
  return variables;
}

async function discardReason(message: MessageRow, now: Date): Promise<string | null> {
  if (message.appointmentId != null && message.templateKey?.startsWith('lembrete_')) {
    const [appointment] = await db
      .select({ status: appointmentsTable.status, startsAt: appointmentsTable.startsAt })
      .from(appointmentsTable)
      .where(eq(appointmentsTable.id, message.appointmentId))
      .limit(1);
    if (!appointment) return 'Lembrete descartado: agendamento não existe mais.';
    if (appointment.status !== 'aguardando_confirmacao' && appointment.status !== 'confirmado') {
      return `Lembrete descartado: agendamento está "${appointment.status}".`;
    }
    if (appointment.startsAt.getTime() <= now.getTime()) {
      return 'Lembrete descartado: o horário do agendamento já passou.';
    }
  }
  // LGPD (Fase 8): promocional só sai com consentimento de marketing
  // vigente NO MOMENTO do envio — revogar depois de enfileirar cancela.
  if (message.category === 'promocional' && message.clientId != null) {
    const consent = await marketingConsentMap([message.clientId]);
    if (!consent.get(message.clientId)) {
      return 'Mensagem promocional cancelada: consentimento de marketing revogado ou ausente.';
    }
  }
  if (
    message.templateKey === 'aniversario' &&
    message.scheduledAt &&
    now.getTime() - message.scheduledAt.getTime() > 48 * 60 * 60 * 1000
  ) {
    return 'Mensagem de aniversário descartada: programada há mais de 48h.';
  }
  return null;
}

async function buildSend(message: MessageRow): Promise<SendResult> {
  const template = message.templateKey
    ? (await loadTemplates(db, [message.templateKey])).get(message.templateKey)
    : undefined;
  const variables = payloadVariables(message.payload);
  const fallback = message.templateKey
    ? DEFAULT_MESSAGE_TEMPLATES[message.templateKey]
    : undefined;
  const body =
    message.body ??
    (template?.isActive
      ? renderTemplate(template.body, variables)
      : fallback
        ? renderTemplate(fallback.body, variables)
        : '');
  const subject = renderTemplate(
    message.subject ?? template?.subject ?? fallback?.subject ?? 'Erides Souza Estúdio',
    variables,
  );

  if (message.channel === 'whatsapp') {
    if (template?.isActive && template.providerTemplateName) {
      const order =
        template.variables.length > 0
          ? template.variables
          : [...template.body.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]!);
      return sendWhatsapp({
        recipient: message.recipient,
        body,
        template: {
          name: template.providerTemplateName,
          language: template.providerTemplateLanguage || 'pt_BR',
          parameters: order.map((key) => variables[key] ?? ''),
        },
      });
    }
    if (!body.trim()) {
      return {
        ok: false,
        providerMessageId: null,
        error: 'Mensagem sem conteúdo para enviar.',
        permanent: true,
        statusCode: null,
        response: {},
      };
    }
    return sendWhatsapp({ recipient: message.recipient, body });
  }

  if (message.channel === 'email') {
    if (!body.trim()) {
      return {
        ok: false,
        providerMessageId: null,
        error: 'Mensagem sem conteúdo para enviar.',
        permanent: true,
        statusCode: null,
        response: {},
      };
    }
    return sendEmailMessage({ recipient: message.recipient, subject, body });
  }

  // push: a inscrição é localizada pelo endpoint (recipient).
  const [subscription] = await db
    .select()
    .from(pushSubscriptionsTable)
    .where(eq(pushSubscriptionsTable.endpoint, message.recipient))
    .limit(1);
  if (!subscription || !subscription.isActive) {
    return {
      ok: false,
      providerMessageId: null,
      error: 'Inscrição push não encontrada ou inativa; nada foi enviado.',
      permanent: true,
      statusCode: 410,
      response: {},
    };
  }
  const title =
    typeof message.payload.title === 'string' ? message.payload.title : subject;
  return sendPushMessage({
    subscription,
    title,
    body: body || title,
    data: message.payload,
  });
}

async function bookkeepPushSubscription(
  message: MessageRow,
  result: SendResult,
  now: Date,
): Promise<void> {
  if (message.channel !== 'push') return;
  if (result.ok) {
    await db
      .update(pushSubscriptionsTable)
      .set({ lastSuccessAt: now, failureCount: 0 })
      .where(eq(pushSubscriptionsTable.endpoint, message.recipient));
    return;
  }
  const gone = result.statusCode === 404 || result.statusCode === 410;
  await db
    .update(pushSubscriptionsTable)
    .set({
      lastFailureAt: now,
      failureCount: sql`${pushSubscriptionsTable.failureCount} + 1`,
      ...(gone ? { isActive: false } : {}),
    })
    .where(eq(pushSubscriptionsTable.endpoint, message.recipient));
}

/**
 * Processa uma leva de mensagens vencidas. `now` injetável p/ testes.
 * Claim atômico com FOR UPDATE SKIP LOCKED: workers concorrentes não
 * pegam a mesma mensagem; lock vencido (AUTOMATION_LOCK_TIMEOUT_MS) é
 * recuperável.
 */
export async function processMessageQueueOnce(
  now: Date = new Date(),
  options: { limit?: number; workerId?: string } = {},
): Promise<QueueProcessSummary> {
  const limit = Math.min(
    500,
    Math.max(1, options.limit ?? envInt('AUTOMATION_WORKER_BATCH_SIZE', 50, 1, 500)),
  );
  const workerId = options.workerId ?? `worker-${process.pid}-${randomUUID().slice(0, 8)}`;
  const summary: QueueProcessSummary = {
    claimed: 0,
    sent: 0,
    failed: 0,
    retryScheduled: 0,
    waitingConfiguration: 0,
    cancelled: 0,
  };
  const messages = await claimDueMessages(now, limit, workerId);
  summary.claimed = messages.length;

  for (const message of messages) {
    const discard = await discardReason(message, now);
    if (discard) {
      await db
        .update(messageQueueTable)
        .set({
          status: 'cancelada',
          lastError: discard,
          lockedAt: null,
          lockedBy: null,
          nextAttemptAt: null,
        })
        .where(
          and(eq(messageQueueTable.id, message.id), eq(messageQueueTable.lockedBy, workerId)),
        );
      summary.cancelled++;
      continue;
    }

    if (!getChannelsStatus()[message.channel].configured) {
      // Aguardar configuração NÃO conta como tentativa de envio.
      await db
        .update(messageQueueTable)
        .set({
          status: 'aguardando_configuracao',
          lastError: channelNotConfiguredError(message.channel),
          nextAttemptAt: new Date(now.getTime() + configRetryMs()),
          lockedAt: null,
          lockedBy: null,
        })
        .where(
          and(eq(messageQueueTable.id, message.id), eq(messageQueueTable.lockedBy, workerId)),
        );
      summary.waitingConfiguration++;
      continue;
    }

    const attemptNumber = message.attempts + 1;
    const [attempt] = await db
      .insert(messageAttemptsTable)
      .values({
        messageId: message.id,
        attemptNumber,
        status: 'enviando',
        startedAt: now,
      })
      .returning({ id: messageAttemptsTable.id });

    let result: SendResult;
    try {
      result = await buildSend(message);
    } catch (err) {
      result = {
        ok: false,
        providerMessageId: null,
        error: `Erro inesperado no envio: ${safeErrorMessage(err)}`.slice(
          0,
          1000,
        ),
        permanent: false,
        statusCode: null,
        response: {},
      };
    }

    if (attempt) {
      await db
        .update(messageAttemptsTable)
        .set({
          status: result.ok ? 'enviada' : 'falha',
          providerMessageId: result.providerMessageId,
          error: result.error,
          response: result.response,
          finishedAt: now,
        })
        .where(eq(messageAttemptsTable.id, attempt.id));
    }
    await bookkeepPushSubscription(message, result, now);

    const maxAttempts = Math.max(1, message.maxAttempts || 5);
    if (result.ok) {
      await db
        .update(messageQueueTable)
        .set({
          status: 'enviada',
          sentAt: now,
          attempts: attemptNumber,
          providerMessageId: result.providerMessageId,
          lastError: null,
          nextAttemptAt: null,
          lockedAt: null,
          lockedBy: null,
        })
        .where(
          and(eq(messageQueueTable.id, message.id), eq(messageQueueTable.lockedBy, workerId)),
        );
      summary.sent++;
    } else if (result.permanent || attemptNumber >= maxAttempts) {
      await db
        .update(messageQueueTable)
        .set({
          status: 'falha',
          attempts: attemptNumber,
          lastError: result.error,
          nextAttemptAt: null,
          lockedAt: null,
          lockedBy: null,
        })
        .where(
          and(eq(messageQueueTable.id, message.id), eq(messageQueueTable.lockedBy, workerId)),
        );
      summary.failed++;
    } else {
      await db
        .update(messageQueueTable)
        .set({
          status: 'pendente',
          attempts: attemptNumber,
          lastError: result.error,
          nextAttemptAt: new Date(now.getTime() + retryDelayMs(attemptNumber)),
          lockedAt: null,
          lockedBy: null,
        })
        .where(
          and(eq(messageQueueTable.id, message.id), eq(messageQueueTable.lockedBy, workerId)),
        );
      summary.retryScheduled++;
    }
  }
  return summary;
}

export async function getMessageCounts(): Promise<Record<MessageStatus, number>> {
  const rows = await db
    .select({ status: messageQueueTable.status, total: sql<number>`count(*)::int` })
    .from(messageQueueTable)
    .groupBy(messageQueueTable.status);
  const counts: Record<MessageStatus, number> = {
    programada: 0,
    pendente: 0,
    enviada: 0,
    falha: 0,
    cancelada: 0,
    aguardando_configuracao: 0,
  };
  for (const row of rows) counts[row.status] = row.total;
  return counts;
}

// --- Worker em processo -----------------------------------------------------

interface WorkerState {
  timer: NodeJS.Timeout | null;
  initialTimer: NodeJS.Timeout | null;
  running: boolean;
  lastRunAt: Date | null;
  lastBirthdaySweepDate: string | null;
  lastError: string | null;
}

const workerState: WorkerState = {
  timer: null,
  initialTimer: null,
  running: false,
  lastRunAt: null,
  lastBirthdaySweepDate: null,
  lastError: null,
};

export function getAutomationWorkerStatus(): {
  enabled: boolean;
  intervalMs: number;
  running: boolean;
  lastRunAt: Date | null;
  lastBirthdaySweepDate: string | null;
  lastError: string | null;
} {
  return {
    enabled: workerEnabled(),
    intervalMs: workerIntervalMs(),
    running: workerState.running,
    lastRunAt: workerState.lastRunAt,
    lastBirthdaySweepDate: workerState.lastBirthdaySweepDate,
    lastError: workerState.lastError,
  };
}

/** Apaga notificações LIDAS além da retenção configurada (nunca não lidas). */
export async function purgeOldReadNotifications(
  now: Date = new Date(),
): Promise<{ deleted: number; retentionDays: number | null }> {
  const { settings } = await getAutomationSettings(db);
  const days = settings.notificationRetentionDays;
  if (days == null) return { deleted: 0, retentionDays: null };
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  const deleted = await db
    .delete(notificationsTable)
    .where(
      and(
        sql`${notificationsTable.readAt} IS NOT NULL`,
        sql`${notificationsTable.readAt} < ${cutoff}`,
      ),
    )
    .returning({ id: notificationsTable.id });
  return { deleted: deleted.length, retentionDays: days };
}

async function workerTick(): Promise<void> {
  if (workerState.running) return;
  workerState.running = true;
  const now = new Date();
  try {
    // Aniversário: uma vez por dia local (dedupe protege reexecuções).
    const today = localDateOnly(now);
    if (workerState.lastBirthdaySweepDate !== today) {
      await runBirthdaySweep(now);
      await purgeOldReadNotifications(now);
      workerState.lastBirthdaySweepDate = today;
    }
    // Sorteios automáticos vencidos (draw_at) antes da fila, para o aviso
    // da ganhadora enfileirado neste tick já poder ser processado.
    // Import dinâmico: raffle-draw usa helpers daqui (evita ciclo).
    const { runDueRaffleDraws } = await import('./raffle-draw.js');
    await runDueRaffleDraws(now);
    await processMessageQueueOnce(now);
    workerState.lastRunAt = now;
    workerState.lastError = null;
  } catch (err) {
    workerState.lastError = safeErrorMessage(err);
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'automation_worker.tick_failed',
        error: workerState.lastError,
      }),
    );
  } finally {
    workerState.running = false;
  }
}

/** Liga o worker no boot. AUTOMATION_WORKER_ENABLED=false desliga. */
export function startAutomationWorker(): { enabled: boolean; intervalMs: number } {
  const status = { enabled: workerEnabled(), intervalMs: workerIntervalMs() };
  if (!status.enabled || workerState.timer) return status;
  // Primeiro tick após um intervalo (não no ato do boot): evita rajada de
  // envios/varredura durante a subida; execução imediata é pelo endpoint
  // admin POST /api/admin/automations/run.
  workerState.initialTimer = setTimeout(() => void workerTick(), status.intervalMs);
  workerState.initialTimer.unref();
  workerState.timer = setInterval(() => void workerTick(), status.intervalMs);
  workerState.timer.unref();
  return status;
}

export function stopAutomationWorker(): void {
  if (workerState.timer) clearInterval(workerState.timer);
  if (workerState.initialTimer) clearTimeout(workerState.initialTimer);
  workerState.timer = null;
  workerState.initialTimer = null;
}

// ---------------------------------------------------------------------------
// Aniversários
// ---------------------------------------------------------------------------

function parseBirthDate(value: string | Date | null): { y: number; m: number; d: number } | null {
  if (!value) return null;
  const text = value instanceof Date ? value.toISOString().slice(0, 10) : String(value);
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (!match) return null;
  return { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

/** Data da comemoração no ano (29/02 em ano não bissexto = 28/02). */
function occurrenceInYear(birth: { m: number; d: number }, year: number): string {
  const day = birth.m === 2 && birth.d === 29 && !isLeapYear(year) ? 28 : birth.d;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${year}-${pad(birth.m)}-${pad(day)}`;
}

function daysBetweenDateOnly(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = to.split('-').map(Number) as [number, number, number];
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000);
}

/** Consentimento de marketing vigente por cliente (último registro decide). */
export async function marketingConsentMap(
  clientIds: number[],
  executor: DbExecutor = db,
): Promise<Map<number, boolean>> {
  const map = new Map<number, boolean>();
  if (clientIds.length === 0) return map;
  const rows = await executor
    .select()
    .from(consentsTable)
    .where(
      and(eq(consentsTable.kind, 'marketing'), inArray(consentsTable.clientId, clientIds)),
    )
    .orderBy(desc(consentsTable.createdAt), desc(consentsTable.id));
  for (const row of rows) {
    if (!map.has(row.clientId)) {
      map.set(row.clientId, row.granted && row.revokedAt == null);
    }
  }
  return map;
}

export interface BirthdaySweepSummary {
  date: string;
  disabled: boolean;
  totalBirthdays: number;
  queued: number;
  alreadyQueued: number;
  skippedNoConsent: number;
  skippedPreference: number;
  skippedNoContact: number;
  internalNotifications: number;
}

/**
 * Varredura de aniversários do dia (local): enfileira a mensagem
 * promocional só com consentimento de marketing vigente + preferência
 * promocional ligada, e avisa os admins internamente (dedupe por data).
 * `now` injetável p/ testes; dedupe `aniversario:client:<id>:<ano>`.
 */
export async function runBirthdaySweep(
  now: Date = new Date(),
): Promise<BirthdaySweepSummary> {
  const date = localDateOnly(now);
  const summary: BirthdaySweepSummary = {
    date,
    disabled: false,
    totalBirthdays: 0,
    queued: 0,
    alreadyQueued: 0,
    skippedNoConsent: 0,
    skippedPreference: 0,
    skippedNoContact: 0,
    internalNotifications: 0,
  };
  const { settings, salonName } = await getAutomationSettings(db);
  if (!settings.birthday.enabled) {
    summary.disabled = true;
    return summary;
  }
  const year = Number(date.slice(0, 4));
  const clients = await db
    .select()
    .from(clientsTable)
    .where(eq(clientsTable.isActive, true));
  const todays = clients.filter((client) => {
    const birth = parseBirthDate(client.birthDate);
    return birth != null && occurrenceInYear(birth, year) === date;
  });
  summary.totalBirthdays = todays.length;
  if (todays.length === 0) return summary;

  const consentMap = await marketingConsentMap(todays.map((c) => c.id));
  const templates = await loadTemplates(db, ['aniversario']);
  const scheduledAt = (() => {
    const minutes = parseTimeToMinutes(settings.birthday.time) ?? 9 * 60;
    const at = zonedLocalToUtc(date, minutes);
    return at.getTime() > now.getTime() ? at : now;
  })();

  for (const client of todays) {
    if (!consentMap.get(client.id)) {
      summary.skippedNoConsent++;
      continue;
    }
    const prefs =
      client.userId != null
        ? await getNotificationPreferences(db, client.userId)
        : normalizeNotificationPreferences({});
    if (!prefs.promotional.enabled) {
      summary.skippedPreference++;
      continue;
    }
    const choice = await chooseClientChannel(db, client, prefs, 'promocional');
    if (!choice) {
      // Sem contato ou canais promocionais todos desligados.
      const hasContact = Boolean(client.whatsapp || client.phone || client.email);
      if (hasContact) summary.skippedPreference++;
      else summary.skippedNoContact++;
      continue;
    }
    const variables: TemplateVariables = {
      primeiro_nome: firstNameOf(client.name),
      saudacao: greetingFor(scheduledAt),
      data: formatLocalDate(now),
      salao: salonName,
    };
    const { body, subject } = effectiveTemplate(
      'aniversario',
      templates.get('aniversario'),
      variables,
    );
    const inserted = await db
      .insert(messageQueueTable)
      .values({
        channel: choice.channel,
        recipient: choice.recipient,
        templateKey: 'aniversario',
        subject,
        category: 'promocional',
        payload: {
          clientId: client.id,
          birthdayDate: date,
          ...(choice.subscriptionId
            ? { subscriptionId: choice.subscriptionId, userId: client.userId, title: subject }
            : {}),
          ...variables,
        },
        body,
        status: scheduledAt.getTime() > now.getTime() ? 'programada' : 'pendente',
        scheduledAt,
        dedupeKey: `aniversario:client:${client.id}:${year}`,
        clientId: client.id,
      })
      .onConflictDoNothing({ target: messageQueueTable.dedupeKey })
      .returning({ id: messageQueueTable.id });
    if (inserted.length > 0) summary.queued++;
    else summary.alreadyQueued++;
  }

  // Aviso interno aos admins (uma vez por admin por data).
  const admins = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(and(eq(usersTable.role, 'admin'), eq(usersTable.isActive, true)));
  if (admins.length > 0) {
    const existing = await db
      .select({ userId: notificationsTable.userId })
      .from(notificationsTable)
      .where(
        and(
          eq(notificationsTable.kind, 'birthday.today'),
          sql`${notificationsTable.data} ->> 'date' = ${date}`,
          inArray(
            notificationsTable.userId,
            admins.map((a) => a.id),
          ),
        ),
      );
    const alreadyNotified = new Set(existing.map((row) => row.userId));
    const targets = admins.map((a) => a.id).filter((id) => !alreadyNotified.has(id));
    const names = todays.map((c) => c.name).join(', ');
    const created = await createInternalNotifications(db, targets, {
      kind: 'birthday.today',
      title:
        todays.length === 1
          ? 'Aniversariante de hoje 🎉'
          : `${todays.length} aniversariantes hoje 🎉`,
      body: `Hoje é aniversário de: ${names}.`,
      data: { date, clientIds: todays.map((c) => c.id) },
    });
    summary.internalNotifications = created.length;
  }
  return summary;
}

export interface BirthdayEntry {
  clientId: number;
  name: string;
  birthDate: string;
  whatsapp: string | null;
  email: string | null;
  occurrenceDate: string;
  daysUntil: number;
  ageTurning: number;
  hasMarketingConsent: boolean;
  /** Preferência promocional (true = ligada; sem conta, padrão ligado). */
  promotionalEnabled: boolean;
  hasAccount: boolean;
  messageStatus: MessageStatus | null;
  messageId: number | null;
}

/** Aniversariantes de hoje e dos próximos `days` dias (admin). */
export async function listBirthdays(
  days: number,
  now: Date = new Date(),
): Promise<{ today: BirthdayEntry[]; upcoming: BirthdayEntry[] }> {
  const today = localDateOnly(now);
  const year = Number(today.slice(0, 4));
  const clients = await db
    .select()
    .from(clientsTable)
    .where(eq(clientsTable.isActive, true));
  const entries: Array<{ client: (typeof clients)[number]; entry: Omit<BirthdayEntry, 'hasMarketingConsent' | 'promotionalEnabled' | 'messageStatus' | 'messageId'> }> = [];
  for (const client of clients) {
    const birth = parseBirthDate(client.birthDate);
    if (!birth) continue;
    let occurrenceYear = year;
    let occurrence = occurrenceInYear(birth, year);
    if (occurrence < today) {
      occurrenceYear = year + 1;
      occurrence = occurrenceInYear(birth, occurrenceYear);
    }
    const daysUntil = daysBetweenDateOnly(today, occurrence);
    if (daysUntil > days) continue;
    entries.push({
      client,
      entry: {
        clientId: client.id,
        name: client.name,
        birthDate: `${birth.y}-${String(birth.m).padStart(2, '0')}-${String(birth.d).padStart(2, '0')}`,
        whatsapp: client.whatsapp ?? client.phone ?? null,
        email: client.email,
        occurrenceDate: occurrence,
        daysUntil,
        ageTurning: occurrenceYear - birth.y,
        hasAccount: client.userId != null,
      },
    });
  }
  entries.sort(
    (a, b) => a.entry.daysUntil - b.entry.daysUntil || a.entry.name.localeCompare(b.entry.name),
  );
  const consentMap = await marketingConsentMap(entries.map((e) => e.client.id));
  const userIds = entries
    .map((e) => e.client.userId)
    .filter((id): id is number => id != null);
  const prefsMap = await preferencesForUsers(db, userIds);
  const dedupeKeys = entries.map(
    (e) => `aniversario:client:${e.client.id}:${e.entry.occurrenceDate.slice(0, 4)}`,
  );
  const messages =
    dedupeKeys.length > 0
      ? await db
          .select({
            id: messageQueueTable.id,
            dedupeKey: messageQueueTable.dedupeKey,
            status: messageQueueTable.status,
          })
          .from(messageQueueTable)
          .where(inArray(messageQueueTable.dedupeKey, dedupeKeys))
      : [];
  const messageByKey = new Map(messages.map((m) => [m.dedupeKey, m]));

  const full: BirthdayEntry[] = entries.map(({ client, entry }) => {
    const message = messageByKey.get(
      `aniversario:client:${client.id}:${entry.occurrenceDate.slice(0, 4)}`,
    );
    return {
      ...entry,
      hasMarketingConsent: consentMap.get(client.id) ?? false,
      promotionalEnabled:
        client.userId != null
          ? (prefsMap.get(client.userId)?.promotional.enabled ?? true)
          : true,
      messageStatus: message?.status ?? null,
      messageId: message?.id ?? null,
    };
  });
  return {
    today: full.filter((e) => e.daysUntil === 0),
    upcoming: full.filter((e) => e.daysUntil > 0),
  };
}
