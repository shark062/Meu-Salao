/**
 * Importação de contatos (Fase 8 complementar): parser vCard robusto
 * (2.1/3.0/4.0), normalização BR de telefone/WhatsApp e e-mail e
 * classificação de duplicidade/conflito contra as clientes existentes
 * e dentro do próprio lote.
 *
 * Regras:
 * - PHOTO é IGNORADA (só contada): foto da agenda não é importada sem
 *   necessidade (LGPD/minimização).
 * - Erro em um item não derruba o lote: cada item carrega `errors`.
 * - Conflito = mesmo telefone/e-mail de uma ficha existente, mas nome
 *   ou outro campo divergente. Nada é sobrescrito silenciosamente:
 *   preview só classifica; a importação revalida e re-deduplica.
 * - Limites: até 1000 itens por lote, até 10 telefones e 10 e-mails
 *   por contato, vcfText até ~1,5 MB (o corpo JSON da API é 2 MB).
 */
import { normalizePhoneBR } from './validation.js';

export const MAX_IMPORT_ITEMS = 1000;
export const MAX_VCF_CHARS = 1_500_000;
const MAX_PHONES_PER_CONTACT = 10;
const MAX_EMAILS_PER_CONTACT = 10;

export interface RawContact {
  name: string | null;
  /** Telefones crus com dica de tipo (cell/whatsapp/pref) p/ escolher o WhatsApp. */
  phones: Array<{ value: string; types: string[] }>;
  emails: Array<{ value: string; types: string[] }>;
  errors: string[];
}

export interface NormalizedContact {
  name: string | null;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  phones: string[];
  emails: string[];
  errors: string[];
  valid: boolean;
}

export type ImportItemStatus = 'new' | 'duplicate' | 'conflict' | 'invalid';

export interface ImportConflict {
  field: string;
  existing: string | null;
  incoming: string | null;
}

export interface ClassifiedItem extends NormalizedContact {
  index: number;
  status: ImportItemStatus;
  existingClientId: number | null;
  existingClientName: string | null;
  conflicts: ImportConflict[];
}

export interface ExistingClientLite {
  id: number;
  name: string;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
}

// ---------------------------------------------------------------------------
// Normalização
// ---------------------------------------------------------------------------

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeEmail(value: string): string | null {
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) return null;
  return email;
}

export function normalizeName(value: string | null | undefined): string | null {
  if (!value) return null;
  const name = value.replace(/\s+/g, ' ').trim();
  return name.length > 0 ? name : null;
}

/** Nome comparável: minúsculo, sem acento, espaços colapsados. */
export function comparableName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function isMobile(digits: string): boolean {
  return digits.length === 11;
}

/**
 * Normalização tolerante só da importação (agenda real é bagunçada):
 * além do padrão, aceita tronco 0, código de operadora (0 21 11 9…),
 * +55 com tronco e celular antigo de 8 dígitos começando 6–9 (ganha o 9).
 */
export function normalizeImportedPhone(
  value: string,
  defaultDdd?: string | null,
): string | null {
  const direct = normalizePhoneBR(value, false);
  if (direct) return direct;
  let digits = value.replace(/\D/g, '');
  // +55 com número completo ou antigo (55 + DDD + 8 dígitos).
  if (digits.startsWith('55') && digits.length >= 12) digits = digits.slice(2);
  // 0 + operadora (2) + DDD (2) + número (8/9)
  if (digits.startsWith('0') && (digits.length === 13 || digits.length === 14)) {
    digits = digits.slice(3);
  } else if (digits.startsWith('0') && (digits.length === 11 || digits.length === 12)) {
    digits = digits.slice(1); // tronco 0 + DDD + número
  }
  const retry = normalizePhoneBR(digits, false);
  if (retry) return retry;
  // Celular antigo sem o nono dígito: DDD + 8 dígitos começando 6–9.
  if (digits.length === 10 && /^[6-9]/.test(digits.slice(2))) {
    return normalizePhoneBR(`${digits.slice(0, 2)}9${digits.slice(2)}`, false);
  }
  // Número local salvo sem DDD (muito comum em agenda de salão):
  // completa com o DDD predominante do lote/base, inferido antes.
  if (defaultDdd && /^\d{2}$/.test(defaultDdd)) {
    if (digits.length === 9 && digits.startsWith('9')) {
      return normalizePhoneBR(`${defaultDdd}${digits}`, false);
    }
    if (digits.length === 8 && /^[2-5]/.test(digits)) {
      return normalizePhoneBR(`${defaultDdd}${digits}`, false);
    }
    if (digits.length === 8 && /^[6-9]/.test(digits)) {
      return normalizePhoneBR(`${defaultDdd}9${digits}`, false);
    }
  }
  return null;
}

