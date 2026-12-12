/**
 * Schemas zod compartilhados e helpers de parsing (mensagens em português).
 *
 * Validações reais de cadastro (Fase 4 — Operação):
 * - Telefone/WhatsApp BR: DDD válido + 8 dígitos (fixo) ou 9 dígitos
 *   começando com 9 (celular). WhatsApp exige celular. Aceita máscara e
 *   prefixo +55; normaliza para só dígitos (DDD+número, sem o 55).
 * - CEP: 8 dígitos (normaliza sem hífen). CPF: dígito verificador real
 *   (normaliza para 11 dígitos). UF: uma das 27. E-mail: formato + minúsculo.
 * - Nascimento: data real, não futura, idade plausível (até 120 anos).
 * - Imagem (foto de perfil/profissional/serviço/produto): data URL
 *   jpeg/png/webp de até 300 KB decodificados, ou URL http(s). O front
 *   comprime antes de enviar; o limite é conferido aqui de novo.
 *   Armazenamento definitivo (S3/disco persistente) é fase de publicação —
 *   por ora a data URL fica na própria coluna de texto.
 */
import type { Request } from 'express';
import { z, type ZodType, type ZodTypeDef } from 'zod';
import { badRequest } from './errors.js';

export function parseBody<T>(schema: ZodType<T, ZodTypeDef, unknown>, req: Request): T {
  const result = schema.safeParse(req.body ?? {});
  if (!result.success) {
    throw badRequest(result.error.issues[0]?.message ?? 'Dados inválidos.');
  }
  return result.data;
}

export function parseQuery<T>(schema: ZodType<T, ZodTypeDef, unknown>, req: Request): T {
  const result = schema.safeParse(req.query ?? {});
  if (!result.success) {
    throw badRequest(result.error.issues[0]?.message ?? 'Parâmetros inválidos.');
  }
  return result.data;
}

/** ID numérico de rota (:id). IDs do banco são seriais inteiros. */
export function parseIdParam(req: Request, name = 'id'): number {
  const rawParam = req.params[name];
  const raw = Array.isArray(rawParam) ? rawParam[0] : rawParam;
  if (!raw || !/^\d+$/.test(raw)) throw badRequest('Identificador inválido.');
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) throw badRequest('Identificador inválido.');
  return value;
}

export const emailSchema = z
  .string({ message: 'Informe o e-mail.' })
  .trim()
  .toLowerCase()
  .email('Informe um e-mail válido.')
  .max(254, 'E-mail muito longo.');

/** E-mail opcional: ''/null/ausente viram null/ausente; senão valida. */
export const optionalEmailSchema = z
  .union([z.literal(''), emailSchema])
  .transform((value) => (value === '' ? null : value))
  .optional()
  .nullable();

const WEAK_PASSWORDS = new Set([
  '1234567890','12345678','password','senha123','qwerty123','1111111111',
  'abc123456','admin123','salao123','beleza123','mudar123','123mudar',
]);
export const passwordSchema = z
  .string({ message: 'Informe a senha.' })
  .min(10, 'A senha deve ter pelo menos 10 caracteres.')
  .max(128, 'A senha deve ter no máximo 128 caracteres.')
  .refine((v) => !WEAK_PASSWORDS.has(v.toLowerCase()), 'Senha muito comum. Escolha outra.');

export const nameSchema = z
  .string({ message: 'Informe o nome.' })
  .trim()
  .min(2, 'Informe o nome completo.')
  .max(120, 'Nome muito longo.');

/** Texto opcional com teto: '' vira null (limpar o campo). */
export function optionalTextSchema(label: string, max: number) {
  return z
    .string({ message: `${label} inválido.` })
    .trim()
    .max(max, `${label} muito longo (máximo ${max} caracteres).`)
    .transform((value) => (value === '' ? null : value))
    .optional()
    .nullable();
}

// ---------------------------------------------------------------------------
// Telefone / WhatsApp (Brasil)
// ---------------------------------------------------------------------------

