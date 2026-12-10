/**
 * Rotas de produtos e estoque (Fase 4 — Operação, frente A). Só admin.
 *
 * Estoque é livro-razão: toda mudança de quantidade passa por
 * stock_movements e atualiza products.stock_quantity na MESMA transação,
 * com a linha do produto travada (SELECT ... FOR UPDATE) — duas saídas
 * simultâneas não furam o estoque nem o deixam negativo.
 * - entrada/saida: quantity = quantidade movimentada (> 0).
 * - ajuste/inventario: quantity = quantidade final contada (>= 0); o
 *   sistema calcula o delta (pode ser 0, registrado mesmo assim).
 * - venda: só pelo POST /sell (gera movimentação 'venda' com custo snapshot
 *   + receita no financeiro, categoria 'Produtos', status 'recebido' e
 *   baixa integral no caixa — Fase 6).
 * PATCH nunca altera stock_quantity direto: use movimentação.
 */
import { Router, type Response } from 'express';
import { z } from 'zod';
import {
  clientsTable,
  db,
  financialTransactionsTable,
  productsTable,
  professionalsTable,
  stockMovementsTable,
  usersTable,
} from '@workspace/db';
import { and, asc, count, desc, eq, ilike, lte, or, sql, type SQL } from 'drizzle-orm';
import { logAudit } from '../lib/audit.js';
import { CATEGORY_PRODUTOS, insertPayment } from '../lib/financial.js';
import { todayKey } from '../lib/dates.js';
import {
  asyncHandler,
  badRequest,
  conflict,
  isUniqueViolation,
  notFound,
} from '../lib/errors.js';
import { clientIp } from '../lib/session.js';
import {
  nameSchema,
  optionalCentsSchema,
  optionalImageSchema,
  optionalTextSchema,
  paginationQuerySchema,
  parseBody,
  parseIdParam,
  parseQuery,
} from '../lib/validation.js';
import { authUser, requireAdmin } from '../middlewares/auth.js';

export const productsRouter = Router();

type ProductRow = typeof productsTable.$inferSelect;
type MovementRow = typeof stockMovementsTable.$inferSelect;

