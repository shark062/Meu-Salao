/**
 * Backup completo e restauração do Meu Salão (Fase 8).
 *
 * Formato versionado (JSON):
 * {
 *   format: 'meu-salao-backup', version: 1, generatedAt: ISO,
 *   manifest: { tables: { <tabela>: { rows, sha256 } }, totalRows, sha256,
 *               excludedTables: { <tabela>: motivo } },
 *   tables: { <tabela>: [linhas com nomes de coluna do banco] }
 * }
 *
 * Decisões de segurança (explícitas):
 * - `users` entra SEM `password_hash`: backup vazado não entrega hash de
 *   senha de ninguém. Na restauração, a conta do admin que restaura (mesmo
 *   e-mail) mantém a senha atual dele; as demais contas recebem senha
 *   aleatória inutilizável e precisam redefinir a senha (fluxo
 *   esqueci-minha-senha / novo cadastro orientado pelo salão).
 * - `sessions`, `password_resets` e `push_subscriptions` NÃO entram:
 *   são segredos/credenciais de aparelho (token hash, chaves push).
 *   Após restaurar, todo mundo faz login de novo e reativa o push.
 * - O restante (domínio + configurações + auditoria + fila) entra inteiro,
 *   inclusive PDFs/assinaturas/fotos em base64 que vivem no banco.
 *   Por conter dado pessoal (inclusive anamnese), o arquivo deve ser
 *   guardado CRIPTOGRAFADO fora do servidor — ver docs/BACKUP-E-RECUPERACAO.md.
 *
 * Restauração: transacional, com verificação de checksum e recusa de
 * destino com dados reais (só aceita banco recém-criado/semeado). Nunca
 * apaga produção silenciosamente: havendo clientes/agendamentos/
 * financeiro/etc. ou mais de um usuário, recusa com 409.
 */
import { createHash } from 'node:crypto';
import { db } from '@workspace/db';
import { sql } from 'drizzle-orm';
import { hashPassword, randomToken } from './auth.js';
import { badRequest, conflict } from './errors.js';

export const BACKUP_FORMAT = 'meu-salao-backup';
export const BACKUP_VERSION = 1;

/** Tabelas incluídas, em ordem segura de FK para inserção. */
export const BACKUP_TABLES = [
  'users',
  'clients',
  'professionals',
  'services',
  'package_templates',
  'package_items',
  'professional_services',
  'products',
  'stock_movements',
  'professional_schedules',
  'schedule_blocks',
  'salon_settings',
  'term_texts',
  'message_templates',
  'financial_categories',
  'promotions',
  'raffles',
  'appointments',
  'anamnesis_forms',
  'consents',
  'documents',
  'signatures',
  'beauty_records',
  'appointment_reviews',
  'gallery_photos',
  'gallery_likes',
  'financial_transactions',
  'client_packages',
  'package_usages',
  'appointment_fees',
  'commissions',
  'financial_payments',
  'promotion_redemptions',
  'raffle_entries',
  'notifications',
  'appointment_review_invites',
  'message_queue',
  'message_attempts',
  'promotion_announcements',
  'user_preferences',
  'discount_approvals',
  'audit_logs',
  'files',
] as const;

export const BACKUP_EXCLUDED_TABLES: Record<string, string> = {
  sessions: 'sessões revogáveis (hash de token): todos fazem login de novo após restaurar',
  password_resets: 'tokens de redefinição de senha (hash): pedidos antigos não valem após restaurar',
  push_subscriptions: 'chaves de inscrição push do aparelho: reativar o push após restaurar',
};

/** Colunas removidas do backup mesmo em tabelas incluídas. */
const REDACTED_COLUMNS: Record<string, string[]> = {
  users: ['password_hash'],
};

/** Auto-referências: inseridas como NULL e religadas depois. */
const SELF_REFERENCES: Record<string, string> = {
  documents: 'supersedes_id',
  financial_transactions: 'reversed_by_id',
};

type Row = Record<string, unknown>;

export interface BackupFile {
  format: string;
  version: number;
  generatedAt: string;
  manifest: {
    tables: Record<string, { rows: number; sha256: string }>;
    totalRows: number;
    sha256: string;
    excludedTables: Record<string, string>;
    redactedColumns: Record<string, string[]>;
  };
  tables: Record<string, Row[]>;
}

