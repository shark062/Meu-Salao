/**
 * Rotas de campanhas (Fase 7): promoções, sorteios e aprovação de desconto.
 *
 * Registro no app.ts (coordenador): importar `campaignsRouter` e montar
 * `app.use('/api', campaignsRouter)` ANTES de `salonRouter` — as rotas
 * GET /promotions e GET /raffles daqui substituem as legadas públicas de
 * salon.ts (agora exigem login e trazem uso/limites/enteredByMe/legalNotice).
 *
 * Promoções: cliente/profissional veem só ativas e vigentes agora; admin
 * com ?all=true vê todas. Uso = redemptions 'reservada'|'utilizada'.
 * Sorteios: cliente vê ativa/encerrada/sorteada; admin ?all=true inclui
 * rascunho/cancelada. Draw transacional e auditável (lib/campaigns.ts),
 * re-draw proibido, payload sempre com `legalNotice`.
 * Desconto aprovado: profissional (ou admin) solicita, NADA é aplicado na
 * solicitação; só o admin aprova/recusa. Aprovar substitui o desconto
 * automático do agendamento (cancelando a redemption da promoção e
 * liberando o uso), mesmo se o aprovado for menor — é desconto manual
 * autorizado, decisão humana registrada com motivo e responsáveis.
 * Cliente recebe 403 em tudo que é /admin/* daqui, exceto que profissional
 * pode criar e listar as PRÓPRIAS solicitações de desconto.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  appointmentsTable,
  clientsTable,
  db,
  discountApprovalsTable,
  professionalsTable,
  promotionsTable,
  raffleEntriesTable,
  rafflesTable,
  servicesTable,
  usersTable,
  type DiscountKind,
  type RaffleStatus,
} from '@workspace/db';
import { and, asc, desc, eq, inArray, type SQL } from 'drizzle-orm';
import { logAudit } from '../lib/audit.js';
import {
  isValidDateOnly,
  lockSalonAgenda,
  unprocessable,
  zonedLocalToUtc,
} from '../lib/availability.js';
import {
  cancelPromotionRedemption,
  drawWinnerIndex,
  generateDrawSeed,
  hashParticipants,
  promotionUsage,
  RAFFLE_DRAW_ALGORITHM,
  RAFFLE_LEGAL_NOTICE,
  type RaffleParticipantSnapshot,
} from '../lib/campaigns.js';
import { asyncHandler, badRequest, conflict, isUniqueViolation, notFound } from '../lib/errors.js';
import { notifyAdmins, notifyClient, notifyUsers } from '../lib/notify.js';
import { NO_ANNOUNCEMENT, announcePromotion } from '../lib/promotion-announce.js';
import { clientIp } from '../lib/session.js';
import {
  imageUrlSchema,
  optionalTextSchema,
  parseBody,
  parseIdParam,
  parseQuery,
} from '../lib/validation.js';
import { authUser, requireAdmin, requireAuth, requireRole } from '../middlewares/auth.js';

export const campaignsRouter = Router();

type PromotionRow = typeof promotionsTable.$inferSelect;
type RaffleRow = typeof rafflesTable.$inferSelect;
type ApprovalRow = typeof discountApprovalsTable.$inferSelect;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const idSchema = z
  .union([z.number().int().positive(), z.string().regex(/^\d+$/).transform(Number)])
  .refine((value) => Number.isSafeInteger(value) && value > 0, 'Identificador inválido.');

const instantFieldSchema = z.string().trim().min(1).max(64).optional().nullable();

/**
 * Instante ISO 8601: com fuso é o instante exato; sem fuso é horário local
 * America/Sao_Paulo; só a data ('2026-12-01') é o início do dia local —
 * ou o fim do dia quando `endOfDay` (campo de término de vigência).
 */
function parseCampaignInstant(value: string, field: string, endOfDay = false): Date {
  const raw = value.trim();
  if (isValidDateOnly(raw)) {
    return endOfDay
      ? new Date(zonedLocalToUtc(raw, 24 * 60).getTime() - 1000)
      : zonedLocalToUtc(raw, 0);
  }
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

function inWindow(startsAt: Date | null, endsAt: Date | null, now: Date): boolean {
  if (startsAt && startsAt.getTime() > now.getTime()) return false;
  if (endsAt && endsAt.getTime() < now.getTime()) return false;
  return true;
}

async function ownClientId(userId: number): Promise<number | null> {
  const [client] = await db
    .select({ id: clientsTable.id })
    .from(clientsTable)
    .where(eq(clientsTable.userId, userId))
    .limit(1);
  return client?.id ?? null;
}

const allQuerySchema = z.object({
  all: z.enum(['true', 'false']).optional(),
  serviceId: z.string().regex(/^\d+$/).transform(Number).optional(),
});

// ---------------------------------------------------------------------------
// Promoções: serialização
// ---------------------------------------------------------------------------

async function serializePromotions(rows: PromotionRow[], clientId: number | null) {
  const usage = await promotionUsage(
    db,
    rows.map((row) => row.id),
    clientId,
  );
  const now = new Date();
  return rows.map((row) => {
    const { usedCount, usedByClient } = usage.get(row.id) ?? { usedCount: 0, usedByClient: 0 };
    const remaining = row.maxUses == null ? null : Math.max(0, row.maxUses - usedCount);
    const soldOut = remaining !== null && remaining <= 0;
    const validNow = row.isActive && inWindow(row.startsAt, row.endsAt, now);
    const status = !row.isActive
      ? 'inativa'
      : row.startsAt && row.startsAt.getTime() > now.getTime()
        ? 'agendada'
        : row.endsAt && row.endsAt.getTime() < now.getTime()
          ? 'expirada'
          : soldOut
            ? 'esgotada'
            : 'ativa';
    return {
      ...row,
      usedCount,
      remaining,
      usedByMe: clientId == null ? null : usedByClient,
      remainingForMe:
        clientId == null || row.maxUsesPerClient == null
          ? null
          : Math.max(0, row.maxUsesPerClient - usedByClient),
      validNow,
      soldOut,
      status,
    };
  });
}

async function serializePromotion(row: PromotionRow, clientId: number | null) {
  const [serialized] = await serializePromotions([row], clientId);
  return serialized;
}

campaignsRouter.get(
  '/promotions',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const query = parseQuery(allQuerySchema, req);
    const showAll = query.all === 'true' && me.role === 'admin';
    const rows = await db
      .select()
      .from(promotionsTable)
      .orderBy(asc(promotionsTable.startsAt), asc(promotionsTable.id));
    const now = new Date();
    const visible = rows.filter((row) => {
      if (!showAll && !(row.isActive && inWindow(row.startsAt, row.endsAt, now))) return false;
      if (query.serviceId !== undefined) {
        const serviceIds = Array.isArray(row.serviceIds) ? row.serviceIds : [];
        if (serviceIds.length > 0 && !serviceIds.includes(query.serviceId)) return false;
      }
      return true;
    });
    res.json(await serializePromotions(visible, await ownClientId(me.id)));
  }),
);

