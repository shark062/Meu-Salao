/**
 * Rotas financeiras (Fase 6) — /api/admin/financial/*, SOMENTE admin
 * (sem login 401, cliente/profissional 403 via requireAdmin).
 *
 * Contrato e semântica: ver lib/financial.ts (competência × caixa, baixas,
 * estorno, posições atuais) e docs/ARQUITETURA.md seção 2.9. Resumo:
 * - Caixa vem das baixas (financial_payments); pendente nunca entra em caixa.
 * - Baixa parcial/total em POST /transactions/:id/settle, cada uma no seu dia.
 * - Correção é estorno com lançamento compensatório — NÃO existe DELETE.
 * - Sinal (POST /deposits) é receita 'Sinais' recebida; na conclusão do
 *   atendimento a receita 'Serviços' lança só o restante (appointments.ts).
 * - Pagamento de comissões gera UMA despesa 'Comissões' por profissional,
 *   idempotente: ids já pagos/inexistentes voltam em ignoredIds, sem duplicar.
 */
import { Router } from 'express';
import { z } from 'zod';
import {
  appointmentsTable,
  clientsTable,
  commissionsTable,
  db,
  financialCategoriesTable,
  financialPaymentsTable,
  financialTransactionsTable,
  professionalsTable,
  servicesTable,
  usersTable,
  type FinancialKind,
  type PaymentMethod,
} from '@workspace/db';
import { and, asc, count, desc, eq, gt, gte, ilike, inArray, lt, or, sql, type SQL } from 'drizzle-orm';
import { zonedLocalToUtc } from '../lib/availability.js';
import { logAudit } from '../lib/audit.js';
import {
  activatePackageForTransaction,
  cancelPackageForTransaction,
} from '../lib/packages.js';
import { dayKey, salonDayRange, todayKey, toDateOnly } from '../lib/dates.js';
import { ApiError, asyncHandler, badRequest, conflict, notFound } from '../lib/errors.js';
import {
  CATEGORY_COMISSOES,
  CATEGORY_SINAIS,
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  cashEffect,
  computeCharts,
  computeSummary,
  formatBRL,
  formatReais,
  insertPayment,
  resolvePeriod,
  type ResolvedPeriod,
} from '../lib/financial.js';
import { generateFinancialPdf } from '../lib/pdf.js';
import { clientIp } from '../lib/session.js';
import { dateOnlySchema, parseBody, parseIdParam, parseQuery } from '../lib/validation.js';
import { authUser, requireAdmin } from '../middlewares/auth.js';
import { getSettingsRow } from './shared.js';

export const financialRouter = Router();
financialRouter.use('/admin/financial', ...requireAdmin);

const unprocessable = (message: string) => new ApiError(422, message);

// ---------------------------------------------------------------------------
// Schemas e helpers
// ---------------------------------------------------------------------------

const kindSchema = z.enum(['receita', 'despesa'], { message: 'Tipo inválido: use receita ou despesa.' });
const paymentMethodSchema = z.enum(PAYMENT_METHODS, {
  message: 'Forma de pagamento inválida: use dinheiro, pix, credito, debito ou outro.',
});
const amountCentsSchema = z
  .number({ message: 'Informe o valor em centavos.' })
  .int('Valor deve ser em centavos inteiros.')
  .positive('Valor deve ser maior que zero.')
  .max(100_000_000, 'Valor muito alto.');
const periodQueryFields = {
  period: z.string().trim().max(20).optional(),
  from: z.string().trim().max(10).optional(),
  to: z.string().trim().max(10).optional(),
};

/** paidAt: ISO com fuso = instante; sem fuso ou só data = America/Sao_Paulo. */
function parsePaidAt(value: string | undefined | null): Date {
  if (!value) return new Date();
  const raw = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const parsed = dateOnlySchema.safeParse(raw);
    if (!parsed.success) throw badRequest('Data de pagamento inválida (use AAAA-MM-DD).');
    return salonDayRange(raw).start;
  }
  const naive = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(raw);
  if (naive) {
    const [, dateOnly, hh, mm, ss] = naive as unknown as [string, string, string, string, string?];
    if (!dateOnlySchema.safeParse(dateOnly).success || Number(hh) > 23 || Number(mm) > 59) {
      throw badRequest('Data/hora de pagamento inválida.');
    }
    const base = zonedLocalToUtc(dateOnly, Number(hh) * 60 + Number(mm));
    return new Date(base.getTime() + Number(ss ?? 0) * 1000);
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw badRequest('Data/hora de pagamento inválida: use ISO 8601.');
  }
  return parsed;
}

const paidAtSchema = z.string().trim().min(1).max(40).optional().nullable();

// ---------------------------------------------------------------------------
// Serialização de lançamento
// ---------------------------------------------------------------------------

function transactionSelect() {
  return db
    .select({
      id: financialTransactionsTable.id,
      kind: financialTransactionsTable.kind,
      category: financialTransactionsTable.category,
      description: financialTransactionsTable.description,
      amountCents: financialTransactionsTable.amountCents,
      paidAmountCents: financialTransactionsTable.paidAmountCents,
      paymentMethod: financialTransactionsTable.paymentMethod,
      status: financialTransactionsTable.status,
      dueDate: financialTransactionsTable.dueDate,
      paidAt: financialTransactionsTable.paidAt,
      appointmentId: financialTransactionsTable.appointmentId,
      productId: financialTransactionsTable.productId,
      clientId: financialTransactionsTable.clientId,
      clientName: clientsTable.name,
      professionalId: financialTransactionsTable.professionalId,
      professionalName: professionalsTable.name,
      createdByName: usersTable.name,
      reversedById: financialTransactionsTable.reversedById,
      reversalReason: financialTransactionsTable.reversalReason,
      isReversal: financialTransactionsTable.isReversal,
      createdAt: financialTransactionsTable.createdAt,
    })
    .from(financialTransactionsTable)
    .leftJoin(clientsTable, eq(financialTransactionsTable.clientId, clientsTable.id))
    .leftJoin(
      professionalsTable,
      eq(financialTransactionsTable.professionalId, professionalsTable.id),
    )
    .leftJoin(usersTable, eq(financialTransactionsTable.createdBy, usersTable.id));
}

