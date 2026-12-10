/**
 * LGPD funcional (Fase 8): exportação dos dados da própria titular e
 * exclusão/anonimização da própria conta.
 *
 * Exportação (acesso/portabilidade, art. 18, I e V): JSON legível com as
 * categorias da própria usuária autenticada — conta, ficha de cliente,
 * agendamentos, anamnese, consentimentos, documentos/assinaturas,
 * prontuário, financeiro relacionado, notificações, preferências,
 * mensagens, promoções/sorteios e (se profissional) comissões. Nunca
 * inclui hash de senha, tokens de sessão/reset nem chaves push, nem
 * dados de terceiros (assinatura de outra pessoa vai só como metadado).
 *
 * Exclusão/anonimização (art. 18, VI, com retenção do art. 16):
 * ANONIMIZADO/REMOVIDO — users (nome/e-mail/telefones/nascimento/avatar,
 * senha aleatória, conta inativa), clients (todos os campos pessoais),
 * professionals vinculado, notas de agendamentos, rascunhos de anamnese,
 * fotos/descrições do prontuário, corpo/destinatário das mensagens,
 * notificações, preferências, inscrições push, sessões (revogadas),
 * resets, consentimentos (revogados + IP/UA apagados), descrição de
 * lançamentos financeiros da cliente, motivos de desconto, IP/metadados
 * da própria auditoria, nome no snapshot de sorteios, arquivos próprios.
 * CANCELADO — agendamentos futuros ativos e mensagens programadas.
 * PRESERVADO (obrigação legal/defesa, sem exposição desnecessária) —
 * valores/datas/categorias do financeiro e comissões (contábil/fiscal),
 * documentos assinados com conteúdo/PDF/hash e assinaturas (prova do
 * ato), ficha de anamnese assinada (defesa em eventual reclamação do
 * procedimento), histórico de consentimentos revogados, agendamentos
 * passados (data/serviço/valor, sem notas). O cadastro que liga esses
 * registros à pessoa é anonimizado; o acesso segue restrito ao admin.
 * Ver docs/LGPD-E-PRIVACIDADE.md para prazos e revisão jurídica.
 */
