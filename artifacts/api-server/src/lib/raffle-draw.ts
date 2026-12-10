/**
 * Apuração de sorteio (manual e automática) — regra de NÃO-REPETIÇÃO.
 *
 * - Automático: sorteio 'ativa'/'encerrada' com auto_draw=true e
 *   draw_at <= agora é apurado pelo worker existente
 *   (runDueRaffleDraws, relógio injetável p/ teste). Idempotente: a
 *   linha é travada FOR UPDATE e 'sorteada' nunca re-sorteia; rodar a
 *   varredura de novo não duplica resultado nem notificações.
 * - Manual: admin dispara a qualquer momento (ativa/encerrada), mesmo
 *   com auto_draw desligado ou antes do draw_at.
 * - Não-repetição entre sorteios: quem já ganhou sorteios anteriores
 *   fica fora enquanto houver inscritas que nunca ganharam; se TODAS
 *   as inscritas já ganharam, o ciclo reinicia (cycle_reset) e todas
 *   voltam a concorrer. Ver raffleEligibleParticipants (lib/campaigns).
 * - Auditabilidade: snapshot congelado é o das ELEGÍVEIS (ordenado por
 *   entry id), seed + participants_hash publicados, vencedor
 *   reproduzível por HMAC (RAFFLE_DRAW_ALGORITHM). Contagens de
 *   elegíveis/excluídas/reinício ficam gravadas no sorteio.
 * - Aviso: notificação interna para a ganhadora (se tiver conta) e
 *   admins; WhatsApp/e-mail só enfileirado com consentimento de
 *   marketing + preferência (queueClientPromotionalMessage) — sem
 *   credencial do canal, a fila aguarda configuração, nunca "enviada".
 * - Sorteio vencido sem participantes NÃO é apurado nem cancelado:
 *   fica aguardando (admin pode cancelar ou sortear quando houver
 *   inscritas); a varredura registra o motivo e segue.
 */
import {
  auditLogsTable,
  clientsTable,
  db,
  raffleEntriesTable,
  rafflesTable,
} from '@workspace/db';
import { and, asc, eq, inArray, isNotNull, lte, ne, sql } from 'drizzle-orm';
import type { DbExecutor } from './availability.js';
import { queueClientPromotionalMessage } from './automations.js';
import {
  RAFFLE_DRAW_ALGORITHM,
  drawWinnerIndex,
  generateDrawSeed,
  hashParticipants,
  raffleEligibleParticipants,
  type RaffleParticipantSnapshot,
} from './campaigns.js';
import { conflict, notFound, unprocessable } from './errors.js';
import { notifyAdmins, notifyClient } from './notify.js';

export type RaffleRow = typeof rafflesTable.$inferSelect;

export interface RaffleDrawResult {
  raffle: RaffleRow;
  snapshot: RaffleParticipantSnapshot[];
  seed: string;
  participantsHash: string;
  winnerIndex: number;
  winner: RaffleParticipantSnapshot;
  participantsCount: number;
  eligibleCount: number;
  excludedPreviousWinners: number;
  cycleReset: boolean;
  drawMode: 'automatico' | 'manual';
  algorithm: string;
  notification: {
    externalQueued: boolean;
    externalChannel: 'whatsapp' | 'email' | null;
    externalReason: string | null;
  };
}

/** ClientIds que já ganharam algum sorteio (exceto o próprio). */
export async function previousWinnerClientIds(
  executor: DbExecutor,
  excludeRaffleId: number,
): Promise<Set<number>> {
  const rows = await executor
    .select({ winnerClientId: rafflesTable.winnerClientId })
    .from(rafflesTable)
    .where(
      and(
        eq(rafflesTable.status, 'sorteada'),
        isNotNull(rafflesTable.winnerClientId),
        ne(rafflesTable.id, excludeRaffleId),
      ),
    );
  return new Set(
    rows.map((r) => r.winnerClientId).filter((id): id is number => id != null),
  );
}