/** DDDs válidos no Brasil (ANATEL). */
const VALID_DDDS = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28, 31, 32, 33, 34, 35,
  37, 38, 41, 42, 43, 44, 45, 46, 47, 48, 49, 51, 53, 54, 55, 61, 62, 63, 64,
  65, 66, 67, 68, 69, 71, 73, 74, 75, 77, 79, 81, 82, 83, 84, 85, 86, 87, 88,
  89, 91, 92, 93, 94, 95, 96, 97, 98, 99,
]);

/** Só dígitos, removendo o código do país 55 quando presente. */
export function normalizePhoneDigits(value: string): string {
  let digits = value.replace(/\D/g, '');
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
    digits = digits.slice(2);
  }
  return digits;
}

/**
 * Telefone BR válido: DDD válido + fixo de 8 dígitos (começando 2–5) ou
 * celular de 9 dígitos começando com 9. Retorna os dígitos normalizados
 * ou null se inválido. Com `mobileOnly`, exige celular (WhatsApp).
 */
export function normalizePhoneBR(value: string, mobileOnly = false): string | null {
  const digits = normalizePhoneDigits(value);
  if (digits.length !== 10 && digits.length !== 11) return null;
  const ddd = Number(digits.slice(0, 2));
  if (!VALID_DDDS.has(ddd)) return null;
  const subscriber = digits.slice(2);
  if (subscriber.length === 9) {
    if (!subscriber.startsWith('9')) return null;
  } else {
    if (mobileOnly) return null;
    if (!/^[2-5]/.test(subscriber)) return null;
  }
  // Sequências óbvias de teste/erro (ex.: 11999999999 é celular válido de
  // verdade, então só rejeitamos todos os dígitos iguais).
  if (/^(\d)\1+$/.test(digits)) return null;
  return digits;
}

function phoneSchema(label: string, mobileOnly: boolean) {
  return z
    .string({ message: `Informe o ${label.toLowerCase()}.` })
    .trim()
    .max(30, `${label} muito longo.`)
    .transform((value, ctx) => {
      const normalized = normalizePhoneBR(value, mobileOnly);
      if (!normalized) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: mobileOnly
            ? `${label} inválido: informe DDD + celular de 9 dígitos (ex.: 11 99999-0000).`
            : `${label} inválido: informe DDD + número (ex.: 11 99999-0000 ou 11 3333-4444).`,
        });
        return z.NEVER;
      }
      return normalized;
    });
}

function optionalPhone(label: string, mobileOnly: boolean) {
  return z
    .union([z.literal(''), phoneSchema(label, mobileOnly)])
    .transform((value) => (value === '' ? null : value))
    .optional()
    .nullable();
}

/** Telefone BR obrigatório (normalizado, só dígitos). */
export const phoneBrSchema = phoneSchema('Telefone', false);
/** Telefone BR opcional (''/null limpam; normalizado, só dígitos). */
export const optionalPhoneBrSchema = optionalPhone('Telefone', false);
/** WhatsApp obrigatório: celular BR com DDD (normalizado, só dígitos). */
export const whatsappBrSchema = phoneSchema('WhatsApp', true);
/** WhatsApp opcional: celular BR com DDD (normalizado, só dígitos). */
export const optionalWhatsappBrSchema = optionalPhone('WhatsApp', true);

/**
 * Compatibilidade: schema antigo de telefone opcional, agora com validação
 * BR real e normalização (usado em cadastro/perfil/settings).
 */
export const optionalPhoneSchema = optionalPhoneBrSchema;

// ---------------------------------------------------------------------------
// CEP, CPF, UF
// ---------------------------------------------------------------------------

export function normalizeCep(value: string): string | null {
  const digits = value.replace(/\D/g, '');
  if (digits.length !== 8 || /^(\d)\1+$/.test(digits)) return null;
  return digits;
}

export const cepSchema = z
  .string({ message: 'Informe o CEP.' })
  .trim()
  .transform((value, ctx) => {
    const normalized = normalizeCep(value);
    if (!normalized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'CEP inválido: informe os 8 dígitos (ex.: 01310-100).',
      });
      return z.NEVER;
    }
    return normalized;
  });