function serializeProduct(row: ProductRow) {
  return {
    id: row.id,
    name: row.name,
    imageUrl: row.imageUrl,
    description: row.description,
    category: row.category,
    costCents: row.costCents,
    priceCents: row.priceCents, // null = preço de venda a definir
    stockQuantity: row.stockQuantity,
    minStock: row.minStock,
    /** Ativo e estoque no mínimo ou abaixo (mesma regra do dashboard). */
    lowStock: row.isActive && row.stockQuantity <= row.minStock,
    supplier: row.supplier,
    internalCode: row.internalCode,
    isActive: row.isActive,
    /** Valor em estoque pelo custo (null se custo não cadastrado). */
    stockValueCents: row.costCents == null ? null : row.costCents * row.stockQuantity,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function serializeMovement(row: MovementRow, createdByName?: string | null) {
  return {
    id: row.id,
    productId: row.productId,
    kind: row.kind,
    /** Com sinal: entrada positiva, saída/venda negativa, ajuste = delta. */
    quantity: row.quantity,
    reason: row.reason,
    createdBy: row.createdBy,
    createdByName: createdByName ?? null,
    createdAt: row.createdAt,
  };
}

function setPaginationHeaders(res: Response, total: number, page: number, pageSize: number) {
  res.setHeader('X-Total-Count', String(total));
  res.setHeader('X-Page', String(page));
  res.setHeader('X-Page-Size', String(pageSize));
  res.setHeader('X-Total-Pages', String(Math.max(1, Math.ceil(total / pageSize))));
}

async function getProductOr404(id: number): Promise<ProductRow> {
  const [row] = await db
    .select()
    .from(productsTable)
    .where(eq(productsTable.id, id))
    .limit(1);
  if (!row) throw notFound('Produto não encontrado.');
  return row;
}

async function assertInternalCodeFree(internalCode: string | null | undefined, exceptId?: number) {
  if (!internalCode) return;
  const [existing] = await db
    .select({ id: productsTable.id, name: productsTable.name })
    .from(productsTable)
    .where(eq(productsTable.internalCode, internalCode))
    .limit(1);
  if (existing && existing.id !== exceptId) {
    throw conflict(
      `Código interno "${internalCode}" já está em uso pelo produto ${existing.name} (id ${existing.id}).`,
    );
  }
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const productFields = {
  name: nameSchema,
  imageUrl: optionalImageSchema('Imagem do produto'),
  description: optionalTextSchema('Descrição', 2000),
  category: optionalTextSchema('Categoria', 80),
  costCents: optionalCentsSchema('Custo'),
  priceCents: optionalCentsSchema('Preço de venda'),
  minStock: z
    .number()
    .int('Estoque mínimo deve ser inteiro.')
    .min(0, 'Estoque mínimo não pode ser negativo.')
    .max(1_000_000)
    .optional(),
  supplier: optionalTextSchema('Fornecedor', 160),
  internalCode: optionalTextSchema('Código interno', 60),
  isActive: z.boolean().optional(),
};

const createProductSchema = z.object({
  ...productFields,
  /** Estoque inicial: vira movimentação 'entrada' na criação. */
  initialStock: z
    .number()
    .int('Estoque inicial deve ser inteiro.')
    .min(0, 'Estoque inicial não pode ser negativo.')
    .max(1_000_000)
    .optional(),
});

const updateProductSchema = z
  .object({ ...productFields, name: nameSchema.optional() })
  .refine((value) => Object.keys(value).length > 0, 'Nada para atualizar.');

function changedFields(
  before: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, { from: unknown; to: unknown }> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const [key, to] of Object.entries(patch)) {
    const from = before[key];
    const isImage = key === 'imageUrl';
    if (JSON.stringify(from ?? null) !== JSON.stringify(to ?? null)) {
      changes[key] = isImage
        ? { from: from ? '(imagem anterior)' : null, to: to ? '(nova imagem)' : null }
        : { from: from ?? null, to: to ?? null };
    }
  }
  return changes;
}

// ---------------------------------------------------------------------------
// Listagem, alerta de estoque baixo e detalhe
// (low-stock ANTES de /:id para não cair no parâmetro)
// ---------------------------------------------------------------------------

const listProductsQuery = paginationQuerySchema.extend({
  q: z.string().trim().max(120).optional(),
  category: z.string().trim().max(80).optional(),
  active: z.enum(['true', 'false', 'all']).default('all'),
  lowStock: z.enum(['true', 'false']).optional(),
});

productsRouter.get(
  '/admin/products',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const query = parseQuery(listProductsQuery, req);
    const conditions: SQL[] = [];
    if (query.active !== 'all') {
      conditions.push(eq(productsTable.isActive, query.active === 'true'));
    }
    if (query.category) conditions.push(eq(productsTable.category, query.category));
    if (query.lowStock === 'true') {
      conditions.push(
        eq(productsTable.isActive, true),
        lte(productsTable.stockQuantity, productsTable.minStock),
      );
    }
    if (query.q) {
      const term = `%${query.q.replace(/[%_\\]/g, '\\$&')}%`;
      const condition = or(
        ilike(productsTable.name, term),
        ilike(productsTable.category, term),
        ilike(productsTable.internalCode, term),
        ilike(productsTable.supplier, term),
        ilike(productsTable.description, term),
      );
      if (condition) conditions.push(condition);
    }
    const where = conditions.length > 0 ? and(...conditions) : undefined;
    const [totalRow] = await db.select({ total: count() }).from(productsTable).where(where);
    const rows = await db
      .select()
      .from(productsTable)
      .where(where)
      .orderBy(asc(productsTable.name), asc(productsTable.id))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    setPaginationHeaders(res, totalRow?.total ?? 0, query.page, query.pageSize);
    res.json(rows.map(serializeProduct));
  }),
);

/** Alerta: ativos com estoque no mínimo ou abaixo, mais críticos primeiro. */
productsRouter.get(
  '/admin/products/low-stock',
  ...requireAdmin,
  asyncHandler(async (_req, res) => {
    const rows = await db
      .select()
      .from(productsTable)
      .where(
        and(
          eq(productsTable.isActive, true),
          lte(productsTable.stockQuantity, productsTable.minStock),
        ),
      )
      .orderBy(
        sql`${productsTable.stockQuantity} - ${productsTable.minStock} ASC`,
        asc(productsTable.name),
      );
    res.json(rows.map(serializeProduct));
  }),
);

