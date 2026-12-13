/**
 * Rotas de clientes (Fase 4 — Operação, frente A).
 *
 * Admin: listar com busca+paginação, ficha completa com resumo real de
 * agendamentos, criar cliente sem conta, corrigir cadastro com auditoria
 * antes/depois, histórico de auditoria, ativar/desativar.
 * A própria cliente usa GET/PATCH /me/profile (routes/me.ts).
 *
 * ATENÇÃO ao registrar: montar clientsRouter ANTES de adminRouter — o
 * GET /admin/clients antigo (admin.ts) é substituído por este (busca,
 * paginação e headers X-Total-*; o corpo continua sendo um array).
 */
import { Router, type Response } from 'express';
import { z } from 'zod';
import {
  appointmentsTable,
  auditLogsTable,
  clientLinkRequestsTable,
  clientsTable,
  db,
  professionalsTable,
  servicesTable,
  usersTable,
} from '@workspace/db';
import { and, asc, count, desc, eq, gt, ilike, inArray, lt, or, sql, type SQL } from 'drizzle-orm';
import { logAudit } from '../lib/audit.js';
import { approveLinkRequest } from '../lib/client-link.js';
import { toDateOnly } from '../lib/dates.js';
import { asyncHandler, conflict, notFound } from '../lib/errors.js';
import { clientIp } from '../lib/session.js';
import {
  birthDateSchema,
  nameSchema,
  optionalCepSchema,
  optionalCpfSchema,
  optionalEmailSchema,
  optionalPhoneBrSchema,
  optionalTextSchema,
  optionalUfSchema,
  optionalWhatsappBrSchema,
  paginationQuerySchema,
  parseBody,
  parseIdParam,
  parseQuery,
} from '../lib/validation.js';
import { authUser, requireAdmin, requireAdminOrProfessional } from '../middlewares/auth.js';

export const clientsRouter = Router();

type ClientRow = typeof clientsTable.$inferSelect;
type AppointmentRow = typeof appointmentsTable.$inferSelect;

export function serializeClient(client: ClientRow) {
  return {
    id: client.id,
    userId: client.userId,
    hasAccount: client.userId != null,
    name: client.name,
    birthDate: toDateOnly(client.birthDate),
    phone: client.phone,
    whatsapp: client.whatsapp,
    email: client.email,
    cpf: client.cpf,
    rg: client.rg,
    address: client.address,
    cep: client.cep,
    city: client.city,
    state: client.state,
    occupation: client.occupation,
    referredBy: client.referredBy,
    preferences: client.preferences,
    notes: client.notes,
    isActive: client.isActive,
    createdAt: client.createdAt,
    updatedAt: client.updatedAt,
  };
}

const clientFields = {
  name: nameSchema,
  birthDate: birthDateSchema,
  phone: optionalPhoneBrSchema,
  whatsapp: optionalWhatsappBrSchema,
  email: optionalEmailSchema,
  cpf: optionalCpfSchema,
  rg: optionalTextSchema('RG', 30),
  address: optionalTextSchema('Endereço', 300),
  cep: optionalCepSchema,
  city: optionalTextSchema('Cidade', 120),
  state: optionalUfSchema,
  occupation: optionalTextSchema('Profissão', 120),
  referredBy: optionalTextSchema('Indicação', 120),
  preferences: z
    .record(z.string(), z.unknown())
    .refine((v) => JSON.stringify(v).length <= 16_384, 'Preferências muito grandes.')
    .optional(),
  notes: optionalTextSchema('Observações', 4000),
  isActive: z.boolean().optional(),
};

const createClientSchema = z.object(clientFields);
const updateClientSchema = z
  .object({ ...clientFields, name: nameSchema.optional() })
  .refine((value) => Object.keys(value).length > 0, 'Nada para atualizar.');

function setPaginationHeaders(res: Response, total: number, page: number, pageSize: number) {
  res.setHeader('X-Total-Count', String(total));
  res.setHeader('X-Page', String(page));
  res.setHeader('X-Page-Size', String(pageSize));
  res.setHeader('X-Total-Pages', String(Math.max(1, Math.ceil(total / pageSize))));
}

/** Campos alterados com antes/depois, para a auditoria. */
function changedFields(
  before: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, { from: unknown; to: unknown }> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const [key, to] of Object.entries(patch)) {
    const from = key === 'birthDate' ? toDateOnly(before[key]) : before[key];
    if (JSON.stringify(from ?? null) !== JSON.stringify(to ?? null)) {
      changes[key] = { from: from ?? null, to: to ?? null };
    }
  }
  return changes;
}

