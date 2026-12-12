/**
 * Rotas de agenda (Fase 4 — operação): disponibilidade, reserva da cliente,
 * cancelamento/remarcação, agenda do admin, encaixe, máquina de estados e
 * bloqueios. Registrar no app.ts: `app.use('/api', appointmentsRouter)`.
 *
 * Contrato: agendamento serializado = linha completa de `appointments`
 * (incl. snapshots priceCents/durationMinutes/bufferMinutes, lateMinutes,
 * source) + serviceName/professionalName/clientName (mesmo formato das
 * leituras pré-existentes). Datas ISO 8601; `startsAt` sem fuso é
 * interpretado em America/Sao_Paulo, com fuso é respeitado como instante.
 *
 * Anti-conflito: toda escrita que ocupa horário roda em transação com
 * advisory lock (salão + profissional) e RECHECA sobreposição dentro da
 * transação — duas reservas simultâneas no mesmo horário/profissional:
 * exatamente uma grava, a outra recebe 409 (vale com pool > 1 conexão).
 *
 * Desconto (Fase 7): criação aceita promotionId opcional e o backend
 * aplica o maior entre promoção e aniversário (sem acumular), com snapshot
 * e redemption reservada na mesma transação; remarcação/edição revalida,
 * cancelamento libera o uso e conclusão marca utilizada (lib/campaigns.ts).
 *
 * Encaixe (admin, force=true): ignora grade/funcionamento, bloqueios,
 * antecedência mínima, janela máxima e habilitação profissional/serviço.
 * NUNCA ignora conflito com outro atendimento que ocupa a agenda (não
 * existe forceConflict) nem horário no passado.
 */
import { Router } from 'express';
import { z } from 'zod';
import {
  appointmentFeesTable,
  appointmentsTable,
  clientsTable,
  commissionsTable,
  db,
  financialTransactionsTable,
  professionalsTable,
  professionalServicesTable,
  scheduleBlocksTable,
  servicesTable,
  type AppointmentStatus,
} from '@workspace/db';
import { and, asc, count, desc, eq, gt, gte, inArray, isNull, lt, ne, sql, type SQL } from 'drizzle-orm';
import { anamnesisStatusForClient } from '../lib/anamnesis.js';
import {
  cancelPromotionRedemption,
  markPromotionRedemptionUsed,
  resolveAppointmentDiscount,
  revalidateAppointmentDiscount,
  syncPromotionRedemption,
} from '../lib/campaigns.js';
import { logAudit } from '../lib/audit.js';
import {
  addDaysToDateOnly,
  appointmentDurationMinutes,
  assertCatalogBookable,
  assertSlotAvailable,
  getBookingPolicy,
  getDayAvailability,
  getDaysAvailability,
  isValidDateOnly,
  loadEffectiveService,
  localDateOnly,
  lockProfessionalsAgenda,
  lockSalonAgenda,
  OCCUPYING_STATUSES,
  unprocessable,
  zonedLocalToUtc,
  type AppointmentRow,
  type DbExecutor,
} from '../lib/availability.js';
import { asyncHandler, badRequest, forbidden, notFound } from '../lib/errors.js';
import {
  CATEGORY_SERVICOS,
  CATEGORY_SINAIS,
  resolveCommissionRule,
} from '../lib/financial.js';
import {
  cancelAppointmentReminders,
  notifyAppointmentCancelledByClient,
  notifyAppointmentCreated,
  notifyAppointmentRescheduled,
  notifyAppointmentStatusChanged,
  scheduleAppointmentReminders,
  type AppointmentNoticeContext,
} from '../lib/notify.js';
import { ensureReviewInvite } from '../lib/reviews.js';
import {
  currentFeePolicy,
  ensureAppointmentFee,
  feeNoticeForService,
  isLateForFee,
  noticeFromSnapshot,
  serializeFee,
  snapshotFeePolicy,
  waiveAppointmentFee,
  type CancellationPolicyNotice,
} from '../lib/fees.js';
import {
  activeUsageForAppointment,
  debitPackageUsage,
  handlePackageUsageOutcome,
  movePackageUsagePeriod,
  planPackageLink,
  recordPackageReservation,
  releasePackageUsage,
  type PackageDebitResult,
  type PackageLinkPlan,
  type PackageNotice,
} from '../lib/packages.js';
import {
  consentChoicesBodySchema,
  getConsentState,
  recordConsentChoices,
  type ConsentChoices,
} from '../lib/consent.js';
import { clientIp } from '../lib/session.js';
import {
  dateOnlySchema,
  nameSchema,
  optionalEmailSchema,
  optionalWhatsappBrSchema,
  parseBody,
  parseIdParam,
  parseQuery,
  whatsappBrSchema,
} from '../lib/validation.js';
import { authUser, requireAdmin, requireAdminOrProfessional, requireAuth } from '../middlewares/auth.js';
import { enrichAppointments } from './shared.js';

export const appointmentsRouter = Router();

// ---------------------------------------------------------------------------
// Schemas e parsing
// ---------------------------------------------------------------------------

const idSchema = z
  .union([z.number().int().positive(), z.string().regex(/^\d+$/).transform(Number)])
  .refine((value) => Number.isSafeInteger(value) && value > 0, 'Identificador inválido.');

const queryIdSchema = z
  .string()
  .regex(/^\d+$/, 'Identificador inválido.')
  .transform(Number);

const statusSchema = z.enum(
  [
    'aguardando_confirmacao',
    'confirmado',
    'em_andamento',
    'concluido',
    'cancelado',
    'nao_compareceu',
  ],
  { message: 'Status inválido.' },
);

const notesSchema = z.string().trim().max(2000, 'Observação muito longa.').optional().nullable();
const reasonSchema = z.string().trim().max(500, 'Motivo muito longo.').optional().nullable();

/**
 * 'startsAt'/'endsAt': ISO 8601. Com fuso (Z ou ±HH:MM) é o instante exato;
 * sem fuso ('2026-12-15T09:00') é horário local America/Sao_Paulo.
 */
