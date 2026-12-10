/**
 * Pacotes de serviços (Fase 8 complementar).
 *
 * Admin:
 * - GET    /api/admin/packages            modelos (ativos e inativos)
 * - POST   /api/admin/packages            {name,description?,photoUrl?,
 *   priceCents,validityKind:'mes_civil'|'dias_corridos',validityDays?,
 *   items:[{serviceId,sessionsPerPeriod}],isActive?,
 *   noShowConsumesSession?}  (cancelamento nunca debita)
 * - PATCH  /api/admin/packages/:id        parcial; items substitui tudo
 * - DELETE /api/admin/packages/:id        soft (isActive=false)
 * - GET    /api/admin/client-packages?status=&clientId=&packageId=
 *   {items, summary:{total,aguardandoPagamento,ativos,vencidos,
 *    cancelados,receitaCents,recebidoCents,usagesConsumidas}}
 * - POST   /api/admin/client-packages {clientId,packageId} registra
 *   contratação (receita única pendente; baixa presencial pelo
 *   financeiro ativa)
 * - POST   /api/admin/client-packages/:id/activate ativação manual
 *   (presencial confirmado; sem duplicar receita)
 *
 * Cliente:
 * - GET  /api/packages        modelos ativos p/ contratar
 * - POST /api/me/packages {packageId} contrata (receita única
 *   pendente; aguardando_pagamento até a baixa integral)
 * - GET  /api/me/packages     próprios: status, validade, itens com
 *   used/remaining do período atual e histórico de uso
 *
 * Cliente em CRUD/admin: 403. Sem login: 401. Isolamento: cliente só
 * vê/contrata/usa os próprios pacotes.
 */
import { Router } from 'express';
import { z } from 'zod';
import {
  clientPackagesTable,
  clientsTable,
  db,
  financialTransactionsTable,
  packageItemsTable,
  packageTemplatesTable,
  packageUsagesTable,
  servicesTable,
} from '@workspace/db';
import { and, asc, desc, eq, inArray, type SQL } from 'drizzle-orm';
import { logAudit } from '../lib/audit.js';
import { asyncHandler, badRequest, notFound } from '../lib/errors.js';
import {
  activateClientPackageManually,
  computedPackageStatus,
  loadTemplateItems,
  loadUsagesByClientPackage,
  purchasePackage,
  serializeClientPackage,
  serializePackageTemplate,
} from '../lib/packages.js';
import { clientIp } from '../lib/session.js';
import {
  centsSchema,
  optionalImageSchema,
  optionalTextSchema,
  parseBody,
  parseIdParam,
  parseQuery,
} from '../lib/validation.js';
import { authUser, requireAdmin, requireAuth } from '../middlewares/auth.js';

export const packagesRouter = Router();

const idSchema = z
  .union([z.number().int().positive(), z.string().regex(/^\d+$/).transform(Number)])
  .refine((v) => Number.isSafeInteger(v) && v > 0, 'Identificador inválido.');

const packageItemSchema = z.object({
  serviceId: idSchema,
  sessionsPerPeriod: z
    .number({ message: 'Informe as sessões por período.' })
    .int('Sessões devem ser um número inteiro.')
    .min(1, 'Sessões por período deve ser pelo menos 1.')
    .max(100, 'Sessões por período máximo é 100.'),
});

const packageFields = {
  name: z.string().trim().min(2, 'Informe o nome do pacote.').max(120, 'Nome muito longo.'),
  description: optionalTextSchema('Descrição', 1000),
  photoUrl: optionalImageSchema('Foto do pacote'),
  priceCents: centsSchema('o preço do pacote'),
  validityKind: z.enum(['mes_civil', 'dias_corridos'], {
    message: 'Validade inválida: use mes_civil ou dias_corridos.',
  }),
  validityDays: z
    .number()
    .int('Validade em dias inteiros.')
    .min(1, 'Validade mínima é 1 dia.')
    .max(3650, 'Validade máxima é 3650 dias.')
    .optional()
    .nullable(),
  items: z
    .array(packageItemSchema)
    .min(1, 'Informe pelo menos um serviço do pacote.')
    .max(20, 'Pacote com serviços demais.'),
  isActive: z.boolean().optional(),
  noShowConsumesSession: z.boolean().optional(),
};

