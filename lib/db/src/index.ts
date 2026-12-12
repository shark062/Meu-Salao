/**
 * Banco de dados do "Meu Salão": pool `pg`, Drizzle, migrations idempotentes
 * no boot (SQL bruto) e seed inicial.
 *
 * Ordem de boot esperada no servidor: runMigrations() -> seedInitialData()
 * -> ensureSeedAdmin(...) (se houver credenciais de seed configuradas).
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import { and, eq, sql } from 'drizzle-orm';
import pg from 'pg';

import * as schema from './schema/index.js';
import {
  DEFAULT_OPENING_HOURS,
  financialCategoriesTable,
  messageTemplatesTable,
  salonSettingsTable,
  servicesTable,
  termTextsTable,
  usersTable,
} from './schema/index.js';

export * from './schema/index.js';

const connectionString = process.env.NEON_DATABASE_URL ?? process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error(
    'Banco de dados não configurado: defina NEON_DATABASE_URL ou DATABASE_URL.',
  );
}

/**
 * SSL fora de localhost COM verificação de certificado.
 * `sslmode=disable` só é aceito fora de produção; host interno do
 * Render (sem domínio, rede privada) não usa TLS. URL inválida em
 * produção falha fechada em vez de cair para conexão plana.
 */
function sslConfig(url: string): pg.PoolConfig['ssl'] {
  const isProd = process.env.NODE_ENV === 'production';
  let parsed: URL;
  try { parsed = new URL(url); } catch {
    if (isProd) throw new Error('DATABASE_URL inválida em produção.');
    return undefined;
  }
  const host = parsed.hostname;
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return undefined;
  if (!host.includes('.')) return undefined; // hostname interno (Render)
  if (parsed.searchParams.get('sslmode') === 'disable') {
    if (isProd) throw new Error('sslmode=disable não é permitido em produção.');
    return undefined;
  }
  return { rejectUnauthorized: true };
}

export const pool = new pg.Pool({
  connectionString,
  ssl: sslConfig(connectionString),
  max: Number(process.env.PG_POOL_MAX || 10),
  // Performance/robustez: mantém a conexão viva (evita reabrir TLS a cada
  // rajada) e não deixa requisição pendurada sem teto se o banco sumir.
  keepAlive: true,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});

export const db = drizzle(pool, { schema });

export type Db = typeof db;

// ---------------------------------------------------------------------------
// Migrations idempotentes (espelham lib/db/src/schema/index.ts)
// ---------------------------------------------------------------------------

const MIGRATIONS_SQL = /* sql */ `
CREATE TABLE IF NOT EXISTS users (
  id serial PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'client',
  phone text,
  whatsapp text,
  birth_date date,
  avatar_url text,
  is_active boolean NOT NULL DEFAULT true,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS users_role_idx ON users (role);

CREATE TABLE IF NOT EXISTS sessions (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  user_agent text,
  ip text,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS password_resets (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS password_resets_user_id_idx ON password_resets (user_id);

CREATE TABLE IF NOT EXISTS clients (
  id serial PRIMARY KEY,
  user_id integer UNIQUE REFERENCES users (id) ON DELETE SET NULL,
  name text NOT NULL,
  birth_date date,
  phone text,
  whatsapp text,
  email text,
  cpf text,
  rg text,
  address text,
  cep text,
  city text,
  state text,
  occupation text,
  referred_by text,
  preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS clients_name_idx ON clients (name);
CREATE INDEX IF NOT EXISTS clients_email_idx ON clients (email);
CREATE INDEX IF NOT EXISTS clients_whatsapp_idx ON clients (whatsapp);
CREATE INDEX IF NOT EXISTS clients_birth_date_idx ON clients (birth_date);

-- Vínculo conta nova ↔ ficha pré-cadastrada só com verificação de
-- e-mail ou confirmação do admin (auditoria 2026-12-12, A1).
CREATE TABLE IF NOT EXISTS client_link_requests (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  client_id integer NOT NULL REFERENCES clients (id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending',
  expires_at timestamptz NOT NULL,
  resolved_at timestamptz,
  resolved_by integer REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS client_link_requests_user_idx ON client_link_requests (user_id);
CREATE INDEX IF NOT EXISTS client_link_requests_client_idx ON client_link_requests (client_id);
CREATE INDEX IF NOT EXISTS client_link_requests_status_idx ON client_link_requests (status);
-- Confirmação automática por código curto (2026-12-12): colunas novas
-- em instalações que já têm a tabela.
ALTER TABLE client_link_requests ADD COLUMN IF NOT EXISTS code_hash text;
ALTER TABLE client_link_requests ADD COLUMN IF NOT EXISTS code_expires_at timestamptz;
ALTER TABLE client_link_requests ADD COLUMN IF NOT EXISTS code_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE client_link_requests ADD COLUMN IF NOT EXISTS code_sent_at timestamptz;

CREATE TABLE IF NOT EXISTS professionals (
  id serial PRIMARY KEY,
  user_id integer UNIQUE REFERENCES users (id) ON DELETE SET NULL,
  name text NOT NULL,
  photo_url text,
  phone text,
  specialties text,
  commission_percent numeric(5, 2),
  is_active boolean NOT NULL DEFAULT true,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS professionals_is_active_idx ON professionals (is_active);

CREATE TABLE IF NOT EXISTS services (
  id serial PRIMARY KEY,
  name text NOT NULL,
  description text,
  category text,
  photo_url text,
  price_cents integer,
  duration_minutes integer NOT NULL,
  buffer_minutes integer NOT NULL DEFAULT 0,
  commission_percent numeric(5, 2),
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT services_duration_positive CHECK (duration_minutes > 0)
);
CREATE INDEX IF NOT EXISTS services_is_active_sort_idx ON services (is_active, sort_order);

CREATE TABLE IF NOT EXISTS professional_services (
  id serial PRIMARY KEY,
  professional_id integer NOT NULL REFERENCES professionals (id) ON DELETE CASCADE,
  service_id integer NOT NULL REFERENCES services (id) ON DELETE CASCADE,
  price_cents integer,
  commission_percent numeric(5, 2),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT professional_services_professional_service_unique
    UNIQUE (professional_id, service_id)
);
CREATE INDEX IF NOT EXISTS professional_services_service_id_idx
  ON professional_services (service_id);

CREATE TABLE IF NOT EXISTS products (
  id serial PRIMARY KEY,
  name text NOT NULL,
  image_url text,
  description text,
  category text,
  cost_cents integer,
  price_cents integer,
  stock_quantity integer NOT NULL DEFAULT 0,
  min_stock integer NOT NULL DEFAULT 0,
  supplier text,
  internal_code text UNIQUE,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS products_category_idx ON products (category);
CREATE INDEX IF NOT EXISTS products_is_active_idx ON products (is_active);

CREATE TABLE IF NOT EXISTS stock_movements (
  id serial PRIMARY KEY,
  product_id integer NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  kind text NOT NULL,
  quantity integer NOT NULL,
  reason text,
  created_by integer REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stock_movements_product_id_idx ON stock_movements (product_id);
CREATE INDEX IF NOT EXISTS stock_movements_created_by_idx ON stock_movements (created_by);
-- Performance: custo de produtos vendidos filtra kind='venda' + período.
CREATE INDEX IF NOT EXISTS stock_movements_kind_created_idx
  ON stock_movements (kind, created_at);

CREATE TABLE IF NOT EXISTS professional_schedules (
  id serial PRIMARY KEY,
  professional_id integer NOT NULL REFERENCES professionals (id) ON DELETE CASCADE,
  weekday integer NOT NULL,
  start_time text NOT NULL,
  end_time text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT professional_schedules_weekday_range CHECK (weekday BETWEEN 0 AND 6)
);
CREATE INDEX IF NOT EXISTS professional_schedules_professional_weekday_idx
  ON professional_schedules (professional_id, weekday);

CREATE TABLE IF NOT EXISTS schedule_blocks (
  id serial PRIMARY KEY,
  professional_id integer REFERENCES professionals (id) ON DELETE CASCADE,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  reason text,
  kind text NOT NULL DEFAULT 'bloqueio',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS schedule_blocks_professional_starts_idx
  ON schedule_blocks (professional_id, starts_at);
CREATE INDEX IF NOT EXISTS schedule_blocks_starts_ends_idx
  ON schedule_blocks (starts_at, ends_at);

CREATE TABLE IF NOT EXISTS appointments (
  id serial PRIMARY KEY,
  client_id integer NOT NULL REFERENCES clients (id) ON DELETE RESTRICT,
  professional_id integer NOT NULL REFERENCES professionals (id) ON DELETE RESTRICT,
  service_id integer NOT NULL REFERENCES services (id) ON DELETE RESTRICT,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'aguardando_confirmacao',
  price_cents integer,
  discount_cents integer NOT NULL DEFAULT 0,
  duration_minutes integer,
  buffer_minutes integer NOT NULL DEFAULT 0,
  late_minutes integer,
  source text NOT NULL DEFAULT 'cliente',
  notes text,
  cancel_reason text,
  created_by integer REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS appointments_professional_starts_idx
  ON appointments (professional_id, starts_at);
CREATE INDEX IF NOT EXISTS appointments_client_starts_idx
  ON appointments (client_id, starts_at);
CREATE INDEX IF NOT EXISTS appointments_status_starts_idx
  ON appointments (status, starts_at);
CREATE INDEX IF NOT EXISTS appointments_service_id_idx ON appointments (service_id);
-- Performance: agenda geral por período sem filtro de profissional/status
-- (os índices compostos acima não têm starts_at como 1ª coluna).
CREATE INDEX IF NOT EXISTS appointments_starts_at_idx ON appointments (starts_at);
`;