export function parseInstant(value: string, field = 'horário'): Date {
  const raw = value.trim();
  const naive = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(raw);
  if (naive) {
    const [, dateOnly, hh, mm, ss] = naive as unknown as [string, string, string, string, string?];
    if (!isValidDateOnly(dateOnly) || Number(hh) > 23 || Number(mm) > 59) {
      throw badRequest(`Data/hora inválida para ${field}.`);
    }
    const base = zonedLocalToUtc(dateOnly, Number(hh) * 60 + Number(mm));
    return new Date(base.getTime() + Number(ss ?? 0) * 1000);
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  throw badRequest(`Data/hora inválida para ${field} (use ISO 8601).`);
}

const instantSchema = z
  .string({ message: 'Informe a data e o horário.' })
  .trim()
  .min(1, 'Informe a data e o horário.');

// ---------------------------------------------------------------------------
// Serialização e contexto (nomes)
// ---------------------------------------------------------------------------

async function serializeAppointment(row: AppointmentRow) {
  const [enriched] = await enrichAppointments([row]);
  return (
    enriched ?? {
      ...row,
      serviceName: null,
      professionalName: null,
      clientName: null,
      cancellationPolicyNotice: noticeFromSnapshot(row.cancellationPolicySnapshot),
      packageLinked: null,
    }
  );
}

async function serializeAppointments(rows: AppointmentRow[]) {
  const enriched = await enrichAppointments(rows);
  if (rows.length === 0) return enriched;
  const clientIds = [...new Set(rows.map((r) => r.clientId))];
  const clients = await db
    .select({
      id: clientsTable.id,
      phone: clientsTable.phone,
      whatsapp: clientsTable.whatsapp,
    })
    .from(clientsTable)
    .where(inArray(clientsTable.id, clientIds));
  const byId = new Map(clients.map((c) => [c.id, c]));
  return enriched.map((row) => ({
    ...row,
    clientPhone: byId.get(row.clientId)?.phone ?? null,
    clientWhatsapp: byId.get(row.clientId)?.whatsapp ?? null,
  }));
}

async function noticeContext(
  executor: DbExecutor,
  appointment: AppointmentRow,
): Promise<AppointmentNoticeContext> {
  const [client] = await executor
      .select({ name: clientsTable.name })
      .from(clientsTable)
      .where(eq(clientsTable.id, appointment.clientId))
      .limit(1);
  const [professional] = await executor
      .select({ name: professionalsTable.name })
      .from(professionalsTable)
      .where(eq(professionalsTable.id, appointment.professionalId))
      .limit(1);
  const [service] = await executor
      .select({ name: servicesTable.name })
      .from(servicesTable)
      .where(eq(servicesTable.id, appointment.serviceId))
      .limit(1);
  return {
    clientName: client?.name ?? 'Cliente',
    professionalName: professional?.name ?? 'Profissional',
    serviceName: service?.name ?? 'Serviço',
  };
}

async function ownClient(executor: DbExecutor, userId: number) {
  const [client] = await executor
    .select()
    .from(clientsTable)
    .where(eq(clientsTable.userId, userId))
    .limit(1);
  return client ?? null;
}

// ---------------------------------------------------------------------------
// Criação transacional (cliente online e admin/encaixe)
// ---------------------------------------------------------------------------

interface CreateAppointmentInput {
  clientId?: number;
  newClient?: { name: string; phone?: string | null; whatsapp?: string | null; email?: string | null };
  professionalId: number;
  serviceId: number;
  startsAt: Date;
  source: 'cliente' | 'admin' | 'profissional';
  /** Profissional agendando manualmente: cliente existente só se ela já atendeu. */
  restrictClientToProfessionalId?: number;
  status?: 'aguardando_confirmacao' | 'confirmado';
  force?: boolean;
  notes?: string | null;
  lateMinutes?: number | null;
  /** Promoção escolhida (Fase 7); aniversário é avaliado automaticamente. */
  promotionId?: number | null;
  createdBy: number;
  /**
   * Escolhas de consentimento da PRÓPRIA cliente no ato da reserva
   * (source 'cliente' apenas). Admin/profissional nunca registra
   * consentimento em nome dela — campo ignorado p/ source 'admin'.
   */
  consentChoices?: ConsentChoices;
  consentIp?: string | null;
  consentUserAgent?: string | null;
}

interface CreateAppointmentResult {
  appointment: AppointmentRow;
  packageLinked: (PackageLinkPlan & { usageId: number }) | null;
  packageNotice: PackageNotice | null;
  cancellationPolicyNotice: CancellationPolicyNotice | null;
}

async function createAppointment(
  input: CreateAppointmentInput,
): Promise<CreateAppointmentResult> {
  return db.transaction(async (tx) => {
    await lockSalonAgenda(tx);
    await lockProfessionalsAgenda(tx, [input.professionalId]);

    const policy = await getBookingPolicy(tx);
    const effective = await loadEffectiveService(tx, input.serviceId, input.professionalId);
    // Snapshot da taxa de falta/cancelamento tardio vigente AGORA p/
    // este serviço (mostrado no ato do agendamento; mudança posterior
    // da política não altera este agendamento).
    const feeSnapshot = snapshotFeePolicy(
      await currentFeePolicy(tx),
      effective.priceCents,
    );
    assertCatalogBookable(effective, {
      // Encaixe dispensa habilitação só p/ admin; profissional só
      // agenda serviço que ela realiza.
      allowNotEnabled: input.source === 'admin' && input.force === true,
    });

    let clientId = input.clientId;
    let clientName: string;
    let clientJustCreated = false;
    if (input.newClient) {
      // Anti-duplicidade do fluxo manual: se já existe cadastro com o
      // mesmo e-mail (exato, sem caixa), agenda nele em vez de criar
      // outra linha — o histórico fica junto e o vínculo futuro com a
      // conta continua valendo. Sem e-mail, cria cadastro novo.
      const email = input.newClient.email?.trim().toLowerCase() || null;
      const [sameEmail] = email
        ? await tx
            .select()
            .from(clientsTable)
            .where(sql`lower(${clientsTable.email}) = ${email}`)
            .orderBy(asc(clientsTable.id))
            .limit(1)
        : [];
      if (sameEmail) {
        if (!sameEmail.isActive) throw unprocessable('Esta cliente está inativa no cadastro.');
        clientId = sameEmail.id;
        clientName = sameEmail.name;
        const whatsapp = input.newClient.whatsapp ?? input.newClient.phone ?? null;
        if (whatsapp && !sameEmail.whatsapp) {
          await tx
            .update(clientsTable)
            .set({ whatsapp, phone: sameEmail.phone ?? whatsapp })
            .where(eq(clientsTable.id, sameEmail.id));
        }
      } else {
        const [created] = await tx
          .insert(clientsTable)
          .values({
            name: input.newClient.name,
            phone: input.newClient.phone ?? input.newClient.whatsapp ?? null,
            whatsapp: input.newClient.whatsapp ?? input.newClient.phone ?? null,
            email,
          })
          .returning();
        if (!created) throw new Error('insert clients sem retorno');
        clientId = created.id;
        clientName = created.name;
        clientJustCreated = true;
      }
    } else {
      const [client] = await tx
        .select()
        .from(clientsTable)
        .where(eq(clientsTable.id, clientId as number))
        .limit(1);
      if (!client) throw notFound('Cliente não encontrada.');
      if (!client.isActive) throw unprocessable('Esta cliente está inativa no cadastro.');
      clientName = client.name;
    }

    if (input.restrictClientToProfessionalId != null && !clientJustCreated) {
      const [attended] = await tx
        .select({ id: appointmentsTable.id })
        .from(appointmentsTable)
        .where(
          and(
            eq(appointmentsTable.clientId, clientId as number),
            eq(appointmentsTable.professionalId, input.restrictClientToProfessionalId),
          ),
        )
        .limit(1);
      if (!attended) {
        throw forbidden(
          'Você só agenda manualmente para clientes que já atendeu (ou cadastre uma cliente nova). Para outra cliente do salão, peça à administração.',
        );
      }
    }

    // Consentimento persistente no ato da reserva (decisão do Alex):
    // registra as escolhas opcionais da própria cliente na mesma
    // transação; recusar opcionais nunca impede a reserva. Sem
    // escolhas no corpo, nada é registrado (needsConsentPrompt segue
    // true até ela responder uma vez).
    if (input.source === 'cliente' && input.consentChoices) {
      await recordConsentChoices(tx, {
        clientId: clientId as number,
        choices: input.consentChoices,
        source: 'agendamento',
        ip: input.consentIp ?? null,
        userAgent: input.consentUserAgent ?? null,
      });
    }

    await assertSlotAvailable(tx, {
      professionalId: input.professionalId,
      startsAt: input.startsAt,
      durationMinutes: effective.durationMinutes,
      bufferMinutes: effective.bufferMinutes,
      policy,
      force: input.source === 'admin' && input.force === true,
    });

    // Pacote de serviços: se a cliente tem pacote ativo cobrindo o
    // serviço com disponibilidade no período, VINCULA (reserva
    // lógica, lock nas linhas do pacote) sem debitar o saldo — o
    // débito é na conclusão. Horário vinculado nasce sem cobrança
    // avulsa. Sem disponibilidade/vencido/aguardando pagamento:
    // avulso com aviso, nunca bloqueia. Vale p/ reserva da cliente e
    // agendamento manual do admin — sempre pacote da própria cliente.
    const { plan: packagePlan, notice: packageNotice } =
      await planPackageLink(tx, {
        clientId: clientId as number,
        serviceId: input.serviceId,
        startsAt: input.startsAt,
      });

    // Fase 7: melhor desconto elegível (promoção pedida x aniversário,
    // sem acumular — lib/campaigns.ts). Roda na mesma transação/locks:
    // limites de uso são contados e a redemption é reservada atomicamente.
    // Com pacote aplicado não há desconto avulso (sem dupla vantagem).
    const discount = packagePlan
      ? {
          discountCents: 0,
          promotionId: null,
          source: null,
          label: null,
          details: {
            rule: 'pacote_vinculado_sem_desconto_avulso',
            clientPackageId: packagePlan.clientPackageId,
            packageName: packagePlan.packageName,
            allocatedCents: packagePlan.allocatedCents,
            originalPriceCents: effective.priceCents,
          } as Record<string, unknown>,
        }
      : await resolveAppointmentDiscount(tx, {
          clientId: clientId as number,
          serviceId: input.serviceId,
          startsAt: input.startsAt,
          priceCents: effective.priceCents,
          promotionId: input.promotionId ?? null,
        });

    const status =
      input.status ??
      (input.source !== 'cliente'
        ? 'confirmado'
        : policy.autoConfirm
          ? 'confirmado'
          : 'aguardando_confirmacao');
    const [created] = await tx
      .insert(appointmentsTable)
      .values({
        clientId: clientId as number,
        professionalId: input.professionalId,
        serviceId: input.serviceId,
        startsAt: input.startsAt,
        endsAt: new Date(input.startsAt.getTime() + effective.durationMinutes * 60_000),
        status,
        // Vinculado a pacote: preço 0 (receita já entrou na venda do
        // pacote; débito na conclusão); snapshot original em
        // discountDetails p/ fallback avulso se não debitar.
        priceCents: packagePlan ? 0 : effective.priceCents,
        discountCents: discount.discountCents,
        promotionId: discount.promotionId,
        discountSource: packagePlan ? 'pacote' : discount.source,
        discountLabel: packagePlan
          ? `Pacote: ${packagePlan.packageName}`
          : discount.label,
        discountDetails: discount.details,
        durationMinutes: effective.durationMinutes,
        bufferMinutes: effective.bufferMinutes,
        cancellationPolicySnapshot: feeSnapshot,
        lateMinutes: input.lateMinutes ?? null,
        source: input.source,
        notes: input.notes ?? null,
        createdBy: input.createdBy,
      })
      .returning();
    if (!created) throw new Error('insert appointments sem retorno');
    await syncPromotionRedemption(tx, created.id, created.clientId, discount);
    const usage = packagePlan
      ? await recordPackageReservation(tx, packagePlan, created.id, input.serviceId)
      : null;

    const context: AppointmentNoticeContext = {
      clientName,
      professionalName: effective.professional.name,
      serviceName: effective.service.name,
    };
    await notifyAppointmentCreated(tx, created, context, {
      byAdminUserId: input.source === 'admin' ? input.createdBy : undefined,
    });
    await scheduleAppointmentReminders(tx, created, context);
    return {
      appointment: created,
      packageLinked:
        packagePlan && usage ? { ...packagePlan, usageId: usage.id } : null,
      packageNotice,
      cancellationPolicyNotice: noticeFromSnapshot(feeSnapshot),
    };
  });
}

// ---------------------------------------------------------------------------
// Disponibilidade (autenticado, qualquer papel)
// ---------------------------------------------------------------------------

const availabilityQuery = z.object({
  serviceId: queryIdSchema,
  professionalId: queryIdSchema,
  date: dateOnlySchema,
});

appointmentsRouter.get(
  '/availability',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const query = parseQuery(availabilityQuery, req);
    const availability = await getDayAvailability(
      query.serviceId,
      query.professionalId,
      query.date,
    );
    // Aviso da taxa ANTES de confirmar + prévia de vínculo de pacote
    // da própria cliente (reserva lógica só nasce ao agendar; saldo
    // oficial só debita na conclusão).
    const client = await ownClient(db, me.id);
    const packagePreview = client
      ? await planPackageLink(db, {
          clientId: client.id,
          serviceId: query.serviceId,
          startsAt: zonedLocalToUtc(query.date, 12 * 60),
        })
      : { plan: null, notice: null };
    res.json({
      ...availability,
      cancellationPolicyNotice: await feeNoticeForService(
        db,
        availability.priceCents,
      ),
      packageLinked: packagePreview.plan,
      packageNotice: packagePreview.notice,
    });
  }),
);

