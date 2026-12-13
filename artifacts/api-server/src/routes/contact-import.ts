/**
 * Importação de contatos (Fase 8 complementar) — admin ou profissional
 * com vínculo ativo; cliente 403, sem login 401.
 *
 * POST /api/admin/clients/import/preview
 *   { source:'contacts', contacts:[{name,phones?,emails?}] }
 *   { source:'vcard', vcfText:'BEGIN:VCARD...' }
 *   -> { source, items:[{index,name,phone,whatsapp,email,phones,emails,
 *        status:'new'|'duplicate'|'conflict'|'invalid',existingClientId,
 *        existingClientName,conflicts:[{field,existing,incoming}],errors}],
 *        summary:{total,new,duplicates,conflicts,invalid,ignoredPhotos} }
 *   Não grava nada. Foto de contato (PHOTO) é ignorada e contada.
 *
 * POST /api/admin/clients/import
 *   { items:[{name,phone,whatsapp,email,action,existingClientId?}] }
 *   action: 'create' | 'update_missing' | 'skip' — só os itens
 *   ENVIADOS são processados (um a um ou todos de uma vez, conforme a
 *   multisseleção do front; item não enviado nunca é criado).
 *   O servidor revalida e re-deduplica item a item (transação por item,
 *   serializada por advisory lock): create só se não duplicar;
 *   update_missing só preenche campo vazio, nunca troca dado existente;
 *   skip não faz nada.
 *   -> { created,updated,skipped,conflicts,errors,
 *        results:[{index,status,clientId,message}] }
 *   status do resultado: 'created'|'updated'|'skipped'|'conflict'|'error'.
 *
 * Auditoria só com contadores/origem — a agenda importada nunca vai
 * para o log.
 */
import { Router } from 'express';
import { z } from 'zod';
import { appointmentsTable, clientsTable, db } from '@workspace/db';
import { eq, sql } from 'drizzle-orm';
import { logAudit } from '../lib/audit.js';
import {
  MAX_IMPORT_ITEMS,
  MAX_VCF_CHARS,
  buildExistingIndex,
  classifyContacts,
  conflictsAgainst,
  findMatches,
  inferDefaultDdd,
  normalizeContact,
  parseVCardText,
  type ExistingClientLite,
  type NormalizedContact,
  type RawContact,
} from '../lib/contact-import.js';
import { asyncHandler, badRequest, safeErrorMessage } from '../lib/errors.js';
import { clientIp } from '../lib/session.js';
import { normalizePhoneBR, parseBody } from '../lib/validation.js';
import { authUser, requireAdminOrProfessional } from '../middlewares/auth.js';

export const contactImportRouter = Router();

async function loadExistingClients(
  executor: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0] = db,
): Promise<ExistingClientLite[]> {
  return executor
    .select({
      id: clientsTable.id,
      name: clientsTable.name,
      phone: clientsTable.phone,
      whatsapp: clientsTable.whatsapp,
      email: clientsTable.email,
    })
    .from(clientsTable);
}

/** Clientes que a profissional atende (tem agendamento com ela). */
async function attendedClientIds(
  executor: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0],
  professionalId: number,
): Promise<Set<number>> {
  const rows = await executor
    .selectDistinct({ clientId: appointmentsTable.clientId })
    .from(appointmentsTable)
    .where(eq(appointmentsTable.professionalId, professionalId));
  return new Set(rows.map((r) => r.clientId));
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string');
}

function rawFromContactsInput(input: unknown): RawContact {
  const record =
    input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const errors: string[] = [];
  if (!input || typeof input !== 'object') errors.push('Contato malformado.');
  return {
    name: typeof record.name === 'string' ? record.name : null,
    phones: asStringArray(record.phones).map((value) => ({ value, types: [] })),
    emails: asStringArray(record.emails).map((value) => ({ value, types: [] })),
    errors,
  };
}

const previewSchema = z.object({
  source: z.enum(['contacts', 'vcard'], {
    message: 'Informe source: "contacts" ou "vcard".',
  }),
  contacts: z.array(z.unknown()).optional(),
  vcfText: z.string().optional(),
});