type TransactionRow = Awaited<ReturnType<typeof transactionSelect>>[number];

function serializeTransaction(row: TransactionRow) {
  const dueDate = toDateOnly(row.dueDate);
  return {
    id: row.id,
    kind: row.kind,
    category: row.category,
    description: row.description,
    amountCents: row.amountCents,
    paidAmountCents: row.paidAmountCents,
    remainingCents: Math.max(0, row.amountCents - row.paidAmountCents),
    paymentMethod: row.paymentMethod,
    status: row.status,
    dueDate,
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
    overdue: row.status === 'pendente' && dueDate != null && dueDate < todayKey(),
    appointmentId: row.appointmentId,
    productId: row.productId,
    clientId: row.clientId,
    clientName: row.clientName,
    professionalId: row.professionalId,
    professionalName: row.professionalName,
    createdByName: row.createdByName,
    reversedById: row.reversedById,
    reversalReason: row.reversalReason,
    isReversal: row.isReversal,
    createdAt: row.createdAt.toISOString(),
  };
}

async function transactionItemOr404(id: number) {
  const [row] = await transactionSelect()
    .where(eq(financialTransactionsTable.id, id))
    .limit(1);
  if (!row) throw notFound('Lançamento financeiro não encontrado.');
  return serializeTransaction(row);
}

// ---------------------------------------------------------------------------
// Summary e charts
// ---------------------------------------------------------------------------

const summaryQuery = z.object({ ...periodQueryFields });

financialRouter.get(
  '/admin/financial/summary',
  asyncHandler(async (req, res) => {
    const query = parseQuery(summaryQuery, req);
    res.json(await computeSummary(resolvePeriod(query)));
  }),
);

financialRouter.get(
  '/admin/financial/charts',
  asyncHandler(async (req, res) => {
    const query = parseQuery(summaryQuery, req);
    res.json(await computeCharts(resolvePeriod(query)));
  }),
);

// ---------------------------------------------------------------------------
// Lançamentos: listar / criar / baixar / estornar (sem DELETE)
// ---------------------------------------------------------------------------

