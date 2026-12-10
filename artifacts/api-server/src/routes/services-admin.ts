/**
 * Rotas de serviços (Fase 4 — Operação, frente A).
 *
 * Público: GET /services e /services/:id (ativos) com profissionais
 * habilitadas e preço efetivo por profissional (override quando houver).
 * Campos antigos do catálogo são mantidos (id, name, description, photoUrl,
 * priceCents, durationMinutes, bufferMinutes) — category, sortOrder e
 * professionals são acréscimos.
 * Admin: CRUD completo (incl. comissão e foto), vínculo de profissionais
 * com overrides; exclusão = desativar (histórico preservado).
 *
 * ATENÇÃO ao registrar: montar servicesAdminRouter ANTES de salonRouter —
 * GET /services e POST/PATCH/DELETE /admin/services antigos (salon.ts) são
 * substituídos por estes (que incluem comissão e profissionais).
 */
import { Router } from 'express';
import { z } from 'zod';
import {
  db,
  professionalServicesTable,
  professionalsTable,
  servicesTable,
} from '@workspace/db';
import { and, asc, eq, ilike, inArray, or, type SQL } from 'drizzle-orm';
import { logAudit } from '../lib/audit.js';
import { asyncHandler, badRequest, conflict, notFound } from '../lib/errors.js';
import { clientIp } from '../lib/session.js';
import {
  nameSchema,
  optionalCentsSchema,
  optionalImageSchema,
  optionalPercentSchema,
  optionalTextSchema,
  parseBody,
  parseIdParam,
  parseQuery,
  percentToDb,
  percentToNumber,
} from '../lib/validation.js';
import { authUser, requireAdmin } from '../middlewares/auth.js';

export const servicesAdminRouter = Router();

type ServiceRow = typeof servicesTable.$inferSelect;

interface ServiceProfessionalView {
  professionalId: number;
  name: string;
  photoUrl: string | null;
  /** Preço efetivo com esta profissional (override ou preço do serviço). */
  priceCents: number | null;
  hasPriceOverride: boolean;
  /** Só admin. */
  commissionPercent?: number | null;
  commissionFixedCents?: number | null;
  professionalIsActive?: boolean;
}

async function professionalsOfServices(
  serviceIds: number[],
  opts: { admin: boolean },
): Promise<Map<number, ServiceProfessionalView[]>> {
  const result = new Map<number, ServiceProfessionalView[]>();
  if (serviceIds.length === 0) return result;
  const rows = await db
    .select({
      serviceId: professionalServicesTable.serviceId,
      professionalId: professionalsTable.id,
      name: professionalsTable.name,
      photoUrl: professionalsTable.photoUrl,
      professionalIsActive: professionalsTable.isActive,
      servicePriceCents: servicesTable.priceCents,
      overridePriceCents: professionalServicesTable.priceCents,
      overrideCommission: professionalServicesTable.commissionPercent,
      serviceCommission: servicesTable.commissionPercent,
      overrideCommissionFixed: professionalServicesTable.commissionFixedCents,
      serviceCommissionFixed: servicesTable.commissionFixedCents,
    })
    .from(professionalServicesTable)
    .innerJoin(
      professionalsTable,
      eq(professionalsTable.id, professionalServicesTable.professionalId),
    )
    .innerJoin(servicesTable, eq(servicesTable.id, professionalServicesTable.serviceId))
    .where(inArray(professionalServicesTable.serviceId, serviceIds))
    .orderBy(asc(professionalsTable.name));
  for (const row of rows) {
    if (!opts.admin && !row.professionalIsActive) continue;
    const view: ServiceProfessionalView = {
      professionalId: row.professionalId,
      name: row.name,
      photoUrl: row.photoUrl,
      priceCents: row.overridePriceCents ?? row.servicePriceCents,
      hasPriceOverride: row.overridePriceCents != null,
    };
    if (opts.admin) {
      view.commissionPercent = percentToNumber(row.overrideCommission ?? row.serviceCommission);
      view.commissionFixedCents = row.overrideCommissionFixed ?? row.serviceCommissionFixed;
      view.professionalIsActive = row.professionalIsActive;
    }
    const list = result.get(row.serviceId) ?? [];
    list.push(view);
    result.set(row.serviceId, list);
  }
  return result;
}

function serializePublicService(row: ServiceRow, professionals: ServiceProfessionalView[]) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    category: row.category,
    photoUrl: row.photoUrl,
    priceCents: row.priceCents, // null = preço a definir
    durationMinutes: row.durationMinutes,
    bufferMinutes: row.bufferMinutes,
    sortOrder: row.sortOrder,
    professionals,
  };
}

