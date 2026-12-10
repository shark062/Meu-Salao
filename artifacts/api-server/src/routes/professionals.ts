/**
 * Rotas de profissionais (Fase 4 — Operação, frente A).
 *
 * Público (sem login, como já era): GET /professionals e /professionals/:id
 * só com dados de vitrine (nome, foto, especialidades, serviços habilitados
 * com preço efetivo e grade semanal) — nunca telefone, comissão ou notas.
 * Admin: CRUD completo, serviços habilitados com overrides de
 * preço/comissão, grade semanal (vários intervalos/dia, sem sobreposição),
 * bloqueios/folgas/férias/pausas e performance real.
 *
 * ATENÇÃO ao registrar: montar professionalsRouter ANTES de salonRouter —
 * o GET /professionals antigo (salon.ts) é substituído por este.
 */
import { randomInt } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  appointmentsTable,
  commissionsTable,
  db,
  financialTransactionsTable,
  professionalSchedulesTable,
  professionalServicesTable,
  professionalsTable,
  scheduleBlocksTable,
  servicesTable,
  clientsTable,
  sessionsTable,
  usersTable,
} from '@workspace/db';
import { and, asc, desc, eq, gt, gte, ilike, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { hashPassword } from '../lib/auth.js';
import { logAudit } from '../lib/audit.js';
import { salonDayRange } from '../lib/dates.js';
import { asyncHandler, badRequest, conflict, isUniqueViolation, notFound } from '../lib/errors.js';
import { clientIp } from '../lib/session.js';
import {
  dateOnlySchema,
  dateTimeSchema,
  emailSchema,
  nameSchema,
  optionalCentsSchema,
  optionalImageSchema,
  optionalPercentSchema,
  optionalPhoneBrSchema,
  optionalTextSchema,
  parseBody,
  parseIdParam,
  parseQuery,
  percentToDb,
  percentToNumber,
  timeHHMMSchema,
  timeToMinutes,
} from '../lib/validation.js';
import { authUser, requireAdmin } from '../middlewares/auth.js';

export const professionalsRouter = Router();

type ProfessionalRow = typeof professionalsTable.$inferSelect;
type ScheduleRow = typeof professionalSchedulesTable.$inferSelect;
type BlockRow = typeof scheduleBlocksTable.$inferSelect;

// ---------------------------------------------------------------------------
// Serializadores
// ---------------------------------------------------------------------------

interface ProfessionalServiceView {
  serviceId: number;
  name: string;
  category: string | null;
  durationMinutes: number;
  /** Preço efetivo: override da profissional ou preço do serviço. */
  priceCents: number | null;
  hasPriceOverride: boolean;
  /** Só admin. */
  commissionPercent?: number | null;
  commissionFixedCents?: number | null;
  serviceIsActive?: boolean;
}

async function servicesOfProfessionals(
  professionalIds: number[],
  opts: { admin: boolean },
): Promise<Map<number, ProfessionalServiceView[]>> {
  const result = new Map<number, ProfessionalServiceView[]>();
  if (professionalIds.length === 0) return result;
  const rows = await db
    .select({
      professionalId: professionalServicesTable.professionalId,
      serviceId: servicesTable.id,
      name: servicesTable.name,
      category: servicesTable.category,
      durationMinutes: servicesTable.durationMinutes,
      servicePriceCents: servicesTable.priceCents,
      overridePriceCents: professionalServicesTable.priceCents,
      overrideCommission: professionalServicesTable.commissionPercent,
      serviceCommission: servicesTable.commissionPercent,
      overrideCommissionFixed: professionalServicesTable.commissionFixedCents,
      serviceCommissionFixed: servicesTable.commissionFixedCents,
      serviceIsActive: servicesTable.isActive,
      sortOrder: servicesTable.sortOrder,
    })
    .from(professionalServicesTable)
    .innerJoin(servicesTable, eq(servicesTable.id, professionalServicesTable.serviceId))
    .where(inArray(professionalServicesTable.professionalId, professionalIds))
    .orderBy(asc(servicesTable.sortOrder), asc(servicesTable.name));
  for (const row of rows) {
    if (!opts.admin && !row.serviceIsActive) continue;
    const view: ProfessionalServiceView = {
      serviceId: row.serviceId,
      name: row.name,
      category: row.category,
      durationMinutes: row.durationMinutes,
      priceCents: row.overridePriceCents ?? row.servicePriceCents,
      hasPriceOverride: row.overridePriceCents != null,
    };
    if (opts.admin) {
      view.commissionPercent = percentToNumber(row.overrideCommission ?? row.serviceCommission);
      view.commissionFixedCents = row.overrideCommissionFixed ?? row.serviceCommissionFixed;
      view.serviceIsActive = row.serviceIsActive;
    }
    const list = result.get(row.professionalId) ?? [];
    list.push(view);
    result.set(row.professionalId, list);
  }
  return result;
}

function serializeSchedule(row: ScheduleRow) {
  return {
    id: row.id,
    professionalId: row.professionalId,
    weekday: row.weekday, // 0 = domingo ... 6 = sábado
    startTime: row.startTime,
    endTime: row.endTime,
    isActive: row.isActive,
  };
}

function serializeBlock(row: BlockRow) {
  return {
    id: row.id,
    professionalId: row.professionalId,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    kind: row.kind,
    reason: row.reason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function serializeAdminProfessional(
  row: ProfessionalRow,
  services: ProfessionalServiceView[],
) {
  return {
    id: row.id,
    userId: row.userId,
    hasAccount: row.userId != null,
    name: row.name,
    photoUrl: row.photoUrl,
    phone: row.phone,
    specialties: row.specialties,
    commissionPercent: percentToNumber(row.commissionPercent),
    commissionFixedCents: row.commissionFixedCents,
    isActive: row.isActive,
    notes: row.notes,
    services,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function getProfessionalOr404(id: number): Promise<ProfessionalRow> {
  const [row] = await db
    .select()
    .from(professionalsTable)
    .where(eq(professionalsTable.id, id))
    .limit(1);
  if (!row) throw notFound('Profissional não encontrada.');
  return row;
}

async function schedulesOf(professionalId: number) {
  const rows = await db
    .select()
    .from(professionalSchedulesTable)
    .where(eq(professionalSchedulesTable.professionalId, professionalId))
    .orderBy(
      asc(professionalSchedulesTable.weekday),
      asc(professionalSchedulesTable.startTime),
    );
  return rows.map(serializeSchedule);
}

async function detailOf(row: ProfessionalRow) {
  const [servicesMap, schedules, blocks] = await Promise.all([
    servicesOfProfessionals([row.id], { admin: true }),
    schedulesOf(row.id),
    db
      .select()
      .from(scheduleBlocksTable)
      .where(
        and(
          eq(scheduleBlocksTable.professionalId, row.id),
          // Bloqueios recentes e futuros (histórico antigo sai da ficha).
          gte(scheduleBlocksTable.endsAt, new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)),
        ),
      )
      .orderBy(asc(scheduleBlocksTable.startsAt)),
  ]);
  const [account] = row.userId
    ? await db
        .select({
          id: usersTable.id,
          email: usersTable.email,
          role: usersTable.role,
          isActive: usersTable.isActive,
          mustChangePassword: usersTable.mustChangePassword,
        })
        .from(usersTable)
        .where(eq(usersTable.id, row.userId))
        .limit(1)
    : [];
  return {
    ...serializeAdminProfessional(row, servicesMap.get(row.id) ?? []),
    account: account ?? null,
    schedules,
    blocks: blocks.map(serializeBlock),
  };
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const specialtiesSchema = z
  .union([
    z.string().trim().max(500),
    z.array(z.string().trim().min(1).max(80)).max(30),
  ])
  .transform((value) => {
    const text = Array.isArray(value) ? value.join(', ') : value;
    return text === '' ? null : text;
  })
  .optional()
  .nullable();

const professionalFields = {
  name: nameSchema,
  // Conta vinculada (Fase 8): admin vincula/desvincula; foto sincroniza.
  userId: z.number().int().positive('Usuário inválido.').optional().nullable(),
  photoUrl: optionalImageSchema('Foto da profissional'),
  phone: optionalPhoneBrSchema,
  specialties: specialtiesSchema,
  commissionPercent: optionalPercentSchema('Comissão'),
  commissionFixedCents: optionalCentsSchema('Comissão fixa'),
  isActive: z.boolean().optional(),
  notes: optionalTextSchema('Notas', 4000),
};

const serviceLinkSchema = z.object({
  serviceId: z.number().int().positive('Serviço inválido.'),
  priceCents: optionalCentsSchema('Preço'),
  commissionPercent: optionalPercentSchema('Comissão'),
  commissionFixedCents: optionalCentsSchema('Comissão fixa'),
});
type ServiceLink = z.infer<typeof serviceLinkSchema>;

const scheduleItemSchema = z.object({
  weekday: z
    .number()
    .int('Dia da semana inválido.')
    .min(0, 'Dia da semana inválido (0 = domingo, 6 = sábado).')
    .max(6, 'Dia da semana inválido (0 = domingo, 6 = sábado).'),
  startTime: timeHHMMSchema,
  endTime: timeHHMMSchema,
  isActive: z.boolean().optional(),
});
type ScheduleItem = z.infer<typeof scheduleItemSchema>;

const WEEKDAY_NAMES = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

/** Valida grade: início < fim e sem sobreposição no mesmo dia. */
function validateSchedules(items: ScheduleItem[]) {
  for (const item of items) {
    if (timeToMinutes(item.startTime) >= timeToMinutes(item.endTime)) {
      throw badRequest(
        `Grade de ${WEEKDAY_NAMES[item.weekday]}: o início (${item.startTime}) deve ser antes do fim (${item.endTime}).`,
      );
    }
  }
  const byDay = new Map<number, ScheduleItem[]>();
  for (const item of items) {
    const list = byDay.get(item.weekday) ?? [];
    list.push(item);
    byDay.set(item.weekday, list);
  }
  for (const [weekday, list] of byDay) {
    const sorted = [...list].sort(
      (a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime),
    );
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1] as ScheduleItem;
      const current = sorted[i] as ScheduleItem;
      if (timeToMinutes(current.startTime) < timeToMinutes(prev.endTime)) {
        throw badRequest(
          `Grade de ${WEEKDAY_NAMES[weekday]} com horários sobrepostos: ${prev.startTime}–${prev.endTime} e ${current.startTime}–${current.endTime}.`,
        );
      }
    }
  }
}

async function assertServicesExist(links: ServiceLink[]) {
  const ids = links.map((link) => link.serviceId);
  if (new Set(ids).size !== ids.length) {
    throw badRequest('Serviço repetido na lista de serviços habilitados.');
  }
  if (ids.length === 0) return;
  const rows = await db
    .select({ id: servicesTable.id })
    .from(servicesTable)
    .where(inArray(servicesTable.id, ids));
  const found = new Set(rows.map((row) => row.id));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length > 0) {
    throw badRequest(`Serviço não encontrado: ${missing.join(', ')}.`);
  }
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function replaceServices(tx: Tx, professionalId: number, links: ServiceLink[]) {
  await tx
    .delete(professionalServicesTable)
    .where(eq(professionalServicesTable.professionalId, professionalId));
  if (links.length > 0) {
    await tx.insert(professionalServicesTable).values(
      links.map((link) => ({
        professionalId,
        serviceId: link.serviceId,
        priceCents: link.priceCents ?? null,
        commissionPercent: percentToDb(link.commissionPercent),
        commissionFixedCents: link.commissionFixedCents ?? null,
      })),
    );
  }
}

async function replaceSchedules(tx: Tx, professionalId: number, items: ScheduleItem[]) {
  await tx
    .delete(professionalSchedulesTable)
    .where(eq(professionalSchedulesTable.professionalId, professionalId));
  if (items.length > 0) {
    await tx.insert(professionalSchedulesTable).values(
      items.map((item) => ({
        professionalId,
        weekday: item.weekday,
        startTime: item.startTime,
        endTime: item.endTime,
        isActive: item.isActive ?? true,
      })),
    );
  }
}

function toDbFields(body: Record<string, unknown>): Record<string, unknown> {
  const fields = { ...body };
  if ('commissionPercent' in fields) {
    fields.commissionPercent = percentToDb(body.commissionPercent as number | null);
  }
  return fields;
}

function changedFields(
  before: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, { from: unknown; to: unknown }> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const [key, to] of Object.entries(patch)) {
    let from = before[key];
    if (key === 'commissionPercent') from = percentToNumber(from as string | null);
    // Foto em data URL não vai para a auditoria (só registra que mudou).
    const isPhoto = key === 'photoUrl';
    if (JSON.stringify(from ?? null) !== JSON.stringify(to ?? null)) {
      changes[key] = isPhoto
        ? { from: from ? '(foto anterior)' : null, to: to ? '(nova foto)' : null }
        : { from: from ?? null, to: to ?? null };
    }
  }
  return changes;
}

/** Avatar da conta vinculada por profissional (fallback de foto legada). */
async function avatarByProfessional(rows: ProfessionalRow[]): Promise<Map<number, string | null>> {
  const userIds = rows.map((r) => r.userId).filter((id): id is number => id != null);
  if (userIds.length === 0) return new Map();
  const users = await db
    .select({ id: usersTable.id, avatarUrl: usersTable.avatarUrl })
    .from(usersTable)
    .where(inArray(usersTable.id, userIds));
  const byUser = new Map(users.map((u) => [u.id, u.avatarUrl]));
  return new Map(rows.map((r) => [r.id, r.userId != null ? (byUser.get(r.userId) ?? null) : null]));
}

type TxExecutor = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Sincroniza foto cadastro <-> conta vinculada na mesma transação.
 * photoUrl explícito no cadastro vence e vai p/ a conta; ao vincular sem
 * foto no cadastro, a foto existente de um dos lados preenche o outro.
 */
async function syncProfessionalPhoto(
  tx: TxExecutor,
  professional: ProfessionalRow,
  photoProvided: boolean,
): Promise<ProfessionalRow> {
  if (professional.userId == null) return professional;
  const [user] = await tx
    .select({ avatarUrl: usersTable.avatarUrl })
    .from(usersTable)
    .where(eq(usersTable.id, professional.userId))
    .limit(1);
  if (!user) throw badRequest('Conta vinculada não encontrada.');
  if (photoProvided) {
    await tx
      .update(usersTable)
      .set({ avatarUrl: professional.photoUrl })
      .where(eq(usersTable.id, professional.userId));
    return professional;
  }
  const photo = professional.photoUrl ?? user.avatarUrl;
  if (photo !== professional.photoUrl) {
    const [updated] = await tx
      .update(professionalsTable)
      .set({ photoUrl: photo })
      .where(eq(professionalsTable.id, professional.id))
      .returning();
    return updated ?? professional;
  }
  if (photo !== user.avatarUrl) {
    await tx
      .update(usersTable)
      .set({ avatarUrl: photo })
      .where(eq(usersTable.id, professional.userId));
  }
  return professional;
}

async function assertLinkableUser(userId: number | null | undefined): Promise<void> {
  if (userId == null) return;
  const [user] = await db
    .select({ id: usersTable.id, role: usersTable.role })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);
  if (!user) throw badRequest('Conta vinculada não encontrada.');
  if (user.role === 'admin') {
    throw badRequest('A conta de administradora não pode ser vinculada como profissional.');
  }
}

/**
 * Papel acompanha o vínculo (só o admin vincula/desvincula): conta
 * vinculada a profissional ativa vira 'professional'; ao desvincular,
 * volta a 'client' e as sessões caem. Ninguém se auto-promove — o
 * cadastro público nasce cliente e só este caminho muda o papel.
 */
async function syncLinkedRole(
  tx: TxExecutor,
  beforeUserId: number | null,
  afterUserId: number | null,
): Promise<void> {
  if (beforeUserId && beforeUserId !== afterUserId) {
    await tx
      .update(usersTable)
      .set({ role: 'client' })
      .where(and(eq(usersTable.id, beforeUserId), eq(usersTable.role, 'professional')));
    await tx
      .update(sessionsTable)
      .set({ revokedAt: new Date() })
      .where(and(eq(sessionsTable.userId, beforeUserId), isNull(sessionsTable.revokedAt)));
  }
  if (afterUserId) {
    await tx
      .update(usersTable)
      .set({ role: 'professional' })
      .where(and(eq(usersTable.id, afterUserId), eq(usersTable.role, 'client')));
  }
}

// ---------------------------------------------------------------------------
// Público: vitrine (sem telefone/comissão/notas)
// ---------------------------------------------------------------------------

professionalsRouter.get(
  '/professionals',
  asyncHandler(async (_req, res) => {
    const rows = await db
      .select()
      .from(professionalsTable)
      .where(eq(professionalsTable.isActive, true))
      .orderBy(asc(professionalsTable.name));
    const [servicesMap, avatars] = await Promise.all([
      servicesOfProfessionals(rows.map((row) => row.id), { admin: false }),
      avatarByProfessional(rows),
    ]);
    res.json(
      rows.map((row) => ({
        id: row.id,
        name: row.name,
        photoUrl: row.photoUrl ?? avatars.get(row.id) ?? null,
        specialties: row.specialties,
        services: servicesMap.get(row.id) ?? [],
      })),
    );
  }),
);

professionalsRouter.get(
  '/professionals/:id',
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const [row] = await db
      .select()
      .from(professionalsTable)
      .where(and(eq(professionalsTable.id, id), eq(professionalsTable.isActive, true)))
      .limit(1);
    if (!row) throw notFound('Profissional não encontrada.');
    const [servicesMap, schedules, avatars] = await Promise.all([
      servicesOfProfessionals([row.id], { admin: false }),
      schedulesOf(row.id),
      avatarByProfessional([row]),
    ]);
    res.json({
      id: row.id,
      name: row.name,
      photoUrl: row.photoUrl ?? avatars.get(row.id) ?? null,
      specialties: row.specialties,
      services: servicesMap.get(row.id) ?? [],
      schedules: schedules.filter((schedule) => schedule.isActive),
    });
  }),
);