const availabilityDaysQuery = z.object({
  serviceId: queryIdSchema,
  professionalId: queryIdSchema,
  from: dateOnlySchema,
  to: dateOnlySchema,
});

appointmentsRouter.get(
  '/availability/days',
  requireAuth,
  asyncHandler(async (req, res) => {
    const query = parseQuery(availabilityDaysQuery, req);
    res.json(
      await getDaysAvailability(query.serviceId, query.professionalId, query.from, query.to),
    );
  }),
);

// ---------------------------------------------------------------------------
// Cliente: listar, reservar, cancelar, remarcar (só os próprios)
// ---------------------------------------------------------------------------

const myAppointmentsQuery = z.object({
  filter: z.enum(['proximos', 'historico', 'todos']).optional(),
  scope: z.enum(['proximos', 'historico', 'todos']).optional(),
  status: statusSchema.optional(),
});

appointmentsRouter.get(
  '/me/appointments',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const query = parseQuery(myAppointmentsQuery, req);
    const client = await ownClient(db, me.id);
    // Sem cliente vinculada (ex.: admin): lista vazia — nunca dados de outra.
    if (!client) {
      res.json([]);
      return;
    }
    const filter = query.filter ?? query.scope ?? 'todos';
    const now = new Date();
    const conditions: SQL[] = [eq(appointmentsTable.clientId, client.id)];
    if (query.status) conditions.push(eq(appointmentsTable.status, query.status));
    if (filter === 'proximos') {
      conditions.push(gte(appointmentsTable.startsAt, now));
      // Próximos = ainda vão acontecer (ocupam a agenda).
      conditions.push(inArray(appointmentsTable.status, OCCUPYING_STATUSES));
    }
    let rows = await db
      .select()
      .from(appointmentsTable)
      .where(and(...conditions))
      .orderBy(
        filter === 'proximos'
          ? asc(appointmentsTable.startsAt)
          : desc(appointmentsTable.startsAt),
      );
    if (filter === 'historico') {
      // Histórico = já passou ou status final.
      rows = rows.filter(
        (row) =>
          row.startsAt.getTime() < now.getTime() ||
          row.status === 'concluido' ||
          row.status === 'cancelado' ||
          row.status === 'nao_compareceu',
      );
    }
    res.json(await serializeAppointments(rows));
  }),
);

const bookSchema = z.object({
  serviceId: idSchema,
  professionalId: idSchema,
  startsAt: instantSchema,
  notes: notesSchema,
  promotionId: idSchema.optional().nullable(),
  // Autorizações opcionais respondidas no ato da reserva (uma vez;
  // depois o estado persistente vale e não repergunta).
  consents: consentChoicesBodySchema.optional(),
});

appointmentsRouter.post(
  '/me/appointments',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(bookSchema, req);
    const client = await ownClient(db, me.id);
    if (!client) {
      throw unprocessable(
        'Sua conta ainda não tem cadastro de cliente vinculado. Fale com o salão para agendar.',
      );
    }
    const { appointment: created, packageLinked, packageNotice, cancellationPolicyNotice } =
      await createAppointment({
      clientId: client.id,
      professionalId: body.professionalId,
      serviceId: body.serviceId,
      startsAt: parseInstant(body.startsAt),
      source: 'cliente',
      notes: body.notes ?? null,
      promotionId: body.promotionId ?? null,
      createdBy: me.id,
      consentChoices: body.consents,
      consentIp: clientIp(req),
      consentUserAgent: req.get('user-agent')?.slice(0, 512) ?? null,
    });
    await logAudit({
      userId: me.id,
      action: 'appointment.create',
      entity: 'appointments',
      entityId: created.id,
      metadata: { source: 'cliente', status: created.status },
      ip: clientIp(req),
    });
    const anamnesis = await anamnesisStatusForClient(db, created.clientId);
    const consentState = await getConsentState(db, created.clientId);
    res.status(201).json({
      ...(await serializeAppointment(created)),
      anamnesis: {
        hasValid: anamnesis.hasValid,
        expired: anamnesis.expired,
        signedAt: anamnesis.signedAt,
        validUntil: anamnesis.validUntil,
      },
      consentState,
      needsConsentPrompt: consentState.needsConsentPrompt,
      packageLinked,
      packageNotice,
      cancellationPolicyNotice,
    });
  }),
);

/** Busca agendamento da própria cliente ou 404 (não vaza existência). */
async function ownAppointmentOr404(
  executor: DbExecutor,
  appointmentId: number,
  clientId: number,
  forUpdate = false,
): Promise<AppointmentRow> {
  const query = executor
    .select()
    .from(appointmentsTable)
    .where(
      and(eq(appointmentsTable.id, appointmentId), eq(appointmentsTable.clientId, clientId)),
    )
    .limit(1);
  const [row] = forUpdate ? await query.for('update') : await query;
  if (!row) throw notFound('Agendamento não encontrado.');
  return row;
}

const cancelSchema = z.object({ reason: reasonSchema, cancelReason: reasonSchema });

appointmentsRouter.post(
  '/me/appointments/:id/cancel',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const body = parseBody(cancelSchema, req);
    const client = await ownClient(db, me.id);
    if (!client) throw notFound('Agendamento não encontrado.');
    const existing = await ownAppointmentOr404(db, id, client.id);

    const updated = await db.transaction(async (tx) => {
      await lockSalonAgenda(tx);
      await lockProfessionalsAgenda(tx, [existing.professionalId]);
      const current = await ownAppointmentOr404(tx, id, client.id, true);
      if (current.status !== 'aguardando_confirmacao' && current.status !== 'confirmado') {
        throw unprocessable(
          current.status === 'cancelado'
            ? 'Este agendamento já está cancelado.'
            : 'Este agendamento não pode mais ser cancelado por aqui. Fale com o salão.',
        );
      }
      const policy = await getBookingPolicy(tx);
      const now = new Date();
      if (current.startsAt.getTime() <= now.getTime()) {
        throw unprocessable('Este horário já passou e não pode ser cancelado.');
      }
      const snapshot = current.cancellationPolicySnapshot;
      const feeCoversLateCancel = Boolean(
        snapshot?.enabled &&
          snapshot.feeCents > 0 &&
          snapshot.appliesTo.includes('late_cancel'),
      );
      if (
        current.startsAt.getTime() - now.getTime() <
          policy.cancelMinHours * 60 * 60 * 1000 &&
        !feeCoversLateCancel
      ) {
        throw unprocessable(
          `Cancelamento online só até ${policy.cancelMinHours}h antes do horário. Fale com o salão para cancelar.`,
        );
      }
      const [row] = await tx
        .update(appointmentsTable)
        .set({
          status: 'cancelado',
          cancelReason: body.reason ?? body.cancelReason ?? current.cancelReason,
        })
        .where(eq(appointmentsTable.id, id))
        .returning();
      if (!row) throw notFound('Agendamento não encontrado.');
      await cancelPromotionRedemption(tx, id);
      // Cancelamento nunca debita pacote: libera a reserva lógica.
      await handlePackageUsageOutcome(tx, row, 'cancelado');
      const context = await noticeContext(tx, row);
      // Taxa só se tardio pela antecedência do snapshot; cedo, nada.
      const fee = isLateForFee(current.cancellationPolicySnapshot, current.startsAt, now)
        ? await ensureAppointmentFee(tx, {
            appointment: row,
            event: 'late_cancel',
            serviceName: context.serviceName,
            clientName: context.clientName,
            createdBy: me.id,
          })
        : null;
      await cancelAppointmentReminders(tx, id);
      await notifyAppointmentCancelledByClient(tx, row, context);
      return { row, fee: fee?.fee ?? null };
    });

    await logAudit({
      userId: me.id,
      action: 'appointment.cancel',
      entity: 'appointments',
      entityId: id,
      metadata: {
        by: 'cliente',
        fromStatus: existing.status,
        feeId: updated.fee?.id ?? null,
        feeCents: updated.fee?.amountCents ?? null,
      },
      ip: clientIp(req),
    });
    res.json({
      ...(await serializeAppointment(updated.row)),
      fee: updated.fee ? serializeFee(updated.fee) : null,
    });
  }),
);

const rescheduleSchema = z.object({ startsAt: instantSchema });