function serializeAdminService(row: ServiceRow, professionals: ServiceProfessionalView[]) {
  return {
    ...serializePublicService(row, professionals),
    commissionPercent: percentToNumber(row.commissionPercent),
    commissionFixedCents: row.commissionFixedCents,
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function getServiceOr404(id: number): Promise<ServiceRow> {
  const [row] = await db
    .select()
    .from(servicesTable)
    .where(eq(servicesTable.id, id))
    .limit(1);
  if (!row) throw notFound('Serviço não encontrado.');
  return row;
}

async function adminDetail(row: ServiceRow) {
  const map = await professionalsOfServices([row.id], { admin: true });
  return serializeAdminService(row, map.get(row.id) ?? []);
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const serviceFields = {
  name: nameSchema,
  description: optionalTextSchema('Descrição', 2000),
  category: optionalTextSchema('Categoria', 80),
  photoUrl: optionalImageSchema('Foto do serviço'),
  priceCents: optionalCentsSchema('Preço'),
  durationMinutes: z
    .number({ message: 'Informe a duração em minutos.' })
    .int('Duração deve ser em minutos inteiros.')
    .min(1, 'Duração deve ser maior que zero.')
    .max(24 * 60, 'Duração máxima é 24 horas.'),
  bufferMinutes: z
    .number()
    .int('Intervalo deve ser em minutos inteiros.')
    .min(0, 'Intervalo não pode ser negativo.')
    .max(24 * 60)
    .optional(),
  commissionPercent: optionalPercentSchema('Comissão'),
  commissionFixedCents: optionalCentsSchema('Comissão fixa'),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(100_000).optional(),
};

const professionalLinkSchema = z.object({
  professionalId: z.number().int().positive('Profissional inválida.'),
  priceCents: optionalCentsSchema('Preço'),
  commissionPercent: optionalPercentSchema('Comissão'),
  commissionFixedCents: optionalCentsSchema('Comissão fixa'),
});
type ProfessionalLink = z.infer<typeof professionalLinkSchema>;

/** Aceita professionals:[{professionalId,...}] ou professionalIds:[1,2]. */
const professionalsInputSchema = z
  .object({
    professionals: z.array(professionalLinkSchema).max(200).optional(),
    professionalIds: z.array(z.number().int().positive()).max(200).optional(),
  })
  .transform((value) => {
    if (value.professionals) return value.professionals;
    if (value.professionalIds) {
      return value.professionalIds.map((professionalId) => ({ professionalId }));
    }
    return undefined;
  });

async function parseProfessionalsInput(req: Parameters<typeof parseBody>[1]) {
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (!('professionals' in body) && !('professionalIds' in body)) return undefined;
  return parseBody(professionalsInputSchema, req);
}

async function assertProfessionalsExist(links: ProfessionalLink[]) {
  const ids = links.map((link) => link.professionalId);
  if (new Set(ids).size !== ids.length) {
    throw badRequest('Profissional repetida na lista de habilitadas.');
  }
  if (ids.length === 0) return;
  const rows = await db
    .select({ id: professionalsTable.id })
    .from(professionalsTable)
    .where(inArray(professionalsTable.id, ids));
  const found = new Set(rows.map((row) => row.id));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length > 0) {
    throw badRequest(`Profissional não encontrada: ${missing.join(', ')}.`);
  }
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function replaceProfessionals(tx: Tx, serviceId: number, links: ProfessionalLink[]) {
  await tx
    .delete(professionalServicesTable)
    .where(eq(professionalServicesTable.serviceId, serviceId));
  if (links.length > 0) {
    await tx.insert(professionalServicesTable).values(
      links.map((link) => ({
        serviceId,
        professionalId: link.professionalId,
        priceCents: link.priceCents ?? null,
        commissionPercent: percentToDb(link.commissionPercent),
        commissionFixedCents: link.commissionFixedCents ?? null,
      })),
    );
  }
}

function toDbFields(body: Record<string, unknown>): Record<string, unknown> {
  const fields = { ...body };
  delete fields.professionals;
  delete fields.professionalIds;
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
    const isPhoto = key === 'photoUrl';
    if (JSON.stringify(from ?? null) !== JSON.stringify(to ?? null)) {
      changes[key] = isPhoto
        ? { from: from ? '(foto anterior)' : null, to: to ? '(nova foto)' : null }
        : { from: from ?? null, to: to ?? null };
    }
  }
  return changes;
}

// ---------------------------------------------------------------------------
// Público
// ---------------------------------------------------------------------------

servicesAdminRouter.get(
  '/services',
  asyncHandler(async (_req, res) => {
    const rows = await db
      .select()
      .from(servicesTable)
      .where(eq(servicesTable.isActive, true))
      .orderBy(asc(servicesTable.sortOrder), asc(servicesTable.name));
    const map = await professionalsOfServices(
      rows.map((row) => row.id),
      { admin: false },
    );
    res.json(rows.map((row) => serializePublicService(row, map.get(row.id) ?? [])));
  }),
);

servicesAdminRouter.get(
  '/services/:id',
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const [row] = await db
      .select()
      .from(servicesTable)
      .where(and(eq(servicesTable.id, id), eq(servicesTable.isActive, true)))
      .limit(1);
    if (!row) throw notFound('Serviço não encontrado.');
    const map = await professionalsOfServices([row.id], { admin: false });
    res.json(serializePublicService(row, map.get(row.id) ?? []));
  }),
);

