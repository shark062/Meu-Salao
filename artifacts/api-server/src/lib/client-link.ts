/**
 * Vínculo conta nova ↔ ficha pré-cadastrada (auditoria 2026-12-12, A1).
 *
 * Cadastro público NÃO herda a ficha só por ter o mesmo e-mail: quem
 * soubesse o e-mail de uma cliente cadastrada manualmente herdaria
 * histórico e anamnese (dado de saúde). O vínculo só acontece por:
 *  1. verificação de posse do e-mail (caminho principal, automático) —
 *     código curto de 6 dígitos + link, enviados PARA o e-mail da
 *     ficha; só os hashes ficam no banco; ao confirmar, o vínculo
 *     fecha sozinho, sem aprovação manual; ou
 *  2. confirmação do admin na tela de Clientes (alternativa).
 * Enquanto pendente, a conta usa a própria ficha nova (criada no
 * cadastro), sem acesso ao histórico da ficha antiga. Ao aprovar, a
 * ficha nova é fundida na antiga (todas as referências migram) e a
 * conta passa a apontar para a ficha com o histórico do salão.
 */
import { randomInt } from 'node:crypto';
import { clientLinkRequestsTable, clientsTable, db } from '@workspace/db';
import { and, desc, eq, sql } from 'drizzle-orm';
import { hashPassword, randomToken, sha256Hex, verifyPassword } from './auth.js';
import { badRequest, conflict, notFound } from './errors.js';
import { appBaseUrl, sendEmail, type MailResult } from './mailer.js';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const LINK_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const LINK_CODE_TTL_MS = 30 * 60 * 1000;
export const LINK_CODE_MAX_ATTEMPTS = 5;
export const LINK_RESEND_COOLDOWN_MS = 60 * 1000;

export interface LinkSecrets {
  token: string;
  code: string;
}

function newCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

/**
 * Cria o pedido pendente e devolve token + código puros (só vão por
 * e-mail; no banco ficam os hashes — código com scrypt, como senha).
 */
export async function createLinkRequest(
  tx: Tx,
  userId: number,
  clientId: number,
): Promise<LinkSecrets> {
  const token = randomToken();
  const code = newCode();
  await tx.insert(clientLinkRequestsTable).values({
    userId,
    clientId,
    tokenHash: sha256Hex(token),
    codeHash: await hashPassword(code),
    codeExpiresAt: new Date(Date.now() + LINK_CODE_TTL_MS),
    codeAttempts: 0,
    status: 'pending',
    expiresAt: new Date(Date.now() + LINK_TOKEN_TTL_MS),
  });
  return { token, code };
}

/** Pedido pendente mais recente da conta (ou null). */
export async function pendingLinkRequest(userId: number) {
  const [request] = await db
    .select()
    .from(clientLinkRequestsTable)
    .where(
      and(
        eq(clientLinkRequestsTable.userId, userId),
        eq(clientLinkRequestsTable.status, 'pending'),
      ),
    )
    .orderBy(desc(clientLinkRequestsTable.id))
    .limit(1);
  return request ?? null;
}

/**
 * Reemite código + token do pedido pendente (reenvio): os anteriores
 * deixam de valer, tentativas zeram e a validade do link renova.
 * Respeita o intervalo mínimo entre envios.
 */
export async function rotateLinkSecrets(
  requestId: number,
): Promise<LinkSecrets> {
  const token = randomToken();
  const code = newCode();
  await db
    .update(clientLinkRequestsTable)
    .set({
      tokenHash: sha256Hex(token),
      codeHash: await hashPassword(code),
      codeExpiresAt: new Date(Date.now() + LINK_CODE_TTL_MS),
      codeAttempts: 0,
      expiresAt: new Date(Date.now() + LINK_TOKEN_TTL_MS),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(clientLinkRequestsTable.id, requestId),
        eq(clientLinkRequestsTable.status, 'pending'),
      ),
    );
  return { token, code };
}

/** Marca o envio real do e-mail (para o intervalo de reenvio). */
export async function markLinkEmailSent(requestId: number): Promise<void> {
  await db
    .update(clientLinkRequestsTable)
    .set({ codeSentAt: new Date(), updatedAt: new Date() })
    .where(eq(clientLinkRequestsTable.id, requestId));
}

/**
 * Envia código + link de confirmação para o e-mail da ficha.
 * Sem SMTP configurado, nada é simulado: retorna configured:false.
 */
export async function sendLinkVerificationEmail(input: {
  name: string;
  email: string;
  secrets: LinkSecrets;
}): Promise<MailResult> {
  const base = appBaseUrl();
  const link = base
    ? `${base}/?vincular=${encodeURIComponent(input.secrets.token)}`
    : `/?vincular=${encodeURIComponent(input.secrets.token)}`;
  return sendEmail(
    input.email,
    'Confirme seu cadastro — Erides Souza Estúdio',
    [
      `Olá, ${input.name}.`,
      '',
      'Você criou uma conta no Erides Souza Estúdio e já tinha um cadastro no salão com este e-mail.',
      'Para vincular sua conta ao seu histórico no salão, confirme que este e-mail é seu.',
      '',
      `Seu código de confirmação: ${input.secrets.code}`,
      'Digite o código no aplicativo (vale por 30 minutos).',
      '',
      'Ou abra o link abaixo e confirme sua senha (vale por 7 dias):',
      link,
      '',
      'Se não foi você, ignore este e-mail — nada será vinculado.',
    ].join('\n'),
  );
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

/**
 * Confirmação automática pelo código curto digitado no app (conta já
 * logada). Código errado conta tentativa; ao atingir o limite, o
 * código é invalidado e só um reenvio gera outro.
 */
export async function approveLinkByCode(
  userId: number,
  code: string,
): Promise<{ clientId: number }> {
  const request = await pendingLinkRequest(userId);
  if (
    !request ||
    !request.codeHash ||
    !request.codeExpiresAt ||
    request.codeExpiresAt.getTime() <= Date.now() ||
    request.expiresAt.getTime() <= Date.now()
  ) {
    throw badRequest(
      'Código expirado ou nenhum vínculo aguardando confirmação. Peça um novo código no aplicativo.',
    );
  }
  if (request.codeAttempts >= LINK_CODE_MAX_ATTEMPTS) {
    throw badRequest(
      'Muitas tentativas com código errado. Peça um novo código no aplicativo.',
    );
  }
  const ok = await verifyPassword(code, request.codeHash);
  if (!ok) {
    const attempts = request.codeAttempts + 1;
    await db
      .update(clientLinkRequestsTable)
      .set({
        codeAttempts: attempts,
        // Limite atingido: invalida o código atual.
        ...(attempts >= LINK_CODE_MAX_ATTEMPTS ? { codeHash: null } : {}),
        updatedAt: new Date(),
      })
      .where(eq(clientLinkRequestsTable.id, request.id));
    throw badRequest(
      attempts >= LINK_CODE_MAX_ATTEMPTS
        ? 'Código incorreto. Ele foi invalidado por segurança — peça um novo código.'
        : 'Código incorreto. Confira o e-mail e tente de novo.',
    );
  }
  const result = await approveLinkRequest(request.id, null);
  return { clientId: result.clientId };
}