/**
 * DDD predominante dos telefones válidos do lote (e da base existente):
 * é o DDD usado para completar números salvos sem DDD na agenda.
 * Retorna null se não houver nenhum telefone válido para inferir.
 */
export function inferDefaultDdd(
  rawContacts: RawContact[],
  existing: ExistingClientLite[] = [],
): string | null {
  const counts = new Map<string, number>();
  const add = (value: string | null | undefined) => {
    if (!value) return;
    const normalized = normalizeImportedPhone(value);
    if (!normalized) return;
    const ddd = normalized.slice(0, 2);
    counts.set(ddd, (counts.get(ddd) ?? 0) + 1);
  };
  for (const raw of rawContacts) for (const phone of raw.phones) add(phone.value);
  for (const client of existing) { add(client.phone); add(client.whatsapp); }
  let best: string | null = null;
  let bestCount = 0;
  for (const [ddd, count] of counts) {
    if (count > bestCount) { best = ddd; bestCount = count; }
  }
  return best;
}

/**
 * Normaliza um contato cru. `valid=false` quando falta nome utilizável
 * ou não há nenhum telefone/e-mail válido; telefones/e-mails inválidos
 * individuais viram `errors` sem invalidar o item se sobrar um canal.
 */
export function normalizeContact(
  raw: RawContact,
  defaultDdd?: string | null,
): NormalizedContact {
  const errors = [...raw.errors];
  const name = normalizeName(raw.name);
  if (!name) errors.push('Nome ausente.');
  else if (name.length < 2) errors.push('Nome muito curto.');
  else if (name.length > 120) errors.push('Nome muito longo (máximo 120 caracteres).');

  const phones: string[] = [];
  let whatsapp: string | null = null;
  let whatsappScore = -1;
  const invalidPhones: string[] = [];
  for (const entry of raw.phones.slice(0, MAX_PHONES_PER_CONTACT)) {
    const normalized = normalizeImportedPhone(entry.value, defaultDdd);
    if (!normalized) {
      // Sem repetir o mesmo número inválido nem reclamar de número
      // local que já entrou válido com DDD neste mesmo contato.
      const localDigits = entry.value.replace(/\D/g, '');
      const alreadyValid = phones.some((p) => p.endsWith(localDigits));
      if (!alreadyValid && !invalidPhones.includes(entry.value)) {
        invalidPhones.push(entry.value);
      }
      continue;
    }
    if (!phones.includes(normalized)) phones.push(normalized);
    if (isMobile(normalized)) {
      const types = entry.types.map((t) => t.toLowerCase());
      let score = 0;
      if (types.some((t) => t.includes('whatsapp'))) score += 4;
      if (types.some((t) => ['cell', 'mobile', 'celular'].includes(t))) score += 2;
      if (types.includes('pref')) score += 1;
      if (score > whatsappScore) {
        whatsappScore = score;
        whatsapp = normalized;
      }
    }
  }
  for (const value of invalidPhones) {
    const localDigits = value.replace(/\D/g, '');
    if (phones.some((p) => p.endsWith(localDigits))) continue;
    errors.push(`Telefone inválido ignorado: ${value.slice(0, 40)}`);
  }
  if (raw.phones.length > MAX_PHONES_PER_CONTACT) {
    errors.push(`Mais de ${MAX_PHONES_PER_CONTACT} telefones: excedentes ignorados.`);
  }

  const emails: string[] = [];
  let email: string | null = null;
  let emailScore = -1;
  for (const entry of raw.emails.slice(0, MAX_EMAILS_PER_CONTACT)) {
    const normalized = normalizeEmail(entry.value);
    if (!normalized) {
      errors.push(`E-mail inválido ignorado: ${entry.value.slice(0, 60)}`);
      continue;
    }
    if (!emails.includes(normalized)) emails.push(normalized);
    const score = entry.types.map((t) => t.toLowerCase()).includes('pref') ? 1 : 0;
    if (score > emailScore) {
      emailScore = score;
      email = normalized;
    }
  }
  if (raw.emails.length > MAX_EMAILS_PER_CONTACT) {
    errors.push(`Mais de ${MAX_EMAILS_PER_CONTACT} e-mails: excedentes ignorados.`);
  }

  if (phones.length === 0 && emails.length === 0) {
    errors.push('Sem telefone/WhatsApp nem e-mail válido.');
  }
  const nameOk = name != null && name.length >= 2 && name.length <= 120;
  return {
    name,
    // Telefone principal: prefere o fixo (o celular vai em whatsapp),
    // p/ os dois canais sobreviverem à importação.
    phone: phones.find((p) => p.length === 10) ?? phones[0] ?? null,
    whatsapp,
    email,
    phones,
    emails,
    errors,
    valid: nameOk && (phones.length > 0 || emails.length > 0),
  };
}