/** JSON canônico (chaves ordenadas) para checksum estável. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function sha256Of(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

async function queryRows(query: ReturnType<typeof sql>): Promise<Row[]> {
  const result = (await db.execute(query)) as unknown as { rows: Row[] };
  return result.rows;
}

/** Gera o backup completo a partir do banco atual. */
export async function createBackup(): Promise<BackupFile> {
  const tables: Record<string, Row[]> = {};
  const manifestTables: BackupFile['manifest']['tables'] = {};
  let totalRows = 0;
  for (const table of BACKUP_TABLES) {
    // Identificador vem da allowlist acima, nunca do cliente.
    const rows = await queryRows(sql`SELECT * FROM ${sql.identifier(table)} ORDER BY id`);
    const redacted = REDACTED_COLUMNS[table] ?? [];
    const clean = rows.map((row) => {
      const copy: Row = { ...row };
      for (const column of redacted) delete copy[column];
      return copy;
    });
    tables[table] = clean;
    manifestTables[table] = { rows: clean.length, sha256: sha256Of(clean) };
    totalRows += clean.length;
  }
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    generatedAt: new Date().toISOString(),
    manifest: {
      tables: manifestTables,
      totalRows,
      sha256: sha256Of(tables),
      excludedTables: BACKUP_EXCLUDED_TABLES,
      redactedColumns: REDACTED_COLUMNS,
    },
    tables,
  };
}

/** Valida formato/versão/checksums. Lança 400 em qualquer divergência. */
export function verifyBackup(input: unknown): BackupFile {
  if (!input || typeof input !== 'object') throw badRequest('Backup inválido: esperado um objeto JSON.');
  const backup = input as Partial<BackupFile>;
  if (backup.format !== BACKUP_FORMAT) {
    throw badRequest(`Backup inválido: format deve ser "${BACKUP_FORMAT}".`);
  }
  if (backup.version !== BACKUP_VERSION) {
    throw badRequest(`Versão de backup não suportada: ${String(backup.version)} (esperada ${BACKUP_VERSION}).`);
  }
  if (!backup.tables || typeof backup.tables !== 'object' || !backup.manifest) {
    throw badRequest('Backup inválido: faltam tables/manifest.');
  }
  for (const table of Object.keys(backup.tables)) {
    if (!(BACKUP_TABLES as readonly string[]).includes(table)) {
      throw badRequest(`Backup inválido: tabela desconhecida "${table}".`);
    }
  }
  // Tabelas da Fase 8 complementar: backup gerado antes delas não as
  // traz — restaura com essas tabelas vazias (checksum total confere
  // sobre o objeto como veio). Presentes, checksum é exigido igual.
  const optionalTables = new Set([
    'appointment_reviews',
    'appointment_review_invites',
    'gallery_photos',
    'gallery_likes',
    'package_templates',
    'package_items',
    'client_packages',
    'package_usages',
    'appointment_fees',
  ]);
  for (const table of BACKUP_TABLES) {
    const rows = backup.tables[table];
    if (!Array.isArray(rows)) {
      if (optionalTables.has(table) && rows === undefined) continue;
      throw badRequest(`Backup inválido: tabela "${table}" ausente.`);
    }
    const expected = backup.manifest.tables?.[table];
    if (!expected || expected.rows !== rows.length || expected.sha256 !== sha256Of(rows)) {
      throw badRequest(`Checksum não confere na tabela "${table}": arquivo adulterado ou truncado.`);
    }
    // Nenhum segredo pode vir dentro do arquivo.
    for (const row of rows) {
      if (row && typeof row === 'object' && 'password_hash' in row) {
        throw badRequest('Backup inválido: contém password_hash, que nunca faz parte do formato.');
      }
    }
  }
  if (backup.manifest.sha256 !== sha256Of(backup.tables)) {
    throw badRequest('Checksum total do backup não confere: arquivo adulterado ou truncado.');
  }
  return backup as BackupFile;
}

export interface RestoreResult {
  restoredTables: Record<string, number>;
  totalRows: number;
  /** Contas que mantiveram a senha atual (só a do admin que restaurou). */
  passwordsKept: number;
  /** Contas com senha aleatória: precisam redefinir. */
  passwordsResetRequired: number;
}

/**
 * Restaura em transação. Recusa (409) se o destino já tiver dados reais —
 * só banco recém-criado (seed: settings/catálogo/templates/categorias/
 * termos e no máximo 1 usuário, o admin de seed) é aceito. O seed é
 * substituído pelo conteúdo do backup dentro da mesma transação.
 */