productsRouter.get(
  '/admin/products/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const product = await getProductOr404(id);
    const movements = await db
      .select({
        movement: stockMovementsTable,
        createdByName: usersTable.name,
      })
      .from(stockMovementsTable)
      .leftJoin(usersTable, eq(usersTable.id, stockMovementsTable.createdBy))
      .where(eq(stockMovementsTable.productId, id))
      .orderBy(desc(stockMovementsTable.createdAt), desc(stockMovementsTable.id))
      .limit(20);
    res.json({
      ...serializeProduct(product),
      recentMovements: movements.map((row) =>
        serializeMovement(row.movement, row.createdByName),
      ),
    });
  }),
);

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

productsRouter.post(
  '/admin/products',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const body = parseBody(createProductSchema, req);
    const { initialStock, ...fields } = body;
    await assertInternalCodeFree(fields.internalCode);
    const actor = authUser(req);

    let created: ProductRow;
    try {
      created = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(productsTable)
          .values({ ...fields, stockQuantity: initialStock ?? 0 })
          .returning();
        if (!row) throw new Error('insert products sem retorno');
        if (initialStock && initialStock > 0) {
          await tx.insert(stockMovementsTable).values({
            productId: row.id,
            kind: 'entrada',
            quantity: initialStock,
            reason: 'Estoque inicial',
            createdBy: actor.id,
          });
        }
        return row;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw conflict('Código interno já está em uso por outro produto.');
      }
      throw err;
    }

    await logAudit({
      userId: actor.id,
      action: 'product.create',
      entity: 'products',
      entityId: created.id,
      metadata: { name: created.name, initialStock: initialStock ?? 0 },
      ip: clientIp(req),
    });
    res.status(201).json(serializeProduct(created));
  }),
);

productsRouter.patch(
  '/admin/products/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const rawBody = (req.body ?? {}) as Record<string, unknown>;
    if ('stockQuantity' in rawBody || 'initialStock' in rawBody) {
      throw badRequest(
        'A quantidade em estoque não é editada direto: registre uma movimentação (entrada, saída, ajuste ou inventário).',
      );
    }
    const body = parseBody(updateProductSchema, req);
    const before = await getProductOr404(id);
    await assertInternalCodeFree(body.internalCode, id);

    let updated: ProductRow | undefined;
    try {
      [updated] = await db
        .update(productsTable)
        .set(body)
        .where(eq(productsTable.id, id))
        .returning();
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw conflict('Código interno já está em uso por outro produto.');
      }
      throw err;
    }
    if (!updated) throw notFound('Produto não encontrado.');

    const changes = changedFields(
      before as unknown as Record<string, unknown>,
      body as Record<string, unknown>,
    );
    if (Object.keys(changes).length > 0) {
      await logAudit({
        userId: authUser(req).id,
        action: 'product.update',
        entity: 'products',
        entityId: id,
        metadata: { changes },
        ip: clientIp(req),
      });
    }
    res.json(serializeProduct(updated));
  }),
);

async function setProductActive(
  req: Parameters<typeof authUser>[0],
  id: number,
  isActive: boolean,
) {
  const before = await getProductOr404(id);
  const [updated] = await db
    .update(productsTable)
    .set({ isActive })
    .where(eq(productsTable.id, id))
    .returning();
  if (!updated) throw notFound('Produto não encontrado.');
  if (before.isActive !== isActive) {
    await logAudit({
      userId: authUser(req).id,
      action: isActive ? 'product.activate' : 'product.deactivate',
      entity: 'products',
      entityId: id,
      metadata: { changes: { isActive: { from: before.isActive, to: isActive } } },
      ip: clientIp(req),
    });
  }
  return updated;
}

productsRouter.post(
  '/admin/products/:id/activate',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const updated = await setProductActive(req, parseIdParam(req), true);
    res.json({ ok: true, product: serializeProduct(updated) });
  }),
);

productsRouter.post(
  '/admin/products/:id/deactivate',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const updated = await setProductActive(req, parseIdParam(req), false);
    res.json({ ok: true, product: serializeProduct(updated) });
  }),
);

/** Exclusão = desativar (movimentações e financeiro apontam para o produto). */
productsRouter.delete(
  '/admin/products/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const updated = await setProductActive(req, parseIdParam(req), false);
    res.json({ ok: true, product: serializeProduct(updated) });
  }),
);

// ---------------------------------------------------------------------------
// Movimentações (livro-razão)
// ---------------------------------------------------------------------------