async function getClientOr404(id: number): Promise<ClientRow> {
  const [client] = await db
    .select()
    .from(clientsTable)
    .where(eq(clientsTable.id, id))
    .limit(1);
  if (!client) throw notFound('Cliente não encontrada.');
  return client;
}

/**
 * Duplicidade de cadastro: e-mail e CPF identificam a pessoa. Se já existe
 * ficha com o mesmo e-mail/CPF, orienta usar a existente em vez de duplicar.
 * (WhatsApp pode ser compartilhado na família, então não bloqueia.)
 */
async function assertNoDuplicate(
  input: { email?: string | null; cpf?: string | null },
  exceptId?: number,
) {
  if (input.email) {
    const [existing] = await db
      .select({ id: clientsTable.id, name: clientsTable.name })
      .from(clientsTable)
      .where(sql`lower(${clientsTable.email}) = ${input.email.toLowerCase()}`)
      .limit(1);
    if (existing && existing.id !== exceptId) {
      throw conflict(
        `Já existe uma cliente cadastrada com este e-mail: ${existing.name} (ficha ${existing.id}). Use a ficha existente.`,
      );
    }
  }
  if (input.cpf) {
    const [existing] = await db
      .select({ id: clientsTable.id, name: clientsTable.name })
      .from(clientsTable)
      .where(eq(clientsTable.cpf, input.cpf))
      .limit(1);
    if (existing && existing.id !== exceptId) {
      throw conflict(
        `Já existe uma cliente cadastrada com este CPF: ${existing.name} (ficha ${existing.id}). Use a ficha existente.`,
      );
    }
  }
}

/** Resumo de agendamento para a ficha (nomes reais, sem vazar o resto). */
async function summarizeAppointments(rows: AppointmentRow[]) {
  if (rows.length === 0) return [];
  const serviceIds = [...new Set(rows.map((r) => r.serviceId))];
  const professionalIds = [...new Set(rows.map((r) => r.professionalId))];
  const [services, professionals] = await Promise.all([
    db
      .select({ id: servicesTable.id, name: servicesTable.name })
      .from(servicesTable)
      .where(inArray(servicesTable.id, serviceIds)),
    db
      .select({ id: professionalsTable.id, name: professionalsTable.name })
      .from(professionalsTable)
.where(inArray(professionalsTable.id, professionalIds)),
  ]);
  const serviceName = new Map(services.map((s) => [s.id, s.name]));
  const professionalName = new Map(professionals.map((p) => [p.id, p.name]));
  return rows.map((row) => ({
    id: row.id,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    status: row.status,
    serviceId: row.serviceId,
    serviceName: serviceName.get(row.serviceId) ?? null,
    professionalId: row.professionalId,
    professionalName: professionalName.get(row.professionalId) ?? null,
    priceCents: row.priceCents,
    discountCents: row.discountCents,
  }));
}

// ---------------------------------------------------------------------------
// GET /admin/clients?q=&active=&page=&pageSize=
// Busca em nome/e-mail e, pelos dígitos, telefone/WhatsApp/CPF.
// Resposta: array de clientes + headers X-Total-Count/X-Page/X-Page-Size/
// X-Total-Pages (compatível com a lista antiga).
// ---------------------------------------------------------------------------

const listClientsQuery = paginationQuerySchema.extend({
  q: z.string().trim().max(120).optional(),
  active: z.enum(['true', 'false', 'all']).default('all'),
});