const transactionsQuery = z.object({
  kind: kindSchema.optional(),
  category: z.string().trim().min(1).max(80).optional(),
  paymentMethod: paymentMethodSchema.optional(),
  professionalId: z
    .string()
    .regex(/^\d+$/, 'Profissional inválida.')
    .transform(Number)
    .optional(),
  // 'parcial' = pendente com baixa parcial já registrada (filtro da tela de fluxo).
  status: z.enum(['pendente', 'parcial', 'recebido', 'pago', 'estornado']).optional(),
  ...periodQueryFields,
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

financialRouter.get(
  '/admin/financial/transactions',
  asyncHandler(async (req, res) => {
    const query = parseQuery(transactionsQuery, req);
    const conditions: SQL[] = [];
    if (query.kind) conditions.push(eq(financialTransactionsTable.kind, query.kind));
    if (query.category) {
      conditions.push(
        sql`lower(${financialTransactionsTable.category}) = lower(${query.category})`,
      );
    }
    if (query.paymentMethod) {
      conditions.push(eq(financialTransactionsTable.paymentMethod, query.paymentMethod));
    }
    if (query.professionalId !== undefined) {
      conditions.push(eq(financialTransactionsTable.professionalId, query.professionalId));
    }
    if (query.status === 'parcial') {
      conditions.push(
        eq(financialTransactionsTable.status, 'pendente'),
        gt(financialTransactionsTable.paidAmountCents, 0),
      );
    } else if (query.status) {
      conditions.push(eq(financialTransactionsTable.status, query.status));
    }
    // Período filtra pela data de LANÇAMENTO (competência/created_at).
    // Sem period/from/to: lista completa. from/to sem period = custom.
    if (query.period || query.from || query.to) {
      const period = resolvePeriod({
        period: query.period ?? 'custom',
        from: query.from,
        to: query.to,
      });
      conditions.push(
        gte(financialTransactionsTable.createdAt, period.start),
        lt(financialTransactionsTable.createdAt, period.end),
      );
    }
    if (query.search) {
      const term = `%${query.search.replace(/[%_\\]/g, '\\$&')}%`;
      conditions.push(
        or(
          ilike(financialTransactionsTable.description, term),
          ilike(financialTransactionsTable.category, term),
          ilike(clientsTable.name, term),
          ilike(professionalsTable.name, term),
        ) as SQL,
      );
    }
    const where = conditions.length > 0 ? and(...conditions) : undefined;

    const [rows, totalRows, totalsRows] = await Promise.all([
      transactionSelect()
        .where(where)
        .orderBy(desc(financialTransactionsTable.createdAt), desc(financialTransactionsTable.id))
        .limit(query.pageSize)
        .offset((query.page - 1) * query.pageSize),
      db
        .select({ total: count() })
        .from(financialTransactionsTable)
        .leftJoin(clientsTable, eq(financialTransactionsTable.clientId, clientsTable.id))
        .leftJoin(
          professionalsTable,
          eq(financialTransactionsTable.professionalId, professionalsTable.id),
        )
        .where(where),
      // Totais do conjunto filtrado (todas as páginas): soma dos valores
      // lançados por tipo, incluindo estornados e compensatórias — o estorno
      // aparece como lançamento contrário, então saldo = receitas − despesas
      // já reflete o efeito líquido dos estornos listados.
      db
        .select({
          kind: financialTransactionsTable.kind,
          amountCents: financialTransactionsTable.amountCents,
        })
        .from(financialTransactionsTable)
        .leftJoin(clientsTable, eq(financialTransactionsTable.clientId, clientsTable.id))
        .leftJoin(
          professionalsTable,
          eq(financialTransactionsTable.professionalId, professionalsTable.id),
        )
        .where(where),
    ]);

    let receitasCents = 0;
    let despesasCents = 0;
    for (const row of totalsRows) {
      if (row.kind === 'receita') receitasCents += row.amountCents;
      else despesasCents += row.amountCents;
    }
    res.json({
      items: rows.map(serializeTransaction),
      total: totalRows[0]?.total ?? 0,
      totals: { receitasCents, despesasCents, saldoCents: receitasCents - despesasCents },
    });
  }),
);

const createTransactionSchema = z.object({
  kind: kindSchema,
  category: z
    .string({ message: 'Informe a categoria.' })
    .trim()
    .min(1, 'Informe a categoria.')
    .max(80, 'Categoria muito longa.'),
  description: z.string().trim().max(300, 'Descrição muito longa.').optional().nullable(),
  amountCents: amountCentsSchema,
  paymentMethod: paymentMethodSchema.optional().nullable(),
  status: z.enum(['recebido', 'pago', 'pendente'], {
    message: 'Status inválido: use recebido, pago ou pendente.',
  }),
  dueDate: dateOnlySchema.optional().nullable(),
  paidAt: paidAtSchema,
  clientId: z.number().int().positive('Cliente inválida.').optional().nullable(),
  professionalId: z.number().int().positive('Profissional inválida.').optional().nullable(),
});

/** Categoria precisa existir (ativa) para o tipo; devolve o nome canônico. */
async function canonicalCategory(kind: FinancialKind, name: string): Promise<string> {
  const [row] = await db
    .select()
    .from(financialCategoriesTable)
    .where(
      and(
        eq(financialCategoriesTable.kind, kind),
        sql`lower(${financialCategoriesTable.name}) = lower(${name})`,
      ),
    )
    .limit(1);
  if (!row) {
    throw badRequest(
      `Categoria "${name}" não cadastrada para ${kind}. Cadastre-a em categorias antes de lançar.`,
    );
  }
  if (!row.isActive) throw badRequest(`Categoria "${row.name}" está inativa.`);
  return row.name;
}

async function assertClientProfessional(
  clientId: number | null | undefined,
  professionalId: number | null | undefined,
): Promise<void> {
  if (clientId != null) {
    const [client] = await db
      .select({ id: clientsTable.id })
      .from(clientsTable)
      .where(eq(clientsTable.id, clientId))
      .limit(1);
    if (!client) throw badRequest('Cliente não encontrada para vincular ao lançamento.');
  }
  if (professionalId != null) {
    const [professional] = await db
      .select({ id: professionalsTable.id })
      .from(professionalsTable)
      .where(eq(professionalsTable.id, professionalId))
      .limit(1);
    if (!professional) {
      throw badRequest('Profissional não encontrada para vincular ao lançamento.');
    }
  }
}

financialRouter.post(
  '/admin/financial/transactions',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(createTransactionSchema, req);
    if (body.kind === 'receita' && body.status === 'pago') {
      throw unprocessable('Receita não pode nascer "pago": use "recebido" ou "pendente".');
    }
    if (body.kind === 'despesa' && body.status === 'recebido') {
      throw unprocessable('Despesa não pode nascer "recebido": use "pago" ou "pendente".');
    }
    const category = await canonicalCategory(body.kind, body.category);
    await assertClientProfessional(body.clientId, body.professionalId);

    const settled = body.status !== 'pendente';
    const paidAt = settled ? parsePaidAt(body.paidAt) : null;
    const paymentMethod: PaymentMethod | null = settled
      ? (body.paymentMethod ?? 'outro')
      : (body.paymentMethod ?? null);
    const dueDate =
      body.dueDate ?? (settled && paidAt ? dayKey(paidAt) : todayKey());

    const created = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(financialTransactionsTable)
        .values({
          kind: body.kind,
          category,
          description: body.description?.trim() ? body.description.trim() : null,
          amountCents: body.amountCents,
          paidAmountCents: settled ? body.amountCents : 0,
          paymentMethod,
          status: body.status,
          dueDate,
          paidAt,
          clientId: body.clientId ?? null,
          professionalId: body.professionalId ?? null,
          createdBy: me.id,
        })
        .returning();
      if (!row) throw new Error('insert financial_transactions sem retorno');
      if (settled && paidAt) {
        await insertPayment(tx, {
          transactionId: row.id,
          amountCents: body.amountCents,
          paymentMethod: paymentMethod ?? 'outro',
          paidAt,
          createdBy: me.id,
        });
      }
      return row;
    });

    await logAudit({
      userId: me.id,
      action: 'financial.transaction.create',
      entity: 'financial_transactions',
      entityId: created.id,
      metadata: {
        kind: body.kind,
        category,
        amountCents: body.amountCents,
        status: body.status,
        paymentMethod,
      },
      ip: clientIp(req),
    });
    res.status(201).json(await transactionItemOr404(created.id));
  }),
);

const settleSchema = z.object({
  amountCents: amountCentsSchema,
  paymentMethod: paymentMethodSchema,
  paidAt: paidAtSchema,
});