appointmentsRouter.post(
  '/me/appointments/:id/reschedule',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const body = parseBody(rescheduleSchema, req);
    const newStartsAt = parseInstant(body.startsAt, 'novo horário');
    const client = await ownClient(db, me.id);
    if (!client) throw notFound('Agendamento não encontrado.');
    const existing = await ownAppointmentOr404(db, id, client.id);

    const updated = await db.transaction(async (tx) => {
      await lockSalonAgenda(tx);
      await lockProfessionalsAgenda(tx, [existing.professionalId]);
      const current = await ownAppointmentOr404(tx, id, client.id, true);
      if (current.status !== 'aguardando_confirmacao' && current.status !== 'confirmado') {
        throw unprocessable(
          'Este agendamento não pode ser remarcado por aqui. Fale com o salão.',
        );
      }
      const policy = await getBookingPolicy(tx);
      const now = new Date();
      const snapshot = current.cancellationPolicySnapshot;
      const feeCoversLateReschedule = Boolean(
        snapshot?.enabled &&
          snapshot.feeCents > 0 &&
          snapshot.appliesTo.includes('late_reschedule'),
      );
      if (
        current.startsAt.getTime() - now.getTime() <
          policy.rescheduleMinHours * 60 * 60 * 1000 &&
        !feeCoversLateReschedule
      ) {
        throw unprocessable(
          `Remarcação online só até ${policy.rescheduleMinHours}h antes do horário atual. Fale com o salão para remarcar.`,
        );
      }
      const durationMinutes = appointmentDurationMinutes(current);
      await assertSlotAvailable(tx, {
        professionalId: current.professionalId,
        startsAt: newStartsAt,
        durationMinutes,
        bufferMinutes: current.bufferMinutes,
        policy,
        ignoreAppointmentId: id,
        now,
      });
      // Pacote vinculado: remarcação mantém o vínculo sem debitar
      // (period_key acompanha a nova data) e não revalida desconto
      // avulso por cima do preço zero do pacote.
      const packageUsage = await activeUsageForAppointment(tx, id);
      // Fase 7: revalida promoção/aniversário na nova data. Se ficou
      // inelegível, o desconto sai (redemption cancelada) e o retorno já
      // traz preço/desconto novos — nunca muda em silêncio.
      const discount = packageUsage
        ? {
            discountCents: current.discountCents,
            promotionId: current.promotionId,
            source: current.discountSource,
            label: current.discountLabel,
            details: current.discountDetails as Record<string, unknown>,
            changed: false,
            removedReason: null,
          }
        : await revalidateAppointmentDiscount(tx, current, {
            startsAt: newStartsAt,
            serviceId: current.serviceId,
            priceCents: current.priceCents,
          });
      const [row] = await tx
        .update(appointmentsTable)
        .set({
          startsAt: newStartsAt,
          endsAt: new Date(newStartsAt.getTime() + durationMinutes * 60_000),
          discountCents: discount.discountCents,
          promotionId: discount.promotionId,
          discountSource: discount.source,
          discountLabel: discount.label,
          discountDetails: discount.details,
        })
        .where(eq(appointmentsTable.id, id))
        .returning();
      if (!row) throw notFound('Agendamento não encontrado.');
      await movePackageUsagePeriod(tx, id, newStartsAt);
      const context = await noticeContext(tx, row);
      const fee = isLateForFee(current.cancellationPolicySnapshot, current.startsAt, now)
        ? await ensureAppointmentFee(tx, {
            appointment: row,
            event: 'late_reschedule',
            serviceName: context.serviceName,
            clientName: context.clientName,
            createdBy: me.id,
          })
        : null;
      await cancelAppointmentReminders(tx, id);
      await scheduleAppointmentReminders(tx, row, context, now);
      await notifyAppointmentRescheduled(tx, row, context, current.startsAt);
      return { row, previousStartsAt: current.startsAt, discount, fee: fee?.fee ?? null };
    });

    await logAudit({
      userId: me.id,
      action: 'appointment.reschedule',
      entity: 'appointments',
      entityId: id,
      metadata: {
        by: 'cliente',
        from: updated.previousStartsAt.toISOString(),
        to: updated.row.startsAt.toISOString(),
        discountChanged: updated.discount.changed,
        discountSource: updated.row.discountSource,
        discountCents: updated.row.discountCents,
        discountRemovedReason: updated.discount.removedReason,
      },
      ip: clientIp(req),
    });
    res.json({
      ...(await serializeAppointment(updated.row)),
      fee: updated.fee ? serializeFee(updated.fee) : null,
    });
  }),
);

// ---------------------------------------------------------------------------
// Admin: agenda (dia/semana/mês) e criação manual/encaixe
// ---------------------------------------------------------------------------

function parseRangeBound(value: string, kind: 'from' | 'to'): Date {
  if (isValidDateOnly(value)) {
    // Data pura: 'from' = início do dia local; 'to' = dia inteiro incluído.
    return kind === 'from'
      ? zonedLocalToUtc(value, 0)
      : zonedLocalToUtc(addDaysToDateOnly(value, 1), 0);
  }
  return parseInstant(value, kind === 'from' ? 'início do período' : 'fim do período');
}

const agendaQuery = z.object({
  from: z.string().trim().min(1).optional(),
  to: z.string().trim().min(1).optional(),
  professionalId: queryIdSchema.optional(),
  serviceId: queryIdSchema.optional(),
  clientId: queryIdSchema.optional(),
  status: statusSchema.optional(),
  limit: z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .refine((v) => v >= 1 && v <= 2000, 'Limite inválido (1–2000).')
    .optional(),
});

appointmentsRouter.get(
  '/admin/agenda',
  ...requireAdminOrProfessional,
  asyncHandler(async (req, res) => {
    const query = parseQuery(agendaQuery, req);
    const today = localDateOnly(new Date());
    const from = parseRangeBound(query.from ?? query.to ?? today, 'from');
    const to = parseRangeBound(query.to ?? query.from ?? today, 'to');
    if (from.getTime() >= to.getTime()) {
      throw badRequest('Período inválido: o início deve ser anterior ao fim.');
    }
    if (to.getTime() - from.getTime() > 186 * 24 * 60 * 60 * 1000) {
      throw badRequest('Período muito longo: no máximo 186 dias por consulta.');
    }
    const conditions: SQL[] = [
      gte(appointmentsTable.startsAt, from),
      lt(appointmentsTable.startsAt, to),
    ];
    // Profissional só enxerga a agenda dela, peça o que pedir.
    const scopedProfessionalId =
      req.authUser?.role === 'professional' ? req.linkedProfessional?.id : query.professionalId;
    if (scopedProfessionalId !== undefined) {
      conditions.push(eq(appointmentsTable.professionalId, scopedProfessionalId));
    }
    if (query.serviceId !== undefined) {
      conditions.push(eq(appointmentsTable.serviceId, query.serviceId));
    }
    if (query.clientId !== undefined) {
      conditions.push(eq(appointmentsTable.clientId, query.clientId));
    }
    if (query.status) conditions.push(eq(appointmentsTable.status, query.status));
    const rows = await db
      .select()
      .from(appointmentsTable)
      .where(and(...conditions))
      .orderBy(asc(appointmentsTable.startsAt), asc(appointmentsTable.id))
      .limit(query.limit ?? 2000);
    res.json(await serializeAppointments(rows));
  }),
);

const adminCreateSchema = z
  .object({
    clientId: idSchema.optional(),
    // Cliente nova criada no fluxo manual: nome + WhatsApp são o
    // mínimo (validação BR real, normalizado p/ dígitos); e-mail é
    // opcional e é a chave do vínculo futuro — se ela se cadastrar
    // depois com esse e-mail, a conta herda este histórico.
    newClient: z
      .object({
        name: nameSchema,
        phone: optionalWhatsappBrSchema,
        whatsapp: whatsappBrSchema,
        email: optionalEmailSchema,
      })
      .optional(),
    professionalId: idSchema,
    serviceId: idSchema,
    startsAt: instantSchema,
    notes: notesSchema,
    lateMinutes: z.number().int().min(0).max(1440).optional().nullable(),
    status: z.enum(['aguardando_confirmacao', 'confirmado']).optional(),
    force: z.boolean().optional(),
    promotionId: idSchema.optional().nullable(),
  })
  .refine((value) => (value.clientId != null) !== (value.newClient != null), {
    message: 'Informe clientId (cliente cadastrada) ou newClient (cliente sem conta), não os dois.',
  });

appointmentsRouter.post(
  '/admin/appointments',
  ...requireAdminOrProfessional,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(adminCreateSchema, req);
    const isProfessional = me.role === 'professional';
    if (isProfessional) {
      // Agendamento manual da profissional: só na agenda dela, sem
      // promoção/desconto por conta própria (isso é do admin).
      if (!req.linkedProfessional || body.professionalId !== req.linkedProfessional.id) {
        throw forbidden('Você só pode agendar manualmente na sua própria agenda.');
      }
      if (body.promotionId != null) {
        throw forbidden('Promoção no agendamento manual é só com a administração.');
      }
      if (body.force === true) {
        throw forbidden('Encaixe forçado (force) é só com a administração.');
      }
    }
    const { appointment: created, packageLinked, packageNotice, cancellationPolicyNotice } =
      await createAppointment({
      clientId: body.clientId,
      newClient: body.newClient,
      professionalId: body.professionalId,
      serviceId: body.serviceId,
      startsAt: parseInstant(body.startsAt),
      source: isProfessional ? 'profissional' : 'admin',
      restrictClientToProfessionalId: isProfessional
        ? req.linkedProfessional?.id
        : undefined,
      status: body.status,
      force: body.force === true,
      notes: body.notes ?? null,
      lateMinutes: body.lateMinutes ?? null,
      promotionId: body.promotionId ?? null,
      createdBy: me.id,
      // Sem consentChoices: admin nunca registra consentimento em
      // nome da cliente (fica pendente p/ ela responder).
    });
    await logAudit({
      userId: me.id,
      action: 'appointment.create',
      entity: 'appointments',
      entityId: created.id,
      metadata: {
        source: isProfessional ? 'profissional' : 'admin',
        force: body.force === true,
        newClient: body.newClient != null,
        status: created.status,
      },
      ip: clientIp(req),
    });
    const anamnesis = await anamnesisStatusForClient(db, created.clientId);
    res.status(201).json({
      ...(await serializeAppointment(created)),
      anamnesis: {
        hasValid: anamnesis.hasValid,
        expired: anamnesis.expired,
        signedAt: anamnesis.signedAt,
        validUntil: anamnesis.validUntil,
      },
      packageLinked,
      packageNotice,
      cancellationPolicyNotice,
    });
  }),
);

// ---------------------------------------------------------------------------
// Admin: editar/remarcar e máquina de estados
// ---------------------------------------------------------------------------