function assertPackageRules(body: {
  validityKind?: string;
  validityDays?: number | null;
  items?: Array<{ serviceId: number }>;
}) {
  if (body.validityKind === 'dias_corridos' && body.validityDays == null) {
    throw badRequest('Pacote por dias corridos exige validityDays.');
  }
  if (body.items) {
    const ids = body.items.map((item) => item.serviceId);
    if (new Set(ids).size !== ids.length) {
      throw badRequest('Serviço duplicado nos itens do pacote.');
    }
  }
}

async function assertServicesExist(serviceIds: number[]) {
  const rows = await db
    .select({ id: servicesTable.id })
    .from(servicesTable)
    .where(inArray(servicesTable.id, serviceIds));
  if (rows.length !== new Set(serviceIds).size) {
    throw badRequest('Um dos serviços do pacote não existe.');
  }
}

async function templateOr404(id: number) {
  const [template] = await db
    .select()
    .from(packageTemplatesTable)
    .where(eq(packageTemplatesTable.id, id))
    .limit(1);
  if (!template) throw notFound('Pacote não encontrado.');
  return template;
}

async function serializeTemplates(
  templates: Array<typeof packageTemplatesTable.$inferSelect>,
  withSoldCount = false,
) {
  const itemsMap = await loadTemplateItems(
    db,
    templates.map((t) => t.id),
  );
  let soldCount = new Map<number, number>();
  if (withSoldCount && templates.length) {
    const sold = await db
      .select({ packageId: clientPackagesTable.packageId })
      .from(clientPackagesTable)
      .where(
        inArray(
          clientPackagesTable.packageId,
          templates.map((t) => t.id),
        ),
      );
    for (const row of sold) {
      soldCount.set(row.packageId, (soldCount.get(row.packageId) ?? 0) + 1);
    }
  }
  return templates.map((template) =>
    serializePackageTemplate(template, itemsMap.get(template.id) ?? [], {
      soldCount: withSoldCount ? (soldCount.get(template.id) ?? 0) : undefined,
    }),
  );
}

// ---------------------------------------------------------------------------
// Admin CRUD
// ---------------------------------------------------------------------------

packagesRouter.get(
  '/admin/packages',
  ...requireAdmin,
  asyncHandler(async (_req, res) => {
    const templates = await db
      .select()
      .from(packageTemplatesTable)
      .orderBy(desc(packageTemplatesTable.isActive), asc(packageTemplatesTable.name));
    res.json({ items: await serializeTemplates(templates, true) });
  }),
);

const createPackageSchema = z.object(packageFields);

packagesRouter.post(
  '/admin/packages',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(createPackageSchema, req);
    assertPackageRules(body);
    await assertServicesExist(body.items.map((i) => i.serviceId));
    const created = await db.transaction(async (tx) => {
      const [template] = await tx
        .insert(packageTemplatesTable)
        .values({
          name: body.name,
          description: body.description ?? null,
          photoUrl: body.photoUrl ?? null,
          priceCents: body.priceCents,
          validityKind: body.validityKind,
          validityDays: body.validityDays ?? null,
          isActive: body.isActive ?? true,
          noShowConsumesSession: body.noShowConsumesSession ?? false,
        })
        .returning();
      await tx.insert(packageItemsTable).values(
        body.items.map((item) => ({
          packageId: template!.id,
          serviceId: item.serviceId,
          sessionsPerPeriod: item.sessionsPerPeriod,
        })),
      );
      return template!;
    });
    await logAudit({
      userId: me.id,
      action: 'package.create',
      entity: 'package_templates',
      entityId: created.id,
      metadata: { name: created.name, priceCents: created.priceCents },
      ip: clientIp(req),
    });
    const [item] = await serializeTemplates([created], true);
    res.status(201).json(item);
  }),
);