// ---------------------------------------------------------------------------
// Admin: CRUD
// ---------------------------------------------------------------------------

const listServicesQuery = z.object({
  q: z.string().trim().max(120).optional(),
  category: z.string().trim().max(80).optional(),
  active: z.enum(['true', 'false', 'all']).default('all'),
});

servicesAdminRouter.get(
  '/admin/services',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const query = parseQuery(listServicesQuery, req);
    const conditions: SQL[] = [];
    if (query.active !== 'all') {
      conditions.push(eq(servicesTable.isActive, query.active === 'true'));
    }
    if (query.category) conditions.push(eq(servicesTable.category, query.category));
    if (query.q) {
      const term = `%${query.q.replace(/[%_\\]/g, '\\$&')}%`;
      const condition = or(
        ilike(servicesTable.name, term),
        ilike(servicesTable.category, term),
        ilike(servicesTable.description, term),
      );
      if (condition) conditions.push(condition);
    }
    const rows = await db
      .select()
      .from(servicesTable)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(asc(servicesTable.sortOrder), asc(servicesTable.name));
    const map = await professionalsOfServices(
      rows.map((row) => row.id),
      { admin: true },
    );
    res.json(rows.map((row) => serializeAdminService(row, map.get(row.id) ?? [])));
  }),
);

servicesAdminRouter.get(
  '/admin/services/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const row = await getServiceOr404(parseIdParam(req));
    res.json(await adminDetail(row));
  }),
);

const createFieldsSchema = z.object(serviceFields);

servicesAdminRouter.post(
  '/admin/services',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const fields = parseBody(createFieldsSchema, req);
    const professionals = await parseProfessionalsInput(req);
    if (professionals) await assertProfessionalsExist(professionals);

    const created = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(servicesTable)
        .values(toDbFields(fields as Record<string, unknown>) as typeof servicesTable.$inferInsert)
        .returning();
      if (!row) throw new Error('insert services sem retorno');
      if (professionals) await replaceProfessionals(tx, row.id, professionals);
      return row;
    });

    await logAudit({
      userId: authUser(req).id,
      action: 'service.create',
      entity: 'services',
      entityId: created.id,
      metadata: {
        name: created.name,
        professionalIds: professionals?.map((link) => link.professionalId) ?? [],
      },
      ip: clientIp(req),
    });
    res.status(201).json(await adminDetail(created));
  }),
);

const updateFieldsSchema = z
  .object({
    ...serviceFields,
    name: nameSchema.optional(),
    durationMinutes: serviceFields.durationMinutes.optional(),
  })
  .refine(
    (value) => Object.keys(value).length > 0,
    'Nada para atualizar.',
  );

servicesAdminRouter.patch(
  '/admin/services/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const before = await getServiceOr404(id);
    const professionals = await parseProfessionalsInput(req);
    // PATCH só de profissionais também é válido.
    const rawBody = (req.body ?? {}) as Record<string, unknown>;
    const hasFields = Object.keys(rawBody).some(
      (key) => key !== 'professionals' && key !== 'professionalIds',
    );
    const fields = hasFields ? parseBody(updateFieldsSchema, req) : {};
    if (!hasFields && !professionals) throw badRequest('Nada para atualizar.');
    if (professionals) await assertProfessionalsExist(professionals);

    const updated = await db.transaction(async (tx) => {
      let row = before;
      if (hasFields) {
        const [updatedRow] = await tx
          .update(servicesTable)
          .set(toDbFields(fields as Record<string, unknown>))
          .where(eq(servicesTable.id, id))
          .returning();
        if (!updatedRow) throw notFound('Serviço não encontrado.');
        row = updatedRow;
      }
      if (professionals) await replaceProfessionals(tx, id, professionals);
      return row;
    });

    await logAudit({
      userId: authUser(req).id,
      action: 'service.update',
      entity: 'services',
      entityId: id,
      metadata: {
        changes: changedFields(
          before as unknown as Record<string, unknown>,
          fields as Record<string, unknown>,
        ),
        ...(professionals
          ? { professionalsReplacedWith: professionals.map((link) => link.professionalId) }
          : {}),
      },
      ip: clientIp(req),
    });
    res.json(await adminDetail(updated));
  }),
);