financialRouter.post(
  '/admin/financial/transactions/:id/settle',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const body = parseBody(settleSchema, req);
    const paidAt = parsePaidAt(body.paidAt);

    const result = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(financialTransactionsTable)
        .where(eq(financialTransactionsTable.id, id))
        .for('update')
        .limit(1);
      if (!row) throw notFound('Lançamento financeiro não encontrado.');
      if (row.status === 'estornado' || row.isReversal) {
        throw conflict('Lançamento estornado não aceita baixa.');
      }
      if (row.status !== 'pendente') {
        throw conflict('Lançamento já quitado: não aceita nova baixa.');
      }
      const remaining = row.amountCents - row.paidAmountCents;
      if (remaining <= 0) throw conflict('Lançamento já quitado: não aceita nova baixa.');
      if (body.amountCents > remaining) {
        throw unprocessable(
          `Baixa maior que o restante: faltam ${formatBRL(remaining)} neste lançamento.`,
        );
      }
      await insertPayment(tx, {
        transactionId: id,
        amountCents: body.amountCents,
        paymentMethod: body.paymentMethod,
        paidAt,
        createdBy: me.id,
      });
      const paidAmountCents = row.paidAmountCents + body.amountCents;
      const settled = paidAmountCents >= row.amountCents;
      const [updated] = await tx
        .update(financialTransactionsTable)
        .set({
          paidAmountCents,
          paymentMethod: body.paymentMethod,
          paidAt,
          status: settled ? (row.kind === 'receita' ? 'recebido' : 'pago') : 'pendente',
        })
        .where(eq(financialTransactionsTable.id, id))
        .returning();
      if (!updated) throw new Error('update financial_transactions sem retorno');
      // Pacote: baixa presencial integral ativa a contratação.
      if (settled) await activatePackageForTransaction(tx, id, paidAt);
      return { updated, settled };
    });

    await logAudit({
      userId: me.id,
      action: 'financial.transaction.settle',
      entity: 'financial_transactions',
      entityId: id,
      metadata: {
        amountCents: body.amountCents,
        paymentMethod: body.paymentMethod,
        paidAt: paidAt.toISOString(),
        settled: result.settled,
        paidAmountCents: result.updated.paidAmountCents,
      },
      ip: clientIp(req),
    });
    res.json(await transactionItemOr404(id));
  }),
);

const reverseSchema = z.object({
  reason: z
    .string({ message: 'Informe o motivo do estorno.' })
    .trim()
    .min(3, 'Informe o motivo do estorno.')
    .max(500, 'Motivo muito longo.'),
});

financialRouter.post(
  '/admin/financial/transactions/:id/reverse',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const body = parseBody(reverseSchema, req);
    const now = new Date();

    const reversalId = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(financialTransactionsTable)
        .where(eq(financialTransactionsTable.id, id))
        .for('update')
        .limit(1);
      if (!row) throw notFound('Lançamento financeiro não encontrado.');
      if (row.isReversal) throw conflict('Lançamento de estorno não pode ser estornado.');
      if (row.status === 'estornado') throw conflict('Lançamento já estornado.');

      // Compensatória: tipo oposto, mesma categoria/vínculos. Se já houve
      // baixa, compensa só o valor baixado e nasce quitada (caixa sai/volta
      // hoje); se nada foi baixado, nasce 'estornado' como marcador, sem
      // efeito de caixa nem de competência. O restante pendente some com o
      // original estornado (sai de contas a receber/pagar).
      const paid = row.paidAmountCents;
      const opposite: FinancialKind = row.kind === 'receita' ? 'despesa' : 'receita';
      const [reversal] = await tx
        .insert(financialTransactionsTable)
        .values({
          kind: opposite,
          category: row.category,
          description: `Estorno: ${row.description ?? row.category ?? 'lançamento'} — ${body.reason}`,
          amountCents: paid > 0 ? paid : row.amountCents,
          paidAmountCents: paid > 0 ? paid : 0,
          paymentMethod: paid > 0 ? (row.paymentMethod ?? 'outro') : null,
          status: paid > 0 ? (opposite === 'receita' ? 'recebido' : 'pago') : 'estornado',
          dueDate: todayKey(),
          paidAt: paid > 0 ? now : null,
          appointmentId: row.appointmentId,
          productId: row.productId,
          clientId: row.clientId,
          professionalId: row.professionalId,
          createdBy: me.id,
          reversedById: row.id,
          reversalReason: body.reason,
          isReversal: true,
        })
        .returning();
      if (!reversal) throw new Error('insert estorno sem retorno');
      if (paid > 0) {
        await insertPayment(tx, {
          transactionId: reversal.id,
          amountCents: paid,
          paymentMethod: row.paymentMethod ?? 'outro',
          paidAt: now,
          createdBy: me.id,
        });
      }
      await tx
        .update(financialTransactionsTable)
        .set({ status: 'estornado', reversedById: reversal.id, reversalReason: body.reason })
        .where(eq(financialTransactionsTable.id, id));
      // Estorno da receita do pacote cancela a contratação.
      await cancelPackageForTransaction(tx, id);
      return reversal.id;
    });

    await logAudit({
      userId: me.id,
      action: 'financial.transaction.reverse',
      entity: 'financial_transactions',
      entityId: id,
      metadata: { reversalId, reason: body.reason },
      ip: clientIp(req),
    });
    const [original, reversal] = await Promise.all([
      transactionItemOr404(id),
      transactionItemOr404(reversalId),
    ]);
    res.json({ ...original, reversal });
  }),
);

// ---------------------------------------------------------------------------
// Categorias configuráveis
// ---------------------------------------------------------------------------

