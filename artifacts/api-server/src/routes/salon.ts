/** Rotas do salão: settings, serviços, profissionais, promoções, sorteios e tema. */
import { Router } from 'express';
import { z } from 'zod';
import { db, professionalsTable, salonSettingsTable, servicesTable } from '@workspace/db';
import { asc, eq } from 'drizzle-orm';
import { logAudit } from '../lib/audit.js';
import { policyFromSettings } from '../lib/availability.js';
import { feePolicyFromSettings } from '../lib/fees.js';
import { asyncHandler, notFound } from '../lib/errors.js';
import { clientIp } from '../lib/session.js';
import {
  emailSchema,
  imageUrlSchema,
  optionalPhoneSchema,
  parseBody,
  parseIdParam,
  themeSchema,
} from '../lib/validation.js';
import { authUser, requireAdmin } from '../middlewares/auth.js';
import {
  activePromotions,
  activeRaffles,
  activeServices,
  fullSettings,
  getSettingsRow,
  publicService,
  publicSettings,
} from './shared.js';

export const salonRouter = Router();

/**
 * Settings públicos + políticas de agendamento (Fase 4). `openingHours`
 * sempre normalizado no formato documentado (chaves "0".."6", null=fechado
 * ou {start,end} locais); vazio no banco => padrão seg–sáb 09:00–19:00.
 */
function exposeSettings(row: Awaited<ReturnType<typeof getSettingsRow>>) {
  const policy = policyFromSettings(row);
  return {
    ...publicSettings(row),
    openingHours: policy.openingHours,
    cancelMinHours: policy.cancelMinHours,
    rescheduleMinHours: policy.rescheduleMinHours,
    slotStepMinutes: policy.slotStepMinutes,
    bookingAdvanceDays: policy.bookingAdvanceDays,
    autoConfirm: policy.autoConfirm,
    minBookingLeadMinutes: policy.minBookingLeadMinutes,
    // Taxa de falta/cancelamento tardio: UI mostra no ato do
    // agendamento. Padrão desligada/zero até o admin definir.
    noShowFee: feePolicyFromSettings(row),
  };
}

// ---------------------------------------------------------------------------
// Público
// ---------------------------------------------------------------------------

salonRouter.get(
  '/salon/settings',
  asyncHandler(async (_req, res) => {
    res.json(exposeSettings(await getSettingsRow()));
  }),
);

salonRouter.get(
  '/services',
  asyncHandler(async (_req, res) => {
    const services = await activeServices();
    res.json(services.map(publicService));
  }),
);

salonRouter.get(
  '/professionals',
  asyncHandler(async (_req, res) => {
    const rows = await db
      .select()
      .from(professionalsTable)
      .where(eq(professionalsTable.isActive, true))
      .orderBy(asc(professionalsTable.name));
    res.json(
      rows.map((row) => ({
        id: row.id,
        name: row.name,
        photoUrl: row.photoUrl,
        specialties: row.specialties,
      })),
    );
  }),
);

salonRouter.get(
  '/promotions',
  asyncHandler(async (_req, res) => {
    res.json(await activePromotions());
  }),
);

salonRouter.get(
  '/raffles',
  asyncHandler(async (_req, res) => {
    res.json(await activeRaffles());
  }),
);

salonRouter.get(
  '/salon/theme',
  asyncHandler(async (_req, res) => {
    const row = await getSettingsRow();
    res.json({ theme: row?.officialTheme ?? null });
  }),
);

// ---------------------------------------------------------------------------
// Admin: settings
// ---------------------------------------------------------------------------

const timeOfDaySchema = z
  .string()
  .regex(/^([01]\d|2[0-4]):[0-5]\d$/, 'Horário inválido (use HH:MM).');

/**
 * opening_hours: chaves "0".."6" (0=domingo), null = fechado ou
 * { start: 'HH:MM', end: 'HH:MM' } locais America/Sao_Paulo, start < end.
 * {} = volta ao padrão (seg–sáb 09:00–19:00, domingo fechado).
 */