// ---------------------------------------------------------------------------
// Admin: CRUD
// ---------------------------------------------------------------------------

const listProfessionalsQuery = z.object({
  q: z.string().trim().max(120).optional(),
  active: z.enum(['true', 'false', 'all']).default('all'),
});

professionalsRouter.get(
  '/admin/professionals',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const query = parseQuery(listProfessionalsQuery, req);
    const conditions: SQL[] = [];
    if (query.active !== 'all') {
      conditions.push(eq(professionalsTable.isActive, query.active === 'true'));
    }
    if (query.q) {
      const term = `%${query.q.replace(/[%_\\]/g, '\\$&')}%`;
      const digits = query.q.replace(/\D/g, '');
      const search: SQL[] = [
        ilike(professionalsTable.name, term),
        ilike(professionalsTable.specialties, term),
      ];
      if (digits.length >= 3) search.push(ilike(professionalsTable.phone, `%${digits}%`));
      const condition = or(...search);
      if (condition) conditions.push(condition);
    }
    const rows = await db
      .select()
      .from(professionalsTable)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(asc(professionalsTable.name));
    const servicesMap = await servicesOfProfessionals(
      rows.map((row) => row.id),
      { admin: true },
    );
    res.json(
      rows.map((row) => serializeAdminProfessional(row, servicesMap.get(row.id) ?? [])),
    );
  }),
);