function serializeCategory(row: typeof financialCategoriesTable.$inferSelect) {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    isActive: row.isActive,
    isSystem: row.isSystem,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

financialRouter.get(
  '/admin/financial/categories',
  asyncHandler(async (_req, res) => {
    const rows = await db
      .select()
      .from(financialCategoriesTable)
      .orderBy(asc(financialCategoriesTable.id));
    res.json({
      receita: rows.filter((r) => r.kind === 'receita').map(serializeCategory),
      despesa: rows.filter((r) => r.kind === 'despesa').map(serializeCategory),
    });
  }),
);

const createCategorySchema = z.object({
  kind: kindSchema,
  name: z
    .string({ message: 'Informe o nome da categoria.' })
    .trim()
    .min(1, 'Informe o nome da categoria.')
    .max(80, 'Nome de categoria muito longo.'),
});

financialRouter.post(
  '/admin/financial/categories',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(createCategorySchema, req);
    const [existing] = await db
      .select()
      .from(financialCategoriesTable)
      .where(
        and(
          eq(financialCategoriesTable.kind, body.kind),
          sql`lower(${financialCategoriesTable.name}) = lower(${body.name})`,
        ),
      )
      .limit(1);
    if (existing) {
      throw conflict(`Categoria "${existing.name}" já existe para ${body.kind}.`);
    }
    const [created] = await db
      .insert(financialCategoriesTable)
      .values({ kind: body.kind, name: body.name, isActive: true, isSystem: false })
      .returning();
    if (!created) throw new Error('insert financial_categories sem retorno');
    await logAudit({
      userId: me.id,
      action: 'financial.category.create',
      entity: 'financial_categories',
      entityId: created.id,
      metadata: { kind: body.kind, name: body.name },
      ip: clientIp(req),
    });
    res.status(201).json(serializeCategory(created));
  }),
);

const patchCategorySchema = z
  .object({
    name: z.string().trim().min(1, 'Informe o nome da categoria.').max(80).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((value) => value.name !== undefined || value.isActive !== undefined, {
    message: 'Nada para alterar: informe name e/ou isActive.',
  });

financialRouter.patch(
  '/admin/financial/categories/:id',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const body = parseBody(patchCategorySchema, req);
    const [row] = await db
      .select()
      .from(financialCategoriesTable)
      .where(eq(financialCategoriesTable.id, id))
      .limit(1);
    if (!row) throw notFound('Categoria não encontrada.');
    if (row.isSystem && ((body.name && body.name !== row.name) || body.isActive === false)) {
      throw conflict(
        `Categoria de sistema "${row.name}" não pode ser renomeada nem desativada (lançamentos automáticos usam esse nome).`,
      );
    }
    if (body.name && body.name.toLowerCase() !== row.name.toLowerCase()) {
      const [duplicate] = await db
        .select({ id: financialCategoriesTable.id })
        .from(financialCategoriesTable)
        .where(
          and(
            eq(financialCategoriesTable.kind, row.kind),
            sql`lower(${financialCategoriesTable.name}) = lower(${body.name})`,
          ),
        )
        .limit(1);
      if (duplicate) throw conflict(`Categoria "${body.name}" já existe para ${row.kind}.`);
    }

    const updated = await db.transaction(async (tx) => {
      const [saved] = await tx
        .update(financialCategoriesTable)
        .set({
          ...(body.name ? { name: body.name } : {}),
          ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        })
        .where(eq(financialCategoriesTable.id, id))
        .returning();
      if (!saved) throw new Error('update financial_categories sem retorno');
      // Renomear acompanha o histórico (category é texto no lançamento).
      if (body.name && body.name !== row.name) {
        await tx
          .update(financialTransactionsTable)
          .set({ category: body.name })
          .where(
            and(
              eq(financialTransactionsTable.kind, row.kind),
              eq(financialTransactionsTable.category, row.name),
            ),
          );
      }
      return saved;
    });

    await logAudit({
      userId: me.id,
      action: 'financial.category.update',
      entity: 'financial_categories',
      entityId: id,
      metadata: { from: { name: row.name, isActive: row.isActive }, to: body },
      ip: clientIp(req),
    });
    res.json(serializeCategory(updated));
  }),
);

// ---------------------------------------------------------------------------
// Sinal do agendamento
// ---------------------------------------------------------------------------

const depositSchema = z.object({
  appointmentId: z.number().int().positive('Agendamento inválido.'),
  amountCents: amountCentsSchema,
  paymentMethod: paymentMethodSchema,
  paidAt: paidAtSchema,
});

financialRouter.post(
  '/admin/financial/deposits',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(depositSchema, req);
    const paidAt = parsePaidAt(body.paidAt);

    const createdId = await db.transaction(async (tx) => {
      const [appointment] = await tx
        .select()
        .from(appointmentsTable)
        .where(eq(appointmentsTable.id, body.appointmentId))
        .for('update')
        .limit(1);
      if (!appointment) throw notFound('Agendamento não encontrado.');
      if (
        appointment.status === 'concluido' ||
        appointment.status === 'cancelado' ||
        appointment.status === 'nao_compareceu'
      ) {
        throw conflict(
          'Sinal só pode ser registrado em agendamento ativo (antes da conclusão).',
        );
      }
      const [[service], [client]] = await Promise.all([
        tx
          .select({ name: servicesTable.name })
          .from(servicesTable)
          .where(eq(servicesTable.id, appointment.serviceId))
          .limit(1),
        tx
          .select({ name: clientsTable.name })
          .from(clientsTable)
          .where(eq(clientsTable.id, appointment.clientId))
          .limit(1),
      ]);
      const [row] = await tx
        .insert(financialTransactionsTable)
        .values({
          kind: 'receita',
          category: CATEGORY_SINAIS,
          description: `Sinal: ${service?.name ?? 'serviço'} — ${client?.name ?? 'cliente'}`,
          amountCents: body.amountCents,
          paidAmountCents: body.amountCents,
          paymentMethod: body.paymentMethod,
          status: 'recebido',
          dueDate: dayKey(paidAt),
          paidAt,
          appointmentId: appointment.id,
          clientId: appointment.clientId,
          professionalId: appointment.professionalId,
          createdBy: me.id,
        })
        .returning();
      if (!row) throw new Error('insert sinal sem retorno');
      await insertPayment(tx, {
        transactionId: row.id,
        amountCents: body.amountCents,
        paymentMethod: body.paymentMethod,
        paidAt,
        createdBy: me.id,
      });
      return row.id;
    });

    await logAudit({
      userId: me.id,
      action: 'financial.deposit.create',
      entity: 'financial_transactions',
      entityId: createdId,
      metadata: {
        appointmentId: body.appointmentId,
        amountCents: body.amountCents,
        paymentMethod: body.paymentMethod,
      },
      ip: clientIp(req),
    });
    res.status(201).json(await transactionItemOr404(createdId));
  }),
);