campaignsRouter.get(
  '/promotions/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const [row] = await db
      .select()
      .from(promotionsTable)
      .where(eq(promotionsTable.id, id))
      .limit(1);
    const now = new Date();
    if (!row || (me.role !== 'admin' && !(row.isActive && inWindow(row.startsAt, row.endsAt, now)))) {
      throw notFound('Promoção não encontrada.');
    }
    res.json(await serializePromotion(row, await ownClientId(me.id)));
  }),
);

// ---------------------------------------------------------------------------
// Promoções: CRUD admin
// ---------------------------------------------------------------------------

const promotionFields = {
  name: z.string().trim().min(2, 'Informe o nome da promoção.').max(120),
  description: optionalTextSchema('Descrição', 2000),
  imageUrl: imageUrlSchema,
  discountKind: z.enum(['percentual', 'valor', 'preco_fixo'], {
    message: 'Tipo de desconto inválido (percentual, valor ou preco_fixo).',
  }),
  discountValue: z.number().int('Valor do desconto deve ser inteiro.').min(0).max(100_000_000),
  serviceIds: z.array(idSchema).max(100).optional(),
  startsAt: instantFieldSchema,
  endsAt: instantFieldSchema,
  maxUses: z.number().int().positive().max(1_000_000).optional().nullable(),
  maxUsesPerClient: z.number().int().positive().max(1_000_000).optional().nullable(),
  isActive: z.boolean().optional(),
};

const promotionCreateSchema = z.object(promotionFields);
const promotionUpdateSchema = z
  .object({
    ...promotionFields,
    name: promotionFields.name.optional(),
    discountKind: promotionFields.discountKind.optional(),
    discountValue: promotionFields.discountValue.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'Nada para atualizar.');

interface PromotionValues {
  name: string;
  description: string | null;
  imageUrl: string | null;
  discountKind: DiscountKind;
  discountValue: number;
  serviceIds: number[];
  startsAt: Date | null;
  endsAt: Date | null;
  maxUses: number | null;
  maxUsesPerClient: number | null;
  isActive: boolean;
}

async function validatePromotionValues(values: PromotionValues): Promise<void> {
  if (values.discountKind === 'percentual' && (values.discountValue < 1 || values.discountValue > 100)) {
    throw unprocessable('Desconto percentual deve ser de 1 a 100.');
  }
  if (values.discountKind === 'valor' && values.discountValue < 1) {
    throw unprocessable('Desconto em valor deve ser de pelo menos 1 centavo.');
  }
  if (
    values.startsAt &&
    values.endsAt &&
    values.endsAt.getTime() <= values.startsAt.getTime()
  ) {
    throw unprocessable('O fim da promoção deve ser depois do início.');
  }
  if (
    values.maxUses != null &&
    values.maxUsesPerClient != null &&
    values.maxUsesPerClient > values.maxUses
  ) {
    throw unprocessable('O limite por cliente não pode passar do limite total de usos.');
  }
  if (values.serviceIds.length > 0) {
    const found = await db
      .select({ id: servicesTable.id })
      .from(servicesTable)
      .where(inArray(servicesTable.id, values.serviceIds));
    if (found.length !== values.serviceIds.length) {
      const foundIds = new Set(found.map((row) => row.id));
      const missing = values.serviceIds.filter((id) => !foundIds.has(id));
      throw unprocessable(`Serviço(s) não encontrado(s): ${missing.join(', ')}.`);
    }
  }
}

campaignsRouter.post(
  '/admin/promotions',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(promotionCreateSchema, req);
    const values: PromotionValues = {
      name: body.name,
      description: body.description ?? null,
      imageUrl: body.imageUrl ?? null,
      discountKind: body.discountKind,
      discountValue: body.discountValue,
      serviceIds: [...new Set(body.serviceIds ?? [])],
      startsAt: body.startsAt ? parseCampaignInstant(body.startsAt, 'início da promoção') : null,
      endsAt: body.endsAt ? parseCampaignInstant(body.endsAt, 'fim da promoção', true) : null,
      maxUses: body.maxUses ?? null,
      maxUsesPerClient: body.maxUsesPerClient ?? null,
      isActive: body.isActive ?? true,
    };
    await validatePromotionValues(values);
    // Publicar já ativa avisa todas na mesma transação (app + WhatsApp).
    const { created, announcement } = await db.transaction(async (tx) => {
      const [row] = await tx.insert(promotionsTable).values(values).returning();
      if (!row) throw new Error('insert promotions sem retorno');
      const announcement = row.isActive
        ? await announcePromotion(tx, row)
        : { ...NO_ANNOUNCEMENT };
      return { created: row, announcement };
    });
    await logAudit({
      userId: me.id,
      action: 'promotion.create',
      entity: 'promotions',
      entityId: created.id,
      metadata: { name: created.name, discountKind: created.discountKind, discountValue: created.discountValue, announcement },
      ip: clientIp(req),
    });
    res.status(201).json({ ...(await serializePromotion(created, null)), announcement });
  }),
);