const createProfessionalSchema = z.object({
  ...professionalFields,
  services: z.array(serviceLinkSchema).max(200).optional(),
  schedules: z.array(scheduleItemSchema).max(100).optional(),
});

professionalsRouter.post(
  '/admin/professionals',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(createProfessionalSchema, req);
    const { services, schedules, ...fields } = body;
    if (services) await assertServicesExist(services);
    if (schedules) validateSchedules(schedules);
    await assertLinkableUser(fields.userId);

    let created;
    try {
      created = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(professionalsTable)
          .values(toDbFields(fields) as typeof professionalsTable.$inferInsert)
          .returning();
        if (!row) throw new Error('insert professionals sem retorno');
        if (services) await replaceServices(tx, row.id, services);
        if (schedules) await replaceSchedules(tx, row.id, schedules);
        await syncLinkedRole(tx, null, row.userId);
        return syncProfessionalPhoto(tx, row, fields.photoUrl !== undefined);
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw conflict('Esta conta já está vinculada a outra profissional.');
      }
      throw err;
    }

    await logAudit({
      userId: authUser(req).id,
      action: 'professional.create',
      entity: 'professionals',
      entityId: created.id,
      metadata: {
        name: created.name,
        serviceIds: services?.map((link) => link.serviceId) ?? [],
        scheduleCount: schedules?.length ?? 0,
      },
      ip: clientIp(req),
    });
    res.status(201).json(await detailOf(created));
  }),
);