export interface DrawRaffleOptions {
  /** Admin que disparou (manual); null = worker automático. */
  actorUserId: number | null;
  seed?: string;
  resultNotes?: string | null;
  /** Relógio injetável (testes do automático). */
  now?: Date;
  automatic?: boolean;
}

/**
 * Apura um sorteio em transação. Erros de negócio (ApiError) para o
 * chamador manual virar HTTP; a varredura automática captura por item.
 */
export async function drawRaffleById(
  raffleId: number,
  options: DrawRaffleOptions,
): Promise<RaffleDrawResult> {
  const now = options.now ?? new Date();
  const drawMode = options.automatic ? 'automatico' : 'manual';
  return db.transaction(async (tx) => {
    // Serializa TODAS as apurações: dois sorteios simultâneos não podem
    // eleger a mesma ganhadora ignorando um ao outro na não-repetição.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended('meu-salao:sorteio', 0))`,
    );
    const [raffle] = await tx
      .select()
      .from(rafflesTable)
      .where(eq(rafflesTable.id, raffleId))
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
      .where(eq(raffleEntriesTable.raffleId, raffleId))
      .orderBy(asc(raffleEntriesTable.id));
    if (participants.length === 0) {
      throw unprocessable('Não há participantes neste sorteio.');
    }
    const all: RaffleParticipantSnapshot[] = participants.map((p) => ({
      entryId: p.entryId,
      clientId: p.clientId,
      clientName: p.clientName,
      enteredAt: p.enteredAt.toISOString(),
    }));
    const previousWinners = await previousWinnerClientIds(tx, raffleId);
    const { eligible, excludedPreviousWinners, cycleReset } = raffleEligibleParticipants(
      all,
      previousWinners,
    );
    const seed = options.seed ?? generateDrawSeed();
    const participantsHash = hashParticipants(seed, eligible);
    const winnerIndex = drawWinnerIndex(seed, participantsHash, eligible.length);
    const winner = eligible[winnerIndex] as RaffleParticipantSnapshot;
    const resultNotes =
      options.resultNotes !== undefined && options.resultNotes !== null
        ? options.resultNotes
        : (raffle.resultNotes ??
          `Sorteio ${drawMode === 'automatico' ? 'automático' : 'manual'} com ` +
            `${all.length} inscrita(s), ${eligible.length} elegível(is)` +
            (excludedPreviousWinners > 0
              ? ` (${excludedPreviousWinners} ganhadora(s) anterior(es) fora pela regra de não-repetição)`
              : '') +
            (cycleReset ? ' (ciclo reiniciado: todas já tinham ganhado)' : '') +
            `. Vencedora: ${winner.clientName}.`);
    const [updated] = await tx
      .update(rafflesTable)
      .set({
        status: 'sorteada',
        winnerClientId: winner.clientId,
        drawSeed: seed,
        participantsSnapshot: eligible as unknown as Array<Record<string, unknown>>,
        participantsHash,
        drawnAt: now,
        drawMode,
        eligibleCount: eligible.length,
        excludedPreviousWinners,
        cycleReset,
        resultNotes,
      })
      .where(eq(rafflesTable.id, raffleId))
      .returning();
    if (!updated) throw notFound('Sorteio não encontrado.');

    const data = {
      raffleId,
      winnerClientId: winner.clientId,
      participantsHash,
      participantsCount: all.length,
      eligibleCount: eligible.length,
      excludedPreviousWinners,
      cycleReset,
      drawMode,
    };
    await notifyClient(tx, winner.clientId, {
      kind: 'raffle.won',
      title: 'Você ganhou o sorteio!',
      body:
        `Parabéns! Você foi a vencedora do sorteio "${raffle.name}"` +
        `${raffle.prize ? ` e ganhou: ${raffle.prize}` : ''}. ` +
        'Fale com o salão para receber seu prêmio.',
      data,
    });
    await notifyAdmins(
      tx,
      {
        kind: 'raffle.drawn',
        title: drawMode === 'automatico' ? 'Sorteio automático realizado' : 'Sorteio realizado',
        body:
          `O sorteio "${raffle.name}" foi realizado (${drawMode}) com ` +
          `${eligible.length} elegível(is) de ${all.length} inscrita(s). ` +
          `Vencedora: ${winner.clientName}.`,
        data,
      },
      { excludeUserId: options.actorUserId ?? undefined },
    );

    // WhatsApp/e-mail da ganhadora: só com consentimento + preferência.
    const [winnerClient] = await tx
      .select()
      .from(clientsTable)
      .where(eq(clientsTable.id, winner.clientId))
      .limit(1);
    const external = winnerClient
      ? await queueClientPromotionalMessage(tx, winnerClient, {
          subject: 'Você ganhou o sorteio! 🎉',
          body:
            `Parabéns, ${winner.clientName}! 🎉 Você foi a vencedora do sorteio ` +
            `"${raffle.name}"${raffle.prize ? ` e ganhou: ${raffle.prize}` : ''}. ` +
            'Fale com o salão para receber seu prêmio. 💅',
          dedupeKey: `sorteio:ganhadora:${raffleId}`,
          payload: { raffleId, kind: 'raffle.won' },
        })
      : { queued: false, channel: null, messageId: null, reason: 'cliente_nao_encontrada' };

    await tx.insert(auditLogsTable).values({
      userId: options.actorUserId,
      action: drawMode === 'automatico' ? 'raffle.draw.auto' : 'raffle.draw',
      entity: 'raffles',
      entityId: String(raffleId),
      metadata: {
        winnerClientId: winner.clientId,
        winnerEntryId: winner.entryId,
        participantsCount: all.length,
        eligibleCount: eligible.length,
        excludedPreviousWinners,
        cycleReset,
        participantsHash,
        seedProvidedByAdmin: options.seed !== undefined,
        externalQueued: external.queued,
        externalChannel: external.channel,
        externalReason: external.reason,
      },
      ip: null,
    });

    return {
      raffle: updated,
      snapshot: eligible,
      seed,
      participantsHash,
      winnerIndex,
      winner,
      participantsCount: all.length,
      eligibleCount: eligible.length,
      excludedPreviousWinners,
      cycleReset,
      drawMode,
      algorithm: RAFFLE_DRAW_ALGORITHM,
      notification: {
        externalQueued: external.queued,
        externalChannel: external.channel,
        externalReason: external.reason,
      },
    };
  });
}

