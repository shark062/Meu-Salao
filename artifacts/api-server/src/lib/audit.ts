/** Registro de auditoria de ações sensíveis. Nunca quebra a requisição. */
import { auditLogsTable, db } from '@workspace/db';
import { safeErrorMessage } from './errors.js';

export interface AuditEntry {
  userId: number | null;
  action: string;
  entity?: string;
  entityId?: string | number | null;
  metadata?: Record<string, unknown>;
  ip?: string | null;
}

export async function logAudit(entry: AuditEntry): Promise<void> {
  try {
    await db.insert(auditLogsTable).values({
      userId: entry.userId,
      action: entry.action,
      entity: entry.entity ?? null,
      entityId: entry.entityId != null ? String(entry.entityId) : null,
      metadata: entry.metadata ?? {},
      ip: entry.ip ?? null,
    });
  } catch (err) {
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'audit.failed',
        action: entry.action,
        error: safeErrorMessage(err),
      }),
    );
  }
}