professionalsRouter.get(
  '/admin/professionals/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const row = await getProfessionalOr404(parseIdParam(req));
    res.json(await detailOf(row));
  }),
);

const updateProfessionalSchema = z
  .object({
    ...professionalFields,
    name: nameSchema.optional(),
    services: z.array(serviceLinkSchema).max(200).optional(),
    schedules: z.array(scheduleItemSchema).max(100).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'Nada para atualizar.');

professionalsRouter.patch(
  '/admin/professionals/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const body = parseBody(updateProfessionalSchema, req);
    const before = await getProfessionalOr404(id);
    const { services, schedules, ...fields } = body;
    if (services) await assertServicesExist(services);
    if (schedules) validateSchedules(schedules);
    await assertLinkableUser(fields.userId);

    let updated;
    try {
      updated = await db.transaction(async (tx) => {
        let row = before;
        if (Object.keys(fields).length > 0) {
          const [updatedRow] = await tx
            .update(professionalsTable)
            .set(toDbFields(fields))
            .where(eq(professionalsTable.id, id))
            .returning();
          if (!updatedRow) throw notFound('Profissional não encontrada.');
          row = updatedRow;
        }
        if (services) await replaceServices(tx, id, services);
        if (schedules) await replaceSchedules(tx, id, schedules);
        await syncLinkedRole(tx, before.userId, row.userId);
        return syncProfessionalPhoto(tx, row, fields.photoUrl !== undefined);
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw conflict('Esta conta já está vinculada a outra profissional.');
      }
      throw err;
    }

    const changes = changedFields(
      before as unknown as Record<string, unknown>,
      fields as Record<string, unknown>,
    );
    await logAudit({
      userId: authUser(req).id,
      action: 'professional.update',
      entity: 'professionals',
      entityId: id,
      metadata: {
        changes,
        ...(services
          ? { servicesReplacedWith: services.map((link) => link.serviceId) }
          : {}),
        ...(schedules ? { schedulesReplacedCount: schedules.length } : {}),
      },
      ip: clientIp(req),
    });
    res.json(await detailOf(updated));
  }),
);


// ---------------------------------------------------------------------------
// Conta de acesso da profissional (só admin cria/vincula/desativa)
// ---------------------------------------------------------------------------
// Sem conta criada/vinculada pelo admin, a profissional NÃO entra na
// área administrativa. Conta nova nasce com senha temporária (exibida
// uma única vez ao admin p/ repassar) e troca obrigatória no 1º login.

function temporaryPassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const group = () =>
    Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join('');
  return `${group()}-${group()}-${group()}`;
}

const createAccountSchema = z.object({ email: emailSchema });