contactImportRouter.post(
  '/admin/clients/import/preview',
  ...requireAdminOrProfessional,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(previewSchema, req);

    let rawContacts: RawContact[];
    let ignoredPhotos = 0;
    if (body.source === 'vcard') {
      if (!body.vcfText || body.vcfText.trim().length === 0) {
        throw badRequest('Envie o conteúdo do arquivo .vcf em vcfText.');
      }
      if (body.vcfText.length > MAX_VCF_CHARS) {
        throw badRequest(
          `Arquivo .vcf muito grande (limite de ${Math.round(MAX_VCF_CHARS / 1000)} mil caracteres). Divida a agenda em partes.`,
        );
      }
      const parsed = parseVCardText(body.vcfText);
      rawContacts = parsed.contacts;
      ignoredPhotos = parsed.ignoredPhotos;
    } else {
      if (!Array.isArray(body.contacts)) {
        throw badRequest('Envie a lista de contatos em contacts.');
      }
      rawContacts = body.contacts.map(rawFromContactsInput);
    }
    if (rawContacts.length > MAX_IMPORT_ITEMS) {
      throw badRequest(
        `Lote muito grande: no máximo ${MAX_IMPORT_ITEMS} contatos por importação. Divida em partes.`,
      );
    }

    const existing = await loadExistingClients();
    // Agenda real tem muito número sem DDD: completa com o DDD
    // predominante do lote/base (ex.: 62) em vez de marcar inválido.
    const defaultDdd = inferDefaultDdd(rawContacts, existing);
    const normalized = rawContacts.map((raw) => normalizeContact(raw, defaultDdd));
    const items = classifyContacts(normalized, existing);
    // Escopo da profissional (auditoria 2026-12-12, A2): ela só enxerga
    // o id de ficha que atende; fora do escopo, nem id nem nome —
    // a importação não vira oráculo da base inteira.
    const attended =
      me.role === 'professional' && req.linkedProfessional
        ? await attendedClientIds(db, req.linkedProfessional.id)
        : null;
    const summary = {
      total: items.length,
      new: items.filter((i) => i.status === 'new').length,
      duplicates: items.filter((i) => i.status === 'duplicate').length,
      conflicts: items.filter((i) => i.status === 'conflict').length,
      invalid: items.filter((i) => i.status === 'invalid').length,
      ignoredPhotos,
    };

    await logAudit({
      userId: me.id,
      action: 'clients.import_preview',
      entity: 'clients',
      metadata: { source: body.source, actorRole: me.role, ...summary },
      ip: clientIp(req),
    });

    res.json({
      source: body.source,
      items: items.map((item) => ({
        index: item.index,
        name: item.name,
        phone: item.phone,
        whatsapp: item.whatsapp,
        email: item.email,
        phones: item.phones,
        emails: item.emails,
        status: item.status,
        existingClientId:
          attended && item.existingClientId != null && !attended.has(item.existingClientId)
            ? null
            : item.existingClientId,
        // Profissional não sonda a base: sem nome/valores existentes.
        existingClientName: me.role === 'admin' ? item.existingClientName : null,
        conflicts: me.role === 'admin'
          ? item.conflicts
          : item.conflicts.map((c) => ({ field: c.field })),
        errors: item.errors,
      })),
      summary,
    });
  }),
);

// ---------------------------------------------------------------------------
// Importação efetiva (itens selecionados: um ou todos)
// ---------------------------------------------------------------------------

type ImportAction = 'create' | 'update_missing' | 'skip';
type ResultStatus = 'created' | 'updated' | 'skipped' | 'conflict' | 'error';

interface ImportResult {
  index: number;
  status: ResultStatus;
  clientId: number | null;
  message: string;
}

const importSchema = z.object({
  items: z
    .array(z.unknown())
    .max(MAX_IMPORT_ITEMS, `Lote muito grande: no máximo ${MAX_IMPORT_ITEMS} itens.`),
});