async function setServiceActive(
  req: Parameters<typeof authUser>[0],
  id: number,
  isActive: boolean,
) {
  const before = await getServiceOr404(id);
  const [updated] = await db
    .update(servicesTable)
    .set({ isActive })
    .where(eq(servicesTable.id, id))
    .returning();
  if (!updated) throw notFound('Serviço não encontrado.');
  if (before.isActive !== isActive) {
    await logAudit({
      userId: authUser(req).id,
      action: isActive ? 'service.activate' : 'service.deactivate',
      entity: 'services',
      entityId: id,
      metadata: { changes: { isActive: { from: before.isActive, to: isActive } } },
      ip: clientIp(req),
    });
  }
  return updated;
}

servicesAdminRouter.post(
  '/admin/services/:id/activate',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const updated = await setServiceActive(req, parseIdParam(req), true);
    res.json({ ok: true, service: await adminDetail(updated) });
  }),
);

servicesAdminRouter.post(
  '/admin/services/:id/deactivate',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const updated = await setServiceActive(req, parseIdParam(req), false);
    res.json({ ok: true, service: await adminDetail(updated) });
  }),
);

/** Exclusão = desativar (agendamentos e histórico apontam para o serviço). */
servicesAdminRouter.delete(
  '/admin/services/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const updated = await setServiceActive(req, parseIdParam(req), false);
    res.json({ ok: true, service: await adminDetail(updated) });
  }),
);

// ---------------------------------------------------------------------------
// Admin: profissionais habilitadas
// ---------------------------------------------------------------------------

const replaceProfessionalsSchema = z.object({
  professionals: z.array(professionalLinkSchema).max(200),
});

servicesAdminRouter.put(
  '/admin/services/:id/professionals',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const { professionals } = parseBody(replaceProfessionalsSchema, req);
    const service = await getServiceOr404(id);
    await assertProfessionalsExist(professionals);
    await db.transaction(async (tx) => replaceProfessionals(tx, id, professionals));
    await logAudit({
      userId: authUser(req).id,
      action: 'service.professionals_update',
      entity: 'services',
      entityId: id,
      metadata: { professionalIds: professionals.map((link) => link.professionalId) },
      ip: clientIp(req),
    });
    res.json(await adminDetail(service));
  }),
);

servicesAdminRouter.post(
  '/admin/services/:id/professionals',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const link = parseBody(professionalLinkSchema, req);
    const service = await getServiceOr404(id);
    await assertProfessionalsExist([link]);
    const [existing] = await db
      .select({ id: professionalServicesTable.id })
      .from(professionalServicesTable)
      .where(
        and(
          eq(professionalServicesTable.serviceId, id),
          eq(professionalServicesTable.professionalId, link.professionalId),
        ),
      )
      .limit(1);
    if (existing) {
      throw conflict('Esta profissional já está habilitada neste serviço. Edite o vínculo existente.');
    }
    await db.insert(professionalServicesTable).values({
      serviceId: id,
      professionalId: link.professionalId,
      priceCents: link.priceCents ?? null,
      commissionPercent: percentToDb(link.commissionPercent),
      commissionFixedCents: link.commissionFixedCents ?? null,
    });
    await logAudit({
      userId: authUser(req).id,
      action: 'service.professional_add',
      entity: 'services',
      entityId: id,
      metadata: { professionalId: link.professionalId },
      ip: clientIp(req),
    });
    res.status(201).json(await adminDetail(service));
  }),
);

servicesAdminRouter.delete(
  '/admin/services/:id/professionals/:professionalId',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const professionalId = parseIdParam(req, 'professionalId');
    const service = await getServiceOr404(id);
    const deleted = await db
      .delete(professionalServicesTable)
      .where(
        and(
          eq(professionalServicesTable.serviceId, id),
          eq(professionalServicesTable.professionalId, professionalId),
        ),
      )
      .returning({ id: professionalServicesTable.id });
    if (deleted.length === 0) throw notFound('Vínculo com a profissional não encontrado.');
    await logAudit({
      userId: authUser(req).id,
      action: 'service.professional_remove',
      entity: 'services',
      entityId: id,
      metadata: { professionalId },
      ip: clientIp(req),
    });
    res.json({ ok: true, service: await adminDetail(service) });
  }),
);