export interface DueRaffleDrawsSummary {
  now: string;
  checked: number;
  drawn: Array<{ raffleId: number; winnerClientId: number; winnerName: string }>;
  skipped: Array<{ raffleId: number; reason: string }>;
}

/**
 * Varredura do worker: apura sorteios automáticos vencidos
 * (auto_draw, draw_at <= now, ativa/encerrada). Idempotente e
 * tolerante por item: um sorteio sem participantes (ou já apurado por
 * corrida manual) não trava os demais nem é re-sorteado.
 */
export async function runDueRaffleDraws(now: Date = new Date()): Promise<DueRaffleDrawsSummary> {
  const due = await db
    .select({ id: rafflesTable.id })
    .from(rafflesTable)
    .where(
      and(
        inArray(rafflesTable.status, ['ativa', 'encerrada']),
        eq(rafflesTable.autoDraw, true),
        isNotNull(rafflesTable.drawAt),
        lte(rafflesTable.drawAt, now),
      ),
    )
    .orderBy(asc(rafflesTable.drawAt), asc(rafflesTable.id));
  const summary: DueRaffleDrawsSummary = {
    now: now.toISOString(),
    checked: due.length,
    drawn: [],
    skipped: [],
  };
  for (const row of due) {
    try {
      const result = await drawRaffleById(row.id, { actorUserId: null, now, automatic: true });
      summary.drawn.push({
        raffleId: row.id,
        winnerClientId: result.winner.clientId,
        winnerName: result.winner.clientName,
      });
    } catch (err) {
      summary.skipped.push({
        raffleId: row.id,
        reason: err instanceof Error ? err.message : 'erro desconhecido',
      });
    }
  }
  return summary;
}
