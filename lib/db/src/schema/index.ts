/**
 * Schema Drizzle do "Meu Salão" (PostgreSQL).
 *
 * Convenções:
 * - Tabelas e colunas em snake_case; dinheiro sempre em centavos inteiros
 *   (colunas *_cents); enums como `text` tipado em TS (sem pgEnum, para a
 *   migration idempotente em SQL bruto ficar simples e evoluir sem ALTER TYPE).
 * - O DDL de `runMigrations()` (lib/db/src/index.ts) espelha este schema:
 *   mesmos nomes de tabela/coluna, defaults e índices. Ao alterar um, altere o outro.
 * - `numeric` (percentuais de comissão) volta do driver como string.
 */
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  bigint,
} from 'drizzle-orm/pg-core';

// ---------------------------------------------------------------------------
// Tipos (enums em text)
// ---------------------------------------------------------------------------

export type UserRole = 'admin' | 'client' | 'professional';
export type ScheduleBlockKind = 'folga' | 'ferias' | 'pausa' | 'bloqueio';
export type StockMovementKind = 'entrada' | 'saida' | 'ajuste' | 'inventario' | 'venda';
export type AppointmentStatus =
  | 'aguardando_confirmacao'
  | 'confirmado'
  | 'em_andamento'
  | 'concluido'
  | 'cancelado'
  | 'nao_compareceu';
export type AnamnesisStatus = 'rascunho' | 'preenchida' | 'assinada';
export type ConsentKind =
  | 'procedimento'
  | 'foto_interna'
  | 'divulgacao_foto'
  | 'divulgacao_comentario'
  | 'marketing';
export type DocumentStatus =
  | 'rascunho'
  | 'aguardando_assinaturas'
  | 'finalizado'
  | 'substituido';
export type SignerRole = 'cliente' | 'profissional' | 'admin';
export type FinancialKind = 'receita' | 'despesa';
export type PaymentMethod = 'dinheiro' | 'pix' | 'credito' | 'debito' | 'outro';
export type FinancialStatus = 'pendente' | 'recebido' | 'pago' | 'estornado';
export type CommissionStatus = 'pendente' | 'pago' | 'cancelado';
export type CommissionRuleKind = 'percentual' | 'fixo';
export type DiscountKind = 'percentual' | 'valor' | 'preco_fixo';
export type RaffleStatus = 'rascunho' | 'ativa' | 'encerrada' | 'sorteada' | 'cancelada';
export type MessageChannel = 'whatsapp' | 'email' | 'push';
export type MessageStatus =
  | 'programada'
  | 'pendente'
  | 'enviada'
  | 'falha'
  | 'cancelada'
  | 'aguardando_configuracao';
export type DiscountApprovalStatus = 'pendente' | 'aprovado' | 'recusado';
/** Categoria da mensagem na fila: decide consentimento/preferência aplicável. */
export type MessageCategory = 'transacional' | 'promocional' | 'interna';
export type MessageAttemptStatus = 'enviando' | 'enviada' | 'falha';
export type PromotionRedemptionStatus =
  | 'reservada'
  | 'confirmada'
  | 'utilizada'
  | 'cancelada'
  | 'expirada';
export type AppointmentSource = 'cliente' | 'admin' | 'profissional';
/** Identidade autorizada na divulgação de uma avaliação (Fase 8 complementar). */
export type ReviewPublishIdentity = 'name_photo' | 'anonymous';
/** Moderação da galeria de trabalhos (Fase 8 complementar). */
export type GalleryPhotoStatus = 'pending' | 'approved' | 'hidden' | 'removed';

/**
 * Horário de funcionamento do salão (`salon_settings.opening_hours`, jsonb).
 * Formato: objeto com chaves "0".."6" (0 = domingo ... 6 = sábado, igual a
 * `professional_schedules.weekday`); cada valor é `null` (fechado naquele
 * dia) ou `{ start: 'HH:MM', end: 'HH:MM' }` em horário LOCAL
 * America/Sao_Paulo, com start < end ('24:00' permitido só como end).
 * Exemplo: `{ "0": null, "1": { "start": "09:00", "end": "19:00" }, ... }`.
 * Objeto vazio `{}` = ainda não configurado: o seed grava
 * DEFAULT_OPENING_HOURS e a disponibilidade usa esse padrão como fallback.
 * É editável pelo admin (PUT /api/admin/settings).
 */
export type OpeningHours = Record<string, { start: string; end: string } | null>;

/** Padrão sensato semeado só quando opening_hours está vazio: seg–sáb 09–19h, domingo fechado. */
export const DEFAULT_OPENING_HOURS: OpeningHours = {
  '0': null,
  '1': { start: '09:00', end: '19:00' },
  '2': { start: '09:00', end: '19:00' },
  '3': { start: '09:00', end: '19:00' },
  '4': { start: '09:00', end: '19:00' },
  '5': { start: '09:00', end: '19:00' },
  '6': { start: '09:00', end: '19:00' },
};

// ---------------------------------------------------------------------------
// Helpers de coluna
// ---------------------------------------------------------------------------

const id = () => serial('id').primaryKey();
const createdAt = () =>
  timestamp('created_at', { withTimezone: true }).defaultNow().notNull();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date());
const percent = (name: string) => numeric(name, { precision: 5, scale: 2 });

// ---------------------------------------------------------------------------
// Usuários e autenticação
// ---------------------------------------------------------------------------

export const usersTable = pgTable(
  'users',
  {
    id: id(),
    name: text('name').notNull(),
    email: text('email').notNull().unique(),
    passwordHash: text('password_hash').notNull(),
    role: text('role').$type<UserRole>().notNull().default('client'),
    phone: text('phone'),
    whatsapp: text('whatsapp'),
    birthDate: date('birth_date'),
    avatarUrl: text('avatar_url'),
    isActive: boolean('is_active').notNull().default(true),
    // Senha temporária criada pelo admin (conta de profissional): o
    // primeiro login só libera trocar a senha; depois vira false.
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('users_role_idx').on(t.role)],
);