clientsRouter.get(
  '/admin/clients',
  ...requireAdminOrProfessional,
  asyncHandler(async (req, res) => {
    const query = parseQuery(listClientsQuery, req);
    const conditions: SQL[] = [];
    // Profissional busca só as clientes que ela já atendeu (p/ o
    // agendamento manual) e recebe só o mínimo p/ identificar.
    const scopedProfessionalId =
      req.authUser?.role === 'professional' ? req.linkedProfessional?.id : undefined;
    if (scopedProfessionalId !== undefined) {
      conditions.push(
        sql`exists (select 1 from appointments a where a.client_id = ${clientsTable.id} and a.professional_id = ${scopedProfessionalId})`,
      );
    }
    if (query.active !== 'all') {
      conditions.push(eq(clientsTable.isActive, query.active === 'true'));
    }
    if (query.q) {
      const term = `%${query.q.replace(/[%_\\]/g, '\\$&')}%`;
      const digits = query.q.replace(/\D/g, '');
      const search: SQL[] = [
        ilike(clientsTable.name, term),
        ilike(clientsTable.email, term),
        ilike(clientsTable.phone, term),
        ilike(clientsTable.whatsapp, term),
      ];
      if (digits.length >= 3) {
        const digitTerm = `%${digits}%`;
        search.push(
          ilike(clientsTable.phone, digitTerm),
          ilike(clientsTable.whatsapp, digitTerm),
          ilike(clientsTable.cpf, digitTerm),
        );
      }
      const searchCondition = or(...search);
      if (searchCondition) conditions.push(searchCondition);
    }
    const where = conditions.length > 0 ? and(...conditions) : undefined;
    const [totalRow] = await db
      .select({ total: count() })
      .from(clientsTable)
      .where(where);
    const rows = await db
      .select()
      .from(clientsTable)
      .where(where)
      .orderBy(asc(clientsTable.name), asc(clientsTable.id))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    setPaginationHeaders(res, totalRow?.total ?? 0, query.page, query.pageSize);
    res.json(
      scopedProfessionalId !== undefined
        ? rows.map((client) => ({
            id: client.id,
            userId: client.userId,
            hasAccount: client.userId != null,
            name: client.name,
            phone: client.phone,
            whatsapp: client.whatsapp,
            email: client.email,
            isActive: client.isActive,
          }))
        : rows.map(serializeClient),
    );
  }),
);

// ---------------------------------------------------------------------------
// POST /admin/clients — cria cliente sem conta de acesso (userId null).
// ---------------------------------------------------------------------------

clientsRouter.post(
  '/admin/clients',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(createClientSchema, req);
    await assertNoDuplicate(body);
    const [created] = await db.insert(clientsTable).values(body).returning();
    if (!created) throw new Error('insert clients sem retorno');
    await logAudit({
      userId: authUser(req).id,
      action: 'client.create',
      entity: 'clients',
      entityId: created.id,
      metadata: { name: created.name, hasAccount: false },
      ip: clientIp(req),
    });
    res.status(201).json(serializeClient(created));
  }),
);

// ---------------------------------------------------------------------------
// GET /admin/clients/:id — ficha completa + resumo real de agendamentos.
// ---------------------------------------------------------------------------

clientsRouter.get(
  '/admin/clients/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const client = await getClientOr404(id);
    const now = new Date();

    const [byStatus, lastRows, nextRows, recentRows] = await Promise.all([
      db
        .select({ status: appointmentsTable.status, total: count() })
        .from(appointmentsTable)
        .where(eq(appointmentsTable.clientId, id))
        .groupBy(appointmentsTable.status),
      // Último atendimento = concluído mais recente.
      db
        .select()
        .from(appointmentsTable)
        .where(
          and(
            eq(appointmentsTable.clientId, id),
            eq(appointmentsTable.status, 'concluido'),
            lt(appointmentsTable.startsAt, now),
          ),
        )
        .orderBy(desc(appointmentsTable.startsAt))
        .limit(1),
      db
        .select()
        .from(appointmentsTable)
        .where(
          and(
            eq(appointmentsTable.clientId, id),
            gt(appointmentsTable.startsAt, now),
            inArray(appointmentsTable.status, ['aguardando_confirmacao', 'confirmado', 'em_andamento']),
          ),
        )
        .orderBy(asc(appointmentsTable.startsAt))
        .limit(1),
      db
        .select()
        .from(appointmentsTable)
        .where(eq(appointmentsTable.clientId, id))
        .orderBy(desc(appointmentsTable.startsAt))
        .limit(10),
    ]);

    const statusCount = (status: string) =>
      byStatus.find((row) => row.status === status)?.total ?? 0;
    const [lastAppointment] = await summarizeAppointments(lastRows);
    const [nextAppointment] = await summarizeAppointments(nextRows);

    res.json({
      client: serializeClient(client),
      summary: {
        totalAppointments: byStatus.reduce((sum, row) => sum + row.total, 0),
        completedAppointments: statusCount('concluido'),
        cancelledAppointments: statusCount('cancelado'),
        noShowAppointments: statusCount('nao_compareceu'),
        upcomingAppointments:
          statusCount('aguardando_confirmacao') +
          statusCount('confirmado') +
          statusCount('em_andamento'),
        lastAppointment: lastAppointment ?? null,
        nextAppointment: nextAppointment ?? null,
      },
      recentAppointments: await summarizeAppointments(recentRows),
    });
  }),
);