const updatePackageSchema = z
  .object({
    ...packageFields,
    name: packageFields.name.optional(),
    priceCents: packageFields.priceCents.optional(),
    validityKind: packageFields.validityKind.optional(),
    items: packageFields.items.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nada para atualizar.');

packagesRouter.patch(
  '/admin/packages/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const body = parseBody(updatePackageSchema, req);
    const current = await templateOr404(id);
    assertPackageRules({
      validityKind: body.validityKind ?? current.validityKind,
      validityDays:
        body.validityDays !== undefined ? body.validityDays : current.validityDays,
      items: body.items,
    });
    if (body.items) await assertServicesExist(body.items.map((i) => i.serviceId));
    const updated = await db.transaction(async (tx) => {
      const { items, ...fields } = body;
      const [template] = await tx
        .update(packageTemplatesTable)
        .set(fields)
        .where(eq(packageTemplatesTable.id, id))
        .returning();
      if (items) {
        await tx
          .delete(packageItemsTable)
          .where(eq(packageItemsTable.packageId, id));
        await tx.insert(packageItemsTable).values(
          items.map((item) => ({
            packageId: id,
            serviceId: item.serviceId,
            sessionsPerPeriod: item.sessionsPerPeriod,
          })),
        );
      }
      return template!;
    });
    await logAudit({
      userId: me.id,
      action: 'package.update',
      entity: 'package_templates',
      entityId: id,
      metadata: { fields: Object.keys(body) },
      ip: clientIp(req),
    });
    const [item] = await serializeTemplates([updated], true);
    res.json(item);
  }),
);

packagesRouter.delete(
  '/admin/packages/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    await templateOr404(id);
    const [updated] = await db
      .update(packageTemplatesTable)
      .set({ isActive: false })
      .where(eq(packageTemplatesTable.id, id))
      .returning();
    await logAudit({
      userId: me.id,
      action: 'package.deactivate',
      entity: 'package_templates',
      entityId: id,
      metadata: {},
      ip: clientIp(req),
    });
    const [item] = await serializeTemplates([updated!], true);
    res.json({ ok: true, package: item });
  }),
);

// ---------------------------------------------------------------------------
// Cliente: catálogo + contratação + meus pacotes
// ---------------------------------------------------------------------------

packagesRouter.get(
  '/packages',
  requireAuth,
  asyncHandler(async (_req, res) => {
    const templates = await db
      .select()
      .from(packageTemplatesTable)
      .where(eq(packageTemplatesTable.isActive, true))
      .orderBy(asc(packageTemplatesTable.name), asc(packageTemplatesTable.id));
    res.json({ items: await serializeTemplates(templates) });
  }),
);

async function ownClient(userId: number) {
  const [client] = await db
    .select()
    .from(clientsTable)
    .where(eq(clientsTable.userId, userId))
    .limit(1);
  return client ?? null;
}

async function serializeClientPackages(
  rows: Array<typeof clientPackagesTable.$inferSelect>,
  options: { withClientName?: boolean } = {},
) {
  const usagesMap = await loadUsagesByClientPackage(
    db,
    rows.map((r) => r.id),
  );
  const transactionIds = rows
    .map((r) => r.financialTransactionId)
    .filter((id): id is number => id != null);
  const transactions = transactionIds.length
    ? await db
        .select()
        .from(financialTransactionsTable)
        .where(inArray(financialTransactionsTable.id, transactionIds))
    : [];
  const transactionById = new Map(transactions.map((t) => [t.id, t]));
  let clientName = new Map<number, string>();
  if (options.withClientName && rows.length) {
    const clients = await db
      .select({ id: clientsTable.id, name: clientsTable.name })
      .from(clientsTable)
      .where(
        inArray(
          clientsTable.id,
          [...new Set(rows.map((r) => r.clientId))],
        ),
      );
    clientName = new Map(clients.map((c) => [c.id, c.name]));
  }
  return rows.map((row) => {
    const transaction =
      row.financialTransactionId != null
        ? transactionById.get(row.financialTransactionId)
        : undefined;
    return serializeClientPackage(row, usagesMap.get(row.id) ?? [], {
      clientName: options.withClientName
        ? (clientName.get(row.clientId) ?? null)
        : undefined,
      transaction: transaction
        ? {
            id: transaction.id,
            status: transaction.status,
            amountCents: transaction.amountCents,
            paidAmountCents: transaction.paidAmountCents,
          }
        : null,
    });
  });
}

const purchaseSchema = z.object({ packageId: idSchema });

packagesRouter.post(
  '/me/packages',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(purchaseSchema, req);
    const client = await ownClient(me.id);
    if (!client) throw notFound('Cadastro de cliente não encontrado.');
    const created = await db.transaction(async (tx) =>
      purchasePackage(tx, {
        clientId: client.id,
        packageId: body.packageId,
        createdBy: me.id,
      }),
    );
    await logAudit({
      userId: me.id,
      action: 'package.purchase',
      entity: 'client_packages',
      entityId: created.id,
      metadata: {
        clientId: client.id,
        packageId: body.packageId,
        priceCents: created.priceCents,
        status: created.status,
        financialTransactionId: created.financialTransactionId,
      },
      ip: clientIp(req),
    });
    const [item] = await serializeClientPackages([created]);
    res.status(201).json(item);
  }),
);