const listMovementsQuery = paginationQuerySchema.extend({
  kind: z.enum(['entrada', 'saida', 'ajuste', 'inventario', 'venda']).optional(),
});

productsRouter.get(
  '/admin/products/:id/movements',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const query = parseQuery(listMovementsQuery, req);
    await getProductOr404(id);
    const conditions: SQL[] = [eq(stockMovementsTable.productId, id)];
    if (query.kind) conditions.push(eq(stockMovementsTable.kind, query.kind));
    const where = and(...conditions);
    const [totalRow] = await db
      .select({ total: count() })
      .from(stockMovementsTable)
      .where(where);
    const rows = await db
      .select({ movement: stockMovementsTable, createdByName: usersTable.name })
      .from(stockMovementsTable)
      .leftJoin(usersTable, eq(usersTable.id, stockMovementsTable.createdBy))
      .where(where)
      .orderBy(desc(stockMovementsTable.createdAt), desc(stockMovementsTable.id))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize);
    setPaginationHeaders(res, totalRow?.total ?? 0, query.page, query.pageSize);
    res.json(rows.map((row) => serializeMovement(row.movement, row.createdByName)));
  }),
);

const createMovementSchema = z.object({
  kind: z.enum(['entrada', 'saida', 'ajuste', 'inventario', 'venda'], {
    message: 'Tipo de movimentação inválido: use entrada, saida, ajuste ou inventario.',
  }),
  quantity: z
    .number({ message: 'Informe a quantidade.' })
    .int('Quantidade deve ser inteira.')
    .min(0, 'Quantidade não pode ser negativa.')
    .max(1_000_000, 'Quantidade muito alta.'),
  reason: optionalTextSchema('Motivo', 500),
});

productsRouter.post(
  '/admin/products/:id/movements',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const body = parseBody(createMovementSchema, req);
    if (body.kind === 'venda') {
      throw badRequest(
        'Venda não é registrada como movimentação avulsa: use a venda do produto (ela baixa o estoque e lança a receita).',
      );
    }
    if ((body.kind === 'entrada' || body.kind === 'saida') && body.quantity === 0) {
      throw badRequest('Quantidade deve ser maior que zero para entrada ou saída.');
    }
    const actor = authUser(req);

    const result = await db.transaction(async (tx) => {
      // Trava a linha: leitura+escrita do estoque são atômicas.
      const [product] = await tx
        .select()
        .from(productsTable)
        .where(eq(productsTable.id, id))
        .for('update')
        .limit(1);
      if (!product) throw notFound('Produto não encontrado.');

      let delta: number;
      if (body.kind === 'entrada') delta = body.quantity;
      else if (body.kind === 'saida') delta = -body.quantity;
      else delta = body.quantity - product.stockQuantity; // ajuste/inventário: contagem final

      const newStock = product.stockQuantity + delta;
      if (newStock < 0) {
        throw conflict(
          `Estoque insuficiente para "${product.name}": há ${product.stockQuantity} em estoque e a saída é de ${body.quantity}.`,
        );
      }

      const [movement] = await tx
        .insert(stockMovementsTable)
        .values({
          productId: id,
          kind: body.kind,
          quantity: delta,
          reason: body.reason ?? null,
          createdBy: actor.id,
        })
        .returning();
      if (!movement) throw new Error('insert stock_movements sem retorno');

      const [updated] = await tx
        .update(productsTable)
        .set({ stockQuantity: newStock })
        .where(eq(productsTable.id, id))
        .returning();
      if (!updated) throw new Error('update products sem retorno');
      return { movement, product: updated, previousStock: product.stockQuantity };
    });

    await logAudit({
      userId: actor.id,
      action: 'product.movement',
      entity: 'products',
      entityId: id,
      metadata: {
        movementId: result.movement.id,
        kind: body.kind,
        quantity: result.movement.quantity,
        previousStock: result.previousStock,
        newStock: result.product.stockQuantity,
        reason: body.reason ?? null,
      },
      ip: clientIp(req),
    });
    res.status(201).json({
      movement: serializeMovement(result.movement),
      product: serializeProduct(result.product),
    });
  }),
);

// ---------------------------------------------------------------------------
// Venda: baixa de estoque + receita no financeiro, em uma transação.
// Preço de venda é obrigatório — nunca inventamos preço.
// ---------------------------------------------------------------------------