// ---------------------------------------------------------------------------
// PATCH /admin/clients/:id — corrige cadastro; auditoria com antes/depois.
// Nome/telefone/WhatsApp/nascimento sincronizam com a conta vinculada;
// e-mail da ficha NÃO altera o e-mail de login (operação de conta).
// ---------------------------------------------------------------------------

clientsRouter.patch(
  '/admin/clients/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const body = parseBody(updateClientSchema, req);
    const before = await getClientOr404(id);
    await assertNoDuplicate(body, id);

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(clientsTable)
        .set(body)
        .where(eq(clientsTable.id, id))
        .returning();
      if (!row) throw notFound('Cliente não encontrada.');
      if (row.userId != null) {
        const userPatch: Record<string, unknown> = {};
        if (body.name !== undefined) userPatch.name = body.name;
        if (body.phone !== undefined) userPatch.phone = body.phone;
        if (body.whatsapp !== undefined) userPatch.whatsapp = body.whatsapp;
        if (body.birthDate !== undefined) userPatch.birthDate = body.birthDate;
        if (Object.keys(userPatch).length > 0) {
          await tx.update(usersTable).set(userPatch).where(eq(usersTable.id, row.userId));
        }
      }
      return row;
    });

    const changes = changedFields(
      before as unknown as Record<string, unknown>,
      body as Record<string, unknown>,
    );
    if (Object.keys(changes).length > 0) {
      await logAudit({
        userId: authUser(req).id,
        action: 'client.update',
        entity: 'clients',
        entityId: id,
        metadata: { changedFields: Object.keys(changes) },
        ip: clientIp(req),
      });
    }
    res.json(serializeClient(updated));
  }),
);

// ---------------------------------------------------------------------------
// Ativar / desativar (DELETE = desativar, preservando histórico).
// Desativar a ficha não desativa a conta de acesso da cliente.
// ---------------------------------------------------------------------------

async function setClientActive(req: Parameters<typeof authUser>[0], id: number, isActive: boolean) {
  const before = await getClientOr404(id);
  const [updated] = await db
    .update(clientsTable)
    .set({ isActive })
    .where(eq(clientsTable.id, id))
    .returning();
  if (!updated) throw notFound('Cliente não encontrada.');
  if (before.isActive !== isActive) {
    await logAudit({
      userId: authUser(req).id,
      action: isActive ? 'client.activate' : 'client.deactivate',
      entity: 'clients',
      entityId: id,
      metadata: { changes: { isActive: { from: before.isActive, to: isActive } } },
      ip: clientIp(req),
    });
  }
  return updated;
}

clientsRouter.post(
  '/admin/clients/:id/activate',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const updated = await setClientActive(req, parseIdParam(req), true);
    res.json({ ok: true, client: serializeClient(updated) });
  }),
);

clientsRouter.post(
  '/admin/clients/:id/deactivate',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const updated = await setClientActive(req, parseIdParam(req), false);
    res.json({ ok: true, client: serializeClient(updated) });
  }),
);

// Apagar várias clientes de uma vez (multisseleção na tela Clientes).
// Quem tem agendamento ou conta no app não é apagada de verdade
// (histórico preservado): é desativada e some das listas ativas.
// Contato importado sem histórico é apagado permanentemente.
const bulkDeleteSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(1000),
});

clientsRouter.post(
  '/admin/clients/bulk-delete',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const { ids } = parseBody(bulkDeleteSchema, req);
    const uniqueIds = [...new Set(ids)];
    const rows = await db
      .select({ id: clientsTable.id, userId: clientsTable.userId })
      .from(clientsTable)
      .where(inArray(clientsTable.id, uniqueIds));
    const found = new Set(rows.map((r) => r.id));
    const withAppointments = new Set(
      (
        await db
          .selectDistinct({ clientId: appointmentsTable.clientId })
          .from(appointmentsTable)
          .where(inArray(appointmentsTable.clientId, uniqueIds))
      ).map((r) => r.clientId),
    );
    const deletable = rows
      .filter((r) => r.userId == null && !withAppointments.has(r.id))
      .map((r) => r.id);
    const kept = rows.filter((r) => !deletable.includes(r.id)).map((r) => r.id);

    let deleted = 0;
    if (deletable.length > 0) {
      try {
        const gone = await db
          .delete(clientsTable)
          .where(inArray(clientsTable.id, deletable))
          .returning({ id: clientsTable.id });
        deleted = gone.length;
      } catch {
        // Algum vínculo impede apagar: desativa em vez de falhar tudo.
        kept.push(...deletable);
      }
    }
    let deactivated = 0;
    if (kept.length > 0) {
      const off = await db
        .update(clientsTable)
        .set({ isActive: false })
        .where(inArray(clientsTable.id, kept))
        .returning({ id: clientsTable.id });
      deactivated = off.length;
    }
    await logAudit({
      userId: authUser(req).id,
      action: 'client.bulk_delete',
      entity: 'clients',
      metadata: { requested: uniqueIds.length, deleted, deactivated },
      ip: clientIp(req),
    });
    res.json({
      ok: true,
      deleted,
      deactivated,
      notFound: uniqueIds.filter((id) => !found.has(id)).length,
    });
  }),
);