professionalsRouter.post(
  '/admin/professionals/:id/account',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const { email } = parseBody(createAccountSchema, req);
    const professional = await getProfessionalOr404(id);
    if (professional.userId) {
      throw conflict(
        'Esta profissional já tem conta vinculada. Use redefinir senha ou desative o acesso antes.',
      );
    }
    const [existing] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.email, email))
      .limit(1);
    if (existing?.role === 'admin') {
      throw badRequest('Este e-mail é da administradora e não pode virar conta de profissional.');
    }
    if (existing) {
      const [linkedElsewhere] = await db
        .select({ id: professionalsTable.id })
        .from(professionalsTable)
        .where(eq(professionalsTable.userId, existing.id))
        .limit(1);
      if (linkedElsewhere) {
        throw conflict('Este e-mail já está vinculado a outra profissional.');
      }
    }

    const temp = existing ? null : temporaryPassword();
    const passwordHash = temp ? await hashPassword(temp) : null;
    let account;
    try {
      account = await db.transaction(async (tx) => {
        let user = existing;
        if (!user) {
          const [created] = await tx
            .insert(usersTable)
            .values({
              name: professional.name,
              email,
              passwordHash: passwordHash!,
              role: 'professional',
              phone: professional.phone,
              whatsapp: professional.phone,
              mustChangePassword: true,
              isActive: true,
            })
            .returning();
          if (!created) throw new Error('insert users sem retorno');
          user = created;
        } else {
          const [promoted] = await tx
            .update(usersTable)
            .set({ role: 'professional', isActive: true })
            .where(eq(usersTable.id, user.id))
            .returning();
          user = promoted ?? user;
          // Sessões antigas de cliente caem: o próximo login já entra
          // com o escopo de profissional.
          await tx
            .update(sessionsTable)
            .set({ revokedAt: new Date() })
            .where(and(eq(sessionsTable.userId, user.id), isNull(sessionsTable.revokedAt)));
        }
        await tx
          .update(professionalsTable)
          .set({ userId: user.id })
          .where(eq(professionalsTable.id, id));
        return user;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw conflict('Este e-mail já está em uso ou vinculado a outra profissional.');
      }
      throw err;
    }

    await logAudit({
      userId: me.id,
      action: existing ? 'professional.account_link' : 'professional.account_create',
      entity: 'professionals',
      entityId: id,
      metadata: { accountUserId: account.id, email: account.email },
      ip: clientIp(req),
    });
    res.status(201).json({
      account: {
        id: account.id,
        email: account.email,
        role: account.role,
        mustChangePassword: account.mustChangePassword,
      },
      // Senha temporária só nesta resposta, uma única vez.
      temporaryPassword: temp,
      linkedExistingAccount: Boolean(existing),
    });
  }),
);

professionalsRouter.post(
  '/admin/professionals/:id/account/reset-password',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const professional = await getProfessionalOr404(id);
    if (!professional.userId) throw badRequest('Esta profissional ainda não tem conta de acesso.');
    const temp = temporaryPassword();
    await db.transaction(async (tx) => {
      await tx
        .update(usersTable)
        .set({ passwordHash: await hashPassword(temp), mustChangePassword: true })
        .where(eq(usersTable.id, professional.userId!));
      await tx
        .update(sessionsTable)
        .set({ revokedAt: new Date() })
        .where(
          and(eq(sessionsTable.userId, professional.userId!), isNull(sessionsTable.revokedAt)),
        );
    });
    await logAudit({
      userId: me.id,
      action: 'professional.account_reset_password',
      entity: 'professionals',
      entityId: id,
      metadata: { accountUserId: professional.userId },
      ip: clientIp(req),
    });
    res.json({ temporaryPassword: temp });
  }),
);

professionalsRouter.delete(
  '/admin/professionals/:id/account',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const professional = await getProfessionalOr404(id);
    if (!professional.userId) throw badRequest('Esta profissional não tem conta vinculada.');
    const accountUserId = professional.userId;
    await db.transaction(async (tx) => {
      await tx
        .update(professionalsTable)
        .set({ userId: null })
        .where(eq(professionalsTable.id, id));
      // Acesso administrativo desligado na hora: papel volta a cliente
      // e todas as sessões são revogadas.
      await tx
        .update(usersTable)
        .set({ role: 'client', mustChangePassword: false })
        .where(and(eq(usersTable.id, accountUserId), eq(usersTable.role, 'professional')));
      await tx
        .update(sessionsTable)
        .set({ revokedAt: new Date() })
        .where(and(eq(sessionsTable.userId, accountUserId), isNull(sessionsTable.revokedAt)));
    });
    await logAudit({
      userId: me.id,
      action: 'professional.account_deactivate',
      entity: 'professionals',
      entityId: id,
      metadata: { accountUserId },
      ip: clientIp(req),
    });
    res.json({ ok: true });
  }),
);

async function setProfessionalActive(
  req: Parameters<typeof authUser>[0],
  id: number,
  isActive: boolean,
) {
  const before = await getProfessionalOr404(id);
  const [updated] = await db
    .update(professionalsTable)
    .set({ isActive })
    .where(eq(professionalsTable.id, id))
    .returning();
  if (!updated) throw notFound('Profissional não encontrada.');
  if (!isActive && updated.userId) {
    // Desativar corta o acesso na hora: sessões da conta revogadas.
    await db.update(sessionsTable).set({ revokedAt: new Date() })
      .where(and(eq(sessionsTable.userId, updated.userId), isNull(sessionsTable.revokedAt)));
  }
  if (before.isActive !== isActive) {
    await logAudit({
      userId: authUser(req).id,
      action: isActive ? 'professional.activate' : 'professional.deactivate',
      entity: 'professionals',
      entityId: id,
      metadata: { changes: { isActive: { from: before.isActive, to: isActive } } },
      ip: clientIp(req),
    });
  }
  return updated;
}

professionalsRouter.post(
  '/admin/professionals/:id/activate',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const updated = await setProfessionalActive(req, parseIdParam(req), true);
    res.json({ ok: true, professional: await detailOf(updated) });
  }),
);

professionalsRouter.post(
  '/admin/professionals/:id/deactivate',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const updated = await setProfessionalActive(req, parseIdParam(req), false);
    res.json({ ok: true, professional: await detailOf(updated) });
  }),
);