const MIGRATIONS_SQL_PART_2 = /* sql */ `
CREATE TABLE IF NOT EXISTS anamnesis_forms (
  id serial PRIMARY KEY,
  client_id integer NOT NULL REFERENCES clients (id) ON DELETE CASCADE,
  appointment_id integer REFERENCES appointments (id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1,
  answers jsonb NOT NULL DEFAULT '{}'::jsonb,
  nail_conditions jsonb NOT NULL DEFAULT '{}'::jsonb,
  technique jsonb,
  status text NOT NULL DEFAULT 'rascunho',
  signed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS anamnesis_forms_client_id_idx ON anamnesis_forms (client_id);
CREATE INDEX IF NOT EXISTS anamnesis_forms_appointment_id_idx
  ON anamnesis_forms (appointment_id);

CREATE TABLE IF NOT EXISTS consents (
  id serial PRIMARY KEY,
  client_id integer NOT NULL REFERENCES clients (id) ON DELETE CASCADE,
  anamnesis_id integer REFERENCES anamnesis_forms (id) ON DELETE CASCADE,
  kind text NOT NULL,
  granted boolean NOT NULL DEFAULT false,
  term_version text,
  granted_at timestamptz,
  revoked_at timestamptz,
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS consents_client_kind_idx ON consents (client_id, kind);
CREATE INDEX IF NOT EXISTS consents_anamnesis_id_idx ON consents (anamnesis_id);

CREATE TABLE IF NOT EXISTS documents (
  id serial PRIMARY KEY,
  public_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  client_id integer NOT NULL REFERENCES clients (id) ON DELETE CASCADE,
  appointment_id integer REFERENCES appointments (id) ON DELETE SET NULL,
  anamnesis_id integer REFERENCES anamnesis_forms (id) ON DELETE SET NULL,
  kind text NOT NULL,
  title text NOT NULL,
  content jsonb NOT NULL DEFAULT '{}'::jsonb,
  pdf_url text,
  integrity_hash text,
  version integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'rascunho',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS documents_client_id_idx ON documents (client_id);
CREATE INDEX IF NOT EXISTS documents_appointment_id_idx ON documents (appointment_id);
CREATE INDEX IF NOT EXISTS documents_anamnesis_id_idx ON documents (anamnesis_id);
CREATE INDEX IF NOT EXISTS documents_status_idx ON documents (status);

CREATE TABLE IF NOT EXISTS signatures (
  id serial PRIMARY KEY,
  document_id integer NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  signer_user_id integer NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  signer_role text NOT NULL,
  signature_image text NOT NULL,
  signed_at timestamptz NOT NULL DEFAULT now(),
  ip text,
  user_agent text,
  term_version text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS signatures_document_id_idx ON signatures (document_id);
CREATE INDEX IF NOT EXISTS signatures_signer_user_id_idx ON signatures (signer_user_id);

CREATE TABLE IF NOT EXISTS beauty_records (
  id serial PRIMARY KEY,
  client_id integer NOT NULL REFERENCES clients (id) ON DELETE CASCADE,
  appointment_id integer REFERENCES appointments (id) ON DELETE SET NULL,
  professional_id integer REFERENCES professionals (id) ON DELETE SET NULL,
  kind text,
  title text,
  description text,
  products_used jsonb NOT NULL DEFAULT '[]'::jsonb,
  photos jsonb NOT NULL DEFAULT '[]'::jsonb,
  next_maintenance_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS beauty_records_client_id_idx ON beauty_records (client_id);
CREATE INDEX IF NOT EXISTS beauty_records_appointment_id_idx
  ON beauty_records (appointment_id);
CREATE INDEX IF NOT EXISTS beauty_records_next_maintenance_idx
  ON beauty_records (next_maintenance_date);

CREATE TABLE IF NOT EXISTS financial_transactions (
  id serial PRIMARY KEY,
  kind text NOT NULL,
  category text,
  description text,
  amount_cents integer NOT NULL,
  payment_method text,
  status text NOT NULL DEFAULT 'pendente',
  due_date date,
  paid_at timestamptz,
  appointment_id integer REFERENCES appointments (id) ON DELETE SET NULL,
  product_id integer REFERENCES products (id) ON DELETE SET NULL,
  client_id integer REFERENCES clients (id) ON DELETE SET NULL,
  professional_id integer REFERENCES professionals (id) ON DELETE SET NULL,
  created_by integer REFERENCES users (id) ON DELETE SET NULL,
  reversed_by_id integer REFERENCES financial_transactions (id) ON DELETE SET NULL,
  reversal_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT financial_transactions_amount_positive CHECK (amount_cents > 0)
);
CREATE INDEX IF NOT EXISTS financial_transactions_kind_status_idx
  ON financial_transactions (kind, status);
CREATE INDEX IF NOT EXISTS financial_transactions_due_date_idx
  ON financial_transactions (due_date);
CREATE INDEX IF NOT EXISTS financial_transactions_paid_at_idx
  ON financial_transactions (paid_at);
CREATE INDEX IF NOT EXISTS financial_transactions_appointment_id_idx
  ON financial_transactions (appointment_id);
CREATE INDEX IF NOT EXISTS financial_transactions_client_id_idx
  ON financial_transactions (client_id);
CREATE INDEX IF NOT EXISTS financial_transactions_professional_id_idx
  ON financial_transactions (professional_id);
-- Performance: faturamento por período filtra created_at (summary/charts).
CREATE INDEX IF NOT EXISTS financial_transactions_created_at_idx
  ON financial_transactions (created_at);

CREATE TABLE IF NOT EXISTS commissions (
  id serial PRIMARY KEY,
  professional_id integer NOT NULL REFERENCES professionals (id) ON DELETE RESTRICT,
  appointment_id integer REFERENCES appointments (id) ON DELETE SET NULL,
  financial_transaction_id integer
    REFERENCES financial_transactions (id) ON DELETE SET NULL,
  base_cents integer NOT NULL,
  percent numeric(5, 2) NOT NULL,
  amount_cents integer NOT NULL,
  status text NOT NULL DEFAULT 'pendente',
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS commissions_professional_status_idx
  ON commissions (professional_id, status);
CREATE INDEX IF NOT EXISTS commissions_appointment_id_idx ON commissions (appointment_id);
CREATE INDEX IF NOT EXISTS commissions_financial_transaction_id_idx
  ON commissions (financial_transaction_id);
-- Performance: summary filtra comissões por created_at/paid_at do período.
CREATE INDEX IF NOT EXISTS commissions_created_at_idx ON commissions (created_at);
CREATE INDEX IF NOT EXISTS commissions_paid_at_idx ON commissions (paid_at);

CREATE TABLE IF NOT EXISTS promotions (
  id serial PRIMARY KEY,
  name text NOT NULL,
  description text,
  image_url text,
  discount_kind text NOT NULL,
  discount_value integer NOT NULL,
  service_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  starts_at timestamptz,
  ends_at timestamptz,
  max_uses integer,
  max_uses_per_client integer,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS promotions_is_active_idx ON promotions (is_active);

CREATE TABLE IF NOT EXISTS promotion_redemptions (
  id serial PRIMARY KEY,
  promotion_id integer NOT NULL REFERENCES promotions (id) ON DELETE CASCADE,
  client_id integer NOT NULL REFERENCES clients (id) ON DELETE CASCADE,
  appointment_id integer REFERENCES appointments (id) ON DELETE SET NULL,
  discount_cents integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS promotion_redemptions_promotion_client_idx
  ON promotion_redemptions (promotion_id, client_id);
CREATE INDEX IF NOT EXISTS promotion_redemptions_appointment_id_idx
  ON promotion_redemptions (appointment_id);

CREATE TABLE IF NOT EXISTS raffles (
  id serial PRIMARY KEY,
  name text NOT NULL,
  description text,
  prize text,
  image_url text,
  rules text,
  starts_at timestamptz,
  ends_at timestamptz,
  draw_at timestamptz,
  status text NOT NULL DEFAULT 'rascunho',
  winner_client_id integer REFERENCES clients (id) ON DELETE SET NULL,
  result_notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS raffles_status_idx ON raffles (status);

CREATE TABLE IF NOT EXISTS raffle_entries (
  id serial PRIMARY KEY,
  raffle_id integer NOT NULL REFERENCES raffles (id) ON DELETE CASCADE,
  client_id integer NOT NULL REFERENCES clients (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT raffle_entries_raffle_client_unique UNIQUE (raffle_id, client_id)
);
CREATE INDEX IF NOT EXISTS raffle_entries_client_id_idx ON raffle_entries (client_id);

CREATE TABLE IF NOT EXISTS notifications (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind text NOT NULL,
  title text NOT NULL,
  body text,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_user_read_created_idx
  ON notifications (user_id, read_at, created_at);

CREATE TABLE IF NOT EXISTS message_queue (
  id serial PRIMARY KEY,
  channel text NOT NULL,
  recipient text NOT NULL,
  template_key text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  body text,
  status text NOT NULL DEFAULT 'pendente',
  scheduled_at timestamptz,
  sent_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  dedupe_key text UNIQUE,
  appointment_id integer REFERENCES appointments (id) ON DELETE SET NULL,
  client_id integer REFERENCES clients (id) ON DELETE SET NULL,
  provider_message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS message_queue_status_scheduled_idx
  ON message_queue (status, scheduled_at);
CREATE INDEX IF NOT EXISTS message_queue_appointment_id_idx
  ON message_queue (appointment_id);
CREATE INDEX IF NOT EXISTS message_queue_client_id_idx ON message_queue (client_id);

CREATE TABLE IF NOT EXISTS message_templates (
  id serial PRIMARY KEY,
  key text NOT NULL UNIQUE,
  channel text NOT NULL DEFAULT 'whatsapp',
  name text NOT NULL,
  body text NOT NULL,
  variables jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS salon_settings (
  id integer PRIMARY KEY DEFAULT 1,
  salon_name text NOT NULL DEFAULT 'Erides Souza Estúdio',
  logo_url text,
  address text,
  phone text,
  whatsapp text,
  email text,
  opening_hours jsonb NOT NULL DEFAULT '{}'::jsonb,
  cancellation_policy text,
  late_policy text,
  tolerance_minutes integer NOT NULL DEFAULT 15,
  cancel_min_hours integer NOT NULL DEFAULT 2,
  reschedule_min_hours integer NOT NULL DEFAULT 2,
  slot_step_minutes integer NOT NULL DEFAULT 30,
  booking_advance_days integer NOT NULL DEFAULT 60,
  auto_confirm boolean NOT NULL DEFAULT false,
  min_booking_lead_minutes integer NOT NULL DEFAULT 60,
  payment_methods jsonb NOT NULL DEFAULT '[]'::jsonb,
  official_theme jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_preferences (
  id serial PRIMARY KEY,
  user_id integer NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  theme jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id serial PRIMARY KEY,
  user_id integer REFERENCES users (id) ON DELETE SET NULL,
  action text NOT NULL,
  entity text,
  entity_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_logs_user_created_idx ON audit_logs (user_id, created_at);
CREATE INDEX IF NOT EXISTS audit_logs_entity_idx ON audit_logs (entity, entity_id);

CREATE TABLE IF NOT EXISTS discount_approvals (
  id serial PRIMARY KEY,
  client_id integer NOT NULL REFERENCES clients (id) ON DELETE CASCADE,
  professional_id integer REFERENCES professionals (id) ON DELETE SET NULL,
  appointment_id integer REFERENCES appointments (id) ON DELETE SET NULL,
  reason text,
  original_cents integer NOT NULL,
  discount_cents integer NOT NULL,
  final_cents integer NOT NULL,
  status text NOT NULL DEFAULT 'pendente',
  decided_by integer REFERENCES users (id) ON DELETE SET NULL,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS discount_approvals_status_idx ON discount_approvals (status);
CREATE INDEX IF NOT EXISTS discount_approvals_client_id_idx
  ON discount_approvals (client_id);
CREATE INDEX IF NOT EXISTS discount_approvals_appointment_id_idx
  ON discount_approvals (appointment_id);

CREATE TABLE IF NOT EXISTS files (
  id serial PRIMARY KEY,
  owner_user_id integer REFERENCES users (id) ON DELETE SET NULL,
  kind text NOT NULL,
  url text NOT NULL,
  mime_type text,
  size_bytes bigint,
  original_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS files_owner_user_id_idx ON files (owner_user_id);

-- Evolução idempotente para bancos criados por versões anteriores do schema:
-- colunas novas entram com ADD COLUMN IF NOT EXISTS (sem efeito em banco novo).
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
ALTER TABLE services ADD COLUMN IF NOT EXISTS category text;
ALTER TABLE services ADD COLUMN IF NOT EXISTS buffer_minutes integer NOT NULL DEFAULT 0;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS discount_cents integer NOT NULL DEFAULT 0;
ALTER TABLE message_queue ADD COLUMN IF NOT EXISTS provider_message_id text;
ALTER TABLE salon_settings ADD COLUMN IF NOT EXISTS official_theme jsonb;
-- Fase 4 (agendamento inteligente): políticas do salão + snapshots do agendamento.
ALTER TABLE salon_settings ADD COLUMN IF NOT EXISTS cancel_min_hours integer NOT NULL DEFAULT 2;
ALTER TABLE salon_settings ADD COLUMN IF NOT EXISTS reschedule_min_hours integer NOT NULL DEFAULT 2;
ALTER TABLE salon_settings ADD COLUMN IF NOT EXISTS slot_step_minutes integer NOT NULL DEFAULT 30;
ALTER TABLE salon_settings ADD COLUMN IF NOT EXISTS booking_advance_days integer NOT NULL DEFAULT 60;
ALTER TABLE salon_settings ADD COLUMN IF NOT EXISTS auto_confirm boolean NOT NULL DEFAULT false;
ALTER TABLE salon_settings ADD COLUMN IF NOT EXISTS min_booking_lead_minutes integer NOT NULL DEFAULT 60;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS duration_minutes integer;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS buffer_minutes integer NOT NULL DEFAULT 0;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS late_minutes integer;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'cliente';
-- Fase 5 (anamnese e documentos): termos versionados, PDF final no banco,
-- versionamento de documentos, hash/nome nas assinaturas e validade da ficha.
CREATE TABLE IF NOT EXISTS term_texts (
  id serial PRIMARY KEY,
  kind text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  title text NOT NULL,
  body text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_by integer REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT term_texts_kind_version_unique UNIQUE (kind, version)
);
CREATE INDEX IF NOT EXISTS term_texts_kind_active_idx ON term_texts (kind, is_active);
ALTER TABLE documents ADD COLUMN IF NOT EXISTS pdf_data text;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS supersedes_id integer REFERENCES documents (id) ON DELETE SET NULL;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS finalized_at timestamptz;
ALTER TABLE signatures ADD COLUMN IF NOT EXISTS content_hash text;
ALTER TABLE signatures ADD COLUMN IF NOT EXISTS signer_name text;
ALTER TABLE salon_settings ADD COLUMN IF NOT EXISTS anamnesis_validity_months integer NOT NULL DEFAULT 12;
`;