packagesRouter.get(
  '/me/packages',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const client = await ownClient(me.id);
    if (!client) {
      res.json({ items: [] });
      return;
    }
    const rows = await db
      .select()
      .from(clientPackagesTable)
      .where(eq(clientPackagesTable.clientId, client.id))
      .orderBy(desc(clientPackagesTable.purchasedAt), desc(clientPackagesTable.id));
    res.json({ items: await serializeClientPackages(rows) });
  }),
);

// ---------------------------------------------------------------------------
// Admin: contratações
// ---------------------------------------------------------------------------

const adminClientPackagesQuery = z.object({
  status: z
    .enum(['aguardando_pagamento', 'ativo', 'vencido', 'cancelado'])
    .optional(),
  clientId: z.coerce.number().int().positive().optional(),
  packageId: z.coerce.number().int().positive().optional(),
});

packagesRouter.get(
  '/admin/client-packages',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const query = parseQuery(adminClientPackagesQuery, req);
    const conditions: SQL[] = [];
    if (query.clientId != null) {
      conditions.push(eq(clientPackagesTable.clientId, query.clientId));
    }
    if (query.packageId != null) {
      conditions.push(eq(clientPackagesTable.packageId, query.packageId));
    }
    const rows = await db
      .select()
      .from(clientPackagesTable)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(clientPackagesTable.purchasedAt), desc(clientPackagesTable.id));
    const now = new Date();
    const filtered = query.status
      ? rows.filter((row) => computedPackageStatus(row, now) === query.status)
      : rows;
    const items = await serializeClientPackages(filtered, {
      withClientName: true,
    });
    const usages = filtered.length
      ? await db
          .select()
          .from(packageUsagesTable)
          .where(
            inArray(
              packageUsagesTable.clientPackageId,
              filtered.map((r) => r.id),
            ),
          )
      : [];
    const summary = {
      total: filtered.length,
      aguardandoPagamento: filtered.filter(
        (r) => computedPackageStatus(r, now) === 'aguardando_pagamento',
      ).length,
      ativos: filtered.filter((r) => computedPackageStatus(r, now) === 'ativo')
        .length,
      vencidos: filtered.filter((r) => computedPackageStatus(r, now) === 'vencido')
        .length,
      cancelados: filtered.filter(
        (r) => computedPackageStatus(r, now) === 'cancelado',
      ).length,
      receitaCents: filtered.reduce((sum, r) => sum + r.priceCents, 0),
      recebidoCents: items.reduce(
        (sum, item) => sum + (item.financialTransaction?.paidAmountCents ?? 0),
        0,
      ),
      usagesConsumidas: usages.filter((u) => u.status === 'consumida').length,
      usagesReservadas: usages.filter((u) => u.status === 'reservada').length,
    };
    res.json({ items, summary });
  }),
);

const adminPurchaseSchema = z.object({
  clientId: idSchema,
  packageId: idSchema,
});

packagesRouter.post(
  '/admin/client-packages',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(adminPurchaseSchema, req);
    const created = await db.transaction(async (tx) =>
      purchasePackage(tx, {
        clientId: body.clientId,
        packageId: body.packageId,
        createdBy: me.id,
      }),
    );
    await logAudit({
      userId: me.id,
      action: 'package.purchase_admin',
      entity: 'client_packages',
      entityId: created.id,
      metadata: {
        clientId: body.clientId,
        packageId: body.packageId,
        priceCents: created.priceCents,
        status: created.status,
        financialTransactionId: created.financialTransactionId,
      },
      ip: clientIp(req),
    });
    const [item] = await serializeClientPackages([created], {
      withClientName: true,
    });
    res.status(201).json(item);
  }),
);


packagesRouter.post(
  '/admin/client-packages/:id/activate',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const updated = await db.transaction(async (tx) =>
      activateClientPackageManually(tx, id),
    );
    await logAudit({
      userId: me.id,
      action: 'package.activate_manual',
      entity: 'client_packages',
      entityId: id,
      metadata: {
        clientId: updated.clientId,
        packageId: updated.packageId,
        financialTransactionId: updated.financialTransactionId,
      },
      ip: clientIp(req),
    });
    const [item] = await serializeClientPackages([updated], {
      withClientName: true,
    });
    res.json(item);
  }),
);