export const optionalCepSchema = z
  .union([z.literal(''), cepSchema])
  .transform((value) => (value === '' ? null : value))
  .optional()
  .nullable();

/** CPF com dígito verificador (algoritmo oficial). Retorna 11 dígitos ou null. */
export function normalizeCpf(value: string): string | null {
  const digits = value.replace(/\D/g, '');
  if (digits.length !== 11 || /^(\d)\1+$/.test(digits)) return null;
  const checkDigit = (length: number): number => {
    let sum = 0;
    for (let i = 0; i < length; i++) {
      sum += Number(digits[i]) * (length + 1 - i);
    }
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  if (checkDigit(9) !== Number(digits[9])) return null;
  if (checkDigit(10) !== Number(digits[10])) return null;
  return digits;
}

export const cpfSchema = z
  .string({ message: 'Informe o CPF.' })
  .trim()
  .transform((value, ctx) => {
    const normalized = normalizeCpf(value);
    if (!normalized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'CPF inválido: confira os 11 dígitos.',
      });
      return z.NEVER;
    }
    return normalized;
  });

export const optionalCpfSchema = z
  .union([z.literal(''), cpfSchema])
  .transform((value) => (value === '' ? null : value))
  .optional()
  .nullable();

export const UF_LIST = [
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG',
  'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE',
  'TO',
] as const;

export const ufSchema = z
  .string({ message: 'Informe o estado (UF).' })
  .trim()
  .toUpperCase()
  .refine(
    (value) => (UF_LIST as readonly string[]).includes(value),
    'Estado (UF) inválido: use a sigla de 2 letras (ex.: SP).',
  );

export const optionalUfSchema = z
  .union([z.literal(''), ufSchema])
  .transform((value) => (value === '' ? null : value))
  .optional()
  .nullable();

// ---------------------------------------------------------------------------
// Datas
// ---------------------------------------------------------------------------

/** Data de nascimento 'YYYY-MM-DD' real, não futura e idade até 120 anos. */
export const birthDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data de nascimento inválida (use AAAA-MM-DD).')
  .refine((value) => {
    const [y, m, d] = value.split('-').map(Number) as [number, number, number];
    const date = new Date(Date.UTC(y, m - 1, d));
    if (
      date.getUTCFullYear() !== y ||
      date.getUTCMonth() !== m - 1 ||
      date.getUTCDate() !== d
    ) {
      return false;
    }
    const now = new Date();
    const ageYears = (now.getTime() - date.getTime()) / (365.25 * 24 * 60 * 60 * 1000);
    return ageYears >= 0 && ageYears <= 120;
  }, 'Data de nascimento inválida: confira o dia, o mês e o ano.')
  .optional()
  .nullable();

export const dateOnlySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida (use AAAA-MM-DD).')
  .refine((value) => {
    const [y, m, d] = value.split('-').map(Number) as [number, number, number];
    const date = new Date(Date.UTC(y, m - 1, d));
    return (
      date.getUTCFullYear() === y &&
      date.getUTCMonth() === m - 1 &&
      date.getUTCDate() === d
    );
  }, 'Data inválida: confira o dia, o mês e o ano.');

/** Instante ISO 8601 com fuso (ex.: 2026-12-10T14:00:00-03:00) → Date. */
export function dateTimeSchema(label: string) {
  return z
    .string({ message: `Informe ${label}.` })
    .trim()
    .datetime({ offset: true, message: `${label} inválido: use data e hora ISO 8601 com fuso.` })
    .transform((value) => new Date(value));
}

/** Hora 'HH:MM' (00:00–23:59, mais '24:00' para fim de expediente). */
export const timeHHMMSchema = z
  .string({ message: 'Informe o horário (HH:MM).' })
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, 'Horário inválido: use HH:MM (ex.: 09:30).');