const MIGRATIONS_SQL_PART_3 = /* sql */ `
-- Fase 6 (financeiro): categorias configuráveis, baixas (caixa), comissão
-- fixa/percentual com precedência e conclusão carimbada no agendamento.
CREATE TABLE IF NOT EXISTS financial_categories (
  id serial PRIMARY KEY,
  kind text NOT NULL,
  name text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  is_system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT financial_categories_kind_name_unique UNIQUE (kind, name)
);
CREATE INDEX IF NOT EXISTS financial_categories_kind_active_idx
  ON financial_categories (kind, is_active);

CREATE TABLE IF NOT EXISTS financial_payments (
  id serial PRIMARY KEY,
  transaction_id integer NOT NULL
    REFERENCES financial_transactions (id) ON DELETE CASCADE,
  amount_cents integer NOT NULL,
  payment_method text NOT NULL DEFAULT 'outro',
  paid_at timestamptz NOT NULL DEFAULT now(),
  created_by integer REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT financial_payments_amount_positive CHECK (amount_cents > 0)
);
CREATE INDEX IF NOT EXISTS financial_payments_transaction_id_idx
  ON financial_payments (transaction_id);
CREATE INDEX IF NOT EXISTS financial_payments_paid_at_idx
  ON financial_payments (paid_at);

ALTER TABLE financial_transactions
  ADD COLUMN IF NOT EXISTS paid_amount_cents integer NOT NULL DEFAULT 0;
ALTER TABLE financial_transactions
  ADD COLUMN IF NOT EXISTS is_reversal boolean NOT NULL DEFAULT false;
ALTER TABLE professionals ADD COLUMN IF NOT EXISTS commission_fixed_cents integer;
ALTER TABLE services ADD COLUMN IF NOT EXISTS commission_fixed_cents integer;
ALTER TABLE professional_services
  ADD COLUMN IF NOT EXISTS commission_fixed_cents integer;
ALTER TABLE commissions ADD COLUMN IF NOT EXISTS rule_kind text NOT NULL DEFAULT 'percentual';
ALTER TABLE commissions ADD COLUMN IF NOT EXISTS fixed_cents integer;
-- Comissão fixa não tem percentual: percent deixa de ser NOT NULL.
ALTER TABLE commissions ALTER COLUMN percent DROP NOT NULL;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS completed_at timestamptz;
-- Performance: financeiro/relatórios filtram concluídos por completed_at.
CREATE INDEX IF NOT EXISTS appointments_status_completed_idx
  ON appointments (status, completed_at);
ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS unit_cost_cents integer;

-- Categorias legadas em texto livre -> nomes do cadastro da Fase 6.
UPDATE financial_transactions SET category = 'Serviços' WHERE category = 'serviço';
UPDATE financial_transactions SET category = 'Produtos' WHERE category = 'produto';

-- Conclusão legada: carimba com o updated_at conhecido (só onde falta).
UPDATE appointments SET completed_at = updated_at
 WHERE status = 'concluido' AND completed_at IS NULL;

-- Backfill de caixa legado (idempotente): lançamento já recebido/pago (ou
-- estornado que tinha sido quitado) sem nenhuma baixa ganha a baixa integral
-- na data de pagamento conhecida. Rodar de novo não duplica (NOT EXISTS).
INSERT INTO financial_payments (transaction_id, amount_cents, payment_method, paid_at, created_by)
SELECT t.id, t.amount_cents, COALESCE(t.payment_method, 'outro'),
       COALESCE(t.paid_at, t.created_at), t.created_by
  FROM financial_transactions t
 WHERE t.status IN ('recebido', 'pago', 'estornado')
   AND t.paid_at IS NOT NULL
   AND NOT EXISTS (
     SELECT 1 FROM financial_payments p WHERE p.transaction_id = t.id
   );
-- paid_amount acompanha as baixas existentes onde ainda está zerado.
UPDATE financial_transactions t
   SET paid_amount_cents = sub.total
  FROM (
    SELECT transaction_id, SUM(amount_cents)::integer AS total
      FROM financial_payments GROUP BY transaction_id
  ) sub
 WHERE sub.transaction_id = t.id AND t.paid_amount_cents = 0;
`;