clientsRouter.delete(
  '/admin/clients/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const updated = await setClientActive(req, parseIdParam(req), false);
    res.json({ ok: true, client: serializeClient(updated) });
  }),
);

// ---------------------------------------------------------------------------
// GET /admin/clients/:id/history — auditoria da ficha (mais recente primeiro).
// ---------------------------------------------------------------------------

clientsRouter.get(
  '/admin/clients/:id/history',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    await getClientOr404(id);
    const rows = await db
      .select({
        id: auditLogsTable.id,
        action: auditLogsTable.action,
        actorUserId: auditLogsTable.userId,
        actorName: usersTable.name,
        metadata: auditLogsTable.metadata,
        ip: auditLogsTable.ip,
        createdAt: auditLogsTable.createdAt,
      })
      .from(auditLogsTable)
      .leftJoin(usersTable, eq(usersTable.id, auditLogsTable.userId))
      .where(
        and(eq(auditLogsTable.entity, 'clients'), eq(auditLogsTable.entityId, String(id))),
      )
      .orderBy(desc(auditLogsTable.createdAt), desc(auditLogsTable.id))
      .limit(100);
    res.json(rows);
  }),
);

// ---------------------------------------------------------------------------
// Vínculo conta nova ↔ ficha pré-cadastrada (auditoria 2026-12-12, A1):
// cadastro público não herda a ficha só pelo e-mail. O admin confirma
// aqui quando o e-mail não está configurado ou a cliente pede no salão.
// ---------------------------------------------------------------------------

clientsRouter.get(
  '/admin/client-link-requests',
  ...requireAdmin,
  asyncHandler(async (_req, res) => {
    const rows = await db
      .select({
        id: clientLinkRequestsTable.id,
        userId: clientLinkRequestsTable.userId,
        clientId: clientLinkRequestsTable.clientId,
        expiresAt: clientLinkRequestsTable.expiresAt,
        createdAt: clientLinkRequestsTable.createdAt,
        userName: usersTable.name,
        userEmail: usersTable.email,
        clientName: clientsTable.name,
        clientEmail: clientsTable.email,
        clientWhatsapp: clientsTable.whatsapp,
      })
      .from(clientLinkRequestsTable)
      .innerJoin(usersTable, eq(usersTable.id, clientLinkRequestsTable.userId))
      .innerJoin(clientsTable, eq(clientsTable.id, clientLinkRequestsTable.clientId))
      .where(eq(clientLinkRequestsTable.status, 'pending'))
      .orderBy(desc(clientLinkRequestsTable.createdAt));
    res.json(rows);
  }),
);

clientsRouter.post(
  '/admin/client-link-requests/:id/approve',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const result = await approveLinkRequest(id, me.id);
    await logAudit({
      userId: me.id,
      action: 'client.link_approved',
      entity: 'clients',
      entityId: result.clientId,
      metadata: { linkedUserId: result.userId, requestId: id },
      ip: clientIp(req),
    });
    res.json({ ok: true, ...result });
  }),
);

clientsRouter.post(
  '/admin/client-link-requests/:id/reject',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const [updated] = await db
      .update(clientLinkRequestsTable)
      .set({ status: 'rejected', resolvedAt: new Date(), resolvedBy: me.id })
      .where(
        and(
          eq(clientLinkRequestsTable.id, id),
          eq(clientLinkRequestsTable.status, 'pending'),
        ),
      )
      .returning({ id: clientLinkRequestsTable.id, clientId: clientLinkRequestsTable.clientId });
    if (!updated) throw notFound('Pedido de vínculo não encontrado ou já resolvido.');
    await logAudit({
      userId: me.id,
      action: 'client.link_rejected',
      entity: 'clients',
      entityId: updated.clientId,
      metadata: { requestId: id },
      ip: clientIp(req),
    });
    res.json({ ok: true });
  }),
);