import {
  anamnesisFormsTable,
  appointmentFeesTable,
  appointmentReviewsTable,
  appointmentsTable,
  auditLogsTable,
  beautyRecordsTable,
  clientPackagesTable,
  clientsTable,
  commissionsTable,
  consentsTable,
  db,
  discountApprovalsTable,
  documentsTable,
  filesTable,
  galleryLikesTable,
  galleryPhotosTable,
  financialPaymentsTable,
  financialTransactionsTable,
  messageAttemptsTable,
  messageQueueTable,
  notificationsTable,
  packageUsagesTable,
  passwordResetsTable,
  professionalsTable,
  promotionRedemptionsTable,
  promotionsTable,
  pushSubscriptionsTable,
  raffleEntriesTable,
  rafflesTable,
  servicesTable,
  sessionsTable,
  signaturesTable,
  userPreferencesTable,
  usersTable,
} from '@workspace/db';
import { and, asc, desc, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import { hashPassword, randomToken } from './auth.js';
import { conflict } from './errors.js';

type UserRow = typeof usersTable.$inferSelect;

async function ownClient(userId: number) {
  const [client] = await db
    .select()
    .from(clientsTable)
    .where(eq(clientsTable.userId, userId))
    .limit(1);
  return client ?? null;
}

async function ownProfessional(userId: number) {
  const [professional] = await db
    .select()
    .from(professionalsTable)
    .where(eq(professionalsTable.userId, userId))
    .limit(1);
  return professional ?? null;
}

/** Exportação completa dos dados da própria usuária (sem segredos). */
export async function exportOwnData(user: UserRow) {
  const [client, professional] = await Promise.all([
    ownClient(user.id),
    ownProfessional(user.id),
  ]);
  const clientId = client?.id ?? -1;

  const [
    appointments,
    anamneses,
    consents,
    documents,
    records,
    transactions,
    notifications,
    preferences,
    messages,
    redemptions,
    raffleEntries,
    discountApprovals,
    pushSubscriptions,
    commissions,
    professionalAppointments,
    reviews,
    galleryLikes,
    clientPackages,
    appointmentFees,
  ] = await Promise.all([
    client
      ? db.select().from(appointmentsTable).where(eq(appointmentsTable.clientId, clientId)).orderBy(asc(appointmentsTable.startsAt))
      : Promise.resolve([]),
    client
      ? db.select().from(anamnesisFormsTable).where(eq(anamnesisFormsTable.clientId, clientId)).orderBy(asc(anamnesisFormsTable.id))
      : Promise.resolve([]),
    client
      ? db.select().from(consentsTable).where(eq(consentsTable.clientId, clientId)).orderBy(asc(consentsTable.id))
      : Promise.resolve([]),
    client
      ? db.select().from(documentsTable).where(eq(documentsTable.clientId, clientId)).orderBy(asc(documentsTable.id))
      : Promise.resolve([]),
    client
      ? db.select().from(beautyRecordsTable).where(eq(beautyRecordsTable.clientId, clientId)).orderBy(asc(beautyRecordsTable.id))
      : Promise.resolve([]),
    client
      ? db.select().from(financialTransactionsTable).where(eq(financialTransactionsTable.clientId, clientId)).orderBy(asc(financialTransactionsTable.id))
      : Promise.resolve([]),
    db.select().from(notificationsTable).where(eq(notificationsTable.userId, user.id)).orderBy(desc(notificationsTable.createdAt)),
    db.select().from(userPreferencesTable).where(eq(userPreferencesTable.userId, user.id)).limit(1),
    client
      ? db.select().from(messageQueueTable).where(eq(messageQueueTable.clientId, clientId)).orderBy(asc(messageQueueTable.id))
      : Promise.resolve([]),
    client
      ? db.select().from(promotionRedemptionsTable).where(eq(promotionRedemptionsTable.clientId, clientId))
      : Promise.resolve([]),
    client
      ? db.select().from(raffleEntriesTable).where(eq(raffleEntriesTable.clientId, clientId))
      : Promise.resolve([]),
    client
      ? db.select().from(discountApprovalsTable).where(eq(discountApprovalsTable.clientId, clientId))
      : Promise.resolve([]),
    db.select().from(pushSubscriptionsTable).where(eq(pushSubscriptionsTable.userId, user.id)),
    professional
      ? db.select().from(commissionsTable).where(eq(commissionsTable.professionalId, professional.id)).orderBy(asc(commissionsTable.id))
      : Promise.resolve([]),
    professional
      ? db.select().from(appointmentsTable).where(eq(appointmentsTable.professionalId, professional.id)).orderBy(asc(appointmentsTable.startsAt))
      : Promise.resolve([]),
    client
      ? db.select().from(appointmentReviewsTable).where(eq(appointmentReviewsTable.clientId, clientId)).orderBy(asc(appointmentReviewsTable.id))
      : Promise.resolve([]),
    client
      ? db.select().from(galleryLikesTable).where(eq(galleryLikesTable.clientId, clientId)).orderBy(asc(galleryLikesTable.id))
      : Promise.resolve([]),
    client
      ? db.select().from(clientPackagesTable).where(eq(clientPackagesTable.clientId, clientId)).orderBy(asc(clientPackagesTable.id))
      : Promise.resolve([]),
    client
      ? db.select().from(appointmentFeesTable).where(eq(appointmentFeesTable.clientId, clientId)).orderBy(asc(appointmentFeesTable.id))
      : Promise.resolve([]),
  ]);
  const packageIds = clientPackages.map((cp) => cp.id);
  const packageUsages = packageIds.length
    ? await db.select().from(packageUsagesTable).where(inArray(packageUsagesTable.clientPackageId, packageIds)).orderBy(asc(packageUsagesTable.id))
    : [];

  const serviceIds = [...new Set(appointments.map((a) => a.serviceId))];
  const services = serviceIds.length
    ? await db.select({ id: servicesTable.id, name: servicesTable.name }).from(servicesTable).where(inArray(servicesTable.id, serviceIds))
    : [];
  const serviceName = new Map(services.map((s) => [s.id, s.name]));
  const professionalIds = [...new Set(appointments.map((a) => a.professionalId))];
  const professionals = professionalIds.length
    ? await db.select({ id: professionalsTable.id, name: professionalsTable.name }).from(professionalsTable).where(inArray(professionalsTable.id, professionalIds))
    : [];
  const professionalName = new Map(professionals.map((p) => [p.id, p.name]));

  const documentIds = documents.map((d) => d.id);
  const signatures = documentIds.length
    ? await db.select().from(signaturesTable).where(inArray(signaturesTable.documentId, documentIds)).orderBy(asc(signaturesTable.id))
    : [];
  const transactionIds = transactions.map((t) => t.id);
  const payments = transactionIds.length
    ? await db.select().from(financialPaymentsTable).where(inArray(financialPaymentsTable.transactionId, transactionIds)).orderBy(asc(financialPaymentsTable.id))
    : [];
  const promotionIds = [...new Set(redemptions.map((r) => r.promotionId))];
  const promotions = promotionIds.length
    ? await db.select({ id: promotionsTable.id, name: promotionsTable.name }).from(promotionsTable).where(inArray(promotionsTable.id, promotionIds))
    : [];
  const promotionName = new Map(promotions.map((p) => [p.id, p.name]));

  return {
    format: 'meu-salao-exportacao-lgpd',
    version: 1,
    generatedAt: new Date().toISOString(),
    notice:
      'Exportação dos seus dados pessoais no Erides Souza Estúdio (LGPD, art. 18). ' +
      'Não inclui senha/hash, tokens de sessão nem chaves de push. Guarde este arquivo em local seguro: ele contém dados de saúde da anamnese.',
    conta: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      phone: user.phone,
      whatsapp: user.whatsapp,
      birthDate: user.birthDate,
      avatarUrl: user.avatarUrl,
      isActive: user.isActive,
      lastLoginAt: user.lastLoginAt,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    },
    cliente: client,
    profissional: professional,
    agendamentos: appointments.map((a) => ({
      ...a,
      serviceName: serviceName.get(a.serviceId) ?? null,
      professionalName: professionalName.get(a.professionalId) ?? null,
    })),
    anamneses,
    consentimentos: consents,
    documentos: documents.map((doc) => ({
      ...doc,
      assinaturas: signatures
        .filter((s) => s.documentId === doc.id)
        .map((s) => ({
          id: s.id,
          signerRole: s.signerRole,
          signerName: s.signerName,
          signedAt: s.signedAt,
          termVersion: s.termVersion,
          contentHash: s.contentHash,
          // Imagem só da própria assinatura; a de outra pessoa é dado dela.
          signatureImage: s.signerUserId === user.id ? s.signatureImage : null,
          ip: s.signerUserId === user.id ? s.ip : null,
          userAgent: s.signerUserId === user.id ? s.userAgent : null,
        })),
    })),
    prontuario: records,
    financeiro: transactions.map((t) => ({
      ...t,
      pagamentos: payments.filter((p) => p.transactionId === t.id),
    })),
    notificacoes: notifications,
    preferencias: preferences[0]
      ? { theme: preferences[0].theme, notificationPreferences: preferences[0].notificationPreferences }
      : null,
    mensagens: messages.map((m) => ({
      id: m.id,
      channel: m.channel,
      recipient: m.recipient,
      templateKey: m.templateKey,
      subject: m.subject,
      body: m.body,
      category: m.category,
      status: m.status,
      scheduledAt: m.scheduledAt,
      sentAt: m.sentAt,
      appointmentId: m.appointmentId,
      createdAt: m.createdAt,
    })),
    promocoesUtilizadas: redemptions.map((r) => ({
      ...r,
      promotionName: promotionName.get(r.promotionId) ?? null,
    })),
    sorteiosInscricoes: raffleEntries,
    descontosSolicitados: discountApprovals,
    inscricoesPush: pushSubscriptions.map((p) => ({
      id: p.id,
      endpoint: p.endpoint,
      userAgent: p.userAgent,
      isActive: p.isActive,
      createdAt: p.createdAt,
      // p256dh/auth são chaves do aparelho: nunca exportadas.
    })),
    avaliacoes: reviews,
    galeriaCurtidas: galleryLikes,
    pacotes: clientPackages.map((cp) => ({
      ...cp,
      usos: packageUsages.filter((u) => u.clientPackageId === cp.id),
    })),
    taxas: appointmentFees,
    comissoes: commissions,
    // Agenda como profissional: sem dados pessoais das clientes atendidas.
    agendaComoProfissional: professionalAppointments.map((a) => ({
      id: a.id,
      serviceId: a.serviceId,
      startsAt: a.startsAt,
      endsAt: a.endsAt,
      status: a.status,
      priceCents: a.priceCents,
      completedAt: a.completedAt,
    })),
  };
}