const openingHoursSchema = z
  .object({
    '0': z.object({ start: timeOfDaySchema, end: timeOfDaySchema }).nullable().optional(),
    '1': z.object({ start: timeOfDaySchema, end: timeOfDaySchema }).nullable().optional(),
    '2': z.object({ start: timeOfDaySchema, end: timeOfDaySchema }).nullable().optional(),
    '3': z.object({ start: timeOfDaySchema, end: timeOfDaySchema }).nullable().optional(),
    '4': z.object({ start: timeOfDaySchema, end: timeOfDaySchema }).nullable().optional(),
    '5': z.object({ start: timeOfDaySchema, end: timeOfDaySchema }).nullable().optional(),
    '6': z.object({ start: timeOfDaySchema, end: timeOfDaySchema }).nullable().optional(),
  })
  .strict('Dia da semana inválido em openingHours (use chaves "0" a "6").')
  .refine(
    (value) =>
      Object.values(value).every((day) => day == null || day.start < day.end),
    'Em openingHours, o início deve ser antes do fim em cada dia.',
  )
  .transform((value) =>
    Object.fromEntries(Object.entries(value).filter(([, day]) => day !== undefined)),
  );

const settingsSchema = z
  .object({
    salonName: z.string().trim().min(1, 'Informe o nome do salão.').max(120).optional(),
    logoUrl: imageUrlSchema,
    address: z.string().trim().max(300).optional().nullable(),
    phone: optionalPhoneSchema,
    whatsapp: optionalPhoneSchema,
    email: emailSchema.optional().nullable(),
    openingHours: openingHoursSchema.optional(),
    cancellationPolicy: z.string().trim().max(2000).optional().nullable(),
    latePolicy: z.string().trim().max(2000).optional().nullable(),
    toleranceMinutes: z
      .number()
      .int('Tolerância deve ser um número inteiro de minutos.')
      .min(0)
      .max(240)
      .optional(),
    // Políticas de agendamento (Fase 4).
    cancelMinHours: z.number().int().min(0).max(720).optional(),
    rescheduleMinHours: z.number().int().min(0).max(720).optional(),
    slotStepMinutes: z.number().int().min(5).max(240).optional(),
    bookingAdvanceDays: z.number().int().min(1).max(365).optional(),
    autoConfirm: z.boolean().optional(),
    minBookingLeadMinutes: z.number().int().min(0).max(10_080).optional(),
    paymentMethods: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
    // Taxa de falta/cancelamento tardio (desligável; padrão desligada).
    noShowFee: z
      .object({
        enabled: z.boolean().optional(),
        kind: z.enum(['fixed', 'percent']).optional(),
        fixedCents: z.number().int().min(0).max(100_000_000).optional(),
        percent: z.number().int().min(0).max(100).optional(),
        minNoticeHours: z.number().int().min(0).max(720).optional().nullable(),
        appliesTo: z
          .array(z.enum(['no_show', 'late_cancel', 'late_reschedule']))
          .max(3)
          .optional(),
      })
      .optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'Nada para atualizar.');

salonRouter.put(
  '/admin/settings',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const { noShowFee, ...body } = parseBody(settingsSchema, req);
    const values: Record<string, unknown> = { ...body };
    if (noShowFee) {
      if (noShowFee.enabled !== undefined) values.noShowFeeEnabled = noShowFee.enabled;
      if (noShowFee.kind !== undefined) values.noShowFeeKind = noShowFee.kind;
      if (noShowFee.fixedCents !== undefined) values.noShowFeeCents = noShowFee.fixedCents;
      if (noShowFee.percent !== undefined) values.noShowFeePercent = noShowFee.percent;
      if (noShowFee.minNoticeHours !== undefined) {
        values.noShowFeeMinNoticeHours = noShowFee.minNoticeHours;
      }
      if (noShowFee.appliesTo !== undefined) {
        values.noShowFeeAppliesTo = [...new Set(noShowFee.appliesTo)];
      }
    }
    const [row] = await db
      .insert(salonSettingsTable)
      .values({ id: 1, ...values })
      .onConflictDoUpdate({ target: salonSettingsTable.id, set: values })
      .returning();
    if (!row) throw new Error('upsert settings sem retorno');
    await logAudit({
      userId: authUser(req).id,
      action: 'settings.update',
      entity: 'salon_settings',
      entityId: 1,
      metadata: { fields: Object.keys(values) },
      ip: clientIp(req),
    });
    res.json({ ...fullSettings(row), ...exposeSettings(row) });
  }),
);