async function updatePromotion(req: Request, res: Response) {
  const me = authUser(req);
  const id = parseIdParam(req);
  const body = parseBody(promotionUpdateSchema, req);
  const [current] = await db
    .select()
    .from(promotionsTable)
    .where(eq(promotionsTable.id, id))
    .limit(1);
  if (!current) throw notFound('Promoção não encontrada.');
  const values: PromotionValues = {
    name: body.name ?? current.name,
    description: body.description !== undefined ? body.description : current.description,
    imageUrl: body.imageUrl !== undefined ? body.imageUrl : current.imageUrl,
    discountKind: body.discountKind ?? current.discountKind,
    discountValue: body.discountValue ?? current.discountValue,
    serviceIds:
      body.serviceIds !== undefined
        ? [...new Set(body.serviceIds)]
        : (Array.isArray(current.serviceIds) ? current.serviceIds : []),
    startsAt:
      body.startsAt !== undefined
        ? body.startsAt
          ? parseCampaignInstant(body.startsAt, 'início da promoção')
          : null
        : current.startsAt,
    endsAt:
      body.endsAt !== undefined
        ? body.endsAt
          ? parseCampaignInstant(body.endsAt, 'fim da promoção', true)
          : null
        : current.endsAt,
    maxUses: body.maxUses !== undefined ? body.maxUses : current.maxUses,
    maxUsesPerClient:
      body.maxUsesPerClient !== undefined ? body.maxUsesPerClient : current.maxUsesPerClient,
    isActive: body.isActive ?? current.isActive,
  };
  await validatePromotionValues(values);
  // Só a transição inativa -> ativa dispara o aviso (dedupe alcança quem
  // ainda não recebeu); editar já ativa NÃO reenvia.
  const activating = !current.isActive && values.isActive;
  const { updated, announcement } = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(promotionsTable)
      .set(values)
      .where(eq(promotionsTable.id, id))
      .returning();
    if (!row) throw notFound('Promoção não encontrada.');
    const announcement = activating
      ? await announcePromotion(tx, row)
      : { ...NO_ANNOUNCEMENT };
    return { updated: row, announcement };
  });
  await logAudit({
    userId: me.id,
    action: activating ? 'promotion.publish' : 'promotion.update',
    entity: 'promotions',
    entityId: id,
    metadata: { fields: Object.keys(body), announcement },
    ip: clientIp(req),
  });
  res.json({ ...(await serializePromotion(updated, null)), announcement });
}

campaignsRouter.put('/admin/promotions/:id', ...requireAdmin, asyncHandler(updatePromotion));
campaignsRouter.patch('/admin/promotions/:id', ...requireAdmin, asyncHandler(updatePromotion));

campaignsRouter.delete(
  '/admin/promotions/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const [updated] = await db
      .update(promotionsTable)
      .set({ isActive: false })
      .where(eq(promotionsTable.id, id))
      .returning();
    if (!updated) throw notFound('Promoção não encontrada.');
    await logAudit({
      userId: me.id,
      action: 'promotion.deactivate',
      entity: 'promotions',
      entityId: id,
      ip: clientIp(req),
    });
    res.json({ ok: true, promotion: await serializePromotion(updated, null) });
  }),
);

// ---------------------------------------------------------------------------
// Sorteios: serialização
// ---------------------------------------------------------------------------

const CLIENT_VISIBLE_RAFFLE_STATUSES: RaffleStatus[] = ['ativa', 'encerrada', 'sorteada'];

async function serializeRaffles(rows: RaffleRow[], clientId: number | null) {
  if (rows.length === 0) return [];
  const raffleIds = rows.map((row) => row.id);
  const entries = await db
    .select({
      id: raffleEntriesTable.id,
      raffleId: raffleEntriesTable.raffleId,
      clientId: raffleEntriesTable.clientId,
    })
    .from(raffleEntriesTable)
    .where(inArray(raffleEntriesTable.raffleId, raffleIds));
  const winnerIds = [...new Set(rows.map((row) => row.winnerClientId).filter((id): id is number => id != null))];
  const winners =
    winnerIds.length > 0
      ? await db
          .select({ id: clientsTable.id, name: clientsTable.name })
          .from(clientsTable)
          .where(inArray(clientsTable.id, winnerIds))
      : [];
  const winnerName = new Map(winners.map((row) => [row.id, row.name]));
  const now = new Date();
  return rows.map((row) => {
    const raffleEntries = entries.filter((entry) => entry.raffleId === row.id);
    const myEntry =
      clientId == null ? null : (raffleEntries.find((entry) => entry.clientId === clientId) ?? null);
    return {
      ...row,
      entriesCount: raffleEntries.length,
      enteredByMe: clientId == null ? null : myEntry != null,
      myEntryId: myEntry?.id ?? null,
      winner:
        row.winnerClientId == null
          ? null
          : { clientId: row.winnerClientId, clientName: winnerName.get(row.winnerClientId) ?? null },
      winnerClientName:
        row.winnerClientId == null ? null : (winnerName.get(row.winnerClientId) ?? null),
      entriesOpen:
        row.status === 'ativa' && inWindow(row.startsAt, row.endsAt, now),
      legalNotice: RAFFLE_LEGAL_NOTICE,
    };
  });
}

async function serializeRaffle(row: RaffleRow, clientId: number | null) {
  const [serialized] = await serializeRaffles([row], clientId);
  return serialized;
}

campaignsRouter.get(
  '/raffles',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const query = parseQuery(allQuerySchema, req);
    const showAll = query.all === 'true' && me.role === 'admin';
    const rows = await db
      .select()
      .from(rafflesTable)
      .where(showAll ? undefined : inArray(rafflesTable.status, CLIENT_VISIBLE_RAFFLE_STATUSES))
      .orderBy(asc(rafflesTable.startsAt), asc(rafflesTable.id));
    res.json(await serializeRaffles(rows, await ownClientId(me.id)));
  }),
);

campaignsRouter.get(
  '/raffles/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const [row] = await db.select().from(rafflesTable).where(eq(rafflesTable.id, id)).limit(1);
    if (!row || (me.role !== 'admin' && !CLIENT_VISIBLE_RAFFLE_STATUSES.includes(row.status))) {
      throw notFound('Sorteio não encontrado.');
    }
    res.json(await serializeRaffle(row, await ownClientId(me.id)));
  }),
);

// ---------------------------------------------------------------------------
// Sorteios: CRUD admin
// ---------------------------------------------------------------------------

const raffleStatusSchema = z.enum(['rascunho', 'ativa', 'encerrada', 'sorteada', 'cancelada'], {
  message: 'Status de sorteio inválido.',
});

const raffleFields = {
  name: z.string().trim().min(2, 'Informe o nome do sorteio.').max(120),
  description: optionalTextSchema('Descrição', 2000),
  prize: optionalTextSchema('Prêmio', 300),
  imageUrl: imageUrlSchema,
  rules: optionalTextSchema('Regras', 5000),
  startsAt: instantFieldSchema,
  endsAt: instantFieldSchema,
  drawAt: instantFieldSchema,
  status: raffleStatusSchema.optional(),
  resultNotes: optionalTextSchema('Observações do resultado', 2000),
};

const raffleCreateSchema = z.object(raffleFields);
const raffleUpdateSchema = z
  .object({ ...raffleFields, name: raffleFields.name.optional() })
  .refine((value) => Object.keys(value).length > 0, 'Nada para atualizar.');