// ---------------------------------------------------------------------------
// Comissões
// ---------------------------------------------------------------------------

const commissionsQuery = z.object({
  professionalId: z
    .string()
    .regex(/^\d+$/, 'Profissional inválida.')
    .transform(Number)
    .optional(),
  status: z.enum(['pendente', 'pago', 'cancelado']).optional(),
  ...periodQueryFields,
});

financialRouter.get(
  '/admin/financial/commissions',
  asyncHandler(async (req, res) => {
    const query = parseQuery(commissionsQuery, req);
    const conditions: SQL[] = [];
    if (query.professionalId !== undefined) {
      conditions.push(eq(commissionsTable.professionalId, query.professionalId));
    }
    if (query.status) conditions.push(eq(commissionsTable.status, query.status));
    // Período filtra a GERAÇÃO da comissão (created_at); sem período, todas.
    if (query.period || query.from || query.to) {
      const period = resolvePeriod({
        period: query.period ?? 'custom',
        from: query.from,
        to: query.to,
      });
      conditions.push(
        gte(commissionsTable.createdAt, period.start),
        lt(commissionsTable.createdAt, period.end),
      );
    }
    const rows = await db
      .select({
        id: commissionsTable.id,
        professionalId: commissionsTable.professionalId,
        professionalName: professionalsTable.name,
        appointmentId: commissionsTable.appointmentId,
        serviceName: servicesTable.name,
        baseCents: commissionsTable.baseCents,
        percent: commissionsTable.percent,
        ruleKind: commissionsTable.ruleKind,
        fixedCents: commissionsTable.fixedCents,
        amountCents: commissionsTable.amountCents,
        status: commissionsTable.status,
        paidAt: commissionsTable.paidAt,
        createdAt: commissionsTable.createdAt,
      })
      .from(commissionsTable)
      .innerJoin(professionalsTable, eq(commissionsTable.professionalId, professionalsTable.id))
      .leftJoin(appointmentsTable, eq(commissionsTable.appointmentId, appointmentsTable.id))
      .leftJoin(servicesTable, eq(appointmentsTable.serviceId, servicesTable.id))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(commissionsTable.createdAt), desc(commissionsTable.id));

    const totals = { geradoCents: 0, pagoCents: 0, pendenteCents: 0 };
    const porProfissionalMap = new Map<
      number,
      {
        professionalId: number;
        professionalName: string;
        geradoCents: number;
        pagoCents: number;
        pendenteCents: number;
      }
    >();
    for (const row of rows) {
      const bucket = porProfissionalMap.get(row.professionalId) ?? {
        professionalId: row.professionalId,
        professionalName: row.professionalName,
        geradoCents: 0,
        pagoCents: 0,
        pendenteCents: 0,
      };
      if (row.status !== 'cancelado') {
        totals.geradoCents += row.amountCents;
        bucket.geradoCents += row.amountCents;
      }
      if (row.status === 'pago') {
        totals.pagoCents += row.amountCents;
        bucket.pagoCents += row.amountCents;
      }
      if (row.status === 'pendente') {
        totals.pendenteCents += row.amountCents;
        bucket.pendenteCents += row.amountCents;
      }
      porProfissionalMap.set(row.professionalId, bucket);
    }

    res.json({
      items: rows.map((row) => ({
        id: row.id,
        professionalId: row.professionalId,
        professionalName: row.professionalName,
        appointmentId: row.appointmentId,
        serviceName: row.serviceName,
        baseCents: row.baseCents,
        percent: row.percent == null ? null : Number(row.percent),
        ruleKind: row.ruleKind,
        fixedCents: row.fixedCents,
        amountCents: row.amountCents,
        status: row.status,
        paidAt: row.paidAt ? row.paidAt.toISOString() : null,
        createdAt: row.createdAt.toISOString(),
      })),
      totals,
      porProfissional: [...porProfissionalMap.values()].sort(
        (a, b) => b.geradoCents - a.geradoCents,
      ),
    });
  }),
);

const payCommissionsSchema = z.object({
  commissionIds: z
    .array(z.number().int().positive('Comissão inválida.'))
    .min(1, 'Informe ao menos uma comissão.')
    .max(500, 'Máximo de 500 comissões por pagamento.'),
  paymentMethod: paymentMethodSchema,
  paidAt: paidAtSchema,
});