// ---------------------------------------------------------------------------
// Classificação (dedupe contra existentes + dentro do lote)
// ---------------------------------------------------------------------------

interface ExistingIndex {
  byPhone: Map<string, ExistingClientLite[]>;
  byEmail: Map<string, ExistingClientLite[]>;
}

function existingPhones(client: ExistingClientLite): string[] {
  const out: string[] = [];
  for (const value of [client.phone, client.whatsapp]) {
    if (!value) continue;
    const normalized = normalizePhoneBR(value, false) ?? value.replace(/\D/g, '');
    if (normalized && !out.includes(normalized)) out.push(normalized);
  }
  return out;
}

export function buildExistingIndex(clients: ExistingClientLite[]): ExistingIndex {
  const byPhone = new Map<string, ExistingClientLite[]>();
  const byEmail = new Map<string, ExistingClientLite[]>();
  for (const client of clients) {
    for (const phone of existingPhones(client)) {
      const list = byPhone.get(phone) ?? [];
      list.push(client);
      byPhone.set(phone, list);
    }
    const email = client.email ? normalizeEmail(client.email) : null;
    if (email) {
      const list = byEmail.get(email) ?? [];
      list.push(client);
      byEmail.set(email, list);
    }
  }
  return { byPhone, byEmail };
}

export interface MatchResult {
  /** Fichas distintas que casam por telefone/e-mail. */
  matches: ExistingClientLite[];
  matchedByPhone: ExistingClientLite[];
  matchedByEmail: ExistingClientLite[];
}

export function findMatches(
  contact: Pick<NormalizedContact, 'phones' | 'emails'>,
  index: ExistingIndex,
): MatchResult {
  const byId = new Map<number, ExistingClientLite>();
  const matchedByPhone: ExistingClientLite[] = [];
  const matchedByEmail: ExistingClientLite[] = [];
  for (const phone of contact.phones) {
    for (const client of index.byPhone.get(phone) ?? []) {
      if (!matchedByPhone.some((c) => c.id === client.id)) matchedByPhone.push(client);
      byId.set(client.id, client);
    }
  }
  for (const email of contact.emails) {
    for (const client of index.byEmail.get(email) ?? []) {
      if (!matchedByEmail.some((c) => c.id === client.id)) matchedByEmail.push(client);
      byId.set(client.id, client);
    }
  }
  return { matches: [...byId.values()], matchedByPhone, matchedByEmail };
}