/** Minutos desde a meia-noite de um 'HH:MM' já validado. */
export function timeToMinutes(value: string): number {
  const [h, m] = value.split(':').map(Number) as [number, number];
  return h * 60 + m;
}

// ---------------------------------------------------------------------------
// Dinheiro, percentuais, paginação
// ---------------------------------------------------------------------------

/** Valor em centavos inteiros, >= 0 (null = "a definir" quando opcional). */
export function centsSchema(label: string) {
  return z
    .number({ message: `Informe ${label} em centavos.` })
    .int(`${label} deve ser em centavos inteiros.`)
    .min(0, `${label} não pode ser negativo.`)
    .max(100_000_000, `${label} muito alto.`);
}

export function optionalCentsSchema(label: string) {
  return centsSchema(label).optional().nullable();
}

/** Percentual de comissão: 0–100, até 2 casas decimais. */
export function percentSchema(label = 'Comissão') {
  return z
    .number({ message: `Informe ${label.toLowerCase()} em percentual.` })
    .min(0, `${label} não pode ser negativa.`)
    .max(100, `${label} não pode passar de 100%.`)
    .refine(
      (value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-9,
      `${label} deve ter no máximo 2 casas decimais.`,
    );
}

export function optionalPercentSchema(label = 'Comissão') {
  return percentSchema(label).optional().nullable();
}

/** numeric do Postgres volta como string; API expõe number|null. */
export function percentToNumber(value: string | null | undefined): number | null {
  if (value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** number → string com 2 casas para coluna numeric(5,2). */
export function percentToDb(value: number | null | undefined): string | null {
  return value == null ? null : value.toFixed(2);
}

/** Paginação por query string: ?page=1&pageSize=50 (máx. 200). */
export const paginationQuerySchema = z.object({
  page: z.coerce
    .number()
    .int('Página inválida.')
    .min(1, 'Página inválida.')
    .max(100_000)
    .default(1),
  pageSize: z.coerce
    .number()
    .int('Tamanho de página inválido.')
    .min(1, 'Tamanho de página inválido.')
    .max(200, 'Tamanho de página máximo é 200.')
    .default(50),
});

// ---------------------------------------------------------------------------
// Imagens (foto de perfil/profissional/serviço/produto)
// ---------------------------------------------------------------------------

/** Limite da foto em data URL: 300 KB decodificados (front comprime antes). */
export const MAX_IMAGE_BYTES = 300 * 1024;

const DATA_URL_RE = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

/**
 * Confere os magic bytes do conteúdo decodificado contra o tipo declarado
 * (Fase 8): data URL com mime de imagem mas bytes de outro arquivo
 * (HTML/SVG/script disfarçado) é recusada, não só o rótulo.
 */
export function imageMagicMatches(kind: string, base64: string): boolean {
  const head = Buffer.from(base64.slice(0, 32), 'base64');
  if (kind === 'jpeg') return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  if (kind === 'png')
    return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => head[i] === b);
  if (kind === 'webp')
    return head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WEBP';
  return false;
}

/** Tamanho decodificado aproximado de um base64 (sem alocar o buffer). */
export function base64DecodedBytes(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}

/** Dimensões do header (PNG/JPEG/WebP) sem decodificar; null se ilegível. */
export function imageDimensions(kind: string, base64: string): { w: number; h: number } | null {
  const buf = Buffer.from(base64.slice(0, 65536), 'base64');
  try {
    if (kind === 'png' && buf.length >= 24) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    if (kind === 'webp' && buf.length >= 30) {
      const fmt = buf.toString('ascii', 12, 16);
      if (fmt === 'VP8X') return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
      if (fmt === 'VP8L' && buf.length >= 25) {
        const b = buf.readUInt32LE(21);
        return { w: 1 + (b & 0x3fff), h: 1 + ((b >> 14) & 0x3fff) };
      }
      if (fmt === 'VP8 ' && buf.length >= 30) return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
      return null;
    }
    if (kind === 'jpeg') {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) return null;
        const marker = buf[i + 1] as number;
        const len = buf.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xc3) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
        if (len < 2) return null;
        i += 2 + len;
      }
    }
  } catch { return null; }
  return null;
}
export const MAX_IMAGE_DIMENSION = 4096;
/** Remove segmentos APP1 (EXIF/GPS/XMP) e comentários de JPEG. */
export function stripJpegMetadata(base64: string): string {
  const buf = Buffer.from(base64, 'base64');
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return base64;
  const parts: Buffer[] = [buf.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) { parts.push(buf.subarray(i)); break; }
    const marker = buf[i + 1] as number;
    if (marker === 0xda) { parts.push(buf.subarray(i)); break; } // SOS: resto é imagem
    const len = buf.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > buf.length) { parts.push(buf.subarray(i)); break; }
    if (marker !== 0xe1 && marker !== 0xfe) parts.push(buf.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  return Buffer.concat(parts).toString('base64');
}
/** Remove chunks de metadados do PNG (eXIf/GPS, textos tEXt/iTXt/zTXt). */
export function stripPngMetadata(base64: string): string {
  const buf = Buffer.from(base64, 'base64');
  const magic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (buf.length < 8 || magic.some((b, i) => buf[i] !== b)) return base64;
  const drop = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt']);
  const parts: Buffer[] = [buf.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= buf.length) {
    const len = buf.readUInt32BE(i);
    const type = buf.toString('ascii', i + 4, i + 8);
    const end = i + 12 + len;
    if (end > buf.length) { parts.push(buf.subarray(i)); break; }
    if (!drop.has(type)) parts.push(buf.subarray(i, end));
    i = end;
    if (type === 'IEND') break;
  }
  if (i < buf.length && parts.length > 1) {
    // Cauda após o IEND (polyglot) não é imagem: descarta.
  }
  return Buffer.concat(parts).toString('base64');
}

