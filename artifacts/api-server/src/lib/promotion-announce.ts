/**
 * Aviso imediato de promoção publicada (Fase 8, pedido do Alex):
 * "Toda promoção que tiver avisar todos os clientes em tempo real assim
 * que publicar a promoção. Tanto no app como via WhatsApp."
 *
 * - App (sino): notificação interna `promotion.published` para TODAS as
 *   clientes ativas com conta ativa de papel cliente — sem exigir
 *   consentimento de marketing e sem a preferência promocional bloquear
 *   (é aviso no próprio app). Cliente sem conta conta em skippedNoAccount.
 * - WhatsApp: fila `message_queue` (categoria promocional, template
 *   editável `promocao_nova`) só para clientes ativas com consentimento
 *   de marketing vigente + preferência promocional (enabled+whatsapp) +
 *   WhatsApp válido. Sem credencial, o worker deixa
 *   aguardando_configuracao — nunca "enviada". Revogar o consentimento
 *   depois cancela a enfileirada (cancelPromotionalMessagesForClient +
 *   rechecagem do worker).
 * - Dedupe forte: promotion_announcements UNIQUE(promotion, client,
 *   channel) reivindicado com onConflictDoNothing na transação da
 *   publicação + dedupeKey da fila. Reeditar não reenvia (nem dispara);
 *   desativar/reativar só alcança quem ainda não recebeu; promoção nova
 *   avisa de novo.
 *
 * Contadores (desta operação):
 * eligibleClients = clientes ativas consideradas;
 * whatsappEligibleClients = subconjunto elegível ao WhatsApp;
 * skippedWithoutConsentOrPreferenceOrWhatsapp = eligible - whatsappEligible.
 */
import {
  clientsTable,
  messageQueueTable,
  messageTemplatesTable,
  promotionAnnouncementsTable,
  promotionsTable,
  salonSettingsTable,
  usersTable,
} from '@workspace/db';
import { and, eq, inArray } from 'drizzle-orm';
import type { DbExecutor } from './availability.js';
import {
  DEFAULT_MESSAGE_TEMPLATES,
  createInternalNotifications,
  firstNameOf,
  formatLocalDate,
  marketingConsentMap,
  preferencesForUsers,
  renderTemplate,
} from './automations.js';
import { getChannelsStatus } from './channels.js';
import { normalizePhoneBR } from './validation.js';

type PromotionRow = typeof promotionsTable.$inferSelect;

export interface PromotionAnnouncement {
  triggered: boolean;
  internalNotificationsCreated: number;
  whatsappMessagesQueued: number;
  whatsappAwaitingConfiguration: number;
  eligibleClients: number;
  whatsappEligibleClients: number;
  skippedNoAccount: number;
  skippedWithoutConsentOrPreferenceOrWhatsapp: number;
}

export const NO_ANNOUNCEMENT: PromotionAnnouncement = {
  triggered: false,
  internalNotificationsCreated: 0,
  whatsappMessagesQueued: 0,
  whatsappAwaitingConfiguration: 0,
  eligibleClients: 0,
  whatsappEligibleClients: 0,
  skippedNoAccount: 0,
  skippedWithoutConsentOrPreferenceOrWhatsapp: 0,
};

function cleanRendered(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/\s+([.!?])/g, '$1').trim();
}