const adminPatchSchema = z
  .object({
    startsAt: instantSchema.optional(),
    professionalId: idSchema.optional(),
    serviceId: idSchema.optional(),
    notes: notesSchema,
    lateMinutes: z.number().int().min(0).max(1440).optional().nullable(),
    priceCents: z.number().int().min(0).max(100_000_000).optional().nullable(),
    discountCents: z.number().int().min(0).max(100_000_000).optional(),
    promotionId: idSchema.optional().nullable(),
    force: z.boolean().optional(),
  })
  .refine(
    (value) =>
      value.startsAt !== undefined ||
      value.professionalId !== undefined ||
      value.serviceId !== undefined ||
      value.notes !== undefined ||
      value.lateMinutes !== undefined ||
      value.priceCents !== undefined ||
      value.discountCents !== undefined ||
      value.promotionId !== undefined,
    'Nada para atualizar.',
  );

async function appointmentOr404(
  executor: DbExecutor,
  id: number,
  forUpdate = false,
): Promise<AppointmentRow> {
  const query = executor
    .select()
    .from(appointmentsTable)
    .where(eq(appointmentsTable.id, id))
    .limit(1);
  const [row] = forUpdate ? await query.for('update') : await query;
  if (!row) throw notFound('Agendamento não encontrado.');
  return row;
}

appointmentsRouter.patch(
  '/admin/appointments/:id',
  ...requireAdminOrProfessional,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const body = parseBody(adminPatchSchema, req);
    const existing = await appointmentOr404(db, id);
    if (me.role === 'professional') {
      if (!req.linkedProfessional || existing.professionalId !== req.linkedProfessional.id) {
        throw notFound('Agendamento não encontrado.');
      }
      if (
        (body.professionalId !== undefined &&
          body.professionalId !== req.linkedProfessional.id) ||
        body.priceCents !== undefined ||
        body.discountCents !== undefined ||
        body.promotionId !== undefined ||
        body.force === true
      ) {
        throw forbidden(
          'Na sua agenda você remarca e anota; preço, desconto, encaixe forçado e troca de profissional são da administração.',
        );
      }
    }
    const targetProfessionalId = body.professionalId ?? existing.professionalId;

    const result = await db.transaction(async (tx) => {
      await lockSalonAgenda(tx);
      await lockProfessionalsAgenda(tx, [existing.professionalId, targetProfessionalId]);
      const current = await appointmentOr404(tx, id, true);

      const newStartsAt = body.startsAt ? parseInstant(body.startsAt) : current.startsAt;
      const newProfessionalId = body.professionalId ?? current.professionalId;
      const newServiceId = body.serviceId ?? current.serviceId;
      const scheduleChanged =
        newStartsAt.getTime() !== current.startsAt.getTime() ||
        newProfessionalId !== current.professionalId ||
        newServiceId !== current.serviceId;

      if (scheduleChanged && !OCCUPYING_STATUSES.includes(current.status)) {
        throw unprocessable(
          'Agendamento finalizado/cancelado não pode ser remarcado nem trocar de profissional/serviço.',
        );
      }

      // Snapshot só recalcula se o SERVIÇO mudar (preço/duração/buffer do
      // novo serviço, com override da profissional destino). Trocar só a
      // profissional mantém o snapshot combinado com a cliente.
      let priceCents = body.priceCents !== undefined ? body.priceCents : current.priceCents;
      let durationMinutes = appointmentDurationMinutes(current);
      let bufferMinutes = current.bufferMinutes;
      if (newServiceId !== current.serviceId) {
        const effective = await loadEffectiveService(tx, newServiceId, newProfessionalId);
        assertCatalogBookable(effective, { allowNotEnabled: body.force === true });
        if (body.priceCents === undefined) priceCents = effective.priceCents;
        durationMinutes = effective.durationMinutes;
        bufferMinutes = effective.bufferMinutes;
      } else if (newProfessionalId !== current.professionalId) {
        const effective = await loadEffectiveService(tx, newServiceId, newProfessionalId);
        assertCatalogBookable(effective, { allowNotEnabled: body.force === true });
      }

      if (scheduleChanged) {
        const policy = await getBookingPolicy(tx);
      await assertSlotAvailable(tx, {
          professionalId: newProfessionalId,
          startsAt: newStartsAt,
          durationMinutes,
          bufferMinutes,
          policy,
          ignoreAppointmentId: id,
          force: body.force === true,
        });
      }

      // Fase 7 — desconto na edição:
      // - discountCents explícito = desconto MANUAL do admin: substitui o
      //   automático, cancela a redemption (libera uso) e é limitado ao
      //   preço quando ele é conhecido;
      // - promotionId explícito = troca/remove a promoção e reavalia
      //   (inelegível => 422, escolha explícita);
      // - remarcação/troca de serviço/mudança de preço revalida promoção e
      //   aniversário na nova data/preço (inelegível remove e registra);
      //   desconto aprovado/manual é mantido (só limitado ao novo preço).
      // Edição só de notas/atraso não mexe no desconto.
      // Pacote vinculado (reserva lógica): trocar o serviço libera o
      // vínculo antigo e tenta vincular pacote do novo serviço da
      // mesma cliente; manter o serviço mantém o vínculo sem debitar
      // (preço/desconto avulso não se mexem por cima do pacote).
      const packageUsage = await activeUsageForAppointment(tx, id);
      let packagePlan: PackageLinkPlan | null = null;
      let packageNotice: PackageNotice | null = null;
      let feeSnapshot = current.cancellationPolicySnapshot;
      let packageOriginalPriceCents: number | null = null;
      if (packageUsage?.status === 'reservada' && newServiceId !== current.serviceId) {
        await releasePackageUsage(tx, id, 'troca_de_servico');
        const planned = await planPackageLink(tx, {
          clientId: current.clientId,
          serviceId: newServiceId,
          startsAt: newStartsAt,
        });
        packagePlan = planned.plan;
        packageNotice = planned.notice;
        if (packagePlan) priceCents = 0;
        // Troca de serviço é novo acordo: recaptura o snapshot da taxa
        // p/ o novo serviço/preço (política vigente agora).
        feeSnapshot = snapshotFeePolicy(
          await currentFeePolicy(tx),
          body.priceCents !== undefined ? body.priceCents : priceCents === 0 && packagePlan ? null : priceCents,
        );
        if (packagePlan) {
          // Percentual incide sobre o preço avulso do novo serviço.
          const effective = await loadEffectiveService(tx, newServiceId, newProfessionalId);
          packageOriginalPriceCents = effective.priceCents;
          feeSnapshot = snapshotFeePolicy(await currentFeePolicy(tx), effective.priceCents);
        }
      } else if (packageUsage) {
        if (
          body.priceCents !== undefined ||
          body.discountCents !== undefined ||
          body.promotionId !== undefined
        ) {
          throw unprocessable(
            'Agendamento vinculado a pacote: preço/desconto avulso não pode ser alterado sem desvincular o pacote (cancele e reagende, ou troque o serviço).',
          );
        }
      }
      const packageKept = Boolean(packageUsage && !packagePlan && newServiceId === current.serviceId);

      const priceChanged = priceCents !== current.priceCents;
      let discountSet: {
        discountCents: number;
        promotionId: number | null;
        discountSource: string | null;
        discountLabel: string | null;
        discountDetails: Record<string, unknown>;
      } | null = null;
      if (packagePlan) {
        discountSet = {
          discountCents: 0,
          promotionId: null,
          discountSource: 'pacote',
          discountLabel: `Pacote: ${packagePlan.packageName}`,
          discountDetails: {
            rule: 'pacote_vinculado_sem_desconto_avulso',
            clientPackageId: packagePlan.clientPackageId,
            packageName: packagePlan.packageName,
            allocatedCents: packagePlan.allocatedCents,
            originalPriceCents: packageOriginalPriceCents,
          },
        };
      } else if (packageKept) {
        discountSet = null;
      } else if (body.discountCents !== undefined) {
        const manualDiscount =
          priceCents == null
            ? body.discountCents
            : Math.min(body.discountCents, Math.max(0, priceCents));
        await cancelPromotionRedemption(tx, id);
        discountSet = {
          discountCents: manualDiscount,
          promotionId: null,
          discountSource: manualDiscount > 0 ? 'manual' : null,
          discountLabel: manualDiscount > 0 ? 'Desconto manual' : null,
          discountDetails: {
            rule: 'desconto_manual_admin',
            priceCents,
            discountCents: manualDiscount,
            finalCents: priceCents == null ? null : priceCents - manualDiscount,
            previous: {
              source: current.discountSource ?? null,
              label: current.discountLabel ?? null,
              discountCents: current.discountCents,
              promotionId: current.promotionId ?? null,
            },
            evaluatedAt: new Date().toISOString(),
          },
        };
      } else if (scheduleChanged || priceChanged || body.promotionId !== undefined) {
        const discount = await revalidateAppointmentDiscount(
          tx,
          current,
          { startsAt: newStartsAt, serviceId: newServiceId, priceCents },
          body.promotionId !== undefined
            ? { promotionIdOverride: body.promotionId }
            : {},
        );
        discountSet = {
          discountCents: discount.discountCents,
          promotionId: discount.promotionId,
          discountSource: discount.source,
          discountLabel: discount.label,
          discountDetails: discount.details,
        };
      }

      const [row] = await tx
        .update(appointmentsTable)
        .set({
          startsAt: newStartsAt,
          endsAt: new Date(newStartsAt.getTime() + durationMinutes * 60_000),
          professionalId: newProfessionalId,
          serviceId: newServiceId,
          priceCents,
          durationMinutes,
          bufferMinutes,
          cancellationPolicySnapshot: feeSnapshot,
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
          ...(body.lateMinutes !== undefined ? { lateMinutes: body.lateMinutes } : {}),
          ...(discountSet ?? {}),
        })
        .where(eq(appointmentsTable.id, id))
        .returning();
      if (!row) throw notFound('Agendamento não encontrado.');
      const usage = packagePlan
        ? await recordPackageReservation(tx, packagePlan, id, newServiceId)
        : null;
      if (packageKept) await movePackageUsagePeriod(tx, id, newStartsAt);
      let fee = null;
      if (scheduleChanged) {
        const context = await noticeContext(tx, row);
        // Remarcação tardia pelo admin também lança a taxa do snapshot.
        if (
          newStartsAt.getTime() !== current.startsAt.getTime() &&
          isLateForFee(current.cancellationPolicySnapshot, current.startsAt)
        ) {
          fee = await ensureAppointmentFee(tx, {
            appointment: { ...row, cancellationPolicySnapshot: current.cancellationPolicySnapshot },
            event: 'late_reschedule',
            serviceName: context.serviceName,
            clientName: context.clientName,
            createdBy: me.id,
          });
        }
        await cancelAppointmentReminders(tx, id);
        await scheduleAppointmentReminders(tx, row, context);
        await notifyAppointmentRescheduled(tx, row, context, current.startsAt, {
          byAdmin: true,
        });
      }
      return {
        row,
        previous: current,
        scheduleChanged,
        packageLinked:
          packagePlan && usage ? { ...packagePlan, usageId: usage.id } : null,
        packageNotice,
        fee: fee?.fee ?? null,
      };
    });

    await logAudit({
      userId: me.id,
      action: 'appointment.update',
      entity: 'appointments',
      entityId: id,
      metadata: {
        fields: Object.keys(body),
        force: body.force === true,
        from: {
          startsAt: result.previous.startsAt.toISOString(),
          professionalId: result.previous.professionalId,
          serviceId: result.previous.serviceId,
        },
        to: {
          startsAt: result.row.startsAt.toISOString(),
          professionalId: result.row.professionalId,
          serviceId: result.row.serviceId,
        },
      },
      ip: clientIp(req),
    });
    res.json({
      ...(await serializeAppointment(result.row)),
      packageLinked: result.packageLinked ?? (await serializeAppointment(result.row)).packageLinked,
      packageNotice: result.packageNotice,
      fee: result.fee ? serializeFee(result.fee) : null,
    });
  }),
);