/** Revalida um item enviado (não confia no preview). */
function normalizeImportItem(input: unknown): {
  contact: NormalizedContact;
  action: ImportAction | null;
  existingClientId: number | null;
} {
  const record =
    input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const phone = typeof record.phone === 'string' ? record.phone : null;
  const whatsapp = typeof record.whatsapp === 'string' ? record.whatsapp : null;
  const email = typeof record.email === 'string' ? record.email : null;
  const phones: RawContact['phones'] = [];
  if (phone) phones.push({ value: phone, types: [] });
  if (whatsapp && whatsapp !== phone) {
    phones.push({ value: whatsapp, types: ['cell', 'whatsapp'] });
  } else if (whatsapp) {
    phones.push({ value: whatsapp, types: ['cell', 'whatsapp'] });
  }
  const contact = normalizeContact({
    name: typeof record.name === 'string' ? record.name : null,
    phones,
    emails: email ? [{ value: email, types: ['pref'] }] : [],
    errors: [],
  });
  // WhatsApp precisa ser celular: normalizeContact só promove celular a
  // whatsapp; se veio whatsapp fixo/inválido, é erro do item.
  if (whatsapp && !normalizePhoneBR(whatsapp, true)) {
    contact.errors.push('WhatsApp inválido: informe DDD + celular de 9 dígitos.');
    contact.valid = false;
  }
  if (phone && !normalizePhoneBR(phone, false)) {
    contact.errors.push('Telefone inválido.');
    contact.valid = false;
  }
  // Preserva exatamente os canais enviados (phone pode ser o próprio
  // celular quando o front manda phone=whatsapp).
  if (phone) contact.phone = normalizePhoneBR(phone, false);
  if (whatsapp) contact.whatsapp = normalizePhoneBR(whatsapp, true);

  const action =
    record.action === 'create' ||
    record.action === 'update_missing' ||
    record.action === 'skip'
      ? record.action
      : null;
  const existingClientId =
    typeof record.existingClientId === 'number' &&
    Number.isInteger(record.existingClientId) &&
    record.existingClientId > 0
      ? record.existingClientId
      : null;
  return { contact, action, existingClientId };
}

