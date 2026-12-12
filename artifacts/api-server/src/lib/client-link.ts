/**
 * Vínculo conta nova ↔ ficha pré-cadastrada (auditoria 2026-12-12, A1).
 *
 * Cadastro público NÃO herda a ficha só por ter o mesmo e-mail: quem
 * soubesse o e-mail de uma cliente cadastrada manualmente herdaria
 * histórico e anamnese (dado de saúde). O vínculo só acontece por:
 *  1. verificação de posse do e-mail — token aleatório enviado PARA o
 *     e-mail da ficha; só o hash fica no banco; ou
 *  2. confirmação do admin na tela de Clientes.
 * Enquanto pendente, a conta usa a própria ficha nova (criada no
 * cadastro), sem acesso ao histórico da ficha antiga. Ao aprovar, a
 * ficha nova é fundida na antiga (todas as referências migram) e a
 * conta passa a apontar para a ficha com o histórico do salão.
 */
import { clientLinkRequestsTable, clientsTable, db } from '@workspace/db';
import { and, eq, sql } from 'drizzle-orm';
import { randomToken, sha256Hex } from './auth.js';
import { badRequest, conflict, notFound } from './errors.js';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const LINK_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Cria o pedido pendente e devolve o token puro (só vai por e-mail). */
export async function createLinkRequest(
  tx: Tx,
  userId: number,
  clientId: number,
): Promise<string> {
  const token = randomToken();
  await tx.insert(clientLinkRequestsTable).values({
    userId,
    clientId,
    tokenHash: sha256Hex(token),
    status: 'pending',
    expiresAt: new Date(Date.now() + LINK_TOKEN_TTL_MS),
  });
  return token;
}

/**
 * Funde a ficha nova da conta (`ownClientId`) na ficha pré-cadastrada
 * (`targetClientId`) e vincula a conta a ela. Todas as colunas que
 * referenciam clients(id) são migradas via catálogo do Postgres —
 * nenhuma tabela fica para trás quando o schema crescer.
 */
async function mergeOwnClientIntoTarget(
  tx: Tx,
  userId: number,
  targetClientId: number,
): Promise<void> {
  const [target] = await tx
    .select()
    .from(clientsTable)
    .where(eq(clientsTable.id, targetClientId))
    .for('update')
    .limit(1);
  if (!target) throw notFound('Ficha não encontrada.');
  if (target.userId != null && target.userId !== userId) {
    throw conflict('Esta ficha já está vinculada a outra conta.');
  }
  const [own] = await tx
    .select()
    .from(clientsTable)
    .where(eq(clientsTable.userId, userId))
    .for('update')
    .limit(1);

  if (own && own.id !== target.id) {
    const fkResult = (await tx.execute(sql`
      SELECT conrelid::regclass::text AS table_name, att.attname AS column_name
      FROM pg_constraint con
      JOIN pg_attribute att
        ON att.attrelid = con.conrelid AND att.attnum = ANY (con.conkey)
      WHERE con.contype = 'f'
        AND con.confrelid = 'clients'::regclass
        AND con.conrelid <> 'clients'::regclass
        AND con.conrelid <> 'client_link_requests'::regclass
    `)) as unknown as { rows: Array<{ table_name: string; column_name: string }> };
    for (const fk of fkResult.rows) {
      // Identificadores vêm do catálogo do banco, nunca do cliente.
      await tx.execute(
        sql`UPDATE ${sql.identifier(fk.table_name)}
            SET ${sql.identifier(fk.column_name)} = ${target.id}
            WHERE ${sql.identifier(fk.column_name)} = ${own.id}`,
      );
    }
    // Completa o que falta na ficha antiga sem apagar o que o salão tinha.
    await tx
      .update(clientsTable)
      .set({
        phone: target.phone ?? own.phone,
        whatsapp: target.whatsapp ?? own.whatsapp,
        birthDate: target.birthDate ?? own.birthDate,
      })
      .where(eq(clientsTable.id, target.id));
    await tx.delete(clientsTable).where(eq(clientsTable.id, own.id));
  }
  await tx
    .update(clientsTable)
    .set({ userId })
    .where(eq(clientsTable.id, target.id));
}

/** Aprova o pedido (verificação de e-mail ou admin) e funde as fichas. */
export async function approveLinkRequest(
  requestId: number,
  resolvedBy: number | null,
): Promise<{ userId: number; clientId: number }> {
  return db.transaction(async (tx) => {
    const [request] = await tx
      .select()
      .from(clientLinkRequestsTable)
      .where(eq(clientLinkRequestsTable.id, requestId))
      .for('update')
      .limit(1);
    if (!request || request.status !== 'pending') {
      throw badRequest('Pedido de vínculo inválido ou já resolvido.');
    }
    await mergeOwnClientIntoTarget(tx, request.userId, request.clientId);
    await tx
      .update(clientLinkRequestsTable)
      .set({ status: 'approved', resolvedAt: new Date(), resolvedBy })
      .where(eq(clientLinkRequestsTable.id, request.id));
    // Outros pedidos pendentes da mesma conta/ficha perdem o sentido.
    await tx
      .update(clientLinkRequestsTable)
      .set({ status: 'rejected', resolvedAt: new Date(), resolvedBy })
      .where(
        and(
          eq(clientLinkRequestsTable.status, 'pending'),
          sql`(${clientLinkRequestsTable.userId} = ${request.userId}
               OR ${clientLinkRequestsTable.clientId} = ${request.clientId})`,
        ),
      );
    return { userId: request.userId, clientId: request.clientId };
  });
}

/** Verificação por token enviado ao e-mail da ficha. */
export async function approveLinkByToken(
  token: string,
  userId: number,
): Promise<{ clientId: number }> {
  const [request] = await db
    .select()
    .from(clientLinkRequestsTable)
    .where(eq(clientLinkRequestsTable.tokenHash, sha256Hex(token)))
    .limit(1);
  if (
    !request ||
    request.userId !== userId ||
    request.status !== 'pending' ||
    request.expiresAt.getTime() <= Date.now()
  ) {
    throw badRequest('Link de verificação inválido ou expirado. Fale com o salão.');
  }
  const result = await approveLinkRequest(request.id, null);
  return { clientId: result.clientId };
}