/** Remove chunks EXIF/XMP do WebP e corrige o tamanho RIFF/flags VP8X. */
export function stripWebpMetadata(base64: string): string {
  const buf = Buffer.from(base64, 'base64');
  if (
    buf.length < 12 ||
    buf.toString('ascii', 0, 4) !== 'RIFF' ||
    buf.toString('ascii', 8, 12) !== 'WEBP'
  ) return base64;
  const drop = new Set(['EXIF', 'XMP ']);
  const chunks: Buffer[] = [];
  let i = 12;
  while (i + 8 <= buf.length) {
    const type = buf.toString('ascii', i, i + 4);
    const len = buf.readUInt32LE(i + 4);
    const end = i + 8 + len + (len % 2);
    if (end > buf.length) break;
    if (!drop.has(type)) {
      const chunk = Buffer.from(buf.subarray(i, end));
      if (type === 'VP8X' && chunk.length > 8) {
        // Limpa os bits de EXIF (0x08) e XMP (0x04) das flags.
        chunk[8] = (chunk[8] as number) & ~0x0c;
      }
      chunks.push(chunk);
    }
    i = end;
  }
  if (chunks.length === 0) return base64;
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + body.length, 4);
  header.write('WEBP', 8, 'ascii');
  return Buffer.concat([header, body]).toString('base64');
}

/** Metadados (EXIF/GPS/XMP/textos) fora em TODOS os formatos aceitos. */
export function sanitizeImageDataUrl(kind: string, base64: string): string {
  if (kind === 'jpeg') return stripJpegMetadata(base64);
  if (kind === 'png') return stripPngMetadata(base64);
  if (kind === 'webp') return stripWebpMetadata(base64);
  return base64;
}
export function imageDimensionsOk(kind: string, base64: string): boolean {
  const d = imageDimensions(kind, base64);
  return d != null && d.w > 0 && d.h > 0 && d.w <= MAX_IMAGE_DIMENSION && d.h <= MAX_IMAGE_DIMENSION;
}

/**
 * Imagem opcional: SOMENTE data URL jpeg/png/webp até 300 KB.
 * URL externa não é aceita (auditoria 2026-12-12, M6: tracking pixel /
 * conteúdo trocável por terceiro). ''/null limpam a foto.
 */