const MIGRATIONS_SQL_PART_4 = /* sql */ `
-- Fase 7 (automações/fila + contrato de campanhas): espelha o schema.
ALTER TABLE salon_settings
  ADD COLUMN IF NOT EXISTS automation_settings jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE user_preferences
  ADD COLUMN IF NOT EXISTS notification_preferences jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE message_templates ADD COLUMN IF NOT EXISTS subject text;
ALTER TABLE message_templates ADD COLUMN IF NOT EXISTS provider_template_name text;
ALTER TABLE message_templates
  ADD COLUMN IF NOT EXISTS provider_template_language text NOT NULL DEFAULT 'pt_BR';

ALTER TABLE message_queue ADD COLUMN IF NOT EXISTS subject text;
ALTER TABLE message_queue
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'transacional';
ALTER TABLE message_queue ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz;
ALTER TABLE message_queue
  ADD COLUMN IF NOT EXISTS max_attempts integer NOT NULL DEFAULT 5;
ALTER TABLE message_queue ADD COLUMN IF NOT EXISTS locked_at timestamptz;
ALTER TABLE message_queue ADD COLUMN IF NOT EXISTS locked_by text;
CREATE INDEX IF NOT EXISTS message_queue_status_next_attempt_idx
  ON message_queue (status, next_attempt_at);
CREATE INDEX IF NOT EXISTS message_queue_category_status_idx
  ON message_queue (category, status);

CREATE TABLE IF NOT EXISTS message_attempts (
  id serial PRIMARY KEY,
  message_id integer NOT NULL REFERENCES message_queue (id) ON DELETE CASCADE,
  attempt_number integer NOT NULL,
  status text NOT NULL,
  provider_message_id text,
  error text,
  response jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS message_attempts_message_id_idx
  ON message_attempts (message_id);
CREATE INDEX IF NOT EXISTS message_attempts_status_idx ON message_attempts (status);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent text,
  is_active boolean NOT NULL DEFAULT true,
  last_success_at timestamptz,
  last_failure_at timestamptz,
  failure_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_subscriptions_user_active_idx
  ON push_subscriptions (user_id, is_active);

-- Promoção/desconto no agendamento (snapshot de origem).
ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS promotion_id integer
    REFERENCES promotions (id) ON DELETE SET NULL;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS discount_source text;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS discount_label text;
ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS discount_details jsonb NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS appointments_promotion_id_idx
  ON appointments (promotion_id);

ALTER TABLE promotion_redemptions
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'reservada';
CREATE INDEX IF NOT EXISTS promotion_redemptions_status_idx
  ON promotion_redemptions (status);
CREATE UNIQUE INDEX IF NOT EXISTS promotion_redemptions_appointment_unique
  ON promotion_redemptions (appointment_id) WHERE appointment_id IS NOT NULL;

ALTER TABLE discount_approvals
  ADD COLUMN IF NOT EXISTS requested_by integer
    REFERENCES users (id) ON DELETE SET NULL;
ALTER TABLE discount_approvals ADD COLUMN IF NOT EXISTS decision_reason text;
CREATE INDEX IF NOT EXISTS discount_approvals_requested_by_idx
  ON discount_approvals (requested_by);

-- Auditoria do sorteio: semente + snapshot/hash dos participantes.
ALTER TABLE raffles ADD COLUMN IF NOT EXISTS draw_seed text;
ALTER TABLE raffles
  ADD COLUMN IF NOT EXISTS participants_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE raffles ADD COLUMN IF NOT EXISTS participants_hash text;
ALTER TABLE raffles ADD COLUMN IF NOT EXISTS drawn_at timestamptz;

-- Fase 8: anúncio imediato de promoção (dedupe promoção+cliente+canal).
CREATE TABLE IF NOT EXISTS promotion_announcements (
  id serial PRIMARY KEY,
  promotion_id integer NOT NULL REFERENCES promotions (id) ON DELETE CASCADE,
  client_id integer NOT NULL REFERENCES clients (id) ON DELETE CASCADE,
  channel text NOT NULL,
  notification_id integer REFERENCES notifications (id) ON DELETE SET NULL,
  message_id integer REFERENCES message_queue (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT promotion_announcements_promotion_client_channel_unique
    UNIQUE (promotion_id, client_id, channel)
);
CREATE INDEX IF NOT EXISTS promotion_announcements_client_id_idx
  ON promotion_announcements (client_id);

-- Fase 8: convite de foto de perfil dispensado (persistente por conta).
ALTER TABLE user_preferences
  ADD COLUMN IF NOT EXISTS avatar_prompt_dismissed_at timestamptz;
`;