/** Divergências entre o contato e UMA ficha existente casada. */
export function conflictsAgainst(
  contact: NormalizedContact,
  existing: ExistingClientLite,
): ImportConflict[] {
  const conflicts: ImportConflict[] = [];
  if (
    contact.name &&
    comparableName(contact.name) !== comparableName(existing.name)
  ) {
    conflicts.push({ field: 'name', existing: existing.name, incoming: contact.name });
  }
  const existingEmail = existing.email ? normalizeEmail(existing.email) : null;
  if (contact.email && existingEmail && contact.email !== existingEmail) {
    conflicts.push({ field: 'email', existing: existingEmail, incoming: contact.email });
  }
  const existingWhatsapp = existing.whatsapp
    ? normalizePhoneBR(existing.whatsapp, false)
    : null;
  if (contact.whatsapp && existingWhatsapp && contact.whatsapp !== existingWhatsapp) {
    conflicts.push({
      field: 'whatsapp',
      existing: existingWhatsapp,
      incoming: contact.whatsapp,
    });
  }
  const existingPhone = existing.phone ? normalizePhoneBR(existing.phone, false) : null;
  if (
    contact.phone &&
    existingPhone &&
    contact.phone !== existingPhone &&
    // phone == whatsapp do próprio contato não é divergência de telefone fixo.
    contact.phone !== contact.whatsapp
  ) {
    conflicts.push({ field: 'phone', existing: existingPhone, incoming: contact.phone });
  }
  return conflicts;
}

/**
 * Classifica o lote inteiro: new/duplicate/conflict/invalid, com dedupe
 * dentro do lote (o primeiro item com um telefone/e-mail "ganha"; os
 * seguintes viram duplicate/conflict em relação a ele).
 */
export function classifyContacts(
  contacts: NormalizedContact[],
  existing: ExistingClientLite[],
): ClassifiedItem[] {
  const index = buildExistingIndex(existing);
  const seenPhone = new Map<string, number>();
  const seenEmail = new Map<string, number>();
  const items: ClassifiedItem[] = [];

  contacts.forEach((contact, i) => {
    const base: ClassifiedItem = {
      ...contact,
      index: i,
      status: 'new',
      existingClientId: null,
      existingClientName: null,
      conflicts: [],
    };
    if (!contact.valid) {
      base.status = 'invalid';
      items.push(base);
      return;
    }

    // Dedupe dentro do lote.
    let batchDupOf: number | null = null;
    for (const phone of contact.phones) {
      const seen = seenPhone.get(phone);
      if (seen != null && seen !== i) batchDupOf = seen;
    }
    for (const email of contact.emails) {
      const seen = seenEmail.get(email);
      if (seen != null && seen !== i) batchDupOf = seen;
    }
    for (const phone of contact.phones) {
      if (!seenPhone.has(phone)) seenPhone.set(phone, i);
    }
    for (const email of contact.emails) {
      if (!seenEmail.has(email)) seenEmail.set(email, i);
    }
    if (batchDupOf != null) {
      const first = contacts[batchDupOf]!;
      base.errors = [...base.errors, `Duplicado do item ${batchDupOf} do lote.`];
      base.existingClientName = first.name;
      if (
        contact.name &&
        first.name &&
        comparableName(contact.name) !== comparableName(first.name)
      ) {
        base.status = 'conflict';
        base.conflicts = [
          { field: 'name', existing: first.name, incoming: contact.name },
        ];
      } else {
        base.status = 'duplicate';
      }
      items.push(base);
      return;
    }

    const { matches, matchedByPhone, matchedByEmail } = findMatches(contact, index);
    if (matches.length === 0) {
      base.status = 'new';
    } else if (matches.length > 1) {
      // Telefone de uma ficha, e-mail de outra: conflito, nunca mescla sozinho.
      const primary = matchedByPhone[0] ?? matches[0]!;
      base.status = 'conflict';
      base.existingClientId = primary.id;
      base.existingClientName = primary.name;
      base.conflicts = [
        ...matchedByPhone.map((c) => ({
          field: 'phone',
          existing: `${c.name} (ficha ${c.id})`,
          incoming: contact.phone,
        })),
        ...matchedByEmail
          .filter((c) => !matchedByPhone.some((p) => p.id === c.id))
          .map((c) => ({
            field: 'email',
            existing: `${c.name} (ficha ${c.id})`,
            incoming: contact.email,
          })),
      ];
      base.errors = [
        ...base.errors,
        'Telefone e e-mail pertencem a fichas diferentes.',
      ];
    } else {
      const existingClient = matches[0]!;
      base.existingClientId = existingClient.id;
      base.existingClientName = existingClient.name;
      base.conflicts = conflictsAgainst(contact, existingClient);
      base.status = base.conflicts.length > 0 ? 'conflict' : 'duplicate';
    }
    items.push(base);
  });

  return items;
}