export function optionalImageSchema(label = 'Foto') {
  return z
    .string({ message: `${label} inválida.` })
    .trim()
    .max(MAX_IMAGE_BYTES * 2, `${label} muito grande: o limite é 300 KB. Comprima a imagem e tente de novo.`)
    .transform((value, ctx) => {
      if (value === '') return null;
      const match = value.match(DATA_URL_RE);
      if (!match?.[2]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} inválida: envie uma imagem JPEG, PNG ou WebP.`,
        });
        return z.NEVER;
      }
      if (base64DecodedBytes(match[2]) > MAX_IMAGE_BYTES) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} muito grande: o limite é 300 KB. Comprima a imagem e tente de novo.`,
        });
        return z.NEVER;
      }
      if (!imageMagicMatches(match[1] as string, match[2]) || !imageDimensionsOk(match[1] as string, match[2])) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} inválida: o conteúdo não é uma imagem JPEG, PNG ou WebP válida.`,
        });
        return z.NEVER;
      }
      return `data:image/${match[1]};base64,${sanitizeImageDataUrl(match[1] as string, match[2])}`;
    })
    .optional()
    .nullable();
}

/**
 * Imagem obrigatória em data URL (galeria de trabalhos): jpeg/png/webp
 * até 300 KB decodificados, magic bytes conferidos. URL http(s) NÃO é
 * aceita aqui — a foto da galeria vive no banco, sem depender de host
 * externo que pode sumir ou trocar o conteúdo.
 */
export function requiredDataUrlImageSchema(label = 'Foto') {
  return z
    .string({ message: `${label} inválida.` })
    .trim()
    .max(MAX_IMAGE_BYTES * 2, `${label} muito grande: o limite é 300 KB. Comprima a imagem e tente de novo.`)
    .transform((value, ctx) => {
      const match = value.match(DATA_URL_RE);
      if (!match?.[2]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} inválida: envie uma imagem JPEG, PNG ou WebP em data URL.`,
        });
        return z.NEVER;
      }
      if (base64DecodedBytes(match[2]) > MAX_IMAGE_BYTES) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} muito grande: o limite é 300 KB. Comprima a imagem e tente de novo.`,
        });
        return z.NEVER;
      }
      if (!imageMagicMatches(match[1] as string, match[2]) || !imageDimensionsOk(match[1] as string, match[2])) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${label} inválida: o conteúdo não é uma imagem JPEG, PNG ou WebP válida.`,
        });
        return z.NEVER;
      }
      return `data:image/${match[1]};base64,${sanitizeImageDataUrl(match[1] as string, match[2])}`;
    });
}

/**
 * Compatibilidade: mesmo rigor de optionalImageSchema (jpeg/png/webp,
 * 300 KB, magic bytes). Antes aceitava gif e até ~1,5 MB sem conferir o
 * conteúdo — avatar/logo/promoção/sorteio agora seguem a mesma regra.
 */
export const imageUrlSchema = optionalImageSchema('Imagem');

/**
 * Objeto livre (tema) com forma básica validada e tamanho limitado.
 * Aceita qualquer objeto JSON, mas limita o tamanho serializado.
 */
export const themeSchema = z.object({
  mode: z.enum(['dark', 'light']).optional(),
  // preset conhecido ou data URL de imagem validada (nunca URL externa/CSS livre)
  wallpaper: z.string().max(MAX_IMAGE_BYTES * 2).refine(
    (v) => /^[a-z0-9_-]{1,40}$/.test(v)
      || (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(v)
        && !v.includes('"') && !v.includes(')')),
    'Papel de parede inválido.',
  ).optional(),
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Cor inválida.').optional(),
  font: z.string().regex(/^[a-z0-9_-]{1,40}$/).optional(),
  fontSize: z.number().min(12).max(24).optional(),
  glassOpacity: z.number().min(0).max(1).optional(),
  blur: z.number().min(0).max(60).optional(),
  radius: z.number().min(0).max(48).optional(),
}).strict();