export async function restoreBackup(
  backup: BackupFile,
  restoringAdmin: { id: number; email: string; passwordHash: string },
): Promise<RestoreResult> {
  // Senhas: só o admin que restaura (mesmo e-mail) mantém a atual.
  const userRows = backup.tables.users ?? [];
  let passwordsKept = 0;
  const preparedUsers: Row[] = [];
  for (const row of userRows) {
    const keep =
      typeof row.email === 'string' &&
      row.email.toLowerCase() === restoringAdmin.email.toLowerCase();
    if (keep) passwordsKept++;
    preparedUsers.push({
      ...row,
      password_hash: keep ? restoringAdmin.passwordHash : await hashPassword(randomToken()),
    });
  }

  const restoredTables: Record<string, number> = {};
  await db.transaction(async (tx) => {
    const countOf = async (table: string): Promise<number> => {
      const result = (await tx.execute(
        sql`SELECT count(*)::int AS total FROM ${sql.identifier(table)}`,
      )) as unknown as { rows: Array<{ total: number }> };
      return result.rows[0]?.total ?? 0;
    };
    // Destino precisa estar "vazio de verdade": qualquer dado de operação
    // ou mais de um usuário (além do admin de seed) recusa a restauração.
    const mustBeEmpty = [
      'clients', 'professionals', 'products', 'appointments', 'anamnesis_forms',
      'documents', 'financial_transactions', 'promotions', 'raffles',
      'message_queue', 'notifications', 'appointment_reviews', 'gallery_photos',
      'client_packages', 'appointment_fees',
    ];
    for (const table of mustBeEmpty) {
      if ((await countOf(table)) > 0) {
        throw conflict(
          `Restauração recusada: o banco de destino já tem dados em "${table}". ` +
            'Restaure apenas em um banco novo/vazio (nunca por cima da produção).',
        );
      }
    }
    if ((await countOf('users')) > 1) {
      throw conflict(
        'Restauração recusada: o banco de destino já tem usuários. ' +
          'Restaure apenas em um banco novo/vazio (nunca por cima da produção).',
      );
    }

    const allTables = [...BACKUP_TABLES, ...Object.keys(BACKUP_EXCLUDED_TABLES)];
    await tx.execute(
      sql`TRUNCATE TABLE ${sql.join(allTables.map((t) => sql.identifier(t)), sql`, `)} RESTART IDENTITY CASCADE`,
    );

    for (const table of BACKUP_TABLES) {
      const sourceRows = table === 'users' ? preparedUsers : (backup.tables[table] ?? []);
      const selfRef = SELF_REFERENCES[table];
      const rows = selfRef
        ? sourceRows.map((row) => ({ ...row, [selfRef]: null }))
        : sourceRows;
      // Inserção em lotes: backup grande não vira um único jsonb
      // gigante na memória do banco (PGlite/Neon).
      for (let i = 0; i < rows.length; i += 50) {
        const chunk = rows.slice(i, i + 50);
        await tx.execute(
          sql`INSERT INTO ${sql.identifier(table)}
              SELECT * FROM jsonb_populate_recordset(NULL::${sql.identifier(table)}, ${JSON.stringify(chunk)}::jsonb)`,
        );
      }
      restoredTables[table] = rows.length;
    }
    // Religa auto-referências (supersedes_id / reversed_by_id).
    for (const [table, column] of Object.entries(SELF_REFERENCES)) {
      for (const row of backup.tables[table] ?? []) {
        if (row[column] != null && row.id != null) {
          await tx.execute(
            sql`UPDATE ${sql.identifier(table)} SET ${sql.identifier(column)} = ${row[column]}
                WHERE id = ${row.id}`,
          );
        }
      }
    }
    // Sequências seriais acompanham os IDs restaurados.
    for (const table of BACKUP_TABLES) {
      // salon_settings.id não é serial: pg_get_serial_sequence volta NULL.
      await tx.execute(
        sql`SELECT CASE WHEN pg_get_serial_sequence(${table}, 'id') IS NOT NULL
              THEN setval(pg_get_serial_sequence(${table}, 'id'),
                COALESCE((SELECT MAX(id) FROM ${sql.identifier(table)}), 1),
                (SELECT MAX(id) IS NOT NULL FROM ${sql.identifier(table)}))::text
              END`,
      );
    }
  });

  return {
    restoredTables,
    totalRows: Object.values(restoredTables).reduce((a, b) => a + b, 0),
    passwordsKept,
    passwordsResetRequired: userRows.length - passwordsKept,
  };
}