export interface DeleteAccountResult {
  cancelledAppointments: number;
  cancelledMessages: number;
  revokedConsents: number;
  anonymizedClient: boolean;
  anonymizedProfessional: boolean;
}

/**
 * Anonimiza a própria conta em transação. Quem chama já conferiu senha +
 * confirmação textual. Admin único ativo não pode se excluir (travaria o
 * salão sem administração): outro admin precisa existir antes.
 */
export async function deleteOwnAccount(user: UserRow): Promise<DeleteAccountResult> {
  if (user.role === 'admin') {
    const admins = await db
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(and(eq(usersTable.role, 'admin'), eq(usersTable.isActive, true)));
    if (admins.length <= 1) {
      throw conflict(
        'Você é a única administradora ativa: promova outra pessoa a admin antes de excluir a sua conta, para o salão não ficar sem administração.',
      );
    }
  }

  const [client, professional] = await Promise.all([
    ownClient(user.id),
    ownProfessional(user.id),
  ]);
  const now = new Date();
  const randomPasswordHash = await hashPassword(randomToken());
  const result: DeleteAccountResult = {
    cancelledAppointments: 0,
    cancelledMessages: 0,
    revokedConsents: 0,
    anonymizedClient: Boolean(client),
    anonymizedProfessional: Boolean(professional),
  };

  await db.transaction(async (tx) => {
    // Sessões e credenciais morrem primeiro.
    await tx
      .update(sessionsTable)
      .set({ revokedAt: now })
      .where(and(eq(sessionsTable.userId, user.id), isNull(sessionsTable.revokedAt)));
    await tx.delete(passwordResetsTable).where(eq(passwordResetsTable.userId, user.id));
    await tx.delete(pushSubscriptionsTable).where(eq(pushSubscriptionsTable.userId, user.id));
    await tx.delete(notificationsTable).where(eq(notificationsTable.userId, user.id));
    await tx.delete(userPreferencesTable).where(eq(userPreferencesTable.userId, user.id));
    await tx.delete(filesTable).where(eq(filesTable.ownerUserId, user.id));

    if (client) {
      // Agendamentos futuros ativos cancelam; notas pessoais somem de todos.
      const cancelled = await tx
        .update(appointmentsTable)
        .set({
          status: 'cancelado',
          cancelReason: 'Conta excluída pela titular (LGPD)',
          notes: null,
          discountDetails: {},
        })
        .where(
          and(
            eq(appointmentsTable.clientId, client.id),
            inArray(appointmentsTable.status, ['aguardando_confirmacao', 'confirmado']),
            gt(appointmentsTable.startsAt, now),
          ),
        )
        .returning({ id: appointmentsTable.id });
      result.cancelledAppointments += cancelled.length;
      await tx
        .update(appointmentsTable)
        .set({ notes: null, discountDetails: {} })
        .where(eq(appointmentsTable.clientId, client.id));

      // Mensagens: programadas cancelam; corpo/destinatário somem de todas.
      const ownMessages = await tx
        .select({ id: messageQueueTable.id, status: messageQueueTable.status })
        .from(messageQueueTable)
        .where(eq(messageQueueTable.clientId, client.id));
      result.cancelledMessages = ownMessages.filter((m) =>
        ['programada', 'pendente', 'aguardando_configuracao'].includes(m.status),
      ).length;
      if (ownMessages.length > 0) {
        await tx
          .update(messageAttemptsTable)
          .set({ error: null, response: {}, providerMessageId: null })
          .where(
            inArray(
              messageAttemptsTable.messageId,
              ownMessages.map((m) => m.id),
            ),
          );
      }
      await tx
        .update(messageQueueTable)
        .set({
          status: 'cancelada',
          recipient: 'anonimizado',
          subject: null,
          body: null,
          payload: {},
          providerMessageId: null,
          lastError: null,
          lockedAt: null,
          lockedBy: null,
          nextAttemptAt: null,
        })
        .where(
          and(
            eq(messageQueueTable.clientId, client.id),
            inArray(messageQueueTable.status, ['programada', 'pendente', 'aguardando_configuracao']),
          ),
        );
      await tx
        .update(messageQueueTable)
        .set({ recipient: 'anonimizado', subject: null, body: null, payload: {}, providerMessageId: null })
        .where(eq(messageQueueTable.clientId, client.id));

      // Consentimentos revogados; rascunho de anamnese apagado (assinada é
      // preservada pseudonimizada — ver cabeçalho/docs).
      const revoked = await tx
        .update(consentsTable)
        .set({ revokedAt: now, ip: null, userAgent: null })
        .where(and(eq(consentsTable.clientId, client.id), isNull(consentsTable.revokedAt)))
        .returning({ id: consentsTable.id });
      result.revokedConsents = revoked.length;
      await tx
        .update(consentsTable)
        .set({ ip: null, userAgent: null })
        .where(eq(consentsTable.clientId, client.id));
      await tx
        .delete(anamnesisFormsTable)
        .where(
          and(
            eq(anamnesisFormsTable.clientId, client.id),
            eq(anamnesisFormsTable.status, 'rascunho'),
          ),
        );
      // Prontuário: fotos e descrições somem; registro técnico fica.
      await tx
        .update(beautyRecordsTable)
        .set({ title: null, description: null, photos: [] })
        .where(eq(beautyRecordsTable.clientId, client.id));
      // Financeiro preservado em valores; descrição livre anonimizada.
      await tx
        .update(financialTransactionsTable)
        .set({ description: null, reversalReason: null })
        .where(eq(financialTransactionsTable.clientId, client.id));
      await tx
        .update(discountApprovalsTable)
        .set({ reason: null, decisionReason: null })
        .where(eq(discountApprovalsTable.clientId, client.id));
      await tx.delete(raffleEntriesTable).where(eq(raffleEntriesTable.clientId, client.id));
      // Nome fora do snapshot de sorteios já realizados.
      const raffles = await tx.select().from(rafflesTable);
      for (const raffle of raffles) {
        const snapshot = raffle.participantsSnapshot ?? [];
        if (snapshot.some((entry) => entry.clientId === client.id)) {
          await tx
            .update(rafflesTable)
            .set({
              participantsSnapshot: snapshot.map((entry) =>
                entry.clientId === client.id
                  ? { ...entry, clientName: 'Participante anonimizada' }
                  : entry,
              ),
            })
            .where(eq(rafflesTable.id, raffle.id));
        }
      }
      // Satisfação/galeria: comentário some e despublica; foto
      // vinculada sai de circulação (removed); curtidas apagadas.
      await tx
        .update(appointmentReviewsTable)
        .set({
          comment: null,
          publishConsent: false,
          publishIdentity: null,
          published: false,
          publishedAt: null,
        })
        .where(eq(appointmentReviewsTable.clientId, client.id));
      // Fotos da técnica na ficha assinada também somem (só fotos).
      const signedForms = await tx.select().from(anamnesisFormsTable)
        .where(eq(anamnesisFormsTable.clientId, client.id));
      for (const form of signedForms) {
        const technique = (form.technique ?? {}) as Record<string, unknown>;
        if (Array.isArray(technique['fotos']) && technique['fotos'].length > 0) {
          await tx.update(anamnesisFormsTable)
            .set({ technique: { ...technique, fotos: [] } })
            .where(eq(anamnesisFormsTable.id, form.id));
        }
      }
      await tx
        .update(galleryPhotosTable)
        .set({ status: 'removed', caption: null, imageUrl: '', moderatedAt: now })
        .where(eq(galleryPhotosTable.clientId, client.id));
      await tx
        .delete(galleryLikesTable)
        .where(eq(galleryLikesTable.clientId, client.id));
      await tx
        .update(clientsTable)
        .set({
          name: 'Cliente anonimizada',
          birthDate: null,
          phone: null,
          whatsapp: null,
          email: null,
          cpf: null,
          rg: null,
          address: null,
          cep: null,
          city: null,
          state: null,
          occupation: null,
          referredBy: null,
          preferences: {},
          notes: null,
          isActive: false,
        })
        .where(eq(clientsTable.id, client.id));
    }

    if (professional) {
      // Profissional que exclui a conta: cadastro anonimizado/desativado,
      // atendimentos futuros dela cancelados, comissões preservadas.
      const cancelled = await tx
        .update(appointmentsTable)
        .set({ status: 'cancelado', cancelReason: 'Profissional excluiu a conta (LGPD)' })
        .where(
          and(
            eq(appointmentsTable.professionalId, professional.id),
            inArray(appointmentsTable.status, ['aguardando_confirmacao', 'confirmado']),
            gt(appointmentsTable.startsAt, now),
          ),
        )
        .returning({ id: appointmentsTable.id });
      result.cancelledAppointments += cancelled.length;
      await tx
        .update(professionalsTable)
        .set({
          name: 'Profissional anonimizada',
          photoUrl: null,
          phone: null,
          specialties: null,
          notes: null,
          isActive: false,
        })
        .where(eq(professionalsTable.id, professional.id));
    }

    // Mensagens endereçadas aos contatos antigos sem vínculo de cliente.
    const oldContacts = [user.email, user.phone, user.whatsapp, client?.email, client?.phone, client?.whatsapp]
      .filter((v): v is string => Boolean(v));
    if (oldContacts.length > 0) {
      await tx
        .update(messageQueueTable)
        .set({ recipient: 'anonimizado', subject: null, body: null, payload: {}, providerMessageId: null })
        .where(inArray(messageQueueTable.recipient, [...new Set(oldContacts)]));
    }

    // Auditoria própria sem IP/metadados pessoais (ação e data ficam).
    await tx
      .update(auditLogsTable)
      .set({ ip: null, metadata: {} })
      .where(eq(auditLogsTable.userId, user.id));

    await tx
      .update(usersTable)
      .set({
        name: 'Conta excluída',
        email: `excluida+${user.id}@anonimizado.invalid`,
        passwordHash: randomPasswordHash,
        phone: null,
        whatsapp: null,
        birthDate: null,
        avatarUrl: null,
        isActive: false,
        lastLoginAt: null,
      })
      .where(eq(usersTable.id, user.id));
  });

  return result;
}