const MIGRATIONS_SQL_PART_5 = /* sql */ `
-- Fase 8 complementar: satisfação pós-atendimento + galeria de trabalhos.
-- Espelha lib/db/src/schema/index.ts (appointment_reviews,
-- appointment_review_invites, gallery_photos, gallery_likes).
CREATE TABLE IF NOT EXISTS appointment_reviews (
  id serial PRIMARY KEY,
  appointment_id integer NOT NULL UNIQUE
    REFERENCES appointments (id) ON DELETE CASCADE,
  client_id integer NOT NULL REFERENCES clients (id) ON DELETE CASCADE,
  professional_id integer NOT NULL REFERENCES professionals (id) ON DELETE RESTRICT,
  service_id integer NOT NULL REFERENCES services (id) ON DELETE RESTRICT,
  rating integer NOT NULL,
  comment text,
  publish_consent boolean NOT NULL DEFAULT false,
  publish_identity text,
  published boolean NOT NULL DEFAULT false,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT appointment_reviews_rating_range CHECK (rating BETWEEN 1 AND 5)
);
CREATE INDEX IF NOT EXISTS appointment_reviews_client_id_idx
  ON appointment_reviews (client_id);
CREATE INDEX IF NOT EXISTS appointment_reviews_professional_id_idx
  ON appointment_reviews (professional_id);
CREATE INDEX IF NOT EXISTS appointment_reviews_service_id_idx
  ON appointment_reviews (service_id);
CREATE INDEX IF NOT EXISTS appointment_reviews_published_created_idx
  ON appointment_reviews (published, created_at);

CREATE TABLE IF NOT EXISTS appointment_review_invites (
  id serial PRIMARY KEY,
  appointment_id integer NOT NULL UNIQUE
    REFERENCES appointments (id) ON DELETE CASCADE,
  client_id integer NOT NULL REFERENCES clients (id) ON DELETE CASCADE,
  notification_id integer REFERENCES notifications (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS appointment_review_invites_client_id_idx
  ON appointment_review_invites (client_id);

CREATE TABLE IF NOT EXISTS gallery_photos (
  id serial PRIMARY KEY,
  service_id integer NOT NULL REFERENCES services (id) ON DELETE RESTRICT,
  professional_id integer NOT NULL REFERENCES professionals (id) ON DELETE RESTRICT,
  appointment_id integer REFERENCES appointments (id) ON DELETE SET NULL,
  client_id integer REFERENCES clients (id) ON DELETE SET NULL,
  image_url text NOT NULL,
  caption text,
  shape text,
  color text,
  technique text,
  status text NOT NULL DEFAULT 'pending',
  no_identifiable_client boolean NOT NULL DEFAULT false,
  created_by integer REFERENCES users (id) ON DELETE SET NULL,
  moderated_by integer REFERENCES users (id) ON DELETE SET NULL,
  moderated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gallery_photos_status_created_idx
  ON gallery_photos (status, created_at);
CREATE INDEX IF NOT EXISTS gallery_photos_service_id_idx
  ON gallery_photos (service_id);
CREATE INDEX IF NOT EXISTS gallery_photos_professional_id_idx
  ON gallery_photos (professional_id);
CREATE INDEX IF NOT EXISTS gallery_photos_client_id_idx
  ON gallery_photos (client_id);
CREATE INDEX IF NOT EXISTS gallery_photos_appointment_id_idx
  ON gallery_photos (appointment_id);

CREATE TABLE IF NOT EXISTS gallery_likes (
  id serial PRIMARY KEY,
  photo_id integer NOT NULL REFERENCES gallery_photos (id) ON DELETE CASCADE,
  client_id integer NOT NULL REFERENCES clients (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gallery_likes_photo_client_unique UNIQUE (photo_id, client_id)
);
CREATE INDEX IF NOT EXISTS gallery_likes_client_id_idx
  ON gallery_likes (client_id);

-- Consentimento persistente (decisão do Alex): identidade preferida na
-- divulgação de comentário/avaliação + origem do registro. O kind
-- 'divulgacao_comentario' é só um valor novo em consents.kind (text).
ALTER TABLE consents ADD COLUMN IF NOT EXISTS identity text;
ALTER TABLE consents ADD COLUMN IF NOT EXISTS source text;
`;