professionalsRouter.delete(
  '/admin/professionals/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const updated = await setProfessionalActive(req, parseIdParam(req), false);
    res.json({ ok: true, professional: await detailOf(updated) });
  }),
);

// ---------------------------------------------------------------------------
// Admin: serviços habilitados (vínculo com overrides)
// ---------------------------------------------------------------------------

const replaceServicesSchema = z.object({
  services: z.array(serviceLinkSchema).max(200),
});

professionalsRouter.put(
  '/admin/professionals/:id/services',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const { services } = parseBody(replaceServicesSchema, req);
    const professional = await getProfessionalOr404(id);
    await assertServicesExist(services);
    await db.transaction(async (tx) => replaceServices(tx, id, services));
    await logAudit({
      userId: authUser(req).id,
      action: 'professional.services_update',
      entity: 'professionals',
      entityId: id,
      metadata: { serviceIds: services.map((link) => link.serviceId) },
      ip: clientIp(req),
    });
    res.json(await detailOf(professional));
  }),
);

professionalsRouter.post(
  '/admin/professionals/:id/services',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const link = parseBody(serviceLinkSchema, req);
    const professional = await getProfessionalOr404(id);
    await assertServicesExist([link]);
    const [existing] = await db
      .select({ id: professionalServicesTable.id })
      .from(professionalServicesTable)
      .where(
        and(
          eq(professionalServicesTable.professionalId, id),
          eq(professionalServicesTable.serviceId, link.serviceId),
        ),
      )
      .limit(1);
    if (existing) {
      throw conflict('Esta profissional já está habilitada neste serviço. Edite o vínculo existente.');
    }
    await db.insert(professionalServicesTable).values({
      professionalId: id,
      serviceId: link.serviceId,
      priceCents: link.priceCents ?? null,
      commissionPercent: percentToDb(link.commissionPercent),
      commissionFixedCents: link.commissionFixedCents ?? null,
    });
    await logAudit({
      userId: authUser(req).id,
      action: 'professional.service_add',
      entity: 'professionals',
      entityId: id,
      metadata: { serviceId: link.serviceId },
      ip: clientIp(req),
    });
    res.status(201).json(await detailOf(professional));
  }),
);

professionalsRouter.delete(
  '/admin/professionals/:id/services/:serviceId',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const serviceId = parseIdParam(req, 'serviceId');
    const professional = await getProfessionalOr404(id);
    const deleted = await db
      .delete(professionalServicesTable)
      .where(
        and(
          eq(professionalServicesTable.professionalId, id),
          eq(professionalServicesTable.serviceId, serviceId),
        ),
      )
      .returning({ id: professionalServicesTable.id });
    if (deleted.length === 0) throw notFound('Vínculo com o serviço não encontrado.');
    await logAudit({
      userId: authUser(req).id,
      action: 'professional.service_remove',
      entity: 'professionals',
      entityId: id,
      metadata: { serviceId },
      ip: clientIp(req),
    });
    res.json({ ok: true, professional: await detailOf(professional) });
  }),
);

// ---------------------------------------------------------------------------
// Admin: grade semanal
// ---------------------------------------------------------------------------

const replaceSchedulesSchema = z.object({
  schedules: z.array(scheduleItemSchema).max(100),
});

professionalsRouter.put(
  '/admin/professionals/:id/schedules',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const { schedules } = parseBody(replaceSchedulesSchema, req);
    const professional = await getProfessionalOr404(id);
    validateSchedules(schedules);
    await db.transaction(async (tx) => replaceSchedules(tx, id, schedules));
    await logAudit({
      userId: authUser(req).id,
      action: 'professional.schedules_update',
      entity: 'professionals',
      entityId: id,
      metadata: { schedules },
      ip: clientIp(req),
    });
    res.json(await detailOf(professional));
  }),
);

professionalsRouter.post(
  '/admin/professionals/:id/schedules',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const item = parseBody(scheduleItemSchema, req);
    const professional = await getProfessionalOr404(id);
    const existing = await db
      .select()
      .from(professionalSchedulesTable)
      .where(eq(professionalSchedulesTable.professionalId, id));
    validateSchedules([
      ...existing.map((row) => ({
        weekday: row.weekday,
        startTime: row.startTime,
        endTime: row.endTime,
        isActive: row.isActive,
      })),
      item,
    ]);
    const [created] = await db
      .insert(professionalSchedulesTable)
      .values({
        professionalId: id,
        weekday: item.weekday,
        startTime: item.startTime,
        endTime: item.endTime,
        isActive: item.isActive ?? true,
      })
      .returning();
    if (!created) throw new Error('insert professional_schedules sem retorno');
    await logAudit({
      userId: authUser(req).id,
      action: 'professional.schedule_add',
      entity: 'professionals',
      entityId: id,
      metadata: { schedule: item },
      ip: clientIp(req),
    });
    res.status(201).json({ schedule: serializeSchedule(created), professional: await detailOf(professional) });
  }),
);

professionalsRouter.delete(
  '/admin/professionals/:id/schedules/:scheduleId',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const scheduleId = parseIdParam(req, 'scheduleId');
    const professional = await getProfessionalOr404(id);
    const deleted = await db
      .delete(professionalSchedulesTable)
      .where(
        and(
          eq(professionalSchedulesTable.id, scheduleId),
          eq(professionalSchedulesTable.professionalId, id),
        ),
      )
      .returning({ id: professionalSchedulesTable.id });
    if (deleted.length === 0) throw notFound('Horário da grade não encontrado.');
    await logAudit({
      userId: authUser(req).id,
      action: 'professional.schedule_remove',
      entity: 'professionals',
      entityId: id,
      metadata: { scheduleId },
      ip: clientIp(req),
    });
    res.json({ ok: true, professional: await detailOf(professional) });
  }),
);

// ---------------------------------------------------------------------------
// Admin: bloqueios / folgas / férias / pausas
// ---------------------------------------------------------------------------