financialRouter.post(
  '/admin/financial/commissions/pay',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(payCommissionsSchema, req);
    const paidAt = parsePaidAt(body.paidAt);
    const uniqueIds = [...new Set(body.commissionIds)];

    const result = await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(commissionsTable)
        .where(inArray(commissionsTable.id, uniqueIds))
        .orderBy(asc(commissionsTable.id))
        .for('update');
      const byId = new Map(rows.map((row) => [row.id, row]));
      const paidIds: number[] = [];
      const ignoredIds: number[] = [];
      const payableByProfessional = new Map<number, typeof rows>();
      for (const id of uniqueIds) {
        const row = byId.get(id);
        // Idempotente: já paga/cancelada/inexistente é ignorada, sem erro
        // e sem gerar despesa duplicada ao repetir a chamada.
        if (!row || row.status !== 'pendente') {
          ignoredIds.push(id);
          continue;
        }
        paidIds.push(id);
        const list = payableByProfessional.get(row.professionalId) ?? [];
        list.push(row);
        payableByProfessional.set(row.professionalId, list);
      }

      const transactionIds: number[] = [];
      let totalCents = 0;
      for (const [professionalId, commissions] of payableByProfessional) {
        const subtotal = commissions.reduce((sum, c) => sum + c.amountCents, 0);
        totalCents += subtotal;
        const [professional] = await tx
          .select({ name: professionalsTable.name })
          .from(professionalsTable)
          .where(eq(professionalsTable.id, professionalId))
          .limit(1);
        // UMA despesa 'Comissões' por profissional (não uma por comissão).
        const [expense] = await tx
          .insert(financialTransactionsTable)
          .values({
            kind: 'despesa',
            category: CATEGORY_COMISSOES,
            description: `Comissões: ${professional?.name ?? 'profissional'} (${commissions.length} ${commissions.length === 1 ? 'comissão' : 'comissões'})`,
            amountCents: subtotal,
            paidAmountCents: subtotal,
            paymentMethod: body.paymentMethod,
            status: 'pago',
            dueDate: dayKey(paidAt),
            paidAt,
            professionalId,
            createdBy: me.id,
          })
          .returning();
        if (!expense) throw new Error('insert despesa de comissões sem retorno');
        await insertPayment(tx, {
          transactionId: expense.id,
          amountCents: subtotal,
          paymentMethod: body.paymentMethod,
          paidAt,
          createdBy: me.id,
        });
        transactionIds.push(expense.id);
        await tx
          .update(commissionsTable)
          .set({ status: 'pago', paidAt, financialTransactionId: expense.id })
          .where(
            inArray(
              commissionsTable.id,
              commissions.map((c) => c.id),
            ),
          );
      }
      return { paidIds, ignoredIds, totalCents, transactionIds };
    });

    if (result.paidIds.length > 0) {
      await logAudit({
        userId: me.id,
        action: 'financial.commissions.pay',
        entity: 'commissions',
        entityId: null,
        metadata: {
          paidIds: result.paidIds,
          ignoredIds: result.ignoredIds,
          totalCents: result.totalCents,
          transactionIds: result.transactionIds,
          paymentMethod: body.paymentMethod,
        },
        ip: clientIp(req),
      });
    }
    res.json(result);
  }),
);

// ---------------------------------------------------------------------------
// Exportação CSV/PDF (fluxo de caixa ou relatório do período)
// ---------------------------------------------------------------------------

const exportQuery = z.object({
  format: z.enum(['csv', 'pdf']).default('csv'),
  kind: z.enum(['fluxo', 'relatorio']).default('fluxo'),
  ...periodQueryFields,
});