/** Máquina de estados: finais não têm saída (mesmo status = idempotente). */
const ALLOWED_TRANSITIONS: Record<AppointmentStatus, AppointmentStatus[]> = {
  aguardando_confirmacao: ['confirmado', 'cancelado'],
  confirmado: ['em_andamento', 'cancelado', 'nao_compareceu'],
  em_andamento: ['concluido', 'cancelado'],
  concluido: [],
  cancelado: [],
  nao_compareceu: [],
};

const STATUS_LABEL: Record<AppointmentStatus, string> = {
  aguardando_confirmacao: 'aguardando confirmação',
  confirmado: 'confirmado',
  em_andamento: 'em andamento',
  concluido: 'concluído',
  cancelado: 'cancelado',
  nao_compareceu: 'não compareceu',
};

/**
 * Ao concluir: receita 'Serviços' pendente + comissão pendente, idempotentes
 * (repetir a conclusão não duplica — checagem dentro da transação, com a
 * linha do agendamento travada). Sem preço (a definir) ou valor líquido
 * <= 0: nada é lançado.
 *
 * Sinal (Fase 6): sinais já recebidos deste agendamento (receitas 'Sinais'
 * recebidas, não estornadas) são ABATIDOS da receita lançada — lança só o
 * restante como pendente; se o sinal cobre (ou supera) o valor líquido,
 * nenhuma receita 'Serviços' é criada (sem duplicar; excedente do sinal
 * permanece como receita de sinal, devolução é manual via estorno). A base
 * da comissão é sempre o valor líquido integral, com ou sem sinal.
 * Comissão: precedência vínculo > serviço > profissional, fixo ou
 * percentual (lib/financial.ts resolveCommissionRule).
 *
 * Pacote vinculado: concluir DEBITA 1 sessão (idempotente) e não
 * lança receita avulsa (receita já entrou na venda do pacote);
 * comissão sobre o valor alocado da sessão. Se não debitar (sem
 * saldo/vencido/cancelado), conclui como avulso/recebível pelo preço
 * original snapshot, sinalizado em packageDebit — nunca saldo
 * negativo, nunca trava a conclusão.
 */
async function ensureCompletionFinancials(
  tx: DbExecutor,
  appointment: AppointmentRow,
  context: AppointmentNoticeContext,
  adminUserId: number,
): Promise<{
  financialTransactionId: number | null;
  commissionId: number | null;
  packageDebit: PackageDebitResult | null;
}> {
  const usage = await activeUsageForAppointment(tx, appointment.id);
  let packageDebit: PackageDebitResult | null = null;
  let baseCents =
    appointment.priceCents == null ? 0 : appointment.priceCents - appointment.discountCents;
  let packageCovered = false;
  if (usage) {
    packageDebit = await debitPackageUsage(tx, appointment, 'concluido');
    if (packageDebit.result === 'debitada' || packageDebit.result === 'ja_debitada') {
      packageCovered = true;
      baseCents = packageDebit.allocatedCents ?? 0;
    } else if (packageDebit.result === 'avulso') {
      const details = (appointment.discountDetails ?? {}) as Record<string, unknown>;
      const original =
        typeof details.originalPriceCents === 'number'
          ? details.originalPriceCents
          : appointment.priceCents;
      baseCents = original ?? 0;
      // Preço volta a ser o avulso original (transparente p/ admin e
      // relatórios); o motivo do fallback fica registrado.
      await tx
        .update(appointmentsTable)
        .set({
          priceCents: original,
          discountCents: 0,
          discountSource: null,
          discountLabel: null,
          discountDetails: {
            ...details,
            packageFallback: packageDebit.reason,
            packageFallbackAt: new Date().toISOString(),
          },
        })
        .where(eq(appointmentsTable.id, appointment.id));
    }
  }
  if (baseCents <= 0) {
    return {
      financialTransactionId: packageCovered
        ? (packageDebit?.financialTransactionId ?? null)
        : null,
      commissionId: null,
      packageDebit,
    };
  }

  const [existingTx] = await tx
    .select()
    .from(financialTransactionsTable)
    .where(
      and(
        eq(financialTransactionsTable.appointmentId, appointment.id),
        eq(financialTransactionsTable.kind, 'receita'),
        // 'serviço' = categoria legada pré-Fase 6 (migration renomeia, mas a
        // idempotência não depende disso).
        inArray(financialTransactionsTable.category, [CATEGORY_SERVICOS, 'serviço']),
      ),
    )
    .orderBy(asc(financialTransactionsTable.id))
    .limit(1);

  let financialTransactionId = packageCovered
    ? (packageDebit?.financialTransactionId ?? null)
    : (existingTx?.id ?? null);
  if (!packageCovered && !existingTx) {
    const deposits = await tx
      .select({ paidAmountCents: financialTransactionsTable.paidAmountCents })
      .from(financialTransactionsTable)
      .where(
        and(
          eq(financialTransactionsTable.appointmentId, appointment.id),
          eq(financialTransactionsTable.kind, 'receita'),
          eq(financialTransactionsTable.category, CATEGORY_SINAIS),
          eq(financialTransactionsTable.status, 'recebido'),
          eq(financialTransactionsTable.isReversal, false),
        ),
      );
    const depositCents = deposits.reduce((sum, row) => sum + row.paidAmountCents, 0);
    const remainingCents = baseCents - depositCents;
    if (remainingCents > 0) {
      const [created] = await tx
        .insert(financialTransactionsTable)
        .values({
          kind: 'receita',
          category: CATEGORY_SERVICOS,
          description:
            `Serviço: ${context.serviceName} — ${context.clientName}` +
            (depositCents > 0 ? ' (sinal abatido)' : ''),
          amountCents: remainingCents,
          status: 'pendente',
          dueDate: localDateOnly(appointment.startsAt),
          appointmentId: appointment.id,
          clientId: appointment.clientId,
          professionalId: appointment.professionalId,
          createdBy: adminUserId,
        })
        .returning();
      financialTransactionId = created?.id ?? null;
    }
  }

  const [link] = await tx
      .select()
      .from(professionalServicesTable)
      .where(
        and(
          eq(professionalServicesTable.professionalId, appointment.professionalId),
          eq(professionalServicesTable.serviceId, appointment.serviceId),
        ),
      )
      .limit(1);
  const [service] = await tx
      .select()
      .from(servicesTable)
      .where(eq(servicesTable.id, appointment.serviceId))
      .limit(1);
  const [professional] = await tx
      .select()
      .from(professionalsTable)
      .where(eq(professionalsTable.id, appointment.professionalId))
      .limit(1);
  const rule = resolveCommissionRule(
    { link, service, professional },
    baseCents,
  );
  if (!rule) {
    return { financialTransactionId, commissionId: null, packageDebit };
  }

  const [existingCommission] = await tx
    .select()
    .from(commissionsTable)
    .where(
      and(
        eq(commissionsTable.appointmentId, appointment.id),
        ne(commissionsTable.status, 'cancelado'),
      ),
    )
    .orderBy(asc(commissionsTable.id))
    .limit(1);
  if (existingCommission) {
    return { financialTransactionId, commissionId: existingCommission.id, packageDebit };
  }
  const [createdCommission] = await tx
    .insert(commissionsTable)
    .values({
      professionalId: appointment.professionalId,
      appointmentId: appointment.id,
      financialTransactionId,
      baseCents,
      percent: rule.percent == null ? null : rule.percent.toFixed(2),
      ruleKind: rule.ruleKind,
      fixedCents: rule.fixedCents,
      amountCents: rule.amountCents,
      status: 'pendente',
    })
    .returning();
  return { financialTransactionId, commissionId: createdCommission?.id ?? null, packageDebit };
}