const blockKindSchema = z.enum(['folga', 'ferias', 'pausa', 'bloqueio'], {
  message: 'Tipo de bloqueio inválido: use folga, ferias, pausa ou bloqueio.',
});

const createBlockSchema = z.object({
  startsAt: dateTimeSchema('o início do bloqueio'),
  endsAt: dateTimeSchema('o fim do bloqueio'),
  kind: blockKindSchema.default('bloqueio'),
  reason: optionalTextSchema('Motivo', 500),
});

const updateBlockSchema = z
  .object({
    startsAt: dateTimeSchema('o início do bloqueio').optional(),
    endsAt: dateTimeSchema('o fim do bloqueio').optional(),
    kind: blockKindSchema.optional(),
    reason: optionalTextSchema('Motivo', 500),
  })
  .refine((value) => Object.keys(value).length > 0, 'Nada para atualizar.');

async function assertBlockValid(
  professionalId: number,
  startsAt: Date,
  endsAt: Date,
  exceptBlockId?: number,
) {
  if (startsAt.getTime() >= endsAt.getTime()) {
    throw badRequest('O bloqueio deve começar antes de terminar.');
  }
  const overlapping = await db
    .select()
    .from(scheduleBlocksTable)
    .where(
      and(
        eq(scheduleBlocksTable.professionalId, professionalId),
        lt(scheduleBlocksTable.startsAt, endsAt),
        gt(scheduleBlocksTable.endsAt, startsAt),
        ...(exceptBlockId ? [sql`${scheduleBlocksTable.id} <> ${exceptBlockId}`] : []),
      ),
    )
    .limit(1);
  if (overlapping.length > 0) {
    const other = overlapping[0] as BlockRow;
    throw conflict(
      `Já existe um bloqueio (${other.kind}) sobreposto a este período. Ajuste as datas ou edite o bloqueio existente.`,
    );
  }
}

const listBlocksQuery = z.object({
  from: dateOnlySchema.optional(),
  to: dateOnlySchema.optional(),
});

professionalsRouter.get(
  '/admin/professionals/:id/blocks',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const query = parseQuery(listBlocksQuery, req);
    await getProfessionalOr404(id);
    const conditions: SQL[] = [eq(scheduleBlocksTable.professionalId, id)];
    if (query.from) conditions.push(gte(scheduleBlocksTable.endsAt, salonDayRange(query.from).start));
    if (query.to) conditions.push(lt(scheduleBlocksTable.startsAt, salonDayRange(query.to).end));
    const rows = await db
      .select()
      .from(scheduleBlocksTable)
      .where(and(...conditions))
      .orderBy(asc(scheduleBlocksTable.startsAt));
    res.json(rows.map(serializeBlock));
  }),
);

professionalsRouter.post(
  '/admin/professionals/:id/blocks',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const body = parseBody(createBlockSchema, req);
    await getProfessionalOr404(id);
    await assertBlockValid(id, body.startsAt, body.endsAt);
    const [created] = await db
      .insert(scheduleBlocksTable)
      .values({
        professionalId: id,
        startsAt: body.startsAt,
        endsAt: body.endsAt,
        kind: body.kind,
        reason: body.reason ?? null,
      })
      .returning();
    if (!created) throw new Error('insert schedule_blocks sem retorno');
    await logAudit({
      userId: authUser(req).id,
      action: 'professional.block_create',
      entity: 'professionals',
      entityId: id,
      metadata: { blockId: created.id, kind: created.kind, startsAt: created.startsAt, endsAt: created.endsAt },
      ip: clientIp(req),
    });
    res.status(201).json(serializeBlock(created));
  }),
);

professionalsRouter.patch(
  '/admin/professionals/:id/blocks/:blockId',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const blockId = parseIdParam(req, 'blockId');
    const body = parseBody(updateBlockSchema, req);
    await getProfessionalOr404(id);
    const [before] = await db
      .select()
      .from(scheduleBlocksTable)
      .where(
        and(eq(scheduleBlocksTable.id, blockId), eq(scheduleBlocksTable.professionalId, id)),
      )
      .limit(1);
    if (!before) throw notFound('Bloqueio não encontrado.');
    await assertBlockValid(
      id,
      body.startsAt ?? before.startsAt,
      body.endsAt ?? before.endsAt,
      blockId,
    );
    const [updated] = await db
      .update(scheduleBlocksTable)
      .set(body)
      .where(eq(scheduleBlocksTable.id, blockId))
      .returning();
    if (!updated) throw notFound('Bloqueio não encontrado.');
    await logAudit({
      userId: authUser(req).id,
      action: 'professional.block_update',
      entity: 'professionals',
      entityId: id,
      metadata: { blockId, fields: Object.keys(body) },
      ip: clientIp(req),
    });
    res.json(serializeBlock(updated));
  }),
);

professionalsRouter.delete(
  '/admin/professionals/:id/blocks/:blockId',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const blockId = parseIdParam(req, 'blockId');
    await getProfessionalOr404(id);
    const deleted = await db
      .delete(scheduleBlocksTable)
      .where(
        and(eq(scheduleBlocksTable.id, blockId), eq(scheduleBlocksTable.professionalId, id)),
      )
      .returning({ id: scheduleBlocksTable.id });
    if (deleted.length === 0) throw notFound('Bloqueio não encontrado.');
    await logAudit({
      userId: authUser(req).id,
      action: 'professional.block_delete',
      entity: 'professionals',
      entityId: id,
      metadata: { blockId },
      ip: clientIp(req),
    });
    res.json({ ok: true });
  }),
);

// ---------------------------------------------------------------------------
// Admin: performance real (agendamentos + financeiro + comissões)
// ?from=YYYY-MM-DD&to=YYYY-MM-DD no fuso do salão; sem parâmetros = tudo.
// ---------------------------------------------------------------------------

const performanceQuery = z.object({
  from: dateOnlySchema.optional(),
  to: dateOnlySchema.optional(),
});