export const sessionsTable = pgTable(
  'sessions',
  {
    id: id(),
    userId: integer('user_id')
      .notNull()
      .references(() => usersTable.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    userAgent: text('user_agent'),
    ip: text('ip'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('sessions_user_id_idx').on(t.userId),
    index('sessions_expires_at_idx').on(t.expiresAt),
  ],
);

export const passwordResetsTable = pgTable(
  'password_resets',
  {
    id: id(),
    userId: integer('user_id')
      .notNull()
      .references(() => usersTable.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('password_resets_user_id_idx').on(t.userId)],
);

// ---------------------------------------------------------------------------
// Clientes e profissionais
// ---------------------------------------------------------------------------

export const clientsTable = pgTable(
  'clients',
  {
    id: id(),
    // Nullable e único: a cliente pode existir sem conta (criada pelo admin)
    // e depois vincular-se a um usuário. Vários NULLs são permitidos.
    userId: integer('user_id')
      .unique()
      .references(() => usersTable.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    birthDate: date('birth_date'),
    phone: text('phone'),
    whatsapp: text('whatsapp'),
    email: text('email'),
    cpf: text('cpf'),
    rg: text('rg'),
    address: text('address'),
    cep: text('cep'),
    city: text('city'),
    state: text('state'),
    occupation: text('occupation'),
    referredBy: text('referred_by'),
    preferences: jsonb('preferences')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    notes: text('notes'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('clients_name_idx').on(t.name),
    index('clients_email_idx').on(t.email),
    index('clients_whatsapp_idx').on(t.whatsapp),
    index('clients_birth_date_idx').on(t.birthDate),
  ],
);

/**
 * Pedido de vínculo conta nova ↔ ficha pré-cadastrada (auditoria
 * 2026-12-12, A1): cadastro público NUNCA herda a ficha só pelo e-mail.
 * O vínculo só acontece após verificação de posse do e-mail (token
 * enviado para ele) ou confirmação do admin. Enquanto pendente, a
 * conta usa a própria ficha nova, sem acesso ao histórico da antiga.
 */
export const clientLinkRequestsTable = pgTable(
  'client_link_requests',
  {
    id: id(),
    userId: integer('user_id')
      .notNull()
      .references(() => usersTable.id, { onDelete: 'cascade' }),
    clientId: integer('client_id')
      .notNull()
      .references(() => clientsTable.id, { onDelete: 'cascade' }),
    // Só o hash do token de verificação (como password_resets).
    tokenHash: text('token_hash').notNull().unique(),
    // Código curto de confirmação automática (6 dígitos, vai no mesmo
    // e-mail): hash scrypt, validade curta e tentativas limitadas.
    codeHash: text('code_hash'),
    codeExpiresAt: timestamp('code_expires_at', { withTimezone: true }),
    codeAttempts: integer('code_attempts').notNull().default(0),
    codeSentAt: timestamp('code_sent_at', { withTimezone: true }),
    status: text('status')
      .$type<'pending' | 'approved' | 'rejected'>()
      .notNull()
      .default('pending'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    resolvedBy: integer('resolved_by').references(() => usersTable.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('client_link_requests_user_idx').on(t.userId),
    index('client_link_requests_client_idx').on(t.clientId),
    index('client_link_requests_status_idx').on(t.status),
  ],
);

export const professionalsTable = pgTable(
  'professionals',
  {
    id: id(),
    userId: integer('user_id')
      .unique()
      .references(() => usersTable.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    photoUrl: text('photo_url'),
    phone: text('phone'),
    specialties: text('specialties'),
    commissionPercent: percent('commission_percent'),
    // Comissão fixa padrão (centavos); NULL = herda/não define. Ver precedência
    // na Fase 6: vínculo > serviço > profissional; dentro do nível, fixo > percentual.
    commissionFixedCents: integer('commission_fixed_cents'),
    isActive: boolean('is_active').notNull().default(true),
    notes: text('notes'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('professionals_is_active_idx').on(t.isActive)],
);

// ---------------------------------------------------------------------------
// Serviços, produtos e estoque
// ---------------------------------------------------------------------------

export const servicesTable = pgTable(
  'services',
  {
    id: id(),
    name: text('name').notNull(),
    description: text('description'),
    category: text('category'),
    photoUrl: text('photo_url'),
    // NULL = preço "a definir" pelo admin (nunca inventar preço no seed).
    priceCents: integer('price_cents'),
    durationMinutes: integer('duration_minutes').notNull(),
    bufferMinutes: integer('buffer_minutes').notNull().default(0),
    commissionPercent: percent('commission_percent'),
    commissionFixedCents: integer('commission_fixed_cents'),
    isActive: boolean('is_active').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('services_is_active_sort_idx').on(t.isActive, t.sortOrder),
    check('services_duration_positive', sql`${t.durationMinutes} > 0`),
  ],
);

export const professionalServicesTable = pgTable(
  'professional_services',
  {
    id: id(),
    professionalId: integer('professional_id')
      .notNull()
      .references(() => professionalsTable.id, { onDelete: 'cascade' }),
    serviceId: integer('service_id')
      .notNull()
      .references(() => servicesTable.id, { onDelete: 'cascade' }),
    // Overrides opcionais por profissional; NULL = usa o valor do serviço.
    priceCents: integer('price_cents'),
    commissionPercent: percent('commission_percent'),
    commissionFixedCents: integer('commission_fixed_cents'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('professional_services_professional_service_unique').on(
      t.professionalId,
      t.serviceId,
    ),
    index('professional_services_service_id_idx').on(t.serviceId),
  ],
);

export const productsTable = pgTable(
  'products',
  {
    id: id(),
    name: text('name').notNull(),
    imageUrl: text('image_url'),
    description: text('description'),
    category: text('category'),
    costCents: integer('cost_cents'),
    priceCents: integer('price_cents'),
    stockQuantity: integer('stock_quantity').notNull().default(0),
    minStock: integer('min_stock').notNull().default(0),
    supplier: text('supplier'),
    internalCode: text('internal_code').unique(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('products_category_idx').on(t.category),
    index('products_is_active_idx').on(t.isActive),
  ],
);

export const stockMovementsTable = pgTable(
  'stock_movements',
  {
    id: id(),
    productId: integer('product_id')
      .notNull()
      .references(() => productsTable.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<StockMovementKind>().notNull(),
    // Quantidade com sinal: entrada positiva, saída/venda negativa.
    quantity: integer('quantity').notNull(),
    // Snapshot do custo unitário na movimentação (venda: custo do produto no ato).
    unitCostCents: integer('unit_cost_cents'),
    reason: text('reason'),
    createdBy: integer('created_by').references(() => usersTable.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('stock_movements_product_id_idx').on(t.productId),
    index('stock_movements_created_by_idx').on(t.createdBy),
    index('stock_movements_kind_created_idx').on(t.kind, t.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// Agenda
// ---------------------------------------------------------------------------

export const professionalSchedulesTable = pgTable(
  'professional_schedules',
  {
    id: id(),
    professionalId: integer('professional_id')
      .notNull()
      .references(() => professionalsTable.id, { onDelete: 'cascade' }),
    weekday: integer('weekday').notNull(), // 0 = domingo ... 6 = sábado
    startTime: text('start_time').notNull(), // 'HH:MM'
    endTime: text('end_time').notNull(), // 'HH:MM'
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('professional_schedules_professional_weekday_idx').on(
      t.professionalId,
      t.weekday,
    ),
    check('professional_schedules_weekday_range', sql`${t.weekday} BETWEEN 0 AND 6`),
  ],
);

export const scheduleBlocksTable = pgTable(
  'schedule_blocks',
  {
    id: id(),
    // NULL = bloqueio do salão inteiro.
    professionalId: integer('professional_id').references(
      () => professionalsTable.id,
      { onDelete: 'cascade' },
    ),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    reason: text('reason'),
    kind: text('kind').$type<ScheduleBlockKind>().notNull().default('bloqueio'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('schedule_blocks_professional_starts_idx').on(t.professionalId, t.startsAt),
    index('schedule_blocks_starts_ends_idx').on(t.startsAt, t.endsAt),
  ],
);

export const appointmentsTable = pgTable(
  'appointments',
  {
    id: id(),
    clientId: integer('client_id')
      .notNull()
      .references(() => clientsTable.id, { onDelete: 'restrict' }),
    professionalId: integer('professional_id')
      .notNull()
      .references(() => professionalsTable.id, { onDelete: 'restrict' }),
    serviceId: integer('service_id')
      .notNull()
      .references(() => servicesTable.id, { onDelete: 'restrict' }),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    status: text('status')
      .$type<AppointmentStatus>()
      .notNull()
      .default('aguardando_confirmacao'),
    // Snapshot do preço no momento do agendamento (não muda se o serviço mudar).
    priceCents: integer('price_cents'),
    discountCents: integer('discount_cents').notNull().default(0),
    // Snapshot de duração/buffer do serviço no ato da reserva. ends_at =
    // starts_at + duration_minutes; o bloco ocupado na agenda é
    // [starts_at, ends_at + buffer_minutes). duration NULL só em linhas
    // legadas (derivar de ends_at - starts_at).
    durationMinutes: integer('duration_minutes'),
    bufferMinutes: integer('buffer_minutes').notNull().default(0),
    // Atraso registrado pelo admin (minutos); NULL = não registrado.
    lateMinutes: integer('late_minutes'),
    // Momento da conclusão (Fase 6: competência de serviço/profissional/desconto).
    completedAt: timestamp('completed_at', { withTimezone: true }),
    // Promoção/desconto aplicado (Fase 7): snapshot de origem do desconto.
    // promotion_id NULL = desconto manual/sem promoção; discount_details
    // guarda o detalhamento (regra, base, aprovação etc.) sem reescrever
    // discount_cents, que continua sendo o valor efetivo descontado.
    promotionId: integer('promotion_id').references(
      (): AnyPgColumn => promotionsTable.id,
      { onDelete: 'set null' },
    ),
    discountSource: text('discount_source'),
    discountLabel: text('discount_label'),
    discountDetails: jsonb('discount_details')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    // Snapshot da política de taxa de falta/cancelamento tardio vigente
    // no ato da reserva (null = agendamento antigo, sem cobrança
    // retroativa). Mudança posterior da política não altera este.
    cancellationPolicySnapshot: jsonb('cancellation_policy_snapshot').$type<
      CancellationPolicySnapshot | null
    >(),
    // Origem da reserva: 'cliente' (online) ou 'admin' (manual/encaixe).
    source: text('source').$type<AppointmentSource>().notNull().default('cliente'),
    notes: text('notes'),
    cancelReason: text('cancel_reason'),
    createdBy: integer('created_by').references(() => usersTable.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('appointments_professional_starts_idx').on(t.professionalId, t.startsAt),
    index('appointments_client_starts_idx').on(t.clientId, t.startsAt),
    index('appointments_status_starts_idx').on(t.status, t.startsAt),
    index('appointments_service_id_idx').on(t.serviceId),
    index('appointments_promotion_id_idx').on(t.promotionId),
    index('appointments_starts_at_idx').on(t.startsAt),
    index('appointments_status_completed_idx').on(t.status, t.completedAt),
  ],
);

// ---------------------------------------------------------------------------
// Anamnese, consentimentos, documentos e assinaturas
// ---------------------------------------------------------------------------

/**
 * ATENÇÃO — dado sensível de saúde (LGPD): fichas de anamnese contêm
 * condições de saúde/unhas da cliente. O acesso deve ser restrito na API
 * (somente a própria cliente, a profissional responsável e o admin),
 * nunca exposto em listagens públicas nem em logs. Ver também `consents`.
 */
export const anamnesisFormsTable = pgTable(
  'anamnesis_forms',
  {
    id: id(),
    clientId: integer('client_id')
      .notNull()
      .references(() => clientsTable.id, { onDelete: 'cascade' }),
    appointmentId: integer('appointment_id').references(() => appointmentsTable.id, {
      onDelete: 'set null',
    }),
    version: integer('version').notNull().default(1),
    answers: jsonb('answers')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    nailConditions: jsonb('nail_conditions')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    // Preenchida pela profissional (técnica aplicada etc.); NULL até lá.
    technique: jsonb('technique').$type<Record<string, unknown>>(),
    status: text('status').$type<AnamnesisStatus>().notNull().default('rascunho'),
    signedAt: timestamp('signed_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('anamnesis_forms_client_id_idx').on(t.clientId),
    index('anamnesis_forms_appointment_id_idx').on(t.appointmentId),
  ],
);

export const consentsTable = pgTable(
  'consents',
  {
    id: id(),
    clientId: integer('client_id')
      .notNull()
      .references(() => clientsTable.id, { onDelete: 'cascade' }),
    anamnesisId: integer('anamnesis_id').references(() => anamnesisFormsTable.id, {
      onDelete: 'cascade',
    }),
    kind: text('kind').$type<ConsentKind>().notNull(),
    granted: boolean('granted').notNull().default(false),
    termVersion: text('term_version'),
    // Preferência de identidade (divulgacao_comentario): 'name_photo' |
    // 'anonymous'. NULL nos demais kinds / quando recusado.
    identity: text('identity').$type<ReviewPublishIdentity>(),
    // Origem do registro: 'agendamento' | 'anamnese' | 'perfil' |
    // 'revogacao'. Admin/profissional nunca registra em nome da cliente.
    source: text('source'),
    grantedAt: timestamp('granted_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    ip: text('ip'),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('consents_client_kind_idx').on(t.clientId, t.kind),
    index('consents_anamnesis_id_idx').on(t.anamnesisId),
  ],
);


/**
 * Textos dos termos de consentimento, versionados (Fase 5).
 * Um registro por (kind, version); só um ativo por kind. Editar no admin
 * cria nova versão e desativa a anterior — consentimentos antigos guardam
 * a versão aceita em `consents.term_version`.
 */
export const termTextsTable = pgTable(
  'term_texts',
  {
    id: id(),
    kind: text('kind').$type<ConsentKind>().notNull(),
    version: integer('version').notNull().default(1),
    title: text('title').notNull(),
    body: text('body').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: integer('created_by').references(() => usersTable.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('term_texts_kind_version_unique').on(t.kind, t.version),
    index('term_texts_kind_active_idx').on(t.kind, t.isActive),
  ],
);

export const documentsTable = pgTable(
  'documents',
  {
    id: id(),
    // Identificador público não sequencial (links/QR de verificação).
    // Gerado pelo banco via gen_random_uuid() (PostgreSQL >= 13).
    publicId: uuid('public_id').notNull().defaultRandom().unique(),
    clientId: integer('client_id')
      .notNull()
      .references(() => clientsTable.id, { onDelete: 'cascade' }),
    appointmentId: integer('appointment_id').references(() => appointmentsTable.id, {
      onDelete: 'set null',
    }),
    anamnesisId: integer('anamnesis_id').references(() => anamnesisFormsTable.id, {
      onDelete: 'set null',
    }),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    // Snapshot imutável do conteúdo no momento da emissão.
    content: jsonb('content')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    pdfUrl: text('pdf_url'),
    // PDF final em base64 (Fase 5): persistido no banco até haver storage
    // de arquivos (arquitetura 5.4); integrityHash = SHA-256 dos bytes.
    pdfData: text('pdf_data'),
    integrityHash: text('integrity_hash'),
    version: integer('version').notNull().default(1),
    status: text('status').$type<DocumentStatus>().notNull().default('rascunho'),
    // Nova versão aponta para o documento anterior (que vira 'substituido').
    supersedesId: integer('supersedes_id').references(
      (): AnyPgColumn => documentsTable.id,
      { onDelete: 'set null' },
    ),
    finalizedAt: timestamp('finalized_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('documents_client_id_idx').on(t.clientId),
    index('documents_appointment_id_idx').on(t.appointmentId),
    index('documents_anamnesis_id_idx').on(t.anamnesisId),
    index('documents_status_idx').on(t.status),
  ],
);

export const signaturesTable = pgTable(
  'signatures',
  {
    id: id(),
    documentId: integer('document_id')
      .notNull()
      .references(() => documentsTable.id, { onDelete: 'cascade' }),
    signerUserId: integer('signer_user_id')
      .notNull()
      .references(() => usersTable.id, { onDelete: 'restrict' }),
    signerRole: text('signer_role').$type<SignerRole>().notNull(),
    // Imagem da assinatura em data URL (PNG base64 desenhada na tela).
    signatureImage: text('signature_image').notNull(),
    signedAt: timestamp('signed_at', { withTimezone: true }).defaultNow().notNull(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    termVersion: text('term_version'),
    // SHA-256 do JSON canônico do conteúdo no momento desta assinatura.
    contentHash: text('content_hash'),
    signerName: text('signer_name'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('signatures_document_id_idx').on(t.documentId),
    index('signatures_signer_user_id_idx').on(t.signerUserId),
  ],
);

export const beautyRecordsTable = pgTable(
  'beauty_records',
  {
    id: id(),
    clientId: integer('client_id')
      .notNull()
      .references(() => clientsTable.id, { onDelete: 'cascade' }),
    appointmentId: integer('appointment_id').references(() => appointmentsTable.id, {
      onDelete: 'set null',
    }),
    professionalId: integer('professional_id').references(
      () => professionalsTable.id,
      { onDelete: 'set null' },
    ),
    kind: text('kind'),
    title: text('title'),
    description: text('description'),
    productsUsed: jsonb('products_used')
      .$type<Array<Record<string, unknown>>>()
      .notNull()
      .default([]),
    photos: jsonb('photos').$type<string[]>().notNull().default([]),
    nextMaintenanceDate: date('next_maintenance_date'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('beauty_records_client_id_idx').on(t.clientId),
    index('beauty_records_appointment_id_idx').on(t.appointmentId),
    index('beauty_records_next_maintenance_idx').on(t.nextMaintenanceDate),
  ],
);

// ---------------------------------------------------------------------------
// Financeiro e comissões
// ---------------------------------------------------------------------------

export const financialTransactionsTable = pgTable(
  'financial_transactions',
  {
    id: id(),
    kind: text('kind').$type<FinancialKind>().notNull(),
    category: text('category'),
    description: text('description'),
    // Sempre positivo; o sinal vem de `kind` (receita/despesa).
    amountCents: integer('amount_cents').notNull(),
    // Soma das baixas (financial_payments); remaining = amount - paid_amount.
    paidAmountCents: integer('paid_amount_cents').notNull().default(0),
    paymentMethod: text('payment_method').$type<PaymentMethod>(),
    status: text('status').$type<FinancialStatus>().notNull().default('pendente'),
    dueDate: date('due_date'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    appointmentId: integer('appointment_id').references(() => appointmentsTable.id, {
      onDelete: 'set null',
    }),
    productId: integer('product_id').references(() => productsTable.id, {
      onDelete: 'set null',
    }),
    clientId: integer('client_id').references(() => clientsTable.id, {
      onDelete: 'set null',
    }),
    professionalId: integer('professional_id').references(
      () => professionalsTable.id,
      { onDelete: 'set null' },
    ),
    createdBy: integer('created_by').references(() => usersTable.id, {
      onDelete: 'set null',
    }),
    // Estorno: aponta para a transação original que esta linha reverte.
    reversedById: integer('reversed_by_id').references(
      (): AnyPgColumn => financialTransactionsTable.id,
      { onDelete: 'set null' },
    ),
    reversalReason: text('reversal_reason'),
    // true = lançamento compensatório de estorno (reversed_by_id aponta p/ o
    // original; o original, já 'estornado', aponta de volta p/ este).
    isReversal: boolean('is_reversal').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('financial_transactions_kind_status_idx').on(t.kind, t.status),
    index('financial_transactions_due_date_idx').on(t.dueDate),
    index('financial_transactions_paid_at_idx').on(t.paidAt),
    index('financial_transactions_appointment_id_idx').on(t.appointmentId),
    index('financial_transactions_client_id_idx').on(t.clientId),
    index('financial_transactions_professional_id_idx').on(t.professionalId),
    index('financial_transactions_created_at_idx').on(t.createdAt),
    check('financial_transactions_amount_positive', sql`${t.amountCents} > 0`),
  ],
);

export const commissionsTable = pgTable(
  'commissions',
  {
    id: id(),
    professionalId: integer('professional_id')
      .notNull()
      .references(() => professionalsTable.id, { onDelete: 'restrict' }),
    appointmentId: integer('appointment_id').references(() => appointmentsTable.id, {
      onDelete: 'set null',
    }),
    financialTransactionId: integer('financial_transaction_id').references(
      () => financialTransactionsTable.id,
      { onDelete: 'set null' },
    ),
    baseCents: integer('base_cents').notNull(),
    // percent NULL quando rule_kind='fixo' (valor em fixed_cents/amount_cents).
    percent: percent('percent'),
    ruleKind: text('rule_kind').$type<CommissionRuleKind>().notNull().default('percentual'),
    fixedCents: integer('fixed_cents'),
    amountCents: integer('amount_cents').notNull(),
    status: text('status').$type<CommissionStatus>().notNull().default('pendente'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('commissions_professional_status_idx').on(t.professionalId, t.status),
    index('commissions_appointment_id_idx').on(t.appointmentId),
    index('commissions_financial_transaction_id_idx').on(t.financialTransactionId),
    index('commissions_created_at_idx').on(t.createdAt),
    index('commissions_paid_at_idx').on(t.paidAt),
  ],
);


/**
 * Categorias financeiras configuráveis (Fase 6). `financial_transactions.category`
 * guarda o NOME (texto) por compatibilidade histórica; esta tabela é o
 * cadastro que valida lançamentos manuais e alimenta os seletores do front.
 * Categorias de sistema (is_system) são usadas pelos lançamentos automáticos
 * (Serviços/Produtos/Sinais/Comissões) e não podem ser renomeadas/desativadas.
 */
export const financialCategoriesTable = pgTable(
  'financial_categories',
  {
    id: id(),
    kind: text('kind').$type<FinancialKind>().notNull(),
    name: text('name').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    isSystem: boolean('is_system').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('financial_categories_kind_name_unique').on(t.kind, t.name),
    index('financial_categories_kind_active_idx').on(t.kind, t.isActive),
  ],
);

/**
 * Baixas (Fase 6): cada entrada/saída efetiva de caixa de um lançamento.
 * Lançamento nascido recebido/pago ganha UMA baixa integral; lançamento
 * pendente acumula baixas parciais até quitar. Caixa (summary/charts/fluxo)
 * é calculado SOMENTE daqui — valor pendente nunca entra em caixa e baixa
 * parcial conta no dia do pagamento dela, sem duplicar o lançamento.
 */
export const financialPaymentsTable = pgTable(
  'financial_payments',
  {
    id: id(),
    transactionId: integer('transaction_id')
      .notNull()
      .references(() => financialTransactionsTable.id, { onDelete: 'cascade' }),
    amountCents: integer('amount_cents').notNull(),
    paymentMethod: text('payment_method').$type<PaymentMethod>().notNull().default('outro'),
    paidAt: timestamp('paid_at', { withTimezone: true }).notNull().defaultNow(),
    createdBy: integer('created_by').references(() => usersTable.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('financial_payments_transaction_id_idx').on(t.transactionId),
    index('financial_payments_paid_at_idx').on(t.paidAt),
    check('financial_payments_amount_positive', sql`${t.amountCents} > 0`),
  ],
);

// ---------------------------------------------------------------------------
// Promoções e sorteios
// ---------------------------------------------------------------------------

export const promotionsTable = pgTable(
  'promotions',
  {
    id: id(),
    name: text('name').notNull(),
    description: text('description'),
    imageUrl: text('image_url'),
    discountKind: text('discount_kind').$type<DiscountKind>().notNull(),
    // percentual: 0-100; valor/preco_fixo: centavos.
    discountValue: integer('discount_value').notNull(),
    // IDs de serviços elegíveis; [] = todos.
    serviceIds: jsonb('service_ids').$type<number[]>().notNull().default([]),
    startsAt: timestamp('starts_at', { withTimezone: true }),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    maxUses: integer('max_uses'),
    maxUsesPerClient: integer('max_uses_per_client'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('promotions_is_active_idx').on(t.isActive)],
);

export const promotionRedemptionsTable = pgTable(
  'promotion_redemptions',
  {
    id: id(),
    promotionId: integer('promotion_id')
      .notNull()
      .references(() => promotionsTable.id, { onDelete: 'cascade' }),
    clientId: integer('client_id')
      .notNull()
      .references(() => clientsTable.id, { onDelete: 'cascade' }),
    appointmentId: integer('appointment_id').references(() => appointmentsTable.id, {
      onDelete: 'set null',
    }),
    discountCents: integer('discount_cents').notNull().default(0),
    // Ciclo de vida do resgate: reservada na reserva, confirmada/utilizada
    // no atendimento, cancelada/expirada liberam o uso (regra da campanha).
    status: text('status')
      .$type<PromotionRedemptionStatus>()
      .notNull()
      .default('reservada'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('promotion_redemptions_promotion_client_idx').on(t.promotionId, t.clientId),
    index('promotion_redemptions_appointment_id_idx').on(t.appointmentId),
    index('promotion_redemptions_status_idx').on(t.status),
    // Um agendamento tem no máximo um resgate (NULLs livres).
    uniqueIndex('promotion_redemptions_appointment_unique')
      .on(t.appointmentId)
      .where(sql`${t.appointmentId} IS NOT NULL`),
  ],
);


/**
 * Anúncios de promoção publicada (Fase 8): dedupe forte por
 * promoção+cliente+canal ('internal' = sino no app, 'whatsapp' = fila).
 * A linha é reivindicada com onConflictDoNothing na mesma transação da
 * publicação; reeditar/reativar só alcança quem ainda não tem linha.
 */
export const promotionAnnouncementsTable = pgTable(
  'promotion_announcements',
  {
    id: id(),
    promotionId: integer('promotion_id')
      .notNull()
      .references(() => promotionsTable.id, { onDelete: 'cascade' }),
    clientId: integer('client_id')
      .notNull()
      .references(() => clientsTable.id, { onDelete: 'cascade' }),
    channel: text('channel').$type<'internal' | 'whatsapp'>().notNull(),
    notificationId: integer('notification_id').references(
      (): AnyPgColumn => notificationsTable.id,
      { onDelete: 'set null' },
    ),
    messageId: integer('message_id').references((): AnyPgColumn => messageQueueTable.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('promotion_announcements_promotion_client_channel_unique').on(
      t.promotionId,
      t.clientId,
      t.channel,
    ),
    index('promotion_announcements_client_id_idx').on(t.clientId),
  ],
);

export const rafflesTable = pgTable(
  'raffles',
  {
    id: id(),
    name: text('name').notNull(),
    description: text('description'),
    prize: text('prize'),
    imageUrl: text('image_url'),
    rules: text('rules'),
    startsAt: timestamp('starts_at', { withTimezone: true }),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    drawAt: timestamp('draw_at', { withTimezone: true }),
    status: text('status').$type<RaffleStatus>().notNull().default('rascunho'),
    winnerClientId: integer('winner_client_id').references(() => clientsTable.id, {
      onDelete: 'set null',
    }),
    resultNotes: text('result_notes'),
    // Auditoria do sorteio (Fase 7): semente, snapshot dos participantes no
    // momento do sorteio e hash do snapshot — resultado reproduzível/
    // conferível depois, mesmo se inscrições mudarem.
    drawSeed: text('draw_seed'),
    participantsSnapshot: jsonb('participants_snapshot')
      .$type<Array<Record<string, unknown>>>()
      .notNull()
      .default([]),
    participantsHash: text('participants_hash'),
    drawnAt: timestamp('drawn_at', { withTimezone: true }),
    // Sorteio automático na data/hora configurada (draw_at) pelo worker;
    // admin pode desligar e disparar só manualmente.
    autoDraw: boolean('auto_draw').notNull().default(true),
    // Como o sorteio foi disparado: 'automatico' (worker) ou 'manual'.
    drawMode: text('draw_mode').$type<'automatico' | 'manual'>(),
    // Regra de não-repetição: elegíveis congeladas no snapshot, quantas
    // ganhadoras anteriores foram excluídas e se o ciclo reiniciou
    // (todas as inscritas já tinham ganhado).
    eligibleCount: integer('eligible_count'),
    excludedPreviousWinners: integer('excluded_previous_winners'),
    cycleReset: boolean('cycle_reset').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('raffles_status_idx').on(t.status)],
);

export const raffleEntriesTable = pgTable(
  'raffle_entries',
  {
    id: id(),
    raffleId: integer('raffle_id')
      .notNull()
      .references(() => rafflesTable.id, { onDelete: 'cascade' }),
    clientId: integer('client_id')
      .notNull()
      .references(() => clientsTable.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('raffle_entries_raffle_client_unique').on(t.raffleId, t.clientId),
    index('raffle_entries_client_id_idx').on(t.clientId),
  ],
);

// ---------------------------------------------------------------------------
// Notificações e mensagens (automações)
// ---------------------------------------------------------------------------

export const notificationsTable = pgTable(
  'notifications',
  {
    id: id(),
    userId: integer('user_id')
      .notNull()
      .references(() => usersTable.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    body: text('body'),
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('notifications_user_read_created_idx').on(t.userId, t.readAt, t.createdAt)],
);

export const messageQueueTable = pgTable(
  'message_queue',
  {
    id: id(),
    channel: text('channel').$type<MessageChannel>().notNull(),
    recipient: text('recipient').notNull(),
    templateKey: text('template_key'),
    payload: jsonb('payload')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    body: text('body'),
    // Assunto (e-mail/push); categoria decide consentimento/preferência.
    subject: text('subject'),
    category: text('category')
      .$type<MessageCategory>()
      .notNull()
      .default('transacional'),
    status: text('status').$type<MessageStatus>().notNull().default('pendente'),
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    attempts: integer('attempts').notNull().default(0),
    // Worker (Fase 7): próxima tentativa (retry exponencial), teto de
    // tentativas e lock de processamento (claim atômico; lock vencido é
    // recuperável por outro worker).
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    maxAttempts: integer('max_attempts').notNull().default(5),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    lockedBy: text('locked_by'),
    lastError: text('last_error'),
    // Evita duplicar lembretes (ex.: "lembrete_24h:appointment:42"); NULL = sem dedupe.
    dedupeKey: text('dedupe_key').unique(),
    appointmentId: integer('appointment_id').references(() => appointmentsTable.id, {
      onDelete: 'set null',
    }),
    clientId: integer('client_id').references(() => clientsTable.id, {
      onDelete: 'set null',
    }),
    providerMessageId: text('provider_message_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('message_queue_status_scheduled_idx').on(t.status, t.scheduledAt),
    index('message_queue_status_next_attempt_idx').on(t.status, t.nextAttemptAt),
    index('message_queue_category_status_idx').on(t.category, t.status),
    index('message_queue_appointment_id_idx').on(t.appointmentId),
    index('message_queue_client_id_idx').on(t.clientId),
  ],
);

export const messageTemplatesTable = pgTable('message_templates', {
  id: id(),
  key: text('key').notNull().unique(),
  channel: text('channel').$type<MessageChannel>().notNull().default('whatsapp'),
  name: text('name').notNull(),
  body: text('body').notNull(),
  // Assunto padrão (e-mail/push) e template aprovado no provedor
  // (WhatsApp Cloud API): com provider_template_name preenchido o envio usa
  // o template da Meta com os parâmetros na ordem de `variables`; sem ele,
  // envia o texto renderizado (janela de 24h).
  subject: text('subject'),
  providerTemplateName: text('provider_template_name'),
  providerTemplateLanguage: text('provider_template_language')
    .notNull()
    .default('pt_BR'),
  variables: jsonb('variables').$type<string[]>().notNull().default([]),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * Tentativas de envio (Fase 7): uma linha por tentativa REAL de envio
 * (aguardar configuração não conta como tentativa). Guarda erro/resposta do
 * provedor sem segredos; provider_message_id só com confirmação do provedor.
 */
export const messageAttemptsTable = pgTable(
  'message_attempts',
  {
    id: id(),
    messageId: integer('message_id')
      .notNull()
      .references(() => messageQueueTable.id, { onDelete: 'cascade' }),
    attemptNumber: integer('attempt_number').notNull(),
    status: text('status').$type<MessageAttemptStatus>().notNull(),
    providerMessageId: text('provider_message_id'),
    error: text('error'),
    response: jsonb('response')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('message_attempts_message_id_idx').on(t.messageId),
    index('message_attempts_status_idx').on(t.status),
  ],
);

/**
 * Inscrições Web Push (Fase 7): uma por endpoint do navegador/aparelho.
 * 404/410 do serviço de push desativa a inscrição (is_active=false).
 */
export const pushSubscriptionsTable = pgTable(
  'push_subscriptions',
  {
    id: id(),
    userId: integer('user_id')
      .notNull()
      .references(() => usersTable.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull().unique(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    userAgent: text('user_agent'),
    isActive: boolean('is_active').notNull().default(true),
    lastSuccessAt: timestamp('last_success_at', { withTimezone: true }),
    lastFailureAt: timestamp('last_failure_at', { withTimezone: true }),
    failureCount: integer('failure_count').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('push_subscriptions_user_active_idx').on(t.userId, t.isActive),
  ],
);

// ---------------------------------------------------------------------------
// Configurações, preferências, auditoria, descontos e arquivos
// ---------------------------------------------------------------------------

export const salonSettingsTable = pgTable('salon_settings', {
  // Singleton: sempre a linha id = 1.
  id: integer('id').primaryKey().default(1),
  salonName: text('salon_name').notNull().default('Erides Souza Estúdio'),
  logoUrl: text('logo_url'),
  address: text('address'),
  phone: text('phone'),
  whatsapp: text('whatsapp'),
  email: text('email'),
  openingHours: jsonb('opening_hours').$type<OpeningHours>().notNull().default({}),
  cancellationPolicy: text('cancellation_policy'),
  latePolicy: text('late_policy'),
  toleranceMinutes: integer('tolerance_minutes').notNull().default(15),
  // Políticas de agendamento (Fase 4), aplicadas no backend:
  // antecedência mínima p/ cancelar/remarcar (horas), passo da grade de
  // horários ofertados (min), janela máxima de reserva (dias), confirmação
  // automática da reserva online e antecedência mínima p/ reservar (min).
  cancelMinHours: integer('cancel_min_hours').notNull().default(2),
  rescheduleMinHours: integer('reschedule_min_hours').notNull().default(2),
  slotStepMinutes: integer('slot_step_minutes').notNull().default(30),
  bookingAdvanceDays: integer('booking_advance_days').notNull().default(60),
  autoConfirm: boolean('auto_confirm').notNull().default(false),
  minBookingLeadMinutes: integer('min_booking_lead_minutes').notNull().default(60),
  // Validade da ficha de anamnese assinada, em meses (Fase 5).
  anamnesisValidityMonths: integer('anamnesis_validity_months').notNull().default(12),
  // Taxa de falta/cancelamento tardio (Fase 8 complementar). Padrão
  // SEGURO: desligada/zero até o admin definir — nunca inventar
  // cobrança. kind 'fixed' (centavos) ou 'percent' (% do serviço).
  // min_notice_hours null = usa cancelMinHours. applies_to subset de
  // ['no_show','late_cancel','late_reschedule'].
  noShowFeeEnabled: boolean('no_show_fee_enabled').notNull().default(false),
  noShowFeeKind: text('no_show_fee_kind')
    .$type<NoShowFeeKind>()
    .notNull()
    .default('fixed'),
  noShowFeeCents: integer('no_show_fee_cents').notNull().default(0),
  noShowFeePercent: integer('no_show_fee_percent').notNull().default(0),
  noShowFeeMinNoticeHours: integer('no_show_fee_min_notice_hours'),
  noShowFeeAppliesTo: jsonb('no_show_fee_applies_to')
    .$type<NoShowFeeEvent[]>()
    .notNull()
    .default(['no_show', 'late_cancel']),
  paymentMethods: jsonb('payment_methods')
    .$type<string[]>()
    .notNull()
    .default([]),
  officialTheme: jsonb('official_theme').$type<Record<string, unknown>>(),
  // Automações (Fase 7): lembretes/aniversário/desconto de aniversário.
  // {} = padrões; a normalização/validação vive na API
  // (artifacts/api-server/src/lib/automations.ts).
  automationSettings: jsonb('automation_settings')
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const userPreferencesTable = pgTable('user_preferences', {
  id: id(),
  userId: integer('user_id')
    .notNull()
    .unique()
    .references(() => usersTable.id, { onDelete: 'cascade' }),
  // Tema pessoal: papel de parede, cores, fonte, tamanho, transparência,
  // blur, arredondamento, claro/escuro etc.
  theme: jsonb('theme').$type<Record<string, unknown>>().notNull().default({}),
  // Preferências de notificação (Fase 7): transacional/promocional × canal.
  // {} = tudo ligado; normalização na API (lib/automations.ts).
  notificationPreferences: jsonb('notification_preferences')
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
  // Convite "adicione sua foto" dispensado (Fase 8): persistente por
  // conta p/ não repetir em outro aparelho. NULL = nunca dispensou.
  avatarPromptDismissedAt: timestamp('avatar_prompt_dismissed_at', {
    withTimezone: true,
  }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const auditLogsTable = pgTable(
  'audit_logs',
  {
    id: id(),
    userId: integer('user_id').references(() => usersTable.id, {
      onDelete: 'set null',
    }),
    action: text('action').notNull(),
    entity: text('entity'),
    entityId: text('entity_id'),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    ip: text('ip'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('audit_logs_user_created_idx').on(t.userId, t.createdAt),
    index('audit_logs_entity_idx').on(t.entity, t.entityId),
  ],
);

export const discountApprovalsTable = pgTable(
  'discount_approvals',
  {
    id: id(),
    clientId: integer('client_id')
      .notNull()
      .references(() => clientsTable.id, { onDelete: 'cascade' }),
    professionalId: integer('professional_id').references(
      () => professionalsTable.id,
      { onDelete: 'set null' },
    ),
    appointmentId: integer('appointment_id').references(() => appointmentsTable.id, {
      onDelete: 'set null',
    }),
    reason: text('reason'),
    // Quem pediu o desconto e o motivo da decisão do admin (Fase 7).
    requestedBy: integer('requested_by').references(() => usersTable.id, {
      onDelete: 'set null',
    }),
    decisionReason: text('decision_reason'),
    originalCents: integer('original_cents').notNull(),
    discountCents: integer('discount_cents').notNull(),
    finalCents: integer('final_cents').notNull(),
    status: text('status')
      .$type<DiscountApprovalStatus>()
      .notNull()
      .default('pendente'),
    decidedBy: integer('decided_by').references(() => usersTable.id, {
      onDelete: 'set null',
    }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('discount_approvals_status_idx').on(t.status),
    index('discount_approvals_client_id_idx').on(t.clientId),
    index('discount_approvals_appointment_id_idx').on(t.appointmentId),
    index('discount_approvals_requested_by_idx').on(t.requestedBy),
  ],
);

export const filesTable = pgTable(
  'files',
  {
    id: id(),
    ownerUserId: integer('owner_user_id').references(() => usersTable.id, {
      onDelete: 'set null',
    }),
    kind: text('kind').notNull(),
    url: text('url').notNull(),
    mimeType: text('mime_type'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    originalName: text('original_name'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('files_owner_user_id_idx').on(t.ownerUserId)],
);

// ---------------------------------------------------------------------------
// Satisfação pós-atendimento e galeria de trabalhos (Fase 8 complementar)
// ---------------------------------------------------------------------------

/**
 * Avaliação de satisfação: UMA por atendimento (unique appointment_id).
 * Cliente/profissional/serviço são derivados do atendimento no servidor
 * (nunca aceitos do corpo) e gravados para relatório/vitrine sem join
 * obrigatório. Publicação exige publish_consent vigente NESTA avaliação;
 * publish_identity decide nome+foto vs anônimo. Revogar o consentimento
 * de divulgação de foto (consents.divulgacao_foto) tira da vitrine as
 * avaliações name_photo mesmo com published=true (checado na leitura).
 */
export const appointmentReviewsTable = pgTable(
  'appointment_reviews',
  {
    id: id(),
    appointmentId: integer('appointment_id')
      .notNull()
      .unique()
      .references(() => appointmentsTable.id, { onDelete: 'cascade' }),
    clientId: integer('client_id')
      .notNull()
      .references(() => clientsTable.id, { onDelete: 'cascade' }),
    professionalId: integer('professional_id')
      .notNull()
      .references(() => professionalsTable.id, { onDelete: 'restrict' }),
    serviceId: integer('service_id')
      .notNull()
      .references(() => servicesTable.id, { onDelete: 'restrict' }),
    rating: integer('rating').notNull(),
    comment: text('comment'),
    publishConsent: boolean('publish_consent').notNull().default(false),
    publishIdentity: text('publish_identity').$type<ReviewPublishIdentity>(),
    published: boolean('published').notNull().default(false),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('appointment_reviews_client_id_idx').on(t.clientId),
    index('appointment_reviews_professional_id_idx').on(t.professionalId),
    index('appointment_reviews_service_id_idx').on(t.serviceId),
    index('appointment_reviews_published_created_idx').on(t.published, t.createdAt),
    check('appointment_reviews_rating_range', sql`${t.rating} BETWEEN 1 AND 5`),
  ],
);

/**
 * Convite de avaliação disparado na conclusão do atendimento: a linha
 * única por atendimento é a trava de idempotência (re-concluir não
 * duplica notificação interna nem mensagens da fila — estas também têm
 * dedupe_key por atendimento+canal). Sobrevive à limpeza do sino.
 */
export const appointmentReviewInvitesTable = pgTable(
  'appointment_review_invites',
  {
    id: id(),
    appointmentId: integer('appointment_id')
      .notNull()
      .unique()
      .references(() => appointmentsTable.id, { onDelete: 'cascade' }),
    clientId: integer('client_id')
      .notNull()
      .references(() => clientsTable.id, { onDelete: 'cascade' }),
    notificationId: integer('notification_id').references(
      () => notificationsTable.id,
      { onDelete: 'set null' },
    ),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('appointment_review_invites_client_id_idx').on(t.clientId)],
);

/**
 * Foto da galeria de trabalhos: vinculada a serviço + profissional e,
 * opcionalmente, a atendimento/cliente. Com cliente vinculada, só entra
 * com consentimento divulgacao_foto vigente dela (checado na criação e
 * de novo na leitura do feed); sem cliente, exige a declaração
 * no_identifiable_client. Nasce pending (moderação), salvo admin
 * publicar já aprovada por campo explícito. Imagem em data URL
 * jpeg/png/webp de até 300 KB validada por magic bytes na API.
 */
export const galleryPhotosTable = pgTable(
  'gallery_photos',
  {
    id: id(),
    serviceId: integer('service_id')
      .notNull()
      .references(() => servicesTable.id, { onDelete: 'restrict' }),
    professionalId: integer('professional_id')
      .notNull()
      .references(() => professionalsTable.id, { onDelete: 'restrict' }),
    appointmentId: integer('appointment_id').references(() => appointmentsTable.id, {
      onDelete: 'set null',
    }),
    clientId: integer('client_id').references(() => clientsTable.id, {
      onDelete: 'set null',
    }),
    imageUrl: text('image_url').notNull(),
    caption: text('caption'),
    shape: text('shape'),
    color: text('color'),
    technique: text('technique'),
    status: text('status').$type<GalleryPhotoStatus>().notNull().default('pending'),
    noIdentifiableClient: boolean('no_identifiable_client').notNull().default(false),
    createdBy: integer('created_by').references(() => usersTable.id, {
      onDelete: 'set null',
    }),
    moderatedBy: integer('moderated_by').references(() => usersTable.id, {
      onDelete: 'set null',
    }),
    moderatedAt: timestamp('moderated_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('gallery_photos_status_created_idx').on(t.status, t.createdAt),
    index('gallery_photos_service_id_idx').on(t.serviceId),
    index('gallery_photos_professional_id_idx').on(t.professionalId),
    index('gallery_photos_client_id_idx').on(t.clientId),
    index('gallery_photos_appointment_id_idx').on(t.appointmentId),
  ],
);

/** Curtida da galeria: uma por foto+cliente (unique), idempotente na API. */
export const galleryLikesTable = pgTable(
  'gallery_likes',
  {
    id: id(),
    photoId: integer('photo_id')
      .notNull()
      .references(() => galleryPhotosTable.id, { onDelete: 'cascade' }),
    clientId: integer('client_id')
      .notNull()
      .references(() => clientsTable.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('gallery_likes_photo_client_unique').on(t.photoId, t.clientId),
    index('gallery_likes_client_id_idx').on(t.clientId),
  ],
);

// ---------------------------------------------------------------------------
// Pacotes de serviços (Fase 8 complementar — pedido do Alex)
// ---------------------------------------------------------------------------

export type PackageValidityKind = 'mes_civil' | 'dias_corridos';
export type ClientPackageStatus =
  | 'aguardando_pagamento'
  | 'ativo'
  | 'vencido'
  | 'cancelado';
export type PackageUsageStatus = 'reservada' | 'consumida' | 'liberada';

/** Item snapshot do pacote contratado (termos da compra, imutáveis). */
export interface PackageItemSnapshot {
  serviceId: number;
  serviceName: string | null;
  sessionsPerPeriod: number;
}

/**
 * Modelo de pacote (ex.: "Mão + Pé": mão 4x/mês + pé 2x/mês por R$ X).
 * validity_kind 'mes_civil': saldo renova a cada mês civil
 * (America/Sao_Paulo) dentro da vigência; validity_days opcional
 * limita a vigência total desde a ativação (null = sem vencimento).
 * 'dias_corridos': total de sessões no período de validity_days
 * desde a ativação (baixa presencial integral ou ativação manual).
 * no_show decide se a falta debita; cancelamento nunca debita.
 */
export const packageTemplatesTable = pgTable(
  'package_templates',
  {
    id: id(),
    name: text('name').notNull(),
    description: text('description'),
    photoUrl: text('photo_url'),
    priceCents: integer('price_cents').notNull(),
    validityKind: text('validity_kind')
      .$type<PackageValidityKind>()
      .notNull()
      .default('mes_civil'),
    validityDays: integer('validity_days'),
    isActive: boolean('is_active').notNull().default(true),
    // Padrão false: falta com taxa NÃO debita pacote; só debita se o
    // admin configurar explicitamente no pacote.
    noShowConsumesSession: boolean('no_show_consumes_session')
      .notNull()
      .default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('package_templates_is_active_idx').on(t.isActive),
    check('package_templates_price_non_negative', sql`${t.priceCents} >= 0`),
  ],
);

export const packageItemsTable = pgTable(
  'package_items',
  {
    id: id(),
    packageId: integer('package_id')
      .notNull()
      .references(() => packageTemplatesTable.id, { onDelete: 'cascade' }),
    serviceId: integer('service_id')
      .notNull()
      .references(() => servicesTable.id, { onDelete: 'restrict' }),
    sessionsPerPeriod: integer('sessions_per_period').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('package_items_package_service_unique').on(t.packageId, t.serviceId),
    index('package_items_service_id_idx').on(t.serviceId),
    check(
      'package_items_sessions_positive',
      sql`${t.sessionsPerPeriod} > 0`,
    ),
  ],
);

/**
 * Pacote contratado por uma cliente. Snapshot completo dos termos
 * (nome, preço, validade, itens, política) — editar o modelo depois
 * não muda o que já foi vendido. Receita única em
 * financial_transaction_id (categoria 'Pacotes', pendente até a baixa
 * integral ativar). Status 'vencido' é calculado na leitura a partir
 * de expires_at; gravado: aguardando_pagamento|ativo|cancelado.
 */
export const clientPackagesTable = pgTable(
  'client_packages',
  {
    id: id(),
    clientId: integer('client_id')
      .notNull()
      .references(() => clientsTable.id, { onDelete: 'cascade' }),
    packageId: integer('package_id')
      .notNull()
      .references(() => packageTemplatesTable.id, { onDelete: 'restrict' }),
    packageName: text('package_name').notNull(),
    priceCents: integer('price_cents').notNull(),
    validityKind: text('validity_kind').$type<PackageValidityKind>().notNull(),
    validityDays: integer('validity_days'),
    itemsSnapshot: jsonb('items_snapshot')
      .$type<PackageItemSnapshot[]>()
      .notNull()
      .default([]),
    // Padrão false: falta com taxa NÃO debita pacote; só debita se o
    // admin configurar explicitamente no pacote.
    noShowConsumesSession: boolean('no_show_consumes_session')
      .notNull()
      .default(false),
    status: text('status')
      .$type<ClientPackageStatus>()
      .notNull()
      .default('aguardando_pagamento'),
    financialTransactionId: integer('financial_transaction_id').references(
      () => financialTransactionsTable.id,
      { onDelete: 'set null' },
    ),
    purchasedAt: timestamp('purchased_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    activatedAt: timestamp('activated_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('client_packages_client_status_idx').on(t.clientId, t.status),
    index('client_packages_package_id_idx').on(t.packageId),
    index('client_packages_financial_transaction_idx').on(
      t.financialTransactionId,
    ),
  ],
);

/**
 * Vínculo/consumo de sessão ligado ao agendamento. Agendar cria
 * 'reservada' (reserva lógica, NÃO debita o saldo oficial; conta
 * para disponibilidade de novos agendamentos). Concluir debita
 * ('consumida', uma vez). Cancelar libera ('liberada') sem debitar.
 * Unique parcial: um agendamento tem no máximo um vínculo ativo
 * (reservada|consumida). period_key: 'YYYY-MM' local (mes_civil, pelo início do
 * atendimento) ou 'total' (dias_corridos). allocated_cents = valor
 * alocado da sessão (preço do pacote / total de sessões do período)
 * p/ comissão/relatório sem dupla contagem de receita.
 */
export const packageUsagesTable = pgTable(
  'package_usages',
  {
    id: id(),
    clientPackageId: integer('client_package_id')
      .notNull()
      .references(() => clientPackagesTable.id, { onDelete: 'cascade' }),
    appointmentId: integer('appointment_id').references(
      () => appointmentsTable.id,
      { onDelete: 'set null' },
    ),
    serviceId: integer('service_id')
      .notNull()
      .references(() => servicesTable.id, { onDelete: 'restrict' }),
    periodKey: text('period_key').notNull(),
    status: text('status').$type<PackageUsageStatus>().notNull().default('reservada'),
    allocatedCents: integer('allocated_cents').notNull().default(0),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    releaseReason: text('release_reason'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('package_usages_appointment_active_unique')
      .on(t.appointmentId)
      .where(
        sql`${t.appointmentId} IS NOT NULL AND ${t.status} IN ('reservada', 'consumida')`,
      ),
    index('package_usages_client_package_period_idx').on(
      t.clientPackageId,
      t.periodKey,
      t.status,
    ),
    index('package_usages_appointment_id_idx').on(t.appointmentId),
  ],
);


// ---------------------------------------------------------------------------
// Taxa de falta/cancelamento tardio (Fase 8 complementar)
// ---------------------------------------------------------------------------

export type NoShowFeeKind = 'fixed' | 'percent';
export type NoShowFeeEvent = 'no_show' | 'late_cancel' | 'late_reschedule';
export type AppointmentFeeStatus = 'pendente' | 'isenta';

/** Snapshot da política gravado no agendamento no ato da reserva. */
export interface CancellationPolicySnapshot {
  version: 1;
  enabled: boolean;
  kind: NoShowFeeKind;
  fixedCents: number;
  percent: number;
  /** Valor calculado p/ este serviço (centavos). */
  feeCents: number;
  feeLabel: string;
  minNoticeHours: number;
  appliesTo: NoShowFeeEvent[];
  text: string;
  servicePriceCents: number | null;
  capturedAt: string;
}

/**
 * Cobrança de taxa gerada (unique appointment+motivo = idempotente em
 * retry/repetição de status). Recebível real em
 * financial_transaction_id (categoria 'Taxas', pagamento presencial
 * com baixa normal). Isenção nunca exclui: status 'isenta' + estorno
 * rastreável do lançamento + motivo/autor/data.
 */
export const appointmentFeesTable = pgTable(
  'appointment_fees',
  {
    id: id(),
    appointmentId: integer('appointment_id')
      .notNull()
      .references(() => appointmentsTable.id, { onDelete: 'cascade' }),
    clientId: integer('client_id')
      .notNull()
      .references(() => clientsTable.id, { onDelete: 'cascade' }),
    reason: text('reason').$type<NoShowFeeEvent>().notNull(),
    amountCents: integer('amount_cents').notNull(),
    status: text('status').$type<AppointmentFeeStatus>().notNull().default('pendente'),
    financialTransactionId: integer('financial_transaction_id').references(
      () => financialTransactionsTable.id,
      { onDelete: 'set null' },
    ),
    waivedBy: integer('waived_by').references(() => usersTable.id, {
      onDelete: 'set null',
    }),
    waivedReason: text('waived_reason'),
    waivedAt: timestamp('waived_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('appointment_fees_appointment_reason_unique').on(
      t.appointmentId,
      t.reason,
    ),
    index('appointment_fees_client_id_idx').on(t.clientId),
    index('appointment_fees_financial_transaction_idx').on(
      t.financialTransactionId,
    ),
  ],
);