interface RaffleValues {
  name: string;
  description: string | null;
  prize: string | null;
  imageUrl: string | null;
  rules: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  drawAt: Date | null;
  status: RaffleStatus;
  resultNotes: string | null;
}

function validateRaffleDates(values: RaffleValues): void {
  if (values.startsAt && values.endsAt && values.endsAt.getTime() <= values.startsAt.getTime()) {
    throw unprocessable('O fim das inscrições deve ser depois do início.');
  }
  if (values.startsAt && values.drawAt && values.drawAt.getTime() < values.startsAt.getTime()) {
    throw unprocessable('A data do sorteio não pode ser antes do início das inscrições.');
  }
}

campaignsRouter.post(
  '/admin/raffles',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(raffleCreateSchema, req);
    const status = body.status ?? 'rascunho';
    if (status !== 'rascunho' && status !== 'ativa') {
      throw unprocessable('Sorteio novo só pode nascer como rascunho ou ativa.');
    }
    const values: RaffleValues = {
      name: body.name,
      description: body.description ?? null,
      prize: body.prize ?? null,
      imageUrl: body.imageUrl ?? null,
      rules: body.rules ?? null,
      startsAt: body.startsAt ? parseCampaignInstant(body.startsAt, 'início das inscrições') : null,
      endsAt: body.endsAt ? parseCampaignInstant(body.endsAt, 'fim das inscrições', true) : null,
      drawAt: body.drawAt ? parseCampaignInstant(body.drawAt, 'data do sorteio') : null,
      status,
      resultNotes: body.resultNotes ?? null,
    };
    validateRaffleDates(values);
    const [created] = await db.insert(rafflesTable).values(values).returning();
    if (!created) throw new Error('insert raffles sem retorno');
    await logAudit({
      userId: me.id,
      action: 'raffle.create',
      entity: 'raffles',
      entityId: created.id,
      metadata: { name: created.name, status: created.status },
      ip: clientIp(req),
    });
    res.status(201).json(await serializeRaffle(created, null));
  }),
);

/** Transições manuais permitidas; 'sorteada' só pelo draw. */
const RAFFLE_TRANSITIONS: Record<RaffleStatus, RaffleStatus[]> = {
  rascunho: ['rascunho', 'ativa', 'cancelada'],
  ativa: ['ativa', 'encerrada', 'cancelada'],
  encerrada: ['encerrada', 'ativa', 'cancelada'],
  sorteada: ['sorteada'],
  cancelada: ['cancelada'],
};

async function updateRaffle(req: Request, res: Response) {
  const me = authUser(req);
  const id = parseIdParam(req);
  const body = parseBody(raffleUpdateSchema, req);
  const [current] = await db.select().from(rafflesTable).where(eq(rafflesTable.id, id)).limit(1);
  if (!current) throw notFound('Sorteio não encontrado.');
  if (current.status === 'cancelada') {
    throw unprocessable('Sorteio cancelado não pode ser editado.');
  }
  if (current.status === 'sorteada' && Object.keys(body).some((key) => key !== 'resultNotes')) {
    throw unprocessable('Sorteio já realizado: só as observações do resultado podem ser editadas.');
  }
  const status = body.status ?? current.status;
  if (!RAFFLE_TRANSITIONS[current.status].includes(status)) {
    throw unprocessable(
      status === 'sorteada'
        ? 'Para sortear, use a ação de sorteio (POST /api/admin/raffles/:id/draw).'
        : `Transição inválida: sorteio ${current.status} não pode ir para ${status}.`,
    );
  }
  const values: RaffleValues = {
    name: body.name ?? current.name,
    description: body.description !== undefined ? body.description : current.description,
    prize: body.prize !== undefined ? body.prize : current.prize,
    imageUrl: body.imageUrl !== undefined ? body.imageUrl : current.imageUrl,
    rules: body.rules !== undefined ? body.rules : current.rules,
    startsAt:
      body.startsAt !== undefined
        ? body.startsAt
          ? parseCampaignInstant(body.startsAt, 'início das inscrições')
          : null
        : current.startsAt,
    endsAt:
      body.endsAt !== undefined
        ? body.endsAt
          ? parseCampaignInstant(body.endsAt, 'fim das inscrições', true)
          : null
        : current.endsAt,
    drawAt:
      body.drawAt !== undefined
        ? body.drawAt
          ? parseCampaignInstant(body.drawAt, 'data do sorteio')
          : null
        : current.drawAt,
    status,
    resultNotes: body.resultNotes !== undefined ? body.resultNotes : current.resultNotes,
  };
  validateRaffleDates(values);
  const [updated] = await db
    .update(rafflesTable)
    .set(values)
    .where(eq(rafflesTable.id, id))
    .returning();
  if (!updated) throw notFound('Sorteio não encontrado.');
  await logAudit({
    userId: me.id,
    action: 'raffle.update',
    entity: 'raffles',
    entityId: id,
    metadata: { fields: Object.keys(body), fromStatus: current.status, toStatus: updated.status },
    ip: clientIp(req),
  });
  res.json(await serializeRaffle(updated, null));
}

campaignsRouter.put('/admin/raffles/:id', ...requireAdmin, asyncHandler(updateRaffle));
campaignsRouter.patch('/admin/raffles/:id', ...requireAdmin, asyncHandler(updateRaffle));

campaignsRouter.delete(
  '/admin/raffles/:id',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const [current] = await db.select().from(rafflesTable).where(eq(rafflesTable.id, id)).limit(1);
    if (!current) throw notFound('Sorteio não encontrado.');
    if (current.status === 'sorteada') {
      throw unprocessable('Sorteio já realizado não pode ser cancelado.');
    }
    const [updated] =
      current.status === 'cancelada'
        ? [current]
        : await db
            .update(rafflesTable)
            .set({ status: 'cancelada' })
            .where(eq(rafflesTable.id, id))
            .returning();
    if (!updated) throw notFound('Sorteio não encontrado.');
    if (current.status !== 'cancelada') {
      await logAudit({
        userId: me.id,
        action: 'raffle.cancel',
        entity: 'raffles',
        entityId: id,
        metadata: { fromStatus: current.status },
        ip: clientIp(req),
      });
    }
    res.json({ ok: true, raffle: await serializeRaffle(updated, null) });
  }),
);

// ---------------------------------------------------------------------------
// Sorteios: participar / sair / minhas inscrições / participantes (admin)
// ---------------------------------------------------------------------------