const MIGRATIONS_SQL_PART_6 = /* sql */ `
-- Fase 8 complementar: pacotes de serviços (modelos, itens, contratação
-- da cliente e consumo de sessões). Espelha o schema.
CREATE TABLE IF NOT EXISTS package_templates (
  id serial PRIMARY KEY,
  name text NOT NULL,
  description text,
  photo_url text,
  price_cents integer NOT NULL,
  validity_kind text NOT NULL DEFAULT 'mes_civil',
  validity_days integer,
  is_active boolean NOT NULL DEFAULT true,
  no_show_consumes_session boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT package_templates_price_non_negative CHECK (price_cents >= 0)
);
CREATE INDEX IF NOT EXISTS package_templates_is_active_idx
  ON package_templates (is_active);

CREATE TABLE IF NOT EXISTS package_items (
  id serial PRIMARY KEY,
  package_id integer NOT NULL
    REFERENCES package_templates (id) ON DELETE CASCADE,
  service_id integer NOT NULL REFERENCES services (id) ON DELETE RESTRICT,
  sessions_per_period integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT package_items_package_service_unique UNIQUE (package_id, service_id),
  CONSTRAINT package_items_sessions_positive CHECK (sessions_per_period > 0)
);
CREATE INDEX IF NOT EXISTS package_items_service_id_idx
  ON package_items (service_id);

CREATE TABLE IF NOT EXISTS client_packages (
  id serial PRIMARY KEY,
  client_id integer NOT NULL REFERENCES clients (id) ON DELETE CASCADE,
  package_id integer NOT NULL
    REFERENCES package_templates (id) ON DELETE RESTRICT,
  package_name text NOT NULL,
  price_cents integer NOT NULL,
  validity_kind text NOT NULL,
  validity_days integer,
  items_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  no_show_consumes_session boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'aguardando_pagamento',
  financial_transaction_id integer
    REFERENCES financial_transactions (id) ON DELETE SET NULL,
  purchased_at timestamptz NOT NULL DEFAULT now(),
  activated_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS client_packages_client_status_idx
  ON client_packages (client_id, status);
CREATE INDEX IF NOT EXISTS client_packages_package_id_idx
  ON client_packages (package_id);
CREATE INDEX IF NOT EXISTS client_packages_financial_transaction_idx
  ON client_packages (financial_transaction_id);

CREATE TABLE IF NOT EXISTS package_usages (
  id serial PRIMARY KEY,
  client_package_id integer NOT NULL
    REFERENCES client_packages (id) ON DELETE CASCADE,
  appointment_id integer REFERENCES appointments (id) ON DELETE SET NULL,
  service_id integer NOT NULL REFERENCES services (id) ON DELETE RESTRICT,
  period_key text NOT NULL,
  status text NOT NULL DEFAULT 'reservada',
  allocated_cents integer NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  released_at timestamptz,
  release_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS package_usages_appointment_active_unique
  ON package_usages (appointment_id)
  WHERE appointment_id IS NOT NULL AND status IN ('reservada', 'consumida');
CREATE INDEX IF NOT EXISTS package_usages_client_package_period_idx
  ON package_usages (client_package_id, period_key, status);
CREATE INDEX IF NOT EXISTS package_usages_appointment_id_idx
  ON package_usages (appointment_id);
`;


const MIGRATIONS_SQL_PART_7 = /* sql */ `
-- Fase 8 complementar: taxa de falta/cancelamento tardio.
-- Política no salon_settings (padrão desligada/zero), snapshot no
-- agendamento e cobranças únicas por appointment+motivo.
ALTER TABLE salon_settings
  ADD COLUMN IF NOT EXISTS no_show_fee_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE salon_settings
  ADD COLUMN IF NOT EXISTS no_show_fee_kind text NOT NULL DEFAULT 'fixed';
ALTER TABLE salon_settings
  ADD COLUMN IF NOT EXISTS no_show_fee_cents integer NOT NULL DEFAULT 0;
ALTER TABLE salon_settings
  ADD COLUMN IF NOT EXISTS no_show_fee_percent integer NOT NULL DEFAULT 0;
ALTER TABLE salon_settings
  ADD COLUMN IF NOT EXISTS no_show_fee_min_notice_hours integer;
ALTER TABLE salon_settings
  ADD COLUMN IF NOT EXISTS no_show_fee_applies_to jsonb NOT NULL
    DEFAULT '["no_show", "late_cancel"]'::jsonb;
ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS cancellation_policy_snapshot jsonb;

CREATE TABLE IF NOT EXISTS appointment_fees (
  id serial PRIMARY KEY,
  appointment_id integer NOT NULL
    REFERENCES appointments (id) ON DELETE CASCADE,
  client_id integer NOT NULL REFERENCES clients (id) ON DELETE CASCADE,
  reason text NOT NULL,
  amount_cents integer NOT NULL,
  status text NOT NULL DEFAULT 'pendente',
  financial_transaction_id integer
    REFERENCES financial_transactions (id) ON DELETE SET NULL,
  waived_by integer REFERENCES users (id) ON DELETE SET NULL,
  waived_reason text,
  waived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT appointment_fees_appointment_reason_unique
    UNIQUE (appointment_id, reason)
);
CREATE INDEX IF NOT EXISTS appointment_fees_client_id_idx
  ON appointment_fees (client_id);
CREATE INDEX IF NOT EXISTS appointment_fees_financial_transaction_idx
  ON appointment_fees (financial_transaction_id);
`;

const MIGRATIONS_SQL_PART_8 = /* sql */ `
-- Identidade oficial (2026-12-10): Erides Souza Estúdio.
-- Bancos já criados com o nome provisório são corrigidos; um nome
-- personalizado diferente é preservado.
ALTER TABLE salon_settings
  ALTER COLUMN salon_name SET DEFAULT 'Erides Souza Estúdio';
UPDATE salon_settings
   SET salon_name = 'Erides Souza Estúdio', updated_at = now()
 WHERE salon_name = 'Meu Salão';
`;

const MIGRATIONS_SQL_PART_9 = /* sql */ `
-- Sorteio automático + regra de não-repetição de ganhadora.
ALTER TABLE raffles ADD COLUMN IF NOT EXISTS auto_draw boolean NOT NULL DEFAULT true;
ALTER TABLE raffles ADD COLUMN IF NOT EXISTS draw_mode text;
ALTER TABLE raffles ADD COLUMN IF NOT EXISTS eligible_count integer;
ALTER TABLE raffles ADD COLUMN IF NOT EXISTS excluded_previous_winners integer;
ALTER TABLE raffles ADD COLUMN IF NOT EXISTS cycle_reset boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS raffles_auto_draw_idx
  ON raffles (status, auto_draw, draw_at);
CREATE INDEX IF NOT EXISTS raffles_winner_idx
  ON raffles (winner_client_id) WHERE winner_client_id IS NOT NULL;
`;