// ---------------------------------------------------------------------------
// Parser vCard (2.1 / 3.0 / 4.0)
// ---------------------------------------------------------------------------

function decodeQuotedPrintable(value: string, charset: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (ch === '=' && /^[0-9A-Fa-f]{2}$/.test(value.slice(i + 1, i + 3))) {
      bytes.push(parseInt(value.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (ch === '_') {
      bytes.push(0x20);
    } else {
      bytes.push(ch.charCodeAt(0) & 0xff);
    }
  }
  const label = charset.toLowerCase();
  const decoderLabel =
    label.includes('8859') || label.includes('latin') || label.includes('1252')
      ? 'windows-1252'
      : 'utf-8';
  try {
    return new TextDecoder(decoderLabel).decode(new Uint8Array(bytes));
  } catch {
    return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
  }
}

function unescapeVCardValue(value: string): string {
  return value
    .replace(/\\n/gi, ' ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

interface VCardProperty {
  name: string;
  params: Map<string, string[]>;
  bareTypes: string[];
  value: string;
}

function parsePropertyLine(line: string): VCardProperty | null {
  const colon = line.indexOf(':');
  if (colon <= 0) return null;
  const head = line.slice(0, colon);
  let value = line.slice(colon + 1);
  const segments = head.split(';');
  // Grupo (item1.TEL) fora; nome em maiúsculas.
  const rawName = (segments[0] ?? '').split('.').pop() ?? '';
  const name = rawName.trim().toUpperCase();
  if (!name) return null;
  const params = new Map<string, string[]>();
  const bareTypes: string[] = [];
  for (const segment of segments.slice(1)) {
    const eq = segment.indexOf('=');
    if (eq > 0) {
      const key = segment.slice(0, eq).trim().toUpperCase();
      const values = segment
        .slice(eq + 1)
        .split(',')
        .map((v) => v.trim().replace(/^"|"$/g, ''));
      params.set(key, [...(params.get(key) ?? []), ...values]);
    } else if (segment.trim()) {
      // vCard 2.1: parâmetros sem chave são tipos (TEL;CELL;VOICE).
      bareTypes.push(segment.trim());
    }
  }
  const encoding = (params.get('ENCODING')?.[0] ?? '').toUpperCase();
  const charset = params.get('CHARSET')?.[0] ?? 'UTF-8';
  if (encoding === 'QUOTED-PRINTABLE') {
    value = decodeQuotedPrintable(value, charset);
  }
  return { name, params, bareTypes, value };
}

function propertyTypes(prop: VCardProperty): string[] {
  return [
    ...(prop.params.get('TYPE') ?? []),
    ...prop.bareTypes,
    ...(prop.params.get('PREF')?.[0] === '1' ? ['pref'] : []),
  ];
}

export interface ParsedVCardBatch {
  contacts: RawContact[];
  ignoredPhotos: number;
}

/**
 * Extrai os contatos de um texto .vcf (um ou vários cartões).
 * Line unfolding (continuação com espaço/tab), soft break de
 * QUOTED-PRINTABLE, FN e N, múltiplos TEL/EMAIL, PHOTO ignorada e
 * contada. Cartão malformado vira item com erro, não derruba o lote.
 */
export function parseVCardText(text: string): ParsedVCardBatch {
  const rawLines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  // Unfolding: linha começando com espaço/tab continua a anterior;
  // QUOTED-PRINTABLE com '=' no fim também continua (soft break).
  const lines: string[] = [];
  for (const rawLine of rawLines) {
    if (/^[ \t]/.test(rawLine) && lines.length > 0) {
      lines[lines.length - 1] += rawLine.slice(1);
      continue;
    }
    const previous = lines[lines.length - 1];
    if (
      previous != null &&
      previous.endsWith('=') &&
      /ENCODING=QUOTED-PRINTABLE/i.test(previous.split(':')[0] ?? '')
    ) {
      lines[lines.length - 1] = previous.slice(0, -1) + rawLine;
      continue;
    }
    lines.push(rawLine);
  }

  const cards: string[][] = [];
  let current: string[] | null = null;
  for (const line of lines) {
    const upper = line.trim().toUpperCase();
    if (upper === 'BEGIN:VCARD') {
      current = [];
      continue;
    }
    if (upper === 'END:VCARD') {
      if (current) cards.push(current);
      current = null;
      continue;
    }
    if (current) current.push(line);
  }
  if (current && current.length > 0) cards.push(current);
  // Sem BEGIN/END: trata o texto inteiro como um cartão só.
  if (cards.length === 0 && lines.some((l) => l.includes(':'))) {
    cards.push(lines.filter((l) => l.trim().length > 0));
  }

  let ignoredPhotos = 0;
  const contacts: RawContact[] = cards.map((cardLines) => {
    const contact: RawContact = { name: null, phones: [], emails: [], errors: [] };
    let fn: string | null = null;
    let structuredName: string | null = null;
    for (const line of cardLines) {
      if (!line.trim()) continue;
      const prop = parsePropertyLine(line);
      if (!prop) {
        contact.errors.push(`Linha ignorada no cartão: ${line.slice(0, 60)}`);
        continue;
      }
      switch (prop.name) {
        case 'FN':
          fn = unescapeVCardValue(prop.value);
          break;
        case 'N': {
          // N: sobrenome;nome;adicional;prefixo;sufixo
          const parts = prop.value.split(';').map((p) => unescapeVCardValue(p));
          const [family = '', given = '', additional = '', prefix = '', suffix = ''] =
            parts;
          structuredName =
            [prefix, given, additional, family, suffix].filter(Boolean).join(' ') ||
            null;
          break;
        }
        case 'TEL': {
          // vCard 4.0: TEL;VALUE=uri:tel:+55-11-99999-0000;ext=123
          const value = prop.value.replace(/^tel:/i, '').split(';')[0]!.trim();
          if (value) contact.phones.push({ value, types: propertyTypes(prop) });
          break;
        }
        case 'EMAIL': {
          const value = prop.value.replace(/^mailto:/i, '').trim();
          if (value) contact.emails.push({ value, types: propertyTypes(prop) });
          break;
        }
        case 'PHOTO':
          ignoredPhotos++;
          break;
        default:
          break;
      }
    }
    contact.name = fn || structuredName;
    if (!contact.name && contact.phones.length === 0 && contact.emails.length === 0) {
      contact.errors.push('Cartão vCard sem nome, telefone ou e-mail.');
    }
    return contact;
  });

  return { contacts, ignoredPhotos };
}