async function requireOwnClient(userId: number): Promise<number> {
  const clientId = await ownClientId(userId);
  if (clientId == null) {
    throw unprocessable(
      'Sua conta ainda não tem cadastro de cliente vinculado. Fale com o salão para participar.',
    );
  }
  return clientId;
}

function serializeEntry(entry: typeof raffleEntriesTable.$inferSelect) {
  return {
    id: entry.id,
    raffleId: entry.raffleId,
    clientId: entry.clientId,
    enteredAt: entry.createdAt,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
}

campaignsRouter.post(
  '/raffles/:id/enter',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const clientId = await requireOwnClient(me.id);
    const [raffle] = await db.select().from(rafflesTable).where(eq(rafflesTable.id, id)).limit(1);
    if (!raffle) throw notFound('Sorteio não encontrado.');
    const now = new Date();
    if (raffle.status !== 'ativa') {
      throw unprocessable(
        raffle.status === 'sorteada'
          ? 'Este sorteio já foi realizado.'
          : 'As inscrições deste sorteio não estão abertas.',
      );
    }
    if (raffle.startsAt && now.getTime() < raffle.startsAt.getTime()) {
      throw unprocessable('As inscrições deste sorteio ainda não começaram.');
    }
    if (raffle.endsAt && now.getTime() > raffle.endsAt.getTime()) {
      throw unprocessable('As inscrições deste sorteio já encerraram.');
    }
    const [existing] = await db
      .select()
      .from(raffleEntriesTable)
      .where(and(eq(raffleEntriesTable.raffleId, id), eq(raffleEntriesTable.clientId, clientId)))
      .limit(1);
    if (existing) {
      res.json({ entry: serializeEntry(existing), entered: true, alreadyEntered: true, legalNotice: RAFFLE_LEGAL_NOTICE });
      return;
    }
    try {
      const [created] = await db
        .insert(raffleEntriesTable)
        .values({ raffleId: id, clientId })
        .returning();
      if (!created) throw new Error('insert raffle_entries sem retorno');
      res.status(201).json({ entry: serializeEntry(created), entered: true, alreadyEntered: false, legalNotice: RAFFLE_LEGAL_NOTICE });
    } catch (err) {
      // Corrida de duplo clique: unique (raffle, client) — devolve a existente.
      if (!isUniqueViolation(err)) throw err;
      const [entry] = await db
        .select()
        .from(raffleEntriesTable)
        .where(and(eq(raffleEntriesTable.raffleId, id), eq(raffleEntriesTable.clientId, clientId)))
        .limit(1);
      if (!entry) throw err;
      res.json({ entry: serializeEntry(entry), entered: true, alreadyEntered: true, legalNotice: RAFFLE_LEGAL_NOTICE });
    }
  }),
);

campaignsRouter.delete(
  '/raffles/:id/enter',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const clientId = await requireOwnClient(me.id);
    const [entry] = await db
      .select()
      .from(raffleEntriesTable)
      .where(and(eq(raffleEntriesTable.raffleId, id), eq(raffleEntriesTable.clientId, clientId)))
      .limit(1);
    if (!entry) {
      res.json({ ok: true, entered: false, legalNotice: RAFFLE_LEGAL_NOTICE });
      return;
    }
    const [raffle] = await db.select().from(rafflesTable).where(eq(rafflesTable.id, id)).limit(1);
    if (raffle && (raffle.status === 'sorteada' || raffle.status === 'cancelada')) {
      throw unprocessable('Não é possível sair de um sorteio já realizado ou cancelado.');
    }
    await db.delete(raffleEntriesTable).where(eq(raffleEntriesTable.id, entry.id));
    res.json({ ok: true, entered: false, legalNotice: RAFFLE_LEGAL_NOTICE });
  }),
);

campaignsRouter.get(
  '/me/raffle-entries',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const clientId = await ownClientId(me.id);
    if (clientId == null) {
      res.json([]);
      return;
    }
    const entries = await db
      .select()
      .from(raffleEntriesTable)
      .where(eq(raffleEntriesTable.clientId, clientId))
      .orderBy(desc(raffleEntriesTable.createdAt), desc(raffleEntriesTable.id));
    const raffleIds = [...new Set(entries.map((entry) => entry.raffleId))];
    const raffles =
      raffleIds.length > 0
        ? await db.select().from(rafflesTable).where(inArray(rafflesTable.id, raffleIds))
        : [];
    const serialized = await serializeRaffles(raffles, clientId);
    const byId = new Map(serialized.map((raffle) => [raffle.id, raffle]));
    res.json(
      entries.map((entry) => ({
        ...serializeEntry(entry),
        isWinner: byId.get(entry.raffleId)?.winnerClientId === clientId,
        raffle: byId.get(entry.raffleId) ?? null,
        legalNotice: RAFFLE_LEGAL_NOTICE,
      })),
    );
  }),
);

campaignsRouter.get(
  '/admin/raffles/:id/entries',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseIdParam(req);
    const [raffle] = await db.select().from(rafflesTable).where(eq(rafflesTable.id, id)).limit(1);
    if (!raffle) throw notFound('Sorteio não encontrado.');
    const rows = await db
      .select({
        entry: raffleEntriesTable,
        clientName: clientsTable.name,
        clientPhone: clientsTable.phone,
        clientWhatsapp: clientsTable.whatsapp,
      })
      .from(raffleEntriesTable)
      .innerJoin(clientsTable, eq(clientsTable.id, raffleEntriesTable.clientId))
      .where(eq(raffleEntriesTable.raffleId, id))
      .orderBy(asc(raffleEntriesTable.id));
    res.json(
      rows.map((row) => ({
        ...serializeEntry(row.entry),
        clientName: row.clientName,
        clientPhone: row.clientPhone,
        clientWhatsapp: row.clientWhatsapp,
        isWinner: raffle.winnerClientId === row.entry.clientId,
      })),
    );
  }),
);

// ---------------------------------------------------------------------------
// Sorteios: draw (transacional, auditável, sem re-draw)
// ---------------------------------------------------------------------------

const drawSchema = z.object({
  seed: z.string().trim().min(1).max(256).optional(),
  resultNotes: optionalTextSchema('Observações do resultado', 2000),
});