function csvCell(value: string): string {
  // Anti CSV/formula injection: texto livre começando com = + - @ tab |
  // é neutralizado com apóstrofo (Excel/Sheets não executam).
  const safe = /^[=+\-@\t\r|]/.test(value) ? `'${value}` : value;
  return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function csvLine(cells: string[]): string {
  return cells.map(csvCell).join(';');
}

function formatDateTimeBR(date: Date): string {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

function summaryRows(summary: Awaited<ReturnType<typeof computeSummary>>): Array<[string, string]> {
  return [
    ['Faturamento bruto (competência)', formatBRL(summary.faturamentoBrutoCents)],
    ['Descontos concedidos', formatBRL(summary.descontosCents)],
    ['Receitas recebidas (caixa)', formatBRL(summary.receitasRecebidasCents)],
    ['Contas a receber (posição atual)', formatBRL(summary.contasAReceberCents)],
    ['Despesas pagas (caixa)', formatBRL(summary.despesasCents)],
    ['Contas a pagar (posição atual)', formatBRL(summary.contasAPagarCents)],
    ['Custo dos produtos vendidos', formatBRL(summary.custoProdutosVendidosCents)],
    ['Comissões geradas', formatBRL(summary.comissoesGeradasCents)],
    ['Comissões pagas', formatBRL(summary.comissoesPagasCents)],
    ['Comissões pendentes (posição atual)', formatBRL(summary.comissoesPendentesCents)],
    ['Lucro bruto', formatBRL(summary.lucroBrutoCents)],
    ['Resultado operacional (caixa)', formatBRL(summary.resultadoOperacionalCents)],
    ['Saldo de caixa (histórico)', formatBRL(summary.saldoCaixaCents)],
  ];
}

async function loadCashFlow(period: ResolvedPeriod) {
  const rows = await db
    .select({
      amountCents: financialPaymentsTable.amountCents,
      paymentMethod: financialPaymentsTable.paymentMethod,
      paidAt: financialPaymentsTable.paidAt,
      kind: financialTransactionsTable.kind,
      category: financialTransactionsTable.category,
      description: financialTransactionsTable.description,
      isReversal: financialTransactionsTable.isReversal,
      clientName: clientsTable.name,
      professionalName: professionalsTable.name,
    })
    .from(financialPaymentsTable)
    .innerJoin(
      financialTransactionsTable,
      eq(financialPaymentsTable.transactionId, financialTransactionsTable.id),
    )
    .leftJoin(clientsTable, eq(financialTransactionsTable.clientId, clientsTable.id))
    .leftJoin(
      professionalsTable,
      eq(financialTransactionsTable.professionalId, professionalsTable.id),
    )
    .where(
      and(
        gte(financialPaymentsTable.paidAt, period.start),
        lt(financialPaymentsTable.paidAt, period.end),
      ),
    )
    .orderBy(asc(financialPaymentsTable.paidAt), asc(financialPaymentsTable.id));
  return rows.map((row) => {
    const effect = cashEffect(row);
    return {
      ...row,
      effectiveKind: effect.kind,
      // Valor com sinal no caixa: entrada positiva, saída negativa.
      signedCents: effect.kind === 'receita' ? effect.cents : -effect.cents,
    };
  });
}

financialRouter.get(
  '/admin/financial/export',
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const query = parseQuery(exportQuery, req);
    const period = resolvePeriod(query);
    const filename = `financeiro-${query.kind}-${period.from}_${period.to}.${query.format}`;

    await logAudit({
      userId: me.id,
      action: 'financial.export',
      entity: 'financial_transactions',
      entityId: null,
      metadata: { format: query.format, kind: query.kind, from: period.from, to: period.to },
      ip: clientIp(req),
    });

    if (query.kind === 'fluxo') {
      const flow = await loadCashFlow(period);
      if (query.format === 'csv') {
        const lines = [
          csvLine([
            'Data', 'Tipo', 'Categoria', 'Descrição', 'Forma de pagamento',
            'Cliente', 'Profissional', 'Valor (R$)',
          ]),
          ...flow.map((row) =>
            csvLine([
              formatDateTimeBR(row.paidAt),
              row.effectiveKind === 'receita' ? 'Receita' : 'Despesa',
              row.category ?? 'Sem categoria',
              row.description ?? '',
              PAYMENT_METHOD_LABELS[row.paymentMethod],
              row.clientName ?? '',
              row.professionalName ?? '',
              formatReais(row.signedCents),
            ]),
          ),
        ];
        res
          .status(200)
          .setHeader('Content-Type', 'text/csv; charset=utf-8')
          .setHeader('Content-Disposition', `attachment; filename="${filename}"`)
          // BOM para o Excel pt-BR abrir com acentos corretos.
          .send(`\ufeff${lines.join('\r\n')}\r\n`);
        return;
      }
      const settings = await getSettingsRow();
      const pdf = await generateFinancialPdf({
        salonName: settings?.salonName ?? 'Erides Souza Estúdio',
        salonAddress: settings?.address,
        salonPhone: settings?.phone,
        title: 'Fluxo de caixa',
        periodLabel: period.label,
        generatedAt: new Date(),
        summaryRows: [],
        tableTitle: 'Movimentações de caixa (baixas)',
        tableHeaders: ['Data', 'Tipo', 'Categoria', 'Descrição', 'Forma', 'Valor'],
        tableRows: flow.map((row) => [
          formatDateTimeBR(row.paidAt),
          row.effectiveKind === 'receita' ? 'Receita' : 'Despesa',
          row.category ?? 'Sem categoria',
          row.description ?? '',
          PAYMENT_METHOD_LABELS[row.paymentMethod],
          formatBRL(row.signedCents),
        ]),
        columnWeights: [2, 1.4, 2, 4, 1.6, 1.8],
        notes: [
          'Fluxo de caixa: somente baixas efetivas no período. Valor pendente não entra em caixa; estorno aparece como valor negativo no tipo original.',
        ],
      });
      res
        .status(200)
        .setHeader('Content-Type', 'application/pdf')
        .setHeader('Content-Disposition', `attachment; filename="${filename}"`)
        .send(Buffer.from(pdf));
      return;
    }

    // Relatório: resumo do período + lançamentos gerados no período.
    const [summary, transactions] = await Promise.all([
      computeSummary(period),
      transactionSelect()
        .where(
          and(
            gte(financialTransactionsTable.createdAt, period.start),
            lt(financialTransactionsTable.createdAt, period.end),
          ),
        )
        .orderBy(asc(financialTransactionsTable.createdAt), asc(financialTransactionsTable.id)),
    ]);
    const items = transactions.map(serializeTransaction);

    if (query.format === 'csv') {
      const lines = [
        csvLine(['Relatório financeiro', period.label]),
        '',
        csvLine(['Indicador', 'Valor (R$)']),
        ...summaryRows(summary).map(([label, value]) =>
          csvLine([label, value.replace('R$ ', '')]),
        ),
        '',
        csvLine([
          'Data do lançamento', 'Tipo', 'Categoria', 'Descrição', 'Status',
          'Vencimento', 'Forma de pagamento', 'Cliente', 'Profissional',
          'Valor (R$)', 'Baixado (R$)', 'Restante (R$)',
        ]),
        ...items.map((item) =>
          csvLine([
            formatDateTimeBR(new Date(item.createdAt)),
            item.kind === 'receita' ? 'Receita' : 'Despesa',
            item.category ?? 'Sem categoria',
            item.description ?? '',
            item.status,
            item.dueDate ? item.dueDate.split('-').reverse().join('/') : '',
            item.paymentMethod ? PAYMENT_METHOD_LABELS[item.paymentMethod] : '',
            item.clientName ?? '',
            item.professionalName ?? '',
            formatReais(item.kind === 'receita' ? item.amountCents : -item.amountCents),
            formatReais(item.paidAmountCents),
            formatReais(item.remainingCents),
          ]),
        ),
      ];
      res
        .status(200)
        .setHeader('Content-Type', 'text/csv; charset=utf-8')
        .setHeader('Content-Disposition', `attachment; filename="${filename}"`)
        .send(`\ufeff${lines.join('\r\n')}\r\n`);
      return;
    }

    const settings = await getSettingsRow();
    const pdf = await generateFinancialPdf({
      salonName: settings?.salonName ?? 'Erides Souza Estúdio',
      salonAddress: settings?.address,
      salonPhone: settings?.phone,
      title: 'Relatório financeiro',
      periodLabel: period.label,
      generatedAt: new Date(),
      summaryRows: summaryRows(summary),
      tableTitle: 'Lançamentos do período',
      tableHeaders: ['Data', 'Tipo', 'Categoria', 'Descrição', 'Status', 'Valor'],
      tableRows: items.map((item) => [
        formatDateTimeBR(new Date(item.createdAt)),
        item.kind === 'receita' ? 'Receita' : 'Despesa',
        item.category ?? 'Sem categoria',
        item.description ?? '',
        item.status,
        formatBRL(item.kind === 'receita' ? item.amountCents : -item.amountCents),
      ]),
      columnWeights: [2, 1.4, 2, 4, 1.6, 1.8],
      notes: [
        'Faturamento é competência (lançado no período); caixa vem das baixas. Contas a receber/pagar e comissões pendentes são a posição atual.',
      ],
    });
    res
      .status(200)
      .setHeader('Content-Type', 'application/pdf')
      .setHeader('Content-Disposition', `attachment; filename="${filename}"`)
      .send(Buffer.from(pdf));
  }),
);