/** Executa todo o DDL idempotente numa única transação. Seguro rodar a cada boot. */
export async function runMigrations(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(MIGRATIONS_SQL);
    await client.query(MIGRATIONS_SQL_PART_2);
    await client.query(MIGRATIONS_SQL_PART_3);
    await client.query(MIGRATIONS_SQL_PART_4);
    await client.query(MIGRATIONS_SQL_PART_5);
    await client.query(MIGRATIONS_SQL_PART_6);
    await client.query(MIGRATIONS_SQL_PART_7);
    await client.query(MIGRATIONS_SQL_PART_8);
    await client.query(MIGRATIONS_SQL_PART_9);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// Seed inicial (idempotente)
// ---------------------------------------------------------------------------

/** Catálogo inicial: preço NULL = "a definir" pelo admin (não inventar preço). */
const INITIAL_SERVICES: Array<{ name: string; durationMinutes: number }> = [
  { name: 'Manicure', durationMinutes: 45 },
  { name: 'Pedicure', durationMinutes: 45 },
  { name: 'Manicure e pedicure', durationMinutes: 90 },
  { name: 'Esmaltação', durationMinutes: 30 },
  { name: 'Francesinha', durationMinutes: 40 },
  { name: 'Spa dos pés', durationMinutes: 60 },
  { name: 'Alongamento', durationMinutes: 120 },
  { name: 'Fibra de vidro', durationMinutes: 120 },
  { name: 'Gel', durationMinutes: 90 },
  { name: 'Acrigel', durationMinutes: 90 },
  { name: 'Decoração de unhas', durationMinutes: 30 },
];

const INITIAL_TEMPLATES: Array<{
  key: string;
  name: string;
  body: string;
  subject: string;
  variables: string[];
}> = [
  {
    key: 'lembrete_24h',
    name: 'Lembrete 24h antes',
    body: '{saudacao}, {primeiro_nome}! 💅 Passando para lembrar do seu horário amanhã, {data}, às {horario}: {servico} com {profissional}, aqui no {salao}. Se precisar remarcar, é só responder por aqui. Te esperamos!',
    subject: 'Lembrete: seu horário é amanhã 💅',
    variables: ['saudacao', 'primeiro_nome', 'data', 'horario', 'servico', 'profissional', 'salao'],
  },
  {
    key: 'lembrete_dia',
    name: 'Lembrete no dia',
    body: '{saudacao}, {primeiro_nome}! ✨ Hoje é dia de cuidar de você: seu horário de {servico} com {profissional} é hoje, {data}, às {horario}, aqui no {salao}. Chegue alguns minutinhos antes para relaxar. Até já!',
    subject: 'Hoje é dia do seu horário ✨',
    variables: ['saudacao', 'primeiro_nome', 'servico', 'profissional', 'data', 'horario', 'salao'],
  },
  {
    key: 'lembrete_2h',
    name: 'Lembrete 2h antes',
    body: '{saudacao}, {primeiro_nome}! Seu horário de {servico} com {profissional} é daqui a pouquinho, hoje às {horario}, aqui no {salao}. Já estamos preparando tudo para te receber. 💖',
    subject: 'Seu horário é daqui a pouquinho 💖',
    variables: ['saudacao', 'primeiro_nome', 'servico', 'profissional', 'horario', 'salao'],
  },
  {
    key: 'aniversario',
    name: 'Aniversário',
    body: '{saudacao}, {primeiro_nome}! Feliz aniversário! 🎉 Que seu novo ano venha cheio de saúde, alegria e unhas lindas. Passe aqui no {salao} para comemorar com a gente — você merece esse mimo!',
    subject: 'Feliz aniversário! 🎉',
    variables: ['saudacao', 'primeiro_nome', 'salao'],
  },
  {
    key: 'promocao_nova',
    name: 'Promoção nova',
    body: 'Oi, {primeiro_nome}! 🎉 Tem promoção nova no {salao}: {promocao}. {descricao} {validade} Aproveite e garanta seu horário!',
    subject: 'Promoção nova no {salao}: {promocao}',
    variables: ['primeiro_nome', 'promocao', 'descricao', 'validade', 'salao'],
  },
  {
    key: 'avaliacao_atendimento',
    name: 'Avaliação do atendimento',
    body: 'Oi, {primeiro_nome}! 💅 Obrigada pela visita ao {salao}. Como foi seu atendimento de {servico} com {profissional}? Sua avaliação ajuda a gente a cuidar ainda melhor de você: abra o aplicativo do salão e conte como foi. Leva menos de um minutinho!',
    subject: 'Como foi seu atendimento no {salao}? 💅',
    variables: ['primeiro_nome', 'servico', 'profissional', 'salao'],
  },
  {
    key: 'documento_assinado',
    name: 'Documento assinado',
    body: 'Oi, {primeiro_nome}! Seu documento foi assinado com sucesso e já está guardado com segurança aqui no {salao}. Qualquer dúvida, é só chamar a gente por aqui. Obrigada pela confiança! 💅',
    subject: 'Seu documento foi assinado 💅',
    variables: ['primeiro_nome', 'salao'],
  },
];

/**
 * Termos modelo da Fase 5 (versão 1). São MODELOS: o corpo avisa que devem
 * passar por revisão jurídica antes da operação comercial. O seed usa
 * onConflictDoNothing em (kind, version): nunca sobrescreve edição do admin
 * (editar cria nova versão; a v1 editada/qualquer v1 existente fica intacta).
 */
const MODEL_TERM_NOTICE =
  'AVISO: este é um texto modelo, fornecido apenas como ponto de partida. Ele deve passar por revisão jurídica antes da operação comercial do salão e ser adaptado à realidade do estabelecimento.';

const INITIAL_TERMS: Array<{
  kind: 'procedimento' | 'foto_interna' | 'divulgacao_foto' | 'divulgacao_comentario' | 'marketing';
  title: string;
  body: string;
}> = [
  {
    kind: 'procedimento',
    title: 'Termo de consentimento para o procedimento',
    body: [
      MODEL_TERM_NOTICE,
      '',
      'Declaro que preenchi a ficha de anamnese com informações verdadeiras sobre minha saúde, alergias, medicamentos e condições das unhas, e que fui orientada sobre o procedimento de unhas contratado, seus cuidados, manutenção e possíveis reações (como alergia, irritação, descolamento ou quebra).',
      'Autorizo a realização do procedimento pela profissional do salão e comprometo-me a informar qualquer alteração de saúde, a seguir as orientações de cuidados e manutenção e a procurar o salão em caso de dor, vermelhidão, coceira ou qualquer reação.',
      'Estou ciente de que omitir informações de saúde pode aumentar riscos e de que este consentimento pode ser revogado a qualquer tempo, com efeito para procedimentos futuros.',
    ].join('\n'),
  },
  {
    kind: 'foto_interna',
    title: 'Autorização de fotos para o prontuário interno',
    body: [
      MODEL_TERM_NOTICE,
      '',
      'Autorizo o salão a fotografar minhas unhas/mãos antes, durante e depois do procedimento e a guardar essas fotos no meu prontuário interno, apenas para acompanhamento do atendimento, comparação de evolução e registro técnico.',
      'Essas fotos NÃO serão divulgadas publicamente com base nesta autorização. A divulgação em redes sociais ou publicidade depende de autorização separada e específica.',
      'Posso revogar esta autorização a qualquer tempo; a revogação vale para fotos futuras e o salão deve interromper novos registros internos a partir dela.',
    ].join('\n'),
  },
  {
    kind: 'divulgacao_foto',
    title: 'Autorização de divulgação de fotos',
    body: [
      MODEL_TERM_NOTICE,
      '',
      'Autorizo, de forma gratuita e opcional, a divulgação de fotos das minhas unhas/mãos (antes/depois e resultado final) nas redes sociais, site e materiais de divulgação do salão, sem identificação do meu nome completo, salvo se eu autorizar expressamente.',
      'Esta autorização NÃO é condição para realizar o procedimento: posso recusá-la e ser atendida normalmente.',
      'Posso revogar esta autorização a qualquer tempo. A revogação interrompe novas divulgações; o salão deve remover, em prazo razoável, as publicações sob seu controle direto.',
    ].join('\n'),
  },
  {
    kind: 'divulgacao_comentario',
    title: 'Autorização de divulgação de avaliação e comentário',
    body: [
      MODEL_TERM_NOTICE,
      '',
      'Autorizo, de forma gratuita e opcional, a divulgação da minha avaliação e do meu comentário sobre o atendimento (estrelas e texto) na vitrine do aplicativo, na galeria de trabalhos e nas redes sociais/materiais de divulgação do salão.',
      'Posso escolher como serei identificada: com meu nome e foto de perfil, ou de forma anônima (apenas como "Cliente", sem nome nem foto). Posso mudar essa preferência no meu perfil.',
      'Esta autorização NÃO é condição para agendar ou realizar procedimentos: posso recusá-la e ser atendida normalmente, e minha avaliação continuará registrada internamente para o salão melhorar o atendimento.',
      'Posso revogar esta autorização a qualquer tempo no meu perfil. A revogação retira meu comentário da vitrine, da galeria e de novas divulgações; republicar depois exige nova autorização minha e nova publicação pelo salão.',
    ].join('\n'),
  },
  {
    kind: 'marketing',
    title: 'Autorização para comunicações de marketing',
    body: [
      MODEL_TERM_NOTICE,
      '',
      'Autorizo o salão a me enviar comunicações de marketing (promoções, novidades, campanhas e lembretes comerciais) por WhatsApp, e-mail ou outros canais que informei no cadastro.',
      'Esta autorização é opcional e NÃO é condição para agendar ou realizar procedimentos. Mensagens operacionais do meu agendamento (confirmação e lembrete de horário) não dependem dela.',
      'Posso revogar esta autorização a qualquer tempo, pelos canais do salão ou respondendo às mensagens, e o envio de marketing deve cessar a partir da revogação.',
    ].join('\n'),
  },
];


/** Categorias financeiras de sistema (Fase 6): seed idempotente, sem sobrescrever. */
const INITIAL_FINANCIAL_CATEGORIES: Array<{ kind: 'receita' | 'despesa'; name: string }> = [
  { kind: 'receita', name: 'Serviços' },
  { kind: 'receita', name: 'Produtos' },
  { kind: 'receita', name: 'Sinais' },
  { kind: 'receita', name: 'Pacotes' },
  { kind: 'receita', name: 'Taxas' },
  { kind: 'receita', name: 'Outras receitas' },
  { kind: 'despesa', name: 'Aluguel' },
  { kind: 'despesa', name: 'Água' },
  { kind: 'despesa', name: 'Energia' },
  { kind: 'despesa', name: 'Internet' },
  { kind: 'despesa', name: 'Materiais' },
  { kind: 'despesa', name: 'Produtos' },
  { kind: 'despesa', name: 'Salários' },
  { kind: 'despesa', name: 'Comissões' },
  { kind: 'despesa', name: 'Manutenção' },
  { kind: 'despesa', name: 'Impostos' },
  { kind: 'despesa', name: 'Outras despesas' },
];

/**
 * Seed idempotente: configurações do salão (singleton), catálogo inicial de
 * serviços (somente se a tabela estiver vazia) e templates de mensagem
 * (on conflict na chave, sem sobrescrever edições do admin).
 */
export async function seedInitialData(): Promise<void> {
  await db
    .insert(salonSettingsTable)
    .values({ id: 1 })
    .onConflictDoNothing({ target: salonSettingsTable.id });

  // Horário de funcionamento padrão (seg–sáb 09:00–19:00, domingo fechado)
  // SOMENTE se ainda estiver vazio ('{}' = não configurado). Depois disso é
  // do admin: editar via PUT /api/admin/settings nunca é sobrescrito aqui.
  await db
    .update(salonSettingsTable)
    .set({ openingHours: DEFAULT_OPENING_HOURS })
    .where(
      and(
        eq(salonSettingsTable.id, 1),
        sql`${salonSettingsTable.openingHours} = '{}'::jsonb`,
      ),
    );

  const existingService = await db
    .select({ id: servicesTable.id })
    .from(servicesTable)
    .limit(1);
  if (existingService.length === 0) {
    await db.insert(servicesTable).values(
      INITIAL_SERVICES.map((service, index) => ({
        name: service.name,
        durationMinutes: service.durationMinutes,
        priceCents: null,
        sortOrder: index,
        isActive: true,
      })),
    );
  }

  await db
    .insert(messageTemplatesTable)
    .values(
      INITIAL_TEMPLATES.map((template) => ({
        key: template.key,
        channel: 'whatsapp' as const,
        name: template.name,
        body: template.body,
        subject: template.subject,
        variables: template.variables,
        isActive: true,
      })),
    )
    .onConflictDoNothing({ target: messageTemplatesTable.key });

  // Categorias financeiras de sistema (não sobrescreve renomeação/estado;
  // is_system marca as que os lançamentos automáticos usam).
  await db
    .insert(financialCategoriesTable)
    .values(
      INITIAL_FINANCIAL_CATEGORIES.map((category) => ({
        kind: category.kind,
        name: category.name,
        isActive: true,
        isSystem: true,
      })),
    )
    .onConflictDoNothing({
      target: [financialCategoriesTable.kind, financialCategoriesTable.name],
    });

  // Termos modelo v1 (não sobrescreve termo já existente/editado pelo admin).
  await db
    .insert(termTextsTable)
    .values(
      INITIAL_TERMS.map((term) => ({
        kind: term.kind,
        version: 1,
        title: term.title,
        body: term.body,
        isActive: true,
      })),
    )
    .onConflictDoNothing({ target: [termTextsTable.kind, termTextsTable.version] });
}

/**
 * Cria o admin inicial somente se ainda não existir nenhum admin.
 * Recebe o hash da senha pronto (o hashing/scrypt fica na frente de auth).
 * Retorna true se criou, false se já havia admin (ou e-mail em uso).
 */
export async function ensureSeedAdmin(input: {
  name: string;
  email: string;
  passwordHash: string;
}): Promise<boolean> {
  const existingAdmin = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(eq(usersTable.role, 'admin'))
    .limit(1);
  if (existingAdmin.length > 0) return false;

  const inserted = await db
    .insert(usersTable)
    .values({
      name: input.name,
      email: input.email,
      passwordHash: input.passwordHash,
      role: 'admin',
      isActive: true,
    })
    .onConflictDoNothing({ target: usersTable.email })
    .returning({ id: usersTable.id });
  return inserted.length > 0;
}