const statusBodySchema = z.object({ status: statusSchema, reason: reasonSchema });

appointmentsRouter.post(
  '/admin/appointments/:id/status',
  ...requireAdminOrProfessional,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const body = parseBody(statusBodySchema, req);
    const existing = await appointmentOr404(db, id);
    if (
      me.role === 'professional' &&
      (!req.linkedProfessional || existing.professionalId !== req.linkedProfessional.id)
    ) {
      throw notFound('Agendamento não encontrado.');
    }

    const result = await db.transaction(async (tx) => {
      await lockSalonAgenda(tx);
      await lockProfessionalsAgenda(tx, [existing.professionalId]);
      const current = await appointmentOr404(tx, id, true);
      const fromStatus = current.status;
      const context = await noticeContext(tx, current);

      if (body.status === fromStatus) {
        // Idempotente: repetir o mesmo status não é erro; concluir de novo
        // só garante receita/comissão/débito de pacote (sem duplicar);
        // repetir cancelado/nao_compareceu garante taxa única e
        // liberação/débito de pacote conforme regra, sem duplicar.
        if (body.status === 'concluido') {
          await markPromotionRedemptionUsed(tx, id);
        }
        const financials =
          body.status === 'concluido'
            ? await ensureCompletionFinancials(tx, current, context, me.id)
            : {
                financialTransactionId: null,
                commissionId: null,
                packageDebit: null as PackageDebitResult | null,
              };
        let fee = null;
        if (body.status === 'cancelado' || body.status === 'nao_compareceu') {
          financials.packageDebit = await handlePackageUsageOutcome(
            tx,
            current,
            body.status,
          );
          const event = body.status === 'nao_compareceu' ? 'no_show' : 'late_cancel';
          if (
            body.status === 'nao_compareceu' ||
            isLateForFee(current.cancellationPolicySnapshot, current.startsAt)
          ) {
            fee = await ensureAppointmentFee(tx, {
              appointment: current,
              event,
              serviceName: context.serviceName,
              clientName: context.clientName,
              createdBy: me.id,
            });
          }
        }
        // Convite de satisfação: idempotente (trava única por
        // atendimento) — re-concluir não duplica notificação/mensagem.
        if (body.status === 'concluido') {
          await ensureReviewInvite(tx, current, context);
        }
        const fresh = await appointmentOr404(tx, id);
        return { row: fresh, fromStatus, financials, fee: fee?.fee ?? null, changed: false };
      }

      const allowed = ALLOWED_TRANSITIONS[fromStatus];
      if (!allowed.includes(body.status)) {
        throw unprocessable(
          `Transição inválida: agendamento ${STATUS_LABEL[fromStatus]} não pode ir para ${STATUS_LABEL[body.status]}.` +
            (allowed.length > 0
              ? ` A partir daqui só é possível: ${allowed.map((s) => STATUS_LABEL[s]).join(', ')}.`
              : ' Este status é final.'),
        );
      }

      const [row] = await tx
        .update(appointmentsTable)
        .set({
          status: body.status,
          ...(body.status === 'cancelado' && body.reason
            ? { cancelReason: body.reason }
            : {}),
          ...(body.status === 'concluido' && !current.completedAt
            ? { completedAt: new Date() }
            : {}),
        })
        .where(eq(appointmentsTable.id, id))
        .returning();
      if (!row) throw notFound('Agendamento não encontrado.');

      // Fase 7: conclusão consome o uso da promoção; cancelamento e
      // não-compareceu liberam (redemption cancelada).
      if (body.status === 'concluido') {
        await markPromotionRedemptionUsed(tx, id);
      } else if (body.status === 'cancelado' || body.status === 'nao_compareceu') {
        await cancelPromotionRedemption(tx, id);
      }
      let financials: {
        financialTransactionId: number | null;
        commissionId: number | null;
        packageDebit: PackageDebitResult | null;
      } = { financialTransactionId: null, commissionId: null, packageDebit: null };
      let fee = null;
      // Pacote + taxa: cancelar libera reserva sem debitar e lança
      // taxa se tardio; falta debita pacote só se configurado no
      // pacote (padrão não, p/ não cobrar taxa + sessão) e lança a
      // taxa de falta do snapshot.
      if (body.status === 'cancelado' || body.status === 'nao_compareceu') {
        financials.packageDebit = await handlePackageUsageOutcome(tx, row, body.status);
        const event = body.status === 'nao_compareceu' ? 'no_show' : 'late_cancel';
        if (
          body.status === 'nao_compareceu' ||
          isLateForFee(current.cancellationPolicySnapshot, current.startsAt)
        ) {
          fee = await ensureAppointmentFee(tx, {
            appointment: row,
            event,
            serviceName: context.serviceName,
            clientName: context.clientName,
            createdBy: me.id,
          });
        }
      }
      if (body.status === 'confirmado') {
        await scheduleAppointmentReminders(tx, row, context);
      } else {
        // em_andamento/concluido/cancelado/nao_compareceu: lembrete não faz mais sentido.
        await cancelAppointmentReminders(tx, id);
      }
      if (body.status === 'concluido') {
        financials = await ensureCompletionFinancials(tx, row, context, me.id);
      }
      await notifyAppointmentStatusChanged(tx, row, context, fromStatus);
      // Convite de satisfação pós-atendimento (uma vez por atendimento).
      if (body.status === 'concluido') {
        await ensureReviewInvite(tx, row, context);
      }
      const fresh = await appointmentOr404(tx, id);
      return { row: fresh, fromStatus, financials, fee: fee?.fee ?? null, changed: true };
    });

    if (result.changed) {
      await logAudit({
        userId: me.id,
        action: 'appointment.status_change',
        entity: 'appointments',
        entityId: id,
        metadata: {
          from: result.fromStatus,
          to: result.row.status,
          financialTransactionId: result.financials.financialTransactionId,
          commissionId: result.financials.commissionId,
          packageDebit: result.financials.packageDebit,
          feeId: result.fee?.id ?? null,
          feeCents: result.fee?.amountCents ?? null,
        },
        ip: clientIp(req),
      });
    }
    res.json({
      ...(await serializeAppointment(result.row)),
      financialTransactionId: result.financials.financialTransactionId,
      commissionId: result.financials.commissionId,
      packageDebit: result.financials.packageDebit,
      fee: result.fee ? serializeFee(result.fee) : null,
    });
  }),
);

// ---------------------------------------------------------------------------
// Taxa de falta/cancelamento tardio: listagem e isenção (admin)
// ---------------------------------------------------------------------------

async function serializeFeesWithTransactions(
  fees: Array<typeof appointmentFeesTable.$inferSelect>,
) {
  const txIds = fees
    .map((f) => f.financialTransactionId)
    .filter((id): id is number => id != null);
  const transactions = txIds.length
    ? await db
        .select()
        .from(financialTransactionsTable)
        .where(inArray(financialTransactionsTable.id, txIds))
    : [];
  const byId = new Map(transactions.map((t) => [t.id, t]));
  return fees.map((fee) => {
    const tx =
      fee.financialTransactionId != null
        ? byId.get(fee.financialTransactionId)
        : undefined;
    return serializeFee(
      fee,
      tx
        ? {
            id: tx.id,
            status: tx.status,
            amountCents: tx.amountCents,
            paidAmountCents: tx.paidAmountCents,
            dueDate: tx.dueDate,
          }
        : null,
    );
  });
}

appointmentsRouter.get(
  '/admin/appointments/:id/fees',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    await appointmentOr404(db, id);
    const fees = await db
      .select()
      .from(appointmentFeesTable)
      .where(eq(appointmentFeesTable.appointmentId, id))
      .orderBy(asc(appointmentFeesTable.id));
    res.json({ items: await serializeFeesWithTransactions(fees) });
  }),
);

appointmentsRouter.get(
  '/me/fees',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const client = await ownClient(db, me.id);
    if (!client) {
      res.json({ items: [] });
      return;
    }
    const fees = await db
      .select()
      .from(appointmentFeesTable)
      .where(eq(appointmentFeesTable.clientId, client.id))
      .orderBy(desc(appointmentFeesTable.id));
    res.json({ items: await serializeFeesWithTransactions(fees) });
  }),
);

const waiveFeeSchema = z.object({
  reason: z
    .string({ message: 'Informe o motivo da isenção.' })
    .trim()
    .min(3, 'Informe o motivo da isenção.')
    .max(500, 'Motivo muito longo.'),
  feeId: idSchema.optional(),
});

appointmentsRouter.post(
  '/admin/appointments/:id/fee/waive',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const body = parseBody(waiveFeeSchema, req);
    await appointmentOr404(db, id);
    const waived = await db.transaction(async (tx) => {
      const fees = await tx
        .select()
        .from(appointmentFeesTable)
        .where(
          body.feeId != null
            ? and(
                eq(appointmentFeesTable.appointmentId, id),
                eq(appointmentFeesTable.id, body.feeId),
              )
            : eq(appointmentFeesTable.appointmentId, id),
        )
        .orderBy(asc(appointmentFeesTable.id));
      if (fees.length === 0) throw notFound('Taxa não encontrada para este agendamento.');
      const results = [];
      for (const fee of fees) {
        results.push(
          await waiveAppointmentFee(tx, {
            fee,
            reason: body.reason,
            adminUserId: me.id,
          }),
        );
      }
      return results;
    });
    await logAudit({
      userId: me.id,
      action: 'appointment.fee_waive',
      entity: 'appointments',
      entityId: id,
      metadata: {
        reason: body.reason,
        feeIds: waived.map((f) => f.id),
        amountsCents: waived.map((f) => f.amountCents),
      },
      ip: clientIp(req),
    });
    res.json({ items: await serializeFeesWithTransactions(waived) });
  }),
);