campaignsRouter.post(
  '/admin/raffles/:id/draw',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const body = parseBody(drawSchema, req);

    const result = await db.transaction(async (tx) => {
      const [raffle] = await tx
        .select()
        .from(rafflesTable)
        .where(eq(rafflesTable.id, id))
        .limit(1)
        .for('update');
      if (!raffle) throw notFound('Sorteio não encontrado.');
      if (raffle.status === 'sorteada') {
        throw conflict('Este sorteio já foi realizado. Re-sorteio não é permitido.');
      }
      if (raffle.status !== 'ativa' && raffle.status !== 'encerrada') {
        throw unprocessable(
          raffle.status === 'cancelada'
            ? 'Sorteio cancelado não pode ser sorteado.'
            : 'Ative ou encerre o sorteio antes de sortear.',
        );
      }
      const participants = await tx
        .select({
          entryId: raffleEntriesTable.id,
          clientId: raffleEntriesTable.clientId,
          clientName: clientsTable.name,
          enteredAt: raffleEntriesTable.createdAt,
        })
        .from(raffleEntriesTable)
        .innerJoin(clientsTable, eq(clientsTable.id, raffleEntriesTable.clientId))
        .where(eq(raffleEntriesTable.raffleId, id))
        .orderBy(asc(raffleEntriesTable.id));
      if (participants.length === 0) {
        throw unprocessable('Não há participantes neste sorteio.');
      }
      const snapshot: RaffleParticipantSnapshot[] = participants.map((participant) => ({
        entryId: participant.entryId,
        clientId: participant.clientId,
        clientName: participant.clientName,
        enteredAt: participant.enteredAt.toISOString(),
      }));
      const seed = body.seed ?? generateDrawSeed();
      const participantsHash = hashParticipants(seed, snapshot);
      const winnerIndex = drawWinnerIndex(seed, participantsHash, snapshot.length);
      const winner = snapshot[winnerIndex] as RaffleParticipantSnapshot;
      const drawnAt = new Date();
      const resultNotes =
        body.resultNotes !== undefined && body.resultNotes !== null
          ? body.resultNotes
          : (raffle.resultNotes ??
            `Sorteio realizado com ${snapshot.length} participante(s). Vencedora: ${winner.clientName}.`);
      const [updated] = await tx
        .update(rafflesTable)
        .set({
          status: 'sorteada',
          winnerClientId: winner.clientId,
          drawSeed: seed,
          participantsSnapshot: snapshot as unknown as Array<Record<string, unknown>>,
          participantsHash,
          drawnAt,
          resultNotes,
        })
        .where(eq(rafflesTable.id, id))
        .returning();
      if (!updated) throw notFound('Sorteio não encontrado.');

      const data = {
        raffleId: id,
        winnerClientId: winner.clientId,
        participantsHash,
        participantsCount: snapshot.length,
      };
      await notifyClient(tx, winner.clientId, {
        kind: 'raffle.won',
        title: 'Você ganhou o sorteio!',
        body: `Parabéns! Você foi a vencedora do sorteio "${raffle.name}"${raffle.prize ? ` e ganhou: ${raffle.prize}` : ''}. Fale com o salão para receber seu prêmio.`,
        data,
      });
      await notifyAdmins(
        tx,
        {
          kind: 'raffle.drawn',
          title: 'Sorteio realizado',
          body: `O sorteio "${raffle.name}" foi realizado com ${snapshot.length} participante(s). Vencedora: ${winner.clientName}.`,
          data,
        },
        { excludeUserId: me.id },
      );
      return { raffle: updated, snapshot, seed, participantsHash, winnerIndex, winner };
    });

    await logAudit({
      userId: me.id,
      action: 'raffle.draw',
      entity: 'raffles',
      entityId: id,
      metadata: {
        winnerClientId: result.winner.clientId,
        winnerEntryId: result.winner.entryId,
        participantsCount: result.snapshot.length,
        participantsHash: result.participantsHash,
        seedProvidedByAdmin: body.seed !== undefined,
      },
      ip: clientIp(req),
    });
    res.json({
      ...(await serializeRaffle(result.raffle, null)),
      draw: {
        seed: result.seed,
        participantsHash: result.participantsHash,
        participantsCount: result.snapshot.length,
        participantsSnapshot: result.snapshot,
        winnerIndex: result.winnerIndex,
        winner: { clientId: result.winner.clientId, clientName: result.winner.clientName, entryId: result.winner.entryId },
        algorithm: RAFFLE_DRAW_ALGORITHM,
      },
    });
  }),
);

// ---------------------------------------------------------------------------
// Aprovação de desconto (solicitação profissional/admin, decisão admin)
// ---------------------------------------------------------------------------

async function serializeApprovals(rows: ApprovalRow[]) {
  if (rows.length === 0) return [];
  const clientIds = [...new Set(rows.map((row) => row.clientId))];
  const professionalIds = [
    ...new Set(rows.map((row) => row.professionalId).filter((id): id is number => id != null)),
  ];
  const appointmentIds = [
    ...new Set(rows.map((row) => row.appointmentId).filter((id): id is number => id != null)),
  ];
  const userIds = [
    ...new Set(
      rows
        .flatMap((row) => [row.requestedBy, row.decidedBy])
        .filter((id): id is number => id != null),
    ),
  ];
  const [clients, professionals, appointments, users] = await Promise.all([
    db
      .select({ id: clientsTable.id, name: clientsTable.name })
      .from(clientsTable)
      .where(inArray(clientsTable.id, clientIds)),
    professionalIds.length > 0
      ? db
          .select({ id: professionalsTable.id, name: professionalsTable.name })
          .from(professionalsTable)
          .where(inArray(professionalsTable.id, professionalIds))
      : Promise.resolve([]),
    appointmentIds.length > 0
      ? db
          .select({
            id: appointmentsTable.id,
            startsAt: appointmentsTable.startsAt,
            status: appointmentsTable.status,
            serviceId: appointmentsTable.serviceId,
            priceCents: appointmentsTable.priceCents,
            discountCents: appointmentsTable.discountCents,
            discountSource: appointmentsTable.discountSource,
          })
          .from(appointmentsTable)
          .where(inArray(appointmentsTable.id, appointmentIds))
      : Promise.resolve([]),
    userIds.length > 0
      ? db
          .select({ id: usersTable.id, name: usersTable.name })
          .from(usersTable)
          .where(inArray(usersTable.id, userIds))
      : Promise.resolve([]),
  ]);
  const clientName = new Map(clients.map((row) => [row.id, row.name]));
  const professionalName = new Map(professionals.map((row) => [row.id, row.name]));
  const appointmentById = new Map(appointments.map((row) => [row.id, row]));
  const userName = new Map(users.map((row) => [row.id, row.name]));
  return rows.map((row) => ({
    ...row,
    clientName: clientName.get(row.clientId) ?? null,
    professionalName:
      row.professionalId == null ? null : (professionalName.get(row.professionalId) ?? null),
    requestedByName: row.requestedBy == null ? null : (userName.get(row.requestedBy) ?? null),
    decidedByName: row.decidedBy == null ? null : (userName.get(row.decidedBy) ?? null),
    appointment:
      row.appointmentId == null ? null : (appointmentById.get(row.appointmentId) ?? null),
  }));
}

