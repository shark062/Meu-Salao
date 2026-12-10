/**
 * Autenticação sem dependências externas (somente node:crypto):
 * - Senhas com scrypt (salt aleatório por senha, comparação em tempo constante).
 * - JWT HS256 assinado/verificado manualmente.
 *
 * O segredo vem de AUTH_JWT_SECRET (>= 32 caracteres). Sem segredo válido,
 * nenhuma autenticação é emitida/aceita: as rotas respondem 503.
 * NUNCA há fallback inseguro (sem segredo padrão hardcoded).
 */
import {
  createHash,
  createHmac,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

// ---------------------------------------------------------------------------
// Senhas (scrypt)
// ---------------------------------------------------------------------------

const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

/** Formato gravado: scrypt$N$r$p$saltBase64$hashBase64 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return [
    'scrypt',
    String(SCRYPT_N),
    String(SCRYPT_R),
    String(SCRYPT_P),
    salt.toString('base64'),
    derived.toString('base64'),
  ].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  try {
    const parts = stored.split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const salt = Buffer.from(parts[4] ?? '', 'base64');
    const expected = Buffer.from(parts[5] ?? '', 'base64');
    if (
      !Number.isInteger(N) || N <= 1 || N > 2 ** 20 ||
      !Number.isInteger(r) || r <= 0 || r > 32 ||
      !Number.isInteger(p) || p <= 0 || p > 16 ||
      salt.length === 0 || expected.length === 0 || expected.length > 1024
    ) {
      return false;
    }
    const derived = await scrypt(password, salt, expected.length, {
      N,
      r,
      p,
      maxmem: SCRYPT_MAXMEM,
    });
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// JWT HS256 (manual)
// ---------------------------------------------------------------------------

export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // cliente: 30 dias
export const STAFF_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // admin/profissional: 7 dias

export function getJwtSecret(): string | null {
  const secret = process.env.AUTH_JWT_SECRET;
  if (!secret || secret.length < 32) return null;
  return secret;
}

export function isAuthConfigured(): boolean {
  return getJwtSecret() !== null;
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

export interface JwtPayload {
  sub: number;
  role: string;
  jti: string;
  iat: number;
  exp: number;
}

/** Assina um JWT. Retorna null se o segredo não estiver configurado. */
export function signJwt(userId: number, role: string): { token: string; expiresAt: Date } | null {
  const secret = getJwtSecret();
  if (!secret) return null;
  const now = Math.floor(Date.now() / 1000);
  const payload: JwtPayload = {
    sub: userId,
    role,
    jti: randomBytes(16).toString('hex'),
    iat: now,
    exp: now + (role === 'client' ? SESSION_TTL_SECONDS : STAFF_SESSION_TTL_SECONDS),
  };
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(JSON.stringify(payload));
  const signature = createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest('base64url');
  return {
    token: `${header}.${body}.${signature}`,
    expiresAt: new Date(payload.exp * 1000),
  };
}

/** Verifica assinatura e expiração. Retorna null para qualquer token inválido. */
export function verifyJwt(token: string): JwtPayload | null {
  const secret = getJwtSecret();
  if (!secret) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, signature] = parts as [string, string, string];
  const expected = createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest();
  let given: Buffer;
  try {
    given = Buffer.from(signature, 'base64url');
  } catch {
    return null;
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const headerJson = JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as {
      alg?: unknown;
    };
    if (headerJson.alg !== 'HS256') return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as JwtPayload;
    if (typeof payload.sub !== 'number' || typeof payload.exp !== 'number') return null;
    if (payload.exp <= Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Hashes de token (sessões e reset de senha: só o hash vai ao banco)
// ---------------------------------------------------------------------------

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}