/** Dispara o aviso dentro da transação de publicação/ativação. */
export async function announcePromotion(
  tx: DbExecutor,
  promotion: PromotionRow,
): Promise<PromotionAnnouncement> {
  const clients = await tx
    .select()
    .from(clientsTable)
    .where(eq(clientsTable.isActive, true));
  const result: PromotionAnnouncement = {
    ...NO_ANNOUNCEMENT,
    triggered: true,
    eligibleClients: clients.length,
  };
  if (clients.length === 0) return result;

  const userIds = clients.map((c) => c.userId).filter((id): id is number => id != null);
  const users = userIds.length
    ? await tx.select().from(usersTable).where(inArray(usersTable.id, userIds))
    : [];
  const userById = new Map(users.map((u) => [u.id, u]));
  const appClients = clients.filter((client) => {
    const user = client.userId != null ? userById.get(client.userId) : undefined;
    return user != null && user.isActive && user.role === 'client';
  });
  result.skippedNoAccount = clients.length - appClients.length;

  // --- App: reivindica dedupe e cria o sino só para quem é novo. ---
  const claimedInternal: Array<{ clientId: number; userId: number }> = [];
  for (const client of appClients) {
    const [claimed] = await tx
      .insert(promotionAnnouncementsTable)
      .values({ promotionId: promotion.id, clientId: client.id, channel: 'internal' })
      .onConflictDoNothing({
        target: [
          promotionAnnouncementsTable.promotionId,
          promotionAnnouncementsTable.clientId,
          promotionAnnouncementsTable.channel,
        ],
      })
      .returning({ id: promotionAnnouncementsTable.id });
    if (claimed) claimedInternal.push({ clientId: client.id, userId: client.userId as number });
  }
  if (claimedInternal.length > 0) {
    const validade = promotion.endsAt
      ? `Válida até ${formatLocalDate(promotion.endsAt)}.`
      : null;
    const created = await createInternalNotifications(
      tx,
      claimedInternal.map((c) => c.userId),
      {
        kind: 'promotion.published',
        title: `Promoção nova: ${promotion.name}`,
        body: cleanRendered(
          [promotion.description ?? '', validade ?? ''].join(' '),
        ) || promotion.name,
        data: {
          promotionId: promotion.id,
          promotionName: promotion.name,
          endsAt: promotion.endsAt?.toISOString() ?? null,
        },
      },
      // Requisito: todas no app — preferência promocional não bloqueia.
      { critical: true, category: 'promocional' },
    );
    result.internalNotificationsCreated = created.length;
    const notificationByUser = new Map(created.map((n) => [n.userId, n.id]));
    for (const claimed of claimedInternal) {
      const notificationId = notificationByUser.get(claimed.userId);
      if (notificationId != null) {
        await tx
          .update(promotionAnnouncementsTable)
          .set({ notificationId })
          .where(
            and(
              eq(promotionAnnouncementsTable.promotionId, promotion.id),
              eq(promotionAnnouncementsTable.clientId, claimed.clientId),
              eq(promotionAnnouncementsTable.channel, 'internal'),
            ),
          );
      }
    }
  }

  // --- WhatsApp: consentimento + preferência + número válido. ---
  const [consentMap, prefsMap, settingsRows, templateRows] = await Promise.all([
    marketingConsentMap(clients.map((c) => c.id), tx),
    preferencesForUsers(tx, userIds),
    tx.select().from(salonSettingsTable).where(eq(salonSettingsTable.id, 1)).limit(1),
    tx
      .select()
      .from(messageTemplatesTable)
      .where(eq(messageTemplatesTable.key, 'promocao_nova'))
      .limit(1),
  ]);
  const salonName = settingsRows[0]?.salonName ?? 'Erides Souza Estúdio';
  const templateRow = templateRows[0];
  const fallback = DEFAULT_MESSAGE_TEMPLATES.promocao_nova!;
  const templateBody = templateRow?.isActive ? templateRow.body : fallback.body;
  const templateSubject =
    templateRow?.isActive && templateRow.subject ? templateRow.subject : fallback.subject;

  const whatsappEligible = clients.filter((client) => {
    if (!consentMap.get(client.id)) return false;
    const prefs =
      client.userId != null ? prefsMap.get(client.userId) : undefined;
    // Sem conta: preferência padrão é ligada (mesma regra dos lembretes).
    if (prefs && (!prefs.promotional.enabled || !prefs.promotional.whatsapp)) return false;
    const whatsapp = client.whatsapp?.trim() || client.phone?.trim() || '';
    return normalizePhoneBR(whatsapp, true) != null;
  });
  result.whatsappEligibleClients = whatsappEligible.length;
  result.skippedWithoutConsentOrPreferenceOrWhatsapp =
    result.eligibleClients - whatsappEligible.length;

  const whatsappConfigured = getChannelsStatus().whatsapp.configured;
  for (const client of whatsappEligible) {
    const [claimed] = await tx
      .insert(promotionAnnouncementsTable)
      .values({ promotionId: promotion.id, clientId: client.id, channel: 'whatsapp' })
      .onConflictDoNothing({
        target: [
          promotionAnnouncementsTable.promotionId,
          promotionAnnouncementsTable.clientId,
          promotionAnnouncementsTable.channel,
        ],
      })
      .returning({ id: promotionAnnouncementsTable.id });
    if (!claimed) continue;
    const variables = {
      primeiro_nome: firstNameOf(client.name),
      promocao: promotion.name,
      descricao: promotion.description ?? '',
      // Sem endsAt não inventa data: a variável fica vazia e some do texto.
      validade: promotion.endsAt
        ? `Válida até ${formatLocalDate(promotion.endsAt)}.`
        : '',
      salao: salonName,
    };
    const [message] = await tx
      .insert(messageQueueTable)
      .values({
        channel: 'whatsapp',
        recipient: normalizePhoneBR(client.whatsapp?.trim() || client.phone?.trim() || '', true) as string,
        templateKey: 'promocao_nova',
        subject: cleanRendered(renderTemplate(templateSubject, variables)),
        body: cleanRendered(renderTemplate(templateBody, variables)),
        category: 'promocional',
        status: 'pendente',
        scheduledAt: new Date(),
        payload: { promotionId: promotion.id, clientId: client.id, ...variables },
        clientId: client.id,
        dedupeKey: `promocao:${promotion.id}:client:${client.id}:whatsapp`,
      })
      .onConflictDoNothing({ target: messageQueueTable.dedupeKey })
      .returning({ id: messageQueueTable.id });
    if (message) {
      result.whatsappMessagesQueued++;
      if (!whatsappConfigured) result.whatsappAwaitingConfiguration++;
      await tx
        .update(promotionAnnouncementsTable)
        .set({ messageId: message.id })
        .where(eq(promotionAnnouncementsTable.id, claimed.id));
    }
  }

  return result;
}