async function serializeApproval(row: ApprovalRow) {
  const [serialized] = await serializeApprovals([row]);
  return serialized;
}

const approvalCreateSchema = z
  .object({
    appointmentId: idSchema.optional().nullable(),
    clientId: idSchema.optional().nullable(),
    professionalId: idSchema.optional().nullable(),
    originalCents: z.number().int().positive().max(100_000_000).optional(),
    discountCents: z.number().int().positive().max(100_000_000).optional(),
    discountPercent: z.number().positive().max(100).optional(),
    finalCents: z.number().int().min(0).max(100_000_000).optional(),
    reason: optionalTextSchema('Motivo', 1000),
  })
  .refine(
    (value) =>
      value.discountCents !== undefined ||
      value.discountPercent !== undefined ||
      value.finalCents !== undefined,
    'Informe o desconto solicitado (discountCents, discountPercent ou finalCents).',
  );

campaignsRouter.post(
  '/admin/discount-approvals',
  requireAuth,
  requireRole('admin', 'professional'),
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(approvalCreateSchema, req);

    let requesterProfessionalId: number | null = null;
    if (me.role === 'professional') {
      const [professional] = await db
        .select({ id: professionalsTable.id })
        .from(professionalsTable)
        .where(eq(professionalsTable.userId, me.id))
        .limit(1);
      if (!professional) {
        throw unprocessable('Sua conta profissional não está vinculada a um cadastro de profissional.');
      }
      requesterProfessionalId = professional.id;
    }

    let clientId = body.clientId ?? null;
    let professionalId = body.professionalId ?? requesterProfessionalId;
    let originalCents = body.originalCents ?? null;

    if (body.appointmentId != null) {
      const [appointment] = await db
        .select()
        .from(appointmentsTable)
        .where(eq(appointmentsTable.id, body.appointmentId))
        .limit(1);
      if (!appointment) throw notFound('Agendamento não encontrado.');
      if (['concluido', 'cancelado', 'nao_compareceu'].includes(appointment.status)) {
        throw unprocessable('Não é possível solicitar desconto para agendamento já finalizado/cancelado.');
      }
      if (appointment.priceCents == null || appointment.priceCents <= 0) {
        throw unprocessable('Este agendamento está sem preço definido; defina o preço antes de solicitar desconto.');
      }
      if (clientId != null && clientId !== appointment.clientId) {
        throw unprocessable('A cliente informada não é a cliente deste agendamento.');
      }
      if (
        requesterProfessionalId != null &&
        appointment.professionalId !== requesterProfessionalId
      ) {
        throw unprocessable('Profissional só pode solicitar desconto para os próprios atendimentos.');
      }
      clientId = appointment.clientId;
      professionalId = appointment.professionalId;
      originalCents = appointment.priceCents;
    } else {
      if (clientId == null) {
        throw badRequest('Informe appointmentId ou clientId + originalCents.');
      }
      if (originalCents == null) {
        throw badRequest('Informe originalCents (valor original em centavos) ou um appointmentId.');
      }
      if (
        requesterProfessionalId != null &&
        professionalId != null &&
        professionalId !== requesterProfessionalId
      ) {
        throw unprocessable('Profissional só pode solicitar desconto em seu próprio nome.');
      }
    }

    const [client] = await db
      .select({ id: clientsTable.id })
      .from(clientsTable)
      .where(eq(clientsTable.id, clientId))
      .limit(1);
    if (!client) throw notFound('Cliente não encontrada.');
    if (professionalId != null) {
      const [professional] = await db
        .select({ id: professionalsTable.id })
        .from(professionalsTable)
        .where(eq(professionalsTable.id, professionalId))
        .limit(1);
      if (!professional) throw notFound('Profissional não encontrada.');
    }

    const discountCents =
      body.discountCents ??
      (body.discountPercent !== undefined
        ? Math.round((originalCents * body.discountPercent) / 100)
        : originalCents - (body.finalCents as number));
    if (discountCents <= 0) {
      throw unprocessable('O desconto solicitado deve ser maior que zero.');
    }
    if (discountCents > originalCents) {
      throw unprocessable('O desconto solicitado não pode passar do valor original.');
    }

    const [created] = await db
      .insert(discountApprovalsTable)
      .values({
        clientId,
        professionalId,
        appointmentId: body.appointmentId ?? null,
        reason: body.reason ?? null,
        originalCents,
        discountCents,
        finalCents: originalCents - discountCents,
        status: 'pendente',
        requestedBy: me.id,
      })
      .returning();
    if (!created) throw new Error('insert discount_approvals sem retorno');
    await logAudit({
      userId: me.id,
      action: 'discount_approval.create',
      entity: 'discount_approvals',
      entityId: created.id,
      metadata: {
        clientId,
        professionalId,
        appointmentId: created.appointmentId,
        discountCents,
        requestedByRole: me.role,
      },
      ip: clientIp(req),
    });
    res.status(201).json(await serializeApproval(created));
  }),
);

const approvalListQuery = z.object({
  status: z.enum(['pendente', 'aprovado', 'recusado'], { message: 'Status inválido.' }).optional(),
});

campaignsRouter.get(
  '/admin/discount-approvals',
  requireAuth,
  requireRole('admin', 'professional'),
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const query = parseQuery(approvalListQuery, req);
    const conditions: SQL[] = [];
    if (query.status) conditions.push(eq(discountApprovalsTable.status, query.status));
    // Profissional só enxerga as próprias solicitações.
    if (me.role === 'professional') {
      conditions.push(eq(discountApprovalsTable.requestedBy, me.id));
    }
    const rows = await db
      .select()
      .from(discountApprovalsTable)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(discountApprovalsTable.createdAt), desc(discountApprovalsTable.id))
      .limit(500);
    res.json(await serializeApprovals(rows));
  }),
);

