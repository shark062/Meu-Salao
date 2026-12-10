/**
 * Helpers da Fase 5 (anamnese/documentos): validade da ficha, flags de
 * risco e hash canônico do conteúdo assinado.
 *
 * Validade: ficha assinada vale `salon_settings.anamnesis_validity_months`
 * meses (padrão 12) a partir de `signedAt`. Vencida = precisa preencher e
 * assinar nova versão antes do próximo procedimento.
 */
import { createHash } from 'node:crypto';
import { anamnesisFormsTable, salonSettingsTable } from '@workspace/db';
import { and, desc, eq } from 'drizzle-orm';
import type { DbExecutor } from './availability.js';

export const CONSENT_KINDS = [
  'procedimento',
  'foto_interna',
  'divulgacao_foto',
  'divulgacao_comentario',
  'marketing',
] as const;
export type ConsentKindValue = (typeof CONSENT_KINDS)[number];

/** Perguntas cuja resposta 'sim' vira flag de risco p/ a equipe. */
export const RISK_ANSWER_KEYS = ['alergia', 'diabetes', 'gestacao', 'micose'] as const;

export function riskFlagsFromAnswers(
  answers: Record<string, unknown> | null | undefined,
): string[] {
  if (!answers) return [];
  return RISK_ANSWER_KEYS.filter((key) => answers[key] === 'sim');
}

export interface AnamnesisValidity {
  hasValid: boolean;
  expired: boolean;
  signedAt: Date | null;
  validUntil: Date | null;
  validityMonths: number;
}

export function addMonths(date: Date, months: number): Date {
  const result = new Date(date.getTime());
  result.setUTCMonth(result.getUTCMonth() + months);
  return result;
}

export function validityFromSignedAt(
  signedAt: Date | null | undefined,
  validityMonths: number,
  now: Date = new Date(),
): AnamnesisValidity {
  if (!signedAt) {
    return { hasValid: false, expired: false, signedAt: null, validUntil: null, validityMonths };
  }
  const validUntil = addMonths(signedAt, validityMonths);
  const expired = validUntil.getTime() <= now.getTime();
  return { hasValid: !expired, expired, signedAt, validUntil, validityMonths };
}

export async function getValidityMonths(executor: DbExecutor): Promise<number> {
  const [row] = await executor
    .select({ months: salonSettingsTable.anamnesisValidityMonths })
    .from(salonSettingsTable)
    .where(eq(salonSettingsTable.id, 1))
    .limit(1);
  const months = row?.months;
  return typeof months === 'number' && months > 0 ? months : 12;
}

/** Ficha assinada vigente (mais recente) da cliente, ou null. */
export async function latestSignedForm(executor: DbExecutor, clientId: number) {
  const [form] = await executor
    .select()
    .from(anamnesisFormsTable)
    .where(
      and(
        eq(anamnesisFormsTable.clientId, clientId),
        eq(anamnesisFormsTable.status, 'assinada'),
      ),
    )
    .orderBy(desc(anamnesisFormsTable.signedAt), desc(anamnesisFormsTable.id))
    .limit(1);
  return form ?? null;
}

/** Status resumido da anamnese da cliente (usado também na criação de agendamento). */
export async function anamnesisStatusForClient(
  executor: DbExecutor,
  clientId: number,
): Promise<AnamnesisValidity & { formId: number | null; riskFlags: string[] }> {
  const [form, months] = await Promise.all([
    latestSignedForm(executor, clientId),
    getValidityMonths(executor),
  ]);
  return {
    ...validityFromSignedAt(form?.signedAt ?? null, months),
    formId: form?.id ?? null,
    riskFlags: riskFlagsFromAnswers(form?.answers),
  };
}

/** JSON canônico: chaves ordenadas recursivamente (arrays preservam ordem). */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([key, v]) => `${JSON.stringify(key)}:${canonicalJson(v)}`)
    .join(',')}}`;
}

export function sha256HexOf(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

export function contentHashOf(content: unknown): string {
  return sha256HexOf(canonicalJson(content));
}