professionalsRouter.get(
  '/admin/professionals/:id/performance',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const query = parseQuery(performanceQuery, req);
    const professional = await getProfessionalOr404(id);
    if (query.from && query.to && query.from > query.to) {
      throw badRequest('Período inválido: a data inicial é depois da final.');
    }
    const periodStart = query.from ? salonDayRange(query.from).start : null;
    const periodEnd = query.to ? salonDayRange(query.to).end : null;
    const inPeriod = (column: typeof appointmentsTable.startsAt): SQL[] => [
      ...(periodStart ? [gte(column, periodStart)] : []),
      ...(periodEnd ? [lt(column, periodEnd)] : []),
    ];

    const appointments = await db
      .select()
      .from(appointmentsTable)
      .where(
        and(
          eq(appointmentsTable.professionalId, id),
          ...inPeriod(appointmentsTable.startsAt),
        ),
      )
      .orderBy(desc(appointmentsTable.startsAt));

    const completed = appointments.filter((row) => row.status === 'concluido');
    let revenueCents = 0;
    let appointmentsWithoutPrice = 0;
    const byService = new Map<number, { count: number; revenueCents: number }>();
    for (const row of completed) {
      const net = row.priceCents == null ? null : Math.max(0, row.priceCents - row.discountCents);
      if (net == null) appointmentsWithoutPrice += 1;
      else revenueCents += net;
      const entry = byService.get(row.serviceId) ?? { count: 0, revenueCents: 0 };
      entry.count += 1;
      entry.revenueCents += net ?? 0;
      byService.set(row.serviceId, entry);
    }

    const serviceRows =
      byService.size > 0
        ? await db
            .select({ id: servicesTable.id, name: servicesTable.name })
            .from(servicesTable)
            .where(inArray(servicesTable.id, [...byService.keys()]))
        : [];
    const serviceName = new Map(serviceRows.map((row) => [row.id, row.name]));
    const topServices = [...byService.entries()]
      .map(([serviceId, entry]) => ({
        serviceId,
        serviceName: serviceName.get(serviceId) ?? null,
        count: entry.count,
        revenueCents: entry.revenueCents,
      }))
      .sort((a, b) => b.count - a.count || b.revenueCents - a.revenueCents)
      .slice(0, 5);

    // Financeiro recebido vinculado à profissional (outra lente do mesmo
    // dinheiro: lançamento efetivamente recebido, pela data de pagamento).
    const financial = await db
      .select()
      .from(financialTransactionsTable)
      .where(
        and(
          eq(financialTransactionsTable.professionalId, id),
          eq(financialTransactionsTable.kind, 'receita'),
          eq(financialTransactionsTable.status, 'recebido'),
        ),
      );
    const financialRevenueCents = financial
      .filter((row) => {
        const when = row.paidAt ?? row.createdAt;
        if (periodStart && when < periodStart) return false;
        if (periodEnd && when >= periodEnd) return false;
        return true;
      })
      .reduce((sum, row) => sum + row.amountCents, 0);

    const commissionRows = await db
      .select({ status: commissionsTable.status, total: sql<number>`coalesce(sum(${commissionsTable.amountCents}), 0)` })
      .from(commissionsTable)
      .where(eq(commissionsTable.professionalId, id))
      .groupBy(commissionsTable.status);
    const commissionTotal = (status: string) =>
      Number(commissionRows.find((row) => row.status === status)?.total ?? 0);

    const now = new Date();
    const upcomingRows = await db
      .select()
      .from(appointmentsTable)
      .where(
        and(
          eq(appointmentsTable.professionalId, id),
          gt(appointmentsTable.startsAt, now),
          inArray(appointmentsTable.status, ['aguardando_confirmacao', 'confirmado', 'em_andamento']),
        ),
      )
      .orderBy(asc(appointmentsTable.startsAt))
      .limit(10);
    const [upcomingServices, upcomingClients] = await Promise.all([
      upcomingRows.length > 0
        ? db
            .select({ id: servicesTable.id, name: servicesTable.name })
            .from(servicesTable)
            .where(inArray(servicesTable.id, [...new Set(upcomingRows.map((r) => r.serviceId))]))
        : Promise.resolve([]),
      upcomingRows.length > 0
        ? db
            .select({ id: clientsTable.id, name: clientsTable.name })
            .from(clientsTable)
            .where(inArray(clientsTable.id, [...new Set(upcomingRows.map((r) => r.clientId))]))
        : Promise.resolve([]),
    ]);
    const upcomingServiceName = new Map(upcomingServices.map((row) => [row.id, row.name]));
    const upcomingClientName = new Map(upcomingClients.map((row) => [row.id, row.name]));

    const countByStatus = (status: string) =>
      appointments.filter((row) => row.status === status).length;

    res.json({
      professionalId: id,
      professionalName: professional.name,
      period: { from: query.from ?? null, to: query.to ?? null },
      totalAppointments: appointments.length,
      completedAppointments: completed.length,
      cancelledAppointments: countByStatus('cancelado'),
      noShowAppointments: countByStatus('nao_compareceu'),
      upcomingAppointments:
        countByStatus('aguardando_confirmacao') +
        countByStatus('confirmado') +
        countByStatus('em_andamento'),
      /** Soma (preço − desconto) dos concluídos no período. */
      revenueCents,
      appointmentsWithoutPrice,
      averageTicketCents:
        completed.length > 0 ? Math.round(revenueCents / completed.length) : 0,
      /** Receitas 'recebido' do financeiro vinculadas a ela, por paidAt. */
      financialRevenueCents,
      commissions: {
        pendingCents: commissionTotal('pendente'),
        paidCents: commissionTotal('pago'),
      },
      topServices,
      nextAppointments: upcomingRows.map((row) => ({
        id: row.id,
        startsAt: row.startsAt,
        endsAt: row.endsAt,
        status: row.status,
        serviceId: row.serviceId,
        serviceName: upcomingServiceName.get(row.serviceId) ?? null,
        clientId: row.clientId,
        clientName: upcomingClientName.get(row.clientId) ?? null,
        priceCents: row.priceCents,
      })),
    });
  }),
);