const approveSchema = z.object({ reason: optionalTextSchema('Motivo', 1000) });
const rejectSchema = z.object({
  reason: z.string().trim().min(1, 'Informe o motivo da recusa.').max(1000),
});

campaignsRouter.post(
  '/admin/discount-approvals/:id/approve',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const body = parseBody(approveSchema, req);

    const result = await db.transaction(async (tx) => {
      // Mesmo lock da agenda: aprovar não corre com concluir/cancelar.
      await lockSalonAgenda(tx);
      const [approval] = await tx
        .select()
        .from(discountApprovalsTable)
        .where(eq(discountApprovalsTable.id, id))
        .limit(1)
        .for('update');
      if (!approval) throw notFound('Solicitação de desconto não encontrada.');
      if (approval.status !== 'pendente') {
        throw conflict(`Esta solicitação já foi ${approval.status === 'aprovado' ? 'aprovada' : 'recusada'}.`);
      }

      let applied = false;
      let warning: string | null = null;
      let originalCents = approval.originalCents;
      let discountCents = approval.discountCents;
      let finalCents = approval.finalCents;

      if (approval.appointmentId != null) {
        const [appointment] = await tx
          .select()
          .from(appointmentsTable)
          .where(eq(appointmentsTable.id, approval.appointmentId))
          .limit(1)
          .for('update');
        if (!appointment) {
          warning = 'Agendamento não encontrado; desconto aprovado sem aplicação.';
        } else if (['concluido', 'cancelado', 'nao_compareceu'].includes(appointment.status)) {
          warning = 'Agendamento já finalizado/cancelado; desconto aprovado sem aplicação.';
        } else if (appointment.priceCents == null || appointment.priceCents <= 0) {
          warning = 'Agendamento sem preço definido; desconto aprovado sem aplicação.';
        } else {
          // Desconto aprovado substitui o automático (mesmo se menor):
          // cancela a redemption da promoção e libera o uso.
          originalCents = appointment.priceCents;
          discountCents = Math.min(approval.discountCents, originalCents);
          finalCents = originalCents - discountCents;
          await cancelPromotionRedemption(tx, appointment.id);
          await tx
            .update(appointmentsTable)
            .set({
              discountCents,
              discountSource: 'aprovado',
              discountLabel: 'Desconto aprovado',
              promotionId: null,
              discountDetails: {
                rule: 'desconto_aprovado_substitui_automatico',
                approvalId: approval.id,
                requestedBy: approval.requestedBy,
                decidedBy: me.id,
                reason: approval.reason,
                decisionReason: body.reason ?? null,
                priceCents: originalCents,
                discountCents,
                finalCents,
                previous: {
                  source: appointment.discountSource ?? null,
                  label: appointment.discountLabel ?? null,
                  discountCents: appointment.discountCents,
                  promotionId: appointment.promotionId ?? null,
                },
                evaluatedAt: new Date().toISOString(),
              },
            })
            .where(eq(appointmentsTable.id, appointment.id));
          applied = true;
        }
      } else {
        warning = 'Solicitação sem agendamento vinculado; desconto aprovado sem aplicação automática.';
      }

      const [updated] = await tx
        .update(discountApprovalsTable)
        .set({
          status: 'aprovado',
          decidedBy: me.id,
          decidedAt: new Date(),
          decisionReason: body.reason ?? null,
          originalCents,
          discountCents,
          finalCents,
        })
        .where(eq(discountApprovalsTable.id, id))
        .returning();
      if (!updated) throw notFound('Solicitação de desconto não encontrada.');

      await notifyUsers(tx, [approval.requestedBy], {
        kind: 'discount_approval.approved',
        title: 'Desconto aprovado',
        body: applied
          ? 'Sua solicitação de desconto foi aprovada e aplicada ao agendamento.'
          : `Sua solicitação de desconto foi aprovada. ${warning ?? ''}`.trim(),
        data: { discountApprovalId: id, appointmentId: approval.appointmentId, applied },
      });
      if (applied) {
        await notifyClient(tx, approval.clientId, {
          kind: 'discount_approval.approved',
          title: 'Desconto aplicado',
          body: 'Um desconto aprovado pelo salão foi aplicado ao seu agendamento.',
          data: { discountApprovalId: id, appointmentId: approval.appointmentId },
        });
      }
      return { approval: updated, applied, warning };
    });

    await logAudit({
      userId: me.id,
      action: 'discount_approval.approve',
      entity: 'discount_approvals',
      entityId: id,
      metadata: {
        applied: result.applied,
        warning: result.warning,
        appointmentId: result.approval.appointmentId,
        discountCents: result.approval.discountCents,
        requestedBy: result.approval.requestedBy,
      },
      ip: clientIp(req),
    });
    res.json({
      ...(await serializeApproval(result.approval)),
      applied: result.applied,
      warning: result.warning,
    });
  }),
);

campaignsRouter.post(
  '/admin/discount-approvals/:id/reject',
  ...requireAdmin,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const id = parseIdParam(req);
    const body = parseBody(rejectSchema, req);

    const updated = await db.transaction(async (tx) => {
      const [approval] = await tx
        .select()
        .from(discountApprovalsTable)
        .where(eq(discountApprovalsTable.id, id))
        .limit(1)
        .for('update');
      if (!approval) throw notFound('Solicitação de desconto não encontrada.');
      if (approval.status !== 'pendente') {
        throw conflict(`Esta solicitação já foi ${approval.status === 'aprovado' ? 'aprovada' : 'recusada'}.`);
      }
      const [row] = await tx
        .update(discountApprovalsTable)
        .set({
          status: 'recusado',
          decidedBy: me.id,
          decidedAt: new Date(),
          decisionReason: body.reason,
        })
        .where(eq(discountApprovalsTable.id, id))
        .returning();
      if (!row) throw notFound('Solicitação de desconto não encontrada.');
      await notifyUsers(tx, [approval.requestedBy], {
        kind: 'discount_approval.rejected',
        title: 'Desconto recusado',
        body: `Sua solicitação de desconto foi recusada. Motivo: ${body.reason}`,
        data: { discountApprovalId: id, appointmentId: approval.appointmentId },
      });
      return row;
    });

    await logAudit({
      userId: me.id,
      action: 'discount_approval.reject',
      entity: 'discount_approvals',
      entityId: id,
      metadata: { appointmentId: updated.appointmentId, requestedBy: updated.requestedBy },
      ip: clientIp(req),
    });
    res.json({ ...(await serializeApproval(updated)), applied: false, warning: null });
  }),
);