contactImportRouter.post(
  '/admin/clients/import',
  ...requireAdminOrProfessional,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const body = parseBody(importSchema, req);
    const results: ImportResult[] = [];

    // Sequencial, transação por item: um item que falha não derruba os
    // demais, e o criado no item anterior já conta na dedupe do próximo.
    for (let index = 0; index < body.items.length; index++) {
      const { contact, action, existingClientId } = normalizeImportItem(
        body.items[index],
      );
      if (!action) {
        results.push({
          index,
          status: 'error',
          clientId: null,
          message: 'Ação inválida: use create, update_missing ou skip.',
        });
        continue;
      }
      if (action === 'skip') {
        results.push({
          index,
          status: 'skipped',
          clientId: me.role === 'professional' ? null : existingClientId,
          message: 'Item ignorado pela seleção.',
        });
        continue;
      }
      if (!contact.valid) {
        results.push({
          index,
          status: 'error',
          clientId: null,
          message: contact.errors.join(' ') || 'Contato inválido.',
        });
        continue;
      }

      try {
        const result = await db.transaction(async (tx): Promise<ImportResult> => {
          // Serializa importações concorrentes: dedupe+insert atômicos
          // em relação a outro lote rodando ao mesmo tempo.
          await tx.execute(sql`SELECT pg_advisory_xact_lock(727001)`);
          const existing = await loadExistingClients(tx);
          const indexByKey = buildExistingIndex(existing);
          const { matches } = findMatches(contact, indexByKey);
          // Escopo da profissional (A2): update_missing só em cliente
          // que ela atende, nunca preenche e-mail, e conflito fora do
          // escopo não vaza nome/id da ficha.
          const isProfessional = me.role === 'professional';
          const attended =
            isProfessional && req.linkedProfessional
              ? await attendedClientIds(tx, req.linkedProfessional.id)
              : null;
          const leakId = (id: number) =>
            attended && !attended.has(id) ? null : id;

          if (action === 'create') {
            if (matches.length > 0) {
              const match = matches[0]!;
              return {
                index,
                status: 'conflict',
                clientId: leakId(match.id),
                message: isProfessional
                  ? 'Já existe ficha com este telefone/e-mail. Nada foi duplicado.'
                  : `Já existe ficha com este telefone/e-mail: ${match.name} (ficha ${match.id}). Nada foi duplicado.`,
              };
            }
            const [created] = await tx
              .insert(clientsTable)
              .values({
                name: contact.name!,
                phone: contact.phone,
                whatsapp: contact.whatsapp,
                email: contact.email,
                isActive: true,
              })
              .returning({ id: clientsTable.id });
            return {
              index,
              status: 'created',
              clientId: created?.id ?? null,
              message: 'Cliente criada a partir do contato.',
            };
          }

          // update_missing: alvo indicado ou identificado pela dedupe.
          let target: ExistingClientLite | undefined;
          if (existingClientId != null) {
            target = existing.find((c) => c.id === existingClientId);
            if (!target) {
              return {
                index,
                status: 'error',
                clientId: null,
                message: 'Cliente existente indicada não foi encontrada.',
              };
            }
            if (attended && !attended.has(target.id)) {
              return {
                index, status: 'conflict', clientId: null,
                message: 'Você só pode atualizar fichas de clientes que atende. Nada foi alterado.',
              };
            }
            if (me.role !== 'admin' && !matches.some((c) => c.id === target!.id)) {
              return {
                index, status: 'conflict', clientId: leakId(target.id),
                message: 'O contato não corresponde à ficha indicada. Nada foi alterado.',
              };
            }
            const other = matches.find((c) => c.id !== target!.id);
            if (other) {
              return {
                index,
                status: 'conflict',
                clientId: leakId(target.id),
                message: isProfessional
                  ? 'Telefone/e-mail pertence a outra ficha. Nada foi alterado.'
                  : `Telefone/e-mail pertence a outra ficha: ${other.name} (ficha ${other.id}). Nada foi alterado.`,
              };
            }
          } else if (matches.length === 1) {
            target = matches[0];
          } else if (matches.length > 1) {
            return {
              index,
              status: 'conflict',
              clientId: leakId(matches[0]!.id),
              message:
                'Telefone e e-mail pertencem a fichas diferentes. Nada foi alterado.',
            };
          }
          if (!target) {
            return {
              index,
              status: 'error',
              clientId: null,
              message:
                'Nenhuma cliente existente identificada para preencher. Use create para cadastrar.',
            };
          }
          if (attended && !attended.has(target.id)) {
            return {
              index,
              status: 'conflict',
              clientId: null,
              message: 'Você só pode atualizar fichas de clientes que atende. Nada foi alterado.',
            };
          }

          const patch: { phone?: string; whatsapp?: string; email?: string } = {};
          if (!target.phone && contact.phone) patch.phone = contact.phone;
          if (!target.whatsapp && contact.whatsapp) {
            patch.whatsapp = contact.whatsapp;
          }
          // E-mail nunca é preenchido pela importação da profissional
          // (A2: era o elo que permitia envenenar a ficha). Admin pode.
          if (!isProfessional && !target.email && contact.email) {
            patch.email = contact.email;
          }

          const divergent = conflictsAgainst(contact, target)
            .filter((c) => c.field !== 'name')
            .map((c) => c.field);
          if (Object.keys(patch).length === 0) {
            return {
              index,
              status: divergent.length > 0 ? 'conflict' : 'skipped',
              clientId: target.id,
              message:
                divergent.length > 0
                  ? `Nada preenchido: ${divergent.join(', ')} já existe diferente na ficha e não foi sobrescrito.`
                  : 'Nada para preencher: a ficha já tem esses dados.',
            };
          }
          const [updated] = await tx
            .update(clientsTable)
            .set(patch)
            .where(eq(clientsTable.id, target.id))
            .returning();
          // Conta vinculada: preenche só o que estiver vazio lá também.
          if (updated?.userId != null) {
            await tx.execute(
              sql`UPDATE users SET
                    phone = COALESCE(phone, ${patch.phone ?? null}),
                    whatsapp = COALESCE(whatsapp, ${patch.whatsapp ?? null})
                  WHERE id = ${updated.userId}`,
            );
          }
          return {
            index,
            status: 'updated',
            clientId: target.id,
            message:
              `Preenchido na ficha existente: ${Object.keys(patch).join(', ')}.` +
              (divergent.length > 0
                ? ` Não sobrescrito (já existia diferente): ${divergent.join(', ')}.`
                : ''),
          };
        });
        results.push(result);
      } catch (err) {
        results.push({
          index,
          status: 'error',
          clientId: null,
          message:
            err instanceof Error
              ? 'Falha ao importar este item. Os demais itens não foram afetados.'
              : 'Falha ao importar este item.',
        });
        console.error(
          JSON.stringify({
            level: 'error',
            event: 'clients.import_item_failed',
            index,
            error: safeErrorMessage(err),
          }),
        );
      }
    }

    const summary = {
      created: results.filter((r) => r.status === 'created').length,
      updated: results.filter((r) => r.status === 'updated').length,
      skipped: results.filter((r) => r.status === 'skipped').length,
      conflicts: results.filter((r) => r.status === 'conflict').length,
      errors: results.filter((r) => r.status === 'error').length,
    };
    await logAudit({
      userId: me.id,
      action: 'clients.import',
      entity: 'clients',
      metadata: { actorRole: me.role, total: body.items.length, ...summary },
      ip: clientIp(req),
    });
    res.json({ ...summary, results });
  }),
);