appointmentsRouter.post(
  '/admin/financial/transactions/:id/waive-fee',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const body = parseBody(waiveFeeSchema, req);
    const [fee] = await db
      .select()
      .from(appointmentFeesTable)
      .where(eq(appointmentFeesTable.financialTransactionId, id))
      .limit(1);
    if (!fee) throw notFound('Este lançamento não é uma taxa de falta/cancelamento.');
    const waived = await db.transaction(async (tx) =>
      waiveAppointmentFee(tx, { fee, reason: body.reason, adminUserId: me.id }),
    );
    await logAudit({
      userId: me.id,
      action: 'appointment.fee_waive',
      entity: 'appointments',
      entityId: fee.appointmentId,
      metadata: {
        reason: body.reason,
        feeIds: [waived.id],
        financialTransactionId: id,
      },
      ip: clientIp(req),
    });
    const [item] = await serializeFeesWithTransactions([waived]);
    res.json(item);
  }),
);

// ---------------------------------------------------------------------------
// Admin: bloqueios (folga/férias/pausa/bloqueio, profissional ou salão)
// ---------------------------------------------------------------------------

const blockKindSchema = z.enum(['folga', 'ferias', 'pausa', 'bloqueio'], {
  message: 'Tipo de bloqueio inválido (folga, ferias, pausa ou bloqueio).',
});

type ScheduleBlockRow = typeof scheduleBlocksTable.$inferSelect;

async function serializeBlocks(rows: ScheduleBlockRow[]) {
  if (rows.length === 0) return [];
  const professionals = await db
    .select({ id: professionalsTable.id, name: professionalsTable.name })
    .from(professionalsTable);
  const byId = new Map(professionals.map((p) => [p.id, p.name]));
  return rows.map((row) => ({
    ...row,
    professionalName:
      row.professionalId == null ? null : (byId.get(row.professionalId) ?? null),
    scope: row.professionalId == null ? ('salao' as const) : ('profissional' as const),
  }));
}

const blocksQuery = z.object({
  from: z.string().trim().min(1).optional(),
  to: z.string().trim().min(1).optional(),
  professionalId: z
    .union([queryIdSchema, z.literal('salao'), z.literal('null')])
    .optional(),
  kind: blockKindSchema.optional(),
});

appointmentsRouter.get(
  '/admin/schedule-blocks',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const query = parseQuery(blocksQuery, req);
    const conditions: SQL[] = [];
    if (query.from) {
      conditions.push(gt(scheduleBlocksTable.endsAt, parseRangeBound(query.from, 'from')));
    }
    if (query.to) {
      conditions.push(lt(scheduleBlocksTable.startsAt, parseRangeBound(query.to, 'to')));
    }
    if (query.professionalId === 'salao' || query.professionalId === 'null') {
      conditions.push(isNull(scheduleBlocksTable.professionalId));
    } else if (query.professionalId !== undefined) {
      conditions.push(eq(scheduleBlocksTable.professionalId, query.professionalId));
    }
    if (query.kind) conditions.push(eq(scheduleBlocksTable.kind, query.kind));
    const rows = await db
      .select()
      .from(scheduleBlocksTable)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(asc(scheduleBlocksTable.startsAt), asc(scheduleBlocksTable.id))
      .limit(1000);
    res.json(await serializeBlocks(rows));
  }),
);

const blockCreateSchema = z.object({
  professionalId: idSchema.optional().nullable(),
  startsAt: instantSchema,
  endsAt: instantSchema,
  kind: blockKindSchema.optional(),
  reason: reasonSchema,
});

async function countOverlappingAppointments(
  executor: DbExecutor,
  professionalId: number | null,
  startsAt: Date,
  endsAt: Date,
): Promise<number> {
  const conditions: SQL[] = [
    lt(appointmentsTable.startsAt, endsAt),
    gt(appointmentsTable.endsAt, startsAt),
  ];
  conditions.push(inArray(appointmentsTable.status, OCCUPYING_STATUSES));
  if (professionalId != null) {
    conditions.push(eq(appointmentsTable.professionalId, professionalId));
  }
  const [row] = await executor
    .select({ total: count() })
    .from(appointmentsTable)
    .where(and(...conditions));
  return row?.total ?? 0;
}

appointmentsRouter.post(
  '/admin/schedule-blocks',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(blockCreateSchema, req);
    const startsAt = parseInstant(body.startsAt, 'início do bloqueio');
    const endsAt = parseInstant(body.endsAt, 'fim do bloqueio');
    if (endsAt.getTime() <= startsAt.getTime()) {
      throw unprocessable('O fim do bloqueio deve ser depois do início.');
    }
    const professionalId = body.professionalId ?? null;

    const result = await db.transaction(async (tx) => {
      await lockSalonAgenda(tx);
      if (professionalId != null) await lockProfessionalsAgenda(tx, [professionalId]);
      if (professionalId != null) {
        const [professional] = await tx
          .select({ id: professionalsTable.id })
          .from(professionalsTable)
          .where(eq(professionalsTable.id, professionalId))
          .limit(1);
        if (!professional) throw notFound('Profissional não encontrada.');
      }
      const [row] = await tx
        .insert(scheduleBlocksTable)
        .values({
          professionalId,
          startsAt,
          endsAt,
          kind: body.kind ?? 'bloqueio',
          reason: body.reason ?? null,
        })
        .returning();
      if (!row) throw new Error('insert schedule_blocks sem retorno');
      // Bloqueio sobre horário já agendado é permitido (admin decide o que
      // fazer com os atendimentos), mas devolvemos o alerta na resposta.
      const overlappingAppointments = await countOverlappingAppointments(
        tx,
        professionalId,
        startsAt,
        endsAt,
      );
      return { row, overlappingAppointments };
    });

    await logAudit({
      userId: me.id,
      action: 'schedule_block.create',
      entity: 'schedule_blocks',
      entityId: result.row.id,
      metadata: {
        professionalId,
        kind: result.row.kind,
        overlappingAppointments: result.overlappingAppointments,
      },
      ip: clientIp(req),
    });
    const [serialized] = await serializeBlocks([result.row]);
    res.status(201).json({ ...serialized, overlappingAppointments: result.overlappingAppointments });
  }),
);

const blockPatchSchema = z
  .object({
    professionalId: idSchema.optional().nullable(),
    startsAt: instantSchema.optional(),
    endsAt: instantSchema.optional(),
    kind: blockKindSchema.optional(),
    reason: reasonSchema,
  })
  .refine((value) => Object.keys(value).length > 0, 'Nada para atualizar.');

appointmentsRouter.patch(
  '/admin/schedule-blocks/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const body = parseBody(blockPatchSchema, req);
    const [existing] = await db
      .select()
      .from(scheduleBlocksTable)
      .where(eq(scheduleBlocksTable.id, id))
      .limit(1);
    if (!existing) throw notFound('Bloqueio não encontrado.');

    const result = await db.transaction(async (tx) => {
      await lockSalonAgenda(tx);
      const professionalIds = [
        existing.professionalId,
        body.professionalId !== undefined ? body.professionalId : existing.professionalId,
      ].filter((value): value is number => value != null);
      await lockProfessionalsAgenda(tx, professionalIds);
      const [current] = await tx
        .select()
        .from(scheduleBlocksTable)
        .where(eq(scheduleBlocksTable.id, id))
        .limit(1)
        .for('update');
      if (!current) throw notFound('Bloqueio não encontrado.');

      const professionalId =
        body.professionalId !== undefined ? body.professionalId : current.professionalId;
      if (professionalId != null) {
        const [professional] = await tx
          .select({ id: professionalsTable.id })
          .from(professionalsTable)
          .where(eq(professionalsTable.id, professionalId))
          .limit(1);
        if (!professional) throw notFound('Profissional não encontrada.');
      }
      const startsAt = body.startsAt ? parseInstant(body.startsAt, 'início do bloqueio') : current.startsAt;
      const endsAt = body.endsAt ? parseInstant(body.endsAt, 'fim do bloqueio') : current.endsAt;
      if (endsAt.getTime() <= startsAt.getTime()) {
        throw unprocessable('O fim do bloqueio deve ser depois do início.');
      }
      const [row] = await tx
        .update(scheduleBlocksTable)
        .set({
          professionalId,
          startsAt,
          endsAt,
          ...(body.kind !== undefined ? { kind: body.kind } : {}),
          ...(body.reason !== undefined ? { reason: body.reason } : {}),
        })
        .where(eq(scheduleBlocksTable.id, id))
        .returning();
      if (!row) throw notFound('Bloqueio não encontrado.');
      const overlappingAppointments = await countOverlappingAppointments(
        tx,
        professionalId,
        startsAt,
        endsAt,
      );
      return { row, overlappingAppointments };
    });

    await logAudit({
      userId: me.id,
      action: 'schedule_block.update',
      entity: 'schedule_blocks',
      entityId: id,
      metadata: { fields: Object.keys(body) },
      ip: clientIp(req),
    });
    const [serialized] = await serializeBlocks([result.row]);
    res.json({ ...serialized, overlappingAppointments: result.overlappingAppointments });
  }),
);

appointmentsRouter.delete(
  '/admin/schedule-blocks/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const [deleted] = await db
      .delete(scheduleBlocksTable)
      .where(eq(scheduleBlocksTable.id, id))
      .returning();
    if (!deleted) throw notFound('Bloqueio não encontrado.');
    await logAudit({
      userId: me.id,
      action: 'schedule_block.delete',
      entity: 'schedule_blocks',
      entityId: id,
      metadata: { professionalId: deleted.professionalId, kind: deleted.kind },
      ip: clientIp(req),
    });
    res.json({ ok: true });
  }),
);