// ---------------------------------------------------------------------------
// Admin: tema oficial
// ---------------------------------------------------------------------------

const themeBodySchema = z.object({ theme: themeSchema });

salonRouter.put(
  '/admin/theme',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const { theme } = parseBody(themeBodySchema, req);
    await db
      .insert(salonSettingsTable)
      .values({ id: 1, officialTheme: theme })
      .onConflictDoUpdate({
        target: salonSettingsTable.id,
        set: { officialTheme: theme },
      });
    await logAudit({
      userId: authUser(req).id,
      action: 'theme.update',
      entity: 'salon_settings',
      entityId: 1,
      ip: clientIp(req),
    });
    res.json({ theme });
  }),
);

salonRouter.post(
  '/admin/theme/reset',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    await db
      .insert(salonSettingsTable)
      .values({ id: 1, officialTheme: null })
      .onConflictDoUpdate({
        target: salonSettingsTable.id,
        set: { officialTheme: null },
      });
    await logAudit({
      userId: authUser(req).id,
      action: 'theme.reset',
      entity: 'salon_settings',
      entityId: 1,
      ip: clientIp(req),
    });
    res.json({ theme: null });
  }),
);

// ---------------------------------------------------------------------------
// Admin: serviços (delete = desativar, preservando histórico)
// ---------------------------------------------------------------------------

const serviceFields = {
  name: z.string().trim().min(2, 'Informe o nome do serviço.').max(120),
  description: z.string().trim().max(2000).optional().nullable(),
  category: z.string().trim().max(80).optional().nullable(),
  photoUrl: imageUrlSchema,
  priceCents: z
    .number()
    .int('Preço deve ser em centavos inteiros.')
    .min(0, 'Preço não pode ser negativo.')
    .max(100_000_000)
    .optional()
    .nullable(),
  durationMinutes: z
    .number()
    .int('Duração deve ser em minutos inteiros.')
    .min(1, 'Duração deve ser maior que zero.')
    .max(24 * 60),
  bufferMinutes: z.number().int().min(0).max(24 * 60).optional(),
  sortOrder: z.number().int().min(0).max(100_000).optional(),
  isActive: z.boolean().optional(),
};

const createServiceSchema = z.object(serviceFields);
const updateServiceSchema = z
  .object({
    ...serviceFields,
    name: serviceFields.name.optional(),
    durationMinutes: serviceFields.durationMinutes.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'Nada para atualizar.');

salonRouter.post(
  '/admin/services',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(createServiceSchema, req);
    const [created] = await db.insert(servicesTable).values(body).returning();
    if (!created) throw new Error('insert services sem retorno');
    await logAudit({
      userId: authUser(req).id,
      action: 'service.create',
      entity: 'services',
      entityId: created.id,
      ip: clientIp(req),
    });
    res.status(201).json(created);
  }),
);

salonRouter.patch(
  '/admin/services/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const body = parseBody(updateServiceSchema, req);
    const [updated] = await db
      .update(servicesTable)
      .set(body)
      .where(eq(servicesTable.id, id))
      .returning();
    if (!updated) throw notFound('Serviço não encontrado.');
    await logAudit({
      userId: authUser(req).id,
      action: 'service.update',
      entity: 'services',
      entityId: id,
      metadata: { fields: Object.keys(body) },
      ip: clientIp(req),
    });
    res.json(updated);
  }),
);

salonRouter.delete(
  '/admin/services/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const [updated] = await db
      .update(servicesTable)
      .set({ isActive: false })
      .where(eq(servicesTable.id, id))
      .returning();
    if (!updated) throw notFound('Serviço não encontrado.');
    await logAudit({
      userId: authUser(req).id,
      action: 'service.deactivate',
      entity: 'services',
      entityId: id,
      ip: clientIp(req),
    });
    res.json({ ok: true, service: updated });
  }),
);