const sellSchema = z.object({
  quantity: z
    .number({ message: 'Informe a quantidade vendida.' })
    .int('Quantidade deve ser inteira.')
    .min(1, 'Quantidade vendida deve ser maior que zero.')
    .max(1_000_000),
  paymentMethod: z.enum(['dinheiro', 'pix', 'credito', 'debito', 'outro'], {
    message: 'Forma de pagamento inválida: use dinheiro, pix, credito, debito ou outro.',
  }),
  clientId: z.number().int().positive('Cliente inválida.').optional().nullable(),
  professionalId: z.number().int().positive('Profissional inválida.').optional().nullable(),
  reason: optionalTextSchema('Observação', 500),
});

productsRouter.post(
  '/admin/products/:id/sell',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const body = parseBody(sellSchema, req);
    const actor = authUser(req);

    if (body.clientId != null) {
      const [client] = await db
        .select({ id: clientsTable.id })
        .from(clientsTable)
        .where(eq(clientsTable.id, body.clientId))
        .limit(1);
      if (!client) throw badRequest('Cliente não encontrada para vincular à venda.');
    }
    if (body.professionalId != null) {
      const [professional] = await db
        .select({ id: professionalsTable.id })
        .from(professionalsTable)
        .where(eq(professionalsTable.id, body.professionalId))
        .limit(1);
      if (!professional) throw badRequest('Profissional não encontrada para vincular à venda.');
    }

    const result = await db.transaction(async (tx) => {
      const [product] = await tx
        .select()
        .from(productsTable)
        .where(eq(productsTable.id, id))
        .for('update')
        .limit(1);
      if (!product) throw notFound('Produto não encontrado.');
      if (!product.isActive) {
        throw conflict(`Produto "${product.name}" está inativo. Reative para vender.`);
      }
      if (product.priceCents == null) {
        throw badRequest(
          `Produto "${product.name}" está sem preço de venda cadastrado. Cadastre o preço antes de vender.`,
        );
      }
      if (product.stockQuantity < body.quantity) {
        throw conflict(
          `Estoque insuficiente para "${product.name}": há ${product.stockQuantity} em estoque e a venda é de ${body.quantity}.`,
        );
      }

      const totalCents = product.priceCents * body.quantity;
      const newStock = product.stockQuantity - body.quantity;

      const [movement] = await tx
        .insert(stockMovementsTable)
        .values({
          productId: id,
          kind: 'venda',
          quantity: -body.quantity,
          unitCostCents: product.costCents,
          reason: body.reason ?? `Venda de ${body.quantity} un.`,
          createdBy: actor.id,
        })
        .returning();
      if (!movement) throw new Error('insert stock_movements sem retorno');

      const [updated] = await tx
        .update(productsTable)
        .set({ stockQuantity: newStock })
        .where(eq(productsTable.id, id))
        .returning();
      if (!updated) throw new Error('update products sem retorno');

      const paidAt = new Date();
      const [financialTransaction] = await tx
        .insert(financialTransactionsTable)
        .values({
          kind: 'receita',
          category: CATEGORY_PRODUTOS,
          description: `Venda de produto: ${product.name} x${body.quantity}`,
          amountCents: totalCents,
          paidAmountCents: totalCents,
          paymentMethod: body.paymentMethod,
          status: 'recebido',
          dueDate: todayKey(),
          paidAt,
          productId: id,
          clientId: body.clientId ?? null,
          professionalId: body.professionalId ?? null,
          createdBy: actor.id,
        })
        .returning();
      if (!financialTransaction) throw new Error('insert financial_transactions sem retorno');
      await insertPayment(tx, {
        transactionId: financialTransaction.id,
        amountCents: totalCents,
        paymentMethod: body.paymentMethod,
        paidAt,
        createdBy: actor.id,
      });

      return { movement, product: updated, financialTransaction, totalCents };
    });

    await logAudit({
      userId: actor.id,
      action: 'product.sell',
      entity: 'products',
      entityId: id,
      metadata: {
        movementId: result.movement.id,
        financialTransactionId: result.financialTransaction.id,
        quantity: body.quantity,
        totalCents: result.totalCents,
        paymentMethod: body.paymentMethod,
        clientId: body.clientId ?? null,
      },
      ip: clientIp(req),
    });
    res.status(201).json({
      product: serializeProduct(result.product),
      movement: serializeMovement(result.movement),
      financialTransaction: result.financialTransaction,
      totalCents: result.totalCents,
    });
  }),
);
