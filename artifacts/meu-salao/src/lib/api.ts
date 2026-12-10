// Cliente HTTP do contrato Meu Salão. Token Bearer em localStorage.
const BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';
export const TOKEN_KEY = 'meu-salao-token';

export type Role = 'admin' | 'client' | 'professional';
export interface User {
  id: string | number;
  name: string;
  email: string;
  role: Role;
  phone?: string | null;
  whatsapp?: string | null;
  birthDate?: string | null;
  avatarUrl?: string | null;
  /** Senha temporária criada pelo admin: trocar no primeiro login. */
  mustChangePassword?: boolean;
  createdAt?: string;
}
export interface SalonSettings {
  salonName?: string;
  logoUrl?: string | null;
  address?: string | null;
  phone?: string | null;
  whatsapp?: string | null;
  email?: string | null;
  openingHours?: unknown;
  cancellationPolicy?: string | null;
  latePolicy?: string | null;
  toleranceMinutes?: number | null;
  paymentMethods?: unknown;
  cancelMinHours?: number | null;
  rescheduleMinHours?: number | null;
  slotStepMinutes?: number | null;
  bookingAdvanceDays?: number | null;
  autoConfirm?: boolean | null;
  minBookingLeadMinutes?: number | null;
}
export interface Service {
  id: string | number; name: string; description?: string | null;
  photoUrl?: string | null; priceCents: number | null;
  durationMinutes?: number | null; bufferMinutes?: number | null;
}
export interface Professional {
  id: string | number; name: string; photoUrl?: string | null;
  specialties?: string[] | string | null;
}
/** Registros cujo formato detalhado chega nas próximas fases: leitura defensiva. */
export type AnyRecord = Record<string, unknown>;

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}

export function getToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}
export function setToken(token: string | null): void {
  clearApiCache(); // troca de conta: nada da sessão anterior pode vazar
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch { /* armazenamento indisponível */ }
}

/* ---------- performance: deduplicação + cache curto de catálogo ----------
   - GETs idênticos simultâneos compartilham UMA chamada (telas que montam
     juntas / StrictMode / polling sobreposto não duplicam rede).
   - Cache em memória SÓ para catálogo quase-estático (serviços,
     profissionais, settings do salão, termos), TTL curto. Dado operacional
     (agenda, financeiro, notificações, dashboard) NUNCA é cacheado: tela
     sempre mostra o estado atual do servidor.
   - Qualquer mutação (POST/PATCH/PUT/DELETE) invalida o cache inteiro:
     salvou serviço/profissional/settings, a próxima leitura vem da rede. */
const CACHEABLE_GET = /^\/api\/(services|professionals|salon\/settings|terms|admin\/(services|professionals|financial\/categories))(\?|$)/;
const CACHE_TTL_MS = 60_000;
const responseCache = new Map<string, { at: number; data: unknown }>();
const inFlight = new Map<string, Promise<unknown>>();

export function clearApiCache(): void {
  responseCache.clear();
  inFlight.clear();
}

async function apiRaw<T>(path: string, options: { method?: string; body?: unknown }): Promise<T> {
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method: options.method ?? 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
  } catch {
    throw new ApiError('Não foi possível conectar ao servidor. Verifique sua internet e tente novamente.', 0);
  }
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = (data as { message?: unknown } | null)?.message;
    throw new ApiError(typeof msg === 'string' && msg ? msg : 'Algo não saiu como esperado. Tente novamente.', res.status);
  }
  return data as T;
}

export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  if (method !== 'GET') {
    const result = await apiRaw<T>(path, options);
    clearApiCache();
    return result;
  }
  const key = `${getToken() ?? ''}\n${path}`;
  if (CACHEABLE_GET.test(path)) {
    const hit = responseCache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      // Clone: quem recebe não pode mutar o objeto guardado no cache.
      return structuredClone(hit.data) as T;
    }
  }
  const pending = inFlight.get(key);
  if (pending) return pending as Promise<T>;
  const promise = apiRaw<unknown>(path, options)
    .then((data) => {
      if (CACHEABLE_GET.test(path)) responseCache.set(key, { at: Date.now(), data });
      return data;
    })
    .finally(() => { inFlight.delete(key); });
  inFlight.set(key, promise);
  return promise as Promise<T>;
}

/** Aceita lista pura ou embrulhada ({items}/{data}/{services}...). */
export function asList<T>(data: unknown): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === 'object') {
    for (const key of ['items', 'data', 'services', 'professionals', 'promotions', 'raffles', 'appointments', 'notifications', 'results', 'clients', 'products', 'blocks', 'scheduleBlocks', 'movements', 'days', 'slots', 'schedule', 'history', 'upcoming', 'documents', 'anamneses', 'records', 'terms', 'consents', 'signatures', 'deliveries', 'messages', 'templates', 'entries', 'approvals', 'discountApprovals', 'today', 'channels']) {
      const v = (data as AnyRecord)[key];
      if (Array.isArray(v)) return v as T[];
    }
  }
  return [];
}

export function str(rec: AnyRecord | null | undefined, ...keys: string[]): string {
  if (!rec) return '';
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === 'string' && v.trim()) return v;
    if (typeof v === 'number') return String(v);
    if (v && typeof v === 'object') {
      const name = (v as AnyRecord)['name'];
      if (typeof name === 'string' && name.trim()) return name;
    }
  }
  return '';
}

/* =====================================================================
   Fase 4 — Operação: tipos normalizados + chamadas do contrato.
   Todas as rotas seguem a convenção existente do projeto: prefixo /api.
   Respostas são normalizadas aqui (nomes alternativos, numeric-string,
   listas embrulhadas) para as páginas trabalharem com tipos estáveis.
   ===================================================================== */

export type Id = string | number;

export interface ProfessionalServiceLink {
  serviceId: Id;
  priceCents: number | null;
  commissionPercent: number | null;
}

export interface ProfessionalFull extends Professional {
  phone?: string | null;
  commissionPercent: number | null;
  isActive: boolean;
  notes?: string | null;
  /** Serviços habilitados (vazio = backend não informou; não assumir "nenhum"). */
  services: ProfessionalServiceLink[];
  hasServiceInfo: boolean;
  /** Conta de acesso criada/vinculada pelo admin (sem conta = sem área administrativa). */
  userId?: Id | null;
  hasAccount?: boolean;
  account?: { id: Id; email: string; mustChangePassword?: boolean } | null;
}

export interface ServiceFull extends Service {
  category?: string | null;
  commissionPercent: number | null;
  isActive: boolean;
  sortOrder?: number | null;
  professionalIds: Id[];
}

export type AppointmentStatus =
  | 'aguardando_confirmacao' | 'confirmado' | 'em_andamento'
  | 'concluido' | 'cancelado' | 'nao_compareceu';

export interface Appointment {
  id: Id;
  clientId: Id | null;
  professionalId: Id | null;
  serviceId: Id | null;
  startsAt: string;
  endsAt: string;
  status: AppointmentStatus | string;
  priceCents: number | null;
  discountCents: number;
  packageApplied: boolean;
  packageRemainingAfter: number | null;
  cancellationFee: { status: string; feeCents: number; reason: string } | null;
  cancellationPolicyNotice: CancellationPolicyNotice | null;
  notes: string;
  cancelReason: string;
  lateMinutes: number | null;
  serviceName: string;
  professionalName: string;
  clientName: string;
  clientPhone: string;
  professionalPhotoUrl: string | null;
  raw: AnyRecord;
}

export interface Slot {
  startsAt: string;
  endsAt: string;
  priceCents: number | null;
  durationMinutes: number | null;
  professionalId?: Id;
  professionalName?: string;
}

export interface ClientRecord {
  id: Id | null;
  userId: Id | null;
  name: string;
  birthDate: string;
  phone: string;
  whatsapp: string;
  email: string;
  cpf: string;
  rg: string;
  address: string;
  cep: string;
  city: string;
  state: string;
  occupation: string;
  referredBy: string;
  preferences: unknown;
  preferencesText: string;
  notes: string;
  avatarUrl: string | null;
  isActive: boolean;
  createdAt: string;
  raw: AnyRecord;
}

export interface Product {
  id: Id;
  name: string;
  imageUrl: string | null;
  description: string;
  category: string;
  costCents: number | null;
  priceCents: number | null;
  stockQuantity: number;
  minStock: number;
  supplier: string;
  internalCode: string;
  isActive: boolean;
  lowStock: boolean;
  raw: AnyRecord;
}

export interface StockMovement {
  id: Id;
  productId: Id | null;
  kind: string;
  quantity: number;
  reason: string;
  createdAt: string;
  createdByName: string;
  raw: AnyRecord;
}

export interface ScheduleBlock {
  id: Id;
  professionalId: Id | null;
  professionalName: string;
  startsAt: string;
  endsAt: string;
  reason: string;
  kind: string;
  raw: AnyRecord;
}

export interface WorkingDay {
  weekday: number; // 0=domingo … 6=sábado
  startTime: string; // HH:MM
  endTime: string;
  isActive: boolean;
}

export interface HistoryEntry {
  id: string;
  title: string;
  description: string;
  createdAt: string;
  actorName: string;
}

/* ---------- helpers defensivos ---------- */

export function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

function rec(v: unknown): AnyRecord {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as AnyRecord) : {};
}

/** Desembrulha {appointment}/{client}/{profile}/{data}/{item}… ou devolve o próprio objeto. */
export function unwrap(data: unknown, ...keys: string[]): AnyRecord {
  const r = rec(data);
  for (const k of [...keys, 'data', 'item', 'result']) {
    const inner = r[k];
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) return inner as AnyRecord;
  }
  return r;
}

export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== null && v !== undefined && v !== '') p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

const STATUS_ALIASES: Record<string, AppointmentStatus> = {
  aguardando_confirmacao: 'aguardando_confirmacao', aguardando: 'aguardando_confirmacao',
  pendente: 'aguardando_confirmacao', pending: 'aguardando_confirmacao',
  awaiting_confirmation: 'aguardando_confirmacao', solicitado: 'aguardando_confirmacao',
  confirmado: 'confirmado', confirmed: 'confirmado',
  em_andamento: 'em_andamento', in_progress: 'em_andamento', iniciado: 'em_andamento', started: 'em_andamento',
  concluido: 'concluido', completed: 'concluido', done: 'concluido', finalizado: 'concluido',
  cancelado: 'cancelado', cancelled: 'cancelado', canceled: 'cancelado',
  nao_compareceu: 'nao_compareceu', no_show: 'nao_compareceu', falta: 'nao_compareceu', faltou: 'nao_compareceu',
};

export function normalizeStatus(v: unknown): string {
  const key = String(v ?? '').trim().toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\s-]+/g, '_');
  return STATUS_ALIASES[key] ?? key;
}

export function normalizeAppointment(data: unknown): Appointment {
  const a = unwrap(data, 'appointment');
  const service = rec(a['service']);
  const professional = rec(a['professional']);
  const client = rec(a['client']);
  return {
    id: (a['id'] as Id) ?? '',
    clientId: (a['clientId'] as Id) ?? (client['id'] as Id) ?? null,
    professionalId: (a['professionalId'] as Id) ?? (professional['id'] as Id) ?? null,
    serviceId: (a['serviceId'] as Id) ?? (service['id'] as Id) ?? null,
    startsAt: str(a, 'startsAt', 'startAt', 'scheduledAt', 'date', 'start'),
    endsAt: str(a, 'endsAt', 'endAt', 'end'),
    status: normalizeStatus(a['status']),
    priceCents: num(a['priceCents'] ?? a['price']),
    discountCents: num(a['discountCents']) ?? 0,
    packageApplied: a['packageApplied'] === true || rec(a['package'])['applied'] === true,
    packageRemainingAfter: num(a['remainingAfter'] ?? a['packageRemainingAfter']
      ?? rec(a['package'])['remainingAfter']),
    cancellationFee: (() => {
      const list = asList(a['fees']);
      const f = rec(a['cancellationFee'] ?? a['fee'] ?? list[0]);
      const feeCents = num(f['feeCents'] ?? f['amountCents'] ?? a['cancellationFeeCents']);
      if (!feeCents) return null;
      return { status: str(f, 'status') || 'lancada', feeCents, reason: str(f, 'waivedReason', 'reason') };
    })(),
    cancellationPolicyNotice: normalizeCancellationNotice(a['cancellationPolicyNotice']),
    notes: str(a, 'notes', 'note', 'observation'),
    cancelReason: str(a, 'cancelReason', 'cancellationReason'),
    lateMinutes: num(a['lateMinutes'] ?? a['delayMinutes']),
    serviceName: str(a, 'serviceName') || str(service, 'name'),
    professionalName: str(a, 'professionalName') || str(professional, 'name'),
    clientName: str(a, 'clientName') || str(client, 'name'),
    clientPhone: str(a, 'clientPhone', 'clientWhatsapp') || str(client, 'whatsapp', 'phone'),
    professionalPhotoUrl: str(a, 'professionalPhotoUrl') || str(professional, 'photoUrl', 'avatarUrl') || null,
    raw: a,
  };
}

function normalizeServiceLinks(v: unknown): ProfessionalServiceLink[] {
  if (!Array.isArray(v)) return [];
  const out: ProfessionalServiceLink[] = [];
  for (const item of v) {
    if (typeof item === 'number' || typeof item === 'string') {
      out.push({ serviceId: item, priceCents: null, commissionPercent: null });
    } else if (item && typeof item === 'object') {
      const r = item as AnyRecord;
      const serviceId = (r['serviceId'] as Id) ?? (rec(r['service'])['id'] as Id) ?? (r['id'] as Id);
      if (serviceId === undefined || serviceId === null) continue;
      out.push({
        serviceId,
        priceCents: num(r['priceCents']),
        commissionPercent: num(r['commissionPercent']),
      });
    }
  }
  return out;
}

export function normalizeProfessional(data: unknown): ProfessionalFull {
  const p = unwrap(data, 'professional');
  const rawServices = p['services'] ?? p['enabledServices'] ?? p['professionalServices'] ?? p['serviceIds'];
  const specs = p['specialties'];
  return {
    id: (p['id'] as Id) ?? '',
    name: str(p, 'name'),
    photoUrl: str(p, 'photoUrl', 'avatarUrl', 'imageUrl') || null,
    specialties: Array.isArray(specs) ? (specs as string[]) : (typeof specs === 'string' ? specs : null),
    phone: str(p, 'phone', 'whatsapp') || null,
    commissionPercent: num(p['commissionPercent']),
    isActive: p['isActive'] !== false && p['active'] !== false,
    notes: str(p, 'notes') || null,
    services: normalizeServiceLinks(rawServices),
    hasServiceInfo: Array.isArray(rawServices) && rawServices.length > 0,
    userId: (p['userId'] as Id | null) ?? null,
    hasAccount: p['hasAccount'] === true || p['userId'] != null,
    account: p['account'] && typeof p['account'] === 'object'
      ? {
          id: (rec(p['account'])['id'] as Id) ?? '',
          email: str(rec(p['account']), 'email'),
          mustChangePassword: rec(p['account'])['mustChangePassword'] === true,
        }
      : null,
  };
}

export function normalizeService(data: unknown): ServiceFull {
  const s = unwrap(data, 'service');
  const pros = s['professionalIds'] ?? s['professionals'] ?? s['enabledProfessionalIds'];
  return {
    id: (s['id'] as Id) ?? '',
    name: str(s, 'name'),
    description: str(s, 'description') || null,
    photoUrl: str(s, 'photoUrl', 'imageUrl') || null,
    priceCents: num(s['priceCents']),
    durationMinutes: num(s['durationMinutes']),
    bufferMinutes: num(s['bufferMinutes']),
    category: str(s, 'category') || null,
    commissionPercent: num(s['commissionPercent']),
    isActive: s['isActive'] !== false && s['active'] !== false,
    sortOrder: num(s['sortOrder']),
    professionalIds: Array.isArray(pros)
      ? pros.map((x) => (x && typeof x === 'object' ? ((x as AnyRecord)['id'] as Id) : (x as Id))).filter((x) => x !== undefined && x !== null)
      : [],
  };
}

export function normalizeClient(data: unknown): ClientRecord {
  const c = unwrap(data, 'client', 'profile');
  const user = rec(c['user']);
  const prefs = c['preferences'];
  const prefsText = typeof prefs === 'string' ? prefs
    : prefs && typeof prefs === 'object'
      ? str(prefs as AnyRecord, 'notes', 'text', 'descricao') ||
        Object.entries(prefs as AnyRecord).filter(([, v]) => typeof v === 'string' && v)
          .map(([k, v]) => `${k}: ${v as string}`).join('\n')
      : '';
  const pick = (...keys: string[]) => str(c, ...keys) || str(user, ...keys);
  return {
    id: (c['id'] as Id) ?? (c['clientId'] as Id) ?? null,
    userId: (c['userId'] as Id) ?? (user['id'] as Id) ?? null,
    name: pick('name'),
    birthDate: pick('birthDate').slice(0, 10),
    phone: pick('phone'),
    whatsapp: pick('whatsapp'),
    email: pick('email'),
    cpf: pick('cpf'),
    rg: pick('rg'),
    address: pick('address'),
    cep: pick('cep', 'zipCode'),
    city: pick('city'),
    state: pick('state', 'uf'),
    occupation: pick('occupation', 'profession'),
    referredBy: pick('referredBy', 'indication'),
    preferences: prefs ?? null,
    preferencesText: prefsText,
    notes: pick('notes', 'observation'),
    avatarUrl: pick('avatarUrl', 'photoUrl') || null,
    isActive: c['isActive'] !== false && c['active'] !== false,
    createdAt: pick('createdAt'),
    raw: c,
  };
}

export function normalizeProduct(data: unknown): Product {
  const p = unwrap(data, 'product');
  const stock = num(p['stockQuantity'] ?? p['stock'] ?? p['quantity']) ?? 0;
  const min = num(p['minStock'] ?? p['minStockQuantity'] ?? p['minimumStock']) ?? 0;
  return {
    id: (p['id'] as Id) ?? '',
    name: str(p, 'name'),
    imageUrl: str(p, 'imageUrl', 'photoUrl') || null,
    description: str(p, 'description'),
    category: str(p, 'category'),
    costCents: num(p['costCents']),
    priceCents: num(p['priceCents']),
    stockQuantity: stock,
    minStock: min,
    supplier: str(p, 'supplier'),
    internalCode: str(p, 'internalCode', 'sku', 'code'),
    isActive: p['isActive'] !== false && p['active'] !== false,
    lowStock: p['lowStock'] === true || stock <= min,
    raw: p,
  };
}

export function normalizeMovement(data: unknown): StockMovement {
  const m = unwrap(data, 'movement');
  return {
    id: (m['id'] as Id) ?? '',
    productId: (m['productId'] as Id) ?? null,
    kind: String(m['kind'] ?? m['type'] ?? ''),
    quantity: num(m['quantity']) ?? 0,
    reason: str(m, 'reason', 'notes', 'description'),
    createdAt: str(m, 'createdAt'),
    createdByName: str(m, 'createdByName', 'userName') || str(rec(m['createdBy']), 'name'),
    raw: m,
  };
}

export function normalizeBlock(data: unknown): ScheduleBlock {
  const b = unwrap(data, 'block', 'scheduleBlock');
  return {
    id: (b['id'] as Id) ?? '',
    professionalId: (b['professionalId'] as Id) ?? (rec(b['professional'])['id'] as Id) ?? null,
    professionalName: str(b, 'professionalName') || str(rec(b['professional']), 'name'),
    startsAt: str(b, 'startsAt', 'startAt', 'start'),
    endsAt: str(b, 'endsAt', 'endAt', 'end'),
    reason: str(b, 'reason', 'notes'),
    kind: String(b['kind'] ?? b['type'] ?? 'bloqueio'),
    raw: b,
  };
}

/* ---------- catálogo e disponibilidade (cliente) ---------- */

export async function fetchServices(): Promise<ServiceFull[]> {
  return asList(await api('/api/services')).map(normalizeService);
}

export async function fetchProfessionals(): Promise<ProfessionalFull[]> {
  return asList(await api('/api/professionals')).map(normalizeProfessional);
}

export async function fetchAvailability(serviceId: Id, professionalId: Id, date: string): Promise<Slot[]> {
  const data = await api<unknown>(`/api/availability${qs({ serviceId, professionalId, date })}`);
  const list = Array.isArray(data) ? data : asList(rec(data)['slots'] ?? data);
  return (list as AnyRecord[]).map((s) => ({
    startsAt: str(s, 'startsAt', 'startAt', 'start', 'time'),
    endsAt: str(s, 'endsAt', 'endAt', 'end'),
    priceCents: num(s['priceCents']),
    durationMinutes: num(s['durationMinutes']),
    professionalId: (s['professionalId'] as Id) ?? professionalId,
  })).filter((s) => s.startsAt);
}

/** Mapa data -> tem horário. Lança erro se o endpoint não responder (a UI degrada). */
export async function fetchAvailabilityDays(
  serviceId: Id, professionalId: Id, from: string, to: string,
): Promise<Map<string, boolean>> {
  const data = await api<unknown>(`/api/availability/days${qs({ serviceId, professionalId, from, to })}`);
  const list = Array.isArray(data) ? data : asList(rec(data)['days'] ?? data);
  const map = new Map<string, boolean>();
  for (const d of list as AnyRecord[]) {
    const date = str(d, 'date', 'day').slice(0, 10);
    if (date) map.set(date, d['hasSlots'] === true || d['available'] === true || (num(d['slotsCount']) ?? 0) > 0);
  }
  return map;
}

/* ---------- agendamentos da cliente ---------- */

export async function createMyAppointment(body: {
  serviceId: Id; professionalId: Id; startsAt: string; notes?: string; promotionId?: Id;
  consents?: PersistentConsentChoices;
}): Promise<Appointment> {
  return normalizeAppointment(await api('/api/me/appointments', { method: 'POST', body }));
}

export async function fetchMyAppointments(): Promise<Appointment[]> {
  const data = await api<unknown>('/api/me/appointments');
  const r = rec(data);
  const merged = [...asList(r['upcoming'] ?? []), ...asList(r['history'] ?? []), ...asList(r['past'] ?? [])];
  const list = merged.length ? merged : asList(data);
  return list.map(normalizeAppointment)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

export async function cancelMyAppointment(id: Id, reason?: string): Promise<Appointment> {
  return normalizeAppointment(await api(`/api/me/appointments/${encodeURIComponent(String(id))}/cancel`, {
    method: 'POST', body: reason ? { reason } : {},
  }));
}

export async function rescheduleMyAppointment(id: Id, startsAt: string): Promise<Appointment> {
  return normalizeAppointment(await api(`/api/me/appointments/${encodeURIComponent(String(id))}/reschedule`, {
    method: 'POST', body: { startsAt },
  }));
}

/* ---------- perfil da cliente ---------- */

export async function fetchMyProfile(): Promise<ClientRecord> {
  const data = await api<unknown>('/api/me/profile');
  const r = rec(data);
  // Aceita {profile}, {client}, {user, client} ou objeto plano.
  const merged: AnyRecord = { ...rec(r['user']), ...rec(r['client']), ...rec(r['profile']) };
  return normalizeClient(Object.keys(merged).length ? merged : data);
}

export async function patchMyProfile(body: Record<string, unknown>): Promise<ClientRecord> {
  const data = await api<unknown>('/api/me/profile', { method: 'PATCH', body });
  const r = rec(data);
  const merged: AnyRecord = { ...rec(r['user']), ...rec(r['client']), ...rec(r['profile']) };
  return normalizeClient(Object.keys(merged).length ? merged : data);
}

/* ---------- admin: clientes ---------- */

export interface Paged<T> { items: T[]; total: number | null; page: number; hasMore: boolean }

function paged<T>(data: unknown, page: number, map: (x: unknown) => T): Paged<T> {
  const r = rec(data);
  const items = asList(data).map(map);
  const total = num(r['total'] ?? r['totalCount'] ?? r['count']);
  const pageSize = num(r['pageSize'] ?? r['perPage'] ?? r['limit']);
  const hasMore = typeof r['hasMore'] === 'boolean' ? r['hasMore']
    : total !== null ? page * (pageSize ?? items.length) < total
    : items.length > 0 && pageSize !== null ? items.length >= pageSize : false;
  return { items, total, page, hasMore };
}

export async function fetchAdminClients(search: string, page: number): Promise<Paged<ClientRecord>> {
  const data = await api<unknown>(`/api/admin/clients${qs({ q: search.trim() || undefined, page })}`);
  return paged(data, page, normalizeClient);
}

export async function fetchAdminClient(id: Id): Promise<ClientRecord> {
  return normalizeClient(await api(`/api/admin/clients/${encodeURIComponent(String(id))}`));
}

export async function createAdminClient(body: Record<string, unknown>): Promise<ClientRecord> {
  return normalizeClient(await api('/api/admin/clients', { method: 'POST', body }));
}

export async function patchAdminClient(id: Id, body: Record<string, unknown>): Promise<ClientRecord> {
  return normalizeClient(await api(`/api/admin/clients/${encodeURIComponent(String(id))}`, { method: 'PATCH', body }));
}

export async function fetchClientHistory(id: Id): Promise<HistoryEntry[]> {
  const data = await api<unknown>(`/api/admin/clients/${encodeURIComponent(String(id))}/history`);
  const r = rec(data);
  const list = asList(r['history'] ?? r['changes'] ?? r['events'] ?? data);
  return (list as AnyRecord[]).map((h, i) => ({
    id: String(h['id'] ?? i),
    title: str(h, 'title', 'action', 'kind', 'type') || 'Alteração',
    description: str(h, 'description', 'details', 'summary', 'message') ||
      (h['changes'] ? JSON.stringify(h['changes']) : ''),
    createdAt: str(h, 'createdAt', 'at', 'date'),
    actorName: str(h, 'actorName', 'userName', 'changedByName') || str(rec(h['actor'] ?? h['user']), 'name'),
  }));
}

/* ---------- admin: profissionais ---------- */

/** Lista admin; se a rota admin ainda não existir (404), usa a pública e avisa via flag. */
export async function fetchAdminProfessionals(): Promise<{ items: ProfessionalFull[]; fromPublicList: boolean }> {
  try {
    const data = await api<unknown>('/api/admin/professionals');
    return { items: asList(data).map(normalizeProfessional), fromPublicList: false };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      return { items: await fetchProfessionals(), fromPublicList: true };
    }
    throw e;
  }
}

export async function fetchAdminProfessional(id: Id): Promise<{ professional: ProfessionalFull; schedule: WorkingDay[] | null; performance: AnyRecord | null }> {
  const data = await api<unknown>(`/api/admin/professionals/${encodeURIComponent(String(id))}`);
  const r = unwrap(data, 'professional');
  const scheduleRaw = r['schedule'] ?? r['workingHours'] ?? r['schedules'] ?? rec(data)['schedule'];
  return {
    professional: normalizeProfessional(r),
    schedule: Array.isArray(scheduleRaw) ? normalizeSchedule(scheduleRaw as AnyRecord[]) : null,
    performance: (rec(r['performance']).constructor === Object && Object.keys(rec(r['performance'])).length)
      ? rec(r['performance']) : null,
  };
}

export function normalizeSchedule(list: AnyRecord[]): WorkingDay[] {
  const byDay = new Map<number, WorkingDay>();
  for (const row of list) {
    const weekday = num(row['weekday'] ?? row['dayOfWeek'] ?? row['day']);
    if (weekday === null || weekday < 0 || weekday > 6) continue;
    byDay.set(weekday, {
      weekday,
      startTime: str(row, 'startTime', 'startsAt', 'start').slice(0, 5) || '09:00',
      endTime: str(row, 'endTime', 'endsAt', 'end').slice(0, 5) || '18:00',
      isActive: row['isActive'] !== false && row['active'] !== false && row['enabled'] !== false,
    });
  }
  return Array.from({ length: 7 }, (_, weekday) =>
    byDay.get(weekday) ?? { weekday, startTime: '09:00', endTime: '18:00', isActive: false });
}

export async function createAdminProfessional(body: Record<string, unknown>): Promise<ProfessionalFull> {
  return normalizeProfessional(await api('/api/admin/professionals', { method: 'POST', body }));
}

export async function patchAdminProfessional(id: Id, body: Record<string, unknown>): Promise<ProfessionalFull> {
  return normalizeProfessional(await api(`/api/admin/professionals/${encodeURIComponent(String(id))}`, { method: 'PATCH', body }));
}

export interface ProfessionalAccountResult {
  account: { id: Id; email: string; mustChangePassword?: boolean };
  /** Senha temporária: aparece uma única vez, p/ o admin repassar. */
  temporaryPassword: string | null;
  linkedExistingAccount: boolean;
}

export async function createProfessionalAccount(
  professionalId: Id, email: string,
): Promise<ProfessionalAccountResult> {
  return api(`/api/admin/professionals/${encodeURIComponent(String(professionalId))}/account`, {
    method: 'POST', body: { email },
  });
}

export async function resetProfessionalAccountPassword(
  professionalId: Id,
): Promise<{ temporaryPassword: string }> {
  return api(
    `/api/admin/professionals/${encodeURIComponent(String(professionalId))}/account/reset-password`,
    { method: 'POST' },
  );
}

export async function deactivateProfessionalAccount(professionalId: Id): Promise<void> {
  await api(`/api/admin/professionals/${encodeURIComponent(String(professionalId))}/account`, {
    method: 'DELETE',
  });
}

export interface MyProfessional {
  id: Id;
  name: string;
  photoUrl: string | null;
  services: ServiceFull[];
}

/** Cadastro da profissional logada (403 p/ cliente/sem vínculo). */
export async function fetchMyProfessional(): Promise<MyProfessional> {
  const data = rec(await api('/api/me/professional'));
  return {
    id: (data['id'] as Id) ?? '',
    name: str(data, 'name'),
    photoUrl: str(data, 'photoUrl') || null,
    services: asList(data['services']).map(normalizeService),
  };
}

export async function deleteAdminProfessional(id: Id): Promise<void> {
  await api(`/api/admin/professionals/${encodeURIComponent(String(id))}`, { method: 'DELETE' });
}

export async function fetchProfessionalSchedule(id: Id): Promise<WorkingDay[]> {
  // Backend (frente A): a grade vem no detalhe da profissional (schedules[]).
  const data = await api<unknown>(`/api/admin/professionals/${encodeURIComponent(String(id))}`);
  const r = unwrap(data, 'professional');
  const list = asList(r['schedules'] ?? r['schedule'] ?? r['workingHours']);
  return normalizeSchedule(list as AnyRecord[]);
}

export async function saveProfessionalSchedule(id: Id, schedule: WorkingDay[]): Promise<void> {
  await api(`/api/admin/professionals/${encodeURIComponent(String(id))}/schedules`, {
    method: 'PUT', body: { schedules: schedule },
  });
}

export async function saveProfessionalServices(id: Id, services: ProfessionalServiceLink[]): Promise<void> {
  await api(`/api/admin/professionals/${encodeURIComponent(String(id))}/services`, {
    method: 'PUT', body: { services },
  });
}

export async function fetchProfessionalPerformance(id: Id, from: string, to: string): Promise<AnyRecord> {
  const data = await api<unknown>(
    `/api/admin/professionals/${encodeURIComponent(String(id))}/performance${qs({ from, to })}`);
  return unwrap(data, 'performance');
}

/* ---------- admin: serviços ---------- */

export async function fetchAdminServices(): Promise<{ items: ServiceFull[]; fromPublicList: boolean }> {
  try {
    const data = await api<unknown>('/api/admin/services');
    return { items: asList(data).map(normalizeService), fromPublicList: false };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      return { items: await fetchServices(), fromPublicList: true };
    }
    throw e;
  }
}

export async function createAdminService(body: Record<string, unknown>): Promise<ServiceFull> {
  return normalizeService(await api('/api/admin/services', { method: 'POST', body }));
}

export async function patchAdminService(id: Id, body: Record<string, unknown>): Promise<ServiceFull> {
  return normalizeService(await api(`/api/admin/services/${encodeURIComponent(String(id))}`, { method: 'PATCH', body }));
}

export async function deleteAdminService(id: Id): Promise<void> {
  await api(`/api/admin/services/${encodeURIComponent(String(id))}`, { method: 'DELETE' });
}

/* ---------- admin: produtos e estoque ---------- */

export async function fetchAdminProducts(search?: string): Promise<Product[]> {
  const data = await api<unknown>(`/api/admin/products${qs({ search: search?.trim() || undefined })}`);
  return asList(data).map(normalizeProduct);
}

export async function fetchLowStockProducts(): Promise<Product[]> {
  const data = await api<unknown>('/api/admin/products/low-stock');
  return asList(data).map(normalizeProduct);
}

export async function createAdminProduct(body: Record<string, unknown>): Promise<Product> {
  return normalizeProduct(await api('/api/admin/products', { method: 'POST', body }));
}

export async function patchAdminProduct(id: Id, body: Record<string, unknown>): Promise<Product> {
  return normalizeProduct(await api(`/api/admin/products/${encodeURIComponent(String(id))}`, { method: 'PATCH', body }));
}

export async function deleteAdminProduct(id: Id): Promise<void> {
  await api(`/api/admin/products/${encodeURIComponent(String(id))}`, { method: 'DELETE' });
}

export async function fetchProductMovements(id: Id): Promise<StockMovement[]> {
  const data = await api<unknown>(`/api/admin/products/${encodeURIComponent(String(id))}/movements`);
  const r = rec(data);
  return asList(r['movements'] ?? data).map(normalizeMovement);
}

export async function createProductMovement(
  id: Id, body: { kind: string; quantity: number; reason?: string },
): Promise<StockMovement> {
  return normalizeMovement(await api(`/api/admin/products/${encodeURIComponent(String(id))}/movements`, {
    method: 'POST', body,
  }));
}

export async function sellProduct(
  id: Id, body: { quantity: number; paymentMethod: string; clientId?: Id },
): Promise<AnyRecord> {
  return unwrap(await api(`/api/admin/products/${encodeURIComponent(String(id))}/sell`, {
    method: 'POST', body,
  }), 'sale', 'product');
}

/* ---------- admin: agenda, agendamentos e bloqueios ---------- */

export async function fetchAdminAgenda(params: {
  from: string; to: string; professionalId?: Id | ''; serviceId?: Id | ''; status?: string;
}): Promise<Appointment[]> {
  const data = await api<unknown>(`/api/admin/agenda${qs({
    from: params.from, to: params.to,
    professionalId: params.professionalId || undefined,
    serviceId: params.serviceId || undefined,
    status: params.status || undefined,
  })}`);
  const r = rec(data);
  return asList(r['appointments'] ?? data).map(normalizeAppointment)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

export async function createAdminAppointment(body: Record<string, unknown>): Promise<Appointment> {
  return normalizeAppointment(await api('/api/admin/appointments', { method: 'POST', body }));
}

export async function patchAdminAppointment(id: Id, body: Record<string, unknown>): Promise<Appointment> {
  return normalizeAppointment(await api(`/api/admin/appointments/${encodeURIComponent(String(id))}`, {
    method: 'PATCH', body,
  }));
}

export async function setAdminAppointmentStatus(
  id: Id, status: string, extra: Record<string, unknown> = {},
): Promise<Appointment> {
  return normalizeAppointment(await api(`/api/admin/appointments/${encodeURIComponent(String(id))}/status`, {
    method: 'POST', body: { status, ...extra },
  }));
}

export async function fetchScheduleBlocks(params: {
  from?: string; to?: string; professionalId?: Id | '';
} = {}): Promise<ScheduleBlock[]> {
  const data = await api<unknown>(`/api/admin/schedule-blocks${qs({
    from: params.from, to: params.to,
    professionalId: params.professionalId || undefined,
  })}`);
  const r = rec(data);
  return asList(r['blocks'] ?? r['scheduleBlocks'] ?? data).map(normalizeBlock)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

export async function createScheduleBlock(body: {
  professionalId: Id | null; startsAt: string; endsAt: string; kind: string; reason?: string;
}): Promise<ScheduleBlock> {
  return normalizeBlock(await api('/api/admin/schedule-blocks', { method: 'POST', body }));
}

export async function patchScheduleBlock(id: Id, body: Record<string, unknown>): Promise<ScheduleBlock> {
  return normalizeBlock(await api(`/api/admin/schedule-blocks/${encodeURIComponent(String(id))}`, {
    method: 'PATCH', body,
  }));
}

export async function deleteScheduleBlock(id: Id): Promise<void> {
  await api(`/api/admin/schedule-blocks/${encodeURIComponent(String(id))}`, { method: 'DELETE' });
}

/* =====================================================================
   Fase 5 — Anamnese, consentimentos, documentos e prontuário.
   Contrato exato da fase; normalização defensiva só de apresentação
   (listas embrulhadas / campos alternativos), sem inventar dados.
   ===================================================================== */

export type AnswerValue = 'sim' | 'nao' | 'nao_sei';

export interface AnamnesisAnswers {
  gestacao?: AnswerValue;
  diabetes?: AnswerValue;
  roeUnhas?: AnswerValue;
  unhaEncravada?: AnswerValue;
  alergia?: AnswerValue;
  alergiaDetalhe?: string;
  retiraCuticula?: AnswerValue;
  micose?: AnswerValue;
  medicamento?: AnswerValue;
  medicamentoDetalhe?: string;
  atividadeFisica?: AnswerValue;
  piscinaPraia?: AnswerValue;
  observacoes?: string;
}

export type NailCondition = 'nenhuma' | 'descamacao' | 'descolamento' | 'manchas' | 'estrias' | 'outros';

export interface NailConditions {
  condicoes: NailCondition[];
  outrosDescricao?: string;
}

export type ConsentKind = 'procedimento' | 'foto_interna' | 'divulgacao_foto' | 'marketing';
export type ConsentChoices = Record<ConsentKind, boolean>;

export interface Consent {
  kind: ConsentKind | string;
  granted: boolean;
  termVersion: string;
  grantedAt: string;
  revokedAt: string;
  raw: AnyRecord;
}

export interface Term {
  kind: ConsentKind | string;
  title: string;
  body: string;
  version: string;
  raw: AnyRecord;
}

export interface AnamnesisPrefill {
  name: string; email: string; phone: string; whatsapp: string;
  birthDate: string; address: string; city: string; state: string;
  cep: string; cpf: string;
}

export interface AnamnesisForm {
  id: Id | null;
  clientId: Id | null;
  appointmentId: Id | null;
  answers: AnamnesisAnswers;
  nailConditions: NailConditions;
  signedAt: string;
  validUntil: string;
  createdAt: string;
  updatedAt: string;
  raw: AnyRecord;
}

export interface AnamnesisStatus {
  hasValid: boolean;
  expired: boolean;
  signedAt: string;
  validUntil: string;
}

export interface MyAnamnesis {
  form: AnamnesisForm | null;
  draft: AnamnesisForm | null;
  status: AnamnesisStatus;
  prefill: AnamnesisPrefill;
  consents: Consent[];
  riskFlags: string[];
}

export type TechniqueKind = 'gel' | 'fibra_vidro' | 'acrigel' | 'porcelana' | 'outra';

export interface TechniqueInput {
  tecnica: TechniqueKind;
  tecnicaOutra?: string;
  cor?: string;
  formato?: string;
  detalhes?: string;
  produtosUtilizados?: string;
  observacoes?: string;
  dataProcedimento: string;
  manutencaoPrevista?: string;
  fotos?: string[];
}

export interface TechniqueRecord extends TechniqueInput {
  id: Id | null;
  appointmentId: Id | null;
  clientId: Id | null;
  professionalName: string;
  serviceName: string;
  createdAt: string;
  raw: AnyRecord;
}

export interface DocumentSignature {
  id: Id | null;
  role: string;
  name: string;
  signedAt: string;
  raw: AnyRecord;
}

export interface DocumentDelivery {
  id: Id | null;
  channel: string;
  status: string;
  sentAt: string;
  createdAt: string;
  error: string;
  raw: AnyRecord;
}

export interface SalonDocument {
  id: Id;
  kind: string;
  title: string;
  status: string;
  clientId: Id | null;
  clientName: string;
  appointmentId: Id | null;
  hash: string;
  createdAt: string;
  signedAt: string;
  finalizedAt: string;
  deliveryStatus: string;
  signatures: DocumentSignature[];
  deliveries: DocumentDelivery[];
  raw: AnyRecord;
}

export interface Prontuario {
  anamneses: AnamnesisForm[];
  documents: SalonDocument[];
  records: TechniqueRecord[];
  appointments: Appointment[];
  clientName: string;
  raw: AnyRecord;
}

export interface AdminAnamnesisItem {
  id: Id | null;
  clientId: Id | null;
  clientName: string;
  email: string;
  phone: string;
  hasValid: boolean;
  expired: boolean;
  exists: boolean;
  signedAt: string;
  validUntil: string;
  riskFlags: string[];
  form: AnamnesisForm | null;
  raw: AnyRecord;
}

/* ---------- normalização Fase 5 ---------- */

const ANSWER_KEYS = [
  'gestacao', 'diabetes', 'roeUnhas', 'unhaEncravada', 'alergia', 'retiraCuticula',
  'micose', 'medicamento', 'atividadeFisica', 'piscinaPraia',
] as const;

function normalizeAnswers(v: unknown): AnamnesisAnswers {
  const r = rec(v);
  const out: AnamnesisAnswers = {};
  for (const k of ANSWER_KEYS) {
    const val = r[k];
    if (val === 'sim' || val === 'nao' || val === 'nao_sei') out[k] = val;
  }
  for (const k of ['alergiaDetalhe', 'medicamentoDetalhe', 'observacoes'] as const) {
    const val = r[k];
    if (typeof val === 'string' && val.trim()) out[k] = val;
  }
  return out;
}

const NAIL_VALUES: NailCondition[] = ['nenhuma', 'descamacao', 'descolamento', 'manchas', 'estrias', 'outros'];

function normalizeNailConditions(v: unknown): NailConditions {
  const r = rec(v);
  const list = Array.isArray(r['condicoes']) ? r['condicoes'] : Array.isArray(v) ? v : [];
  const condicoes = list.filter((x): x is NailCondition =>
    typeof x === 'string' && (NAIL_VALUES as string[]).includes(x));
  const outros = str(r, 'outrosDescricao', 'outros');
  return { condicoes, ...(outros ? { outrosDescricao: outros } : {}) };
}

export function normalizeAnamnesisForm(data: unknown): AnamnesisForm | null {
  if (!data || typeof data !== 'object') return null;
  const f = unwrap(data, 'form', 'anamnesis', 'draft');
  if (!Object.keys(f).length) return null;
  return {
    id: (f['id'] as Id) ?? null,
    clientId: (f['clientId'] as Id) ?? (rec(f['client'])['id'] as Id) ?? null,
    appointmentId: (f['appointmentId'] as Id) ?? null,
    answers: normalizeAnswers(f['answers'] ?? f),
    nailConditions: normalizeNailConditions(f['nailConditions'] ?? f['nail_conditions']),
    signedAt: str(f, 'signedAt'),
    validUntil: str(f, 'validUntil', 'expiresAt'),
    createdAt: str(f, 'createdAt'),
    updatedAt: str(f, 'updatedAt'),
    raw: f,
  };
}

function normalizeConsent(data: unknown): Consent {
  const c = rec(data);
  return {
    kind: str(c, 'kind', 'type'),
    granted: c['granted'] === true,
    termVersion: str(c, 'termVersion', 'version'),
    grantedAt: str(c, 'grantedAt', 'createdAt'),
    revokedAt: str(c, 'revokedAt'),
    raw: c,
  };
}

export function normalizeTerm(data: unknown): Term {
  const t = unwrap(data, 'term');
  return {
    kind: str(t, 'kind', 'type'),
    title: str(t, 'title'),
    body: str(t, 'body', 'text', 'content'),
    version: str(t, 'version', 'termVersion'),
    raw: t,
  };
}

function stringFlags(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())) : [];
}

export function normalizeTechniqueRecord(data: unknown): TechniqueRecord {
  const t = unwrap(data, 'record', 'technique');
  const inner = rec(t['technique']);
  const src: AnyRecord = Object.keys(inner).length ? { ...t, ...inner } : t;
  const tecnicaRaw = str(src, 'tecnica', 'technique');
  const tecnica = (['gel', 'fibra_vidro', 'acrigel', 'porcelana', 'outra'] as string[]).includes(tecnicaRaw)
    ? (tecnicaRaw as TechniqueKind) : 'outra';
  const fotos = Array.isArray(src['fotos']) ? (src['fotos'] as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  const opt = (k: string) => str(src, k) || undefined;
  return {
    id: (t['id'] as Id) ?? (src['id'] as Id) ?? null,
    appointmentId: (src['appointmentId'] as Id) ?? null,
    clientId: (src['clientId'] as Id) ?? null,
    professionalName: str(src, 'professionalName') || str(rec(src['professional']), 'name'),
    serviceName: str(src, 'serviceName') || str(rec(src['service']), 'name'),
    createdAt: str(src, 'createdAt'),
    tecnica,
    tecnicaOutra: opt('tecnicaOutra'),
    cor: opt('cor'),
    formato: opt('formato'),
    detalhes: opt('detalhes'),
    produtosUtilizados: opt('produtosUtilizados'),
    observacoes: opt('observacoes'),
    dataProcedimento: str(src, 'dataProcedimento', 'procedureDate', 'date', 'createdAt'),
    manutencaoPrevista: opt('manutencaoPrevista'),
    fotos,
    raw: t,
  };
}

export function normalizeDocument(data: unknown): SalonDocument {
  const d = unwrap(data, 'document');
  const signatures = asList(d['signatures'] ?? []).map((s) => {
    const r = rec(s);
    return {
      id: (r['id'] as Id) ?? null,
      role: str(r, 'role', 'signerRole', 'kind'),
      name: str(r, 'name', 'signerName') || str(rec(r['signer'] ?? r['user']), 'name'),
      signedAt: str(r, 'signedAt', 'createdAt'),
      raw: r,
    };
  });
  const deliveries = asList(d['deliveries'] ?? []).map((s) => {
    const r = rec(s);
    return {
      id: (r['id'] as Id) ?? null,
      channel: str(r, 'channel'),
      status: str(r, 'status'),
      sentAt: str(r, 'sentAt'),
      createdAt: str(r, 'createdAt'),
      error: str(r, 'error', 'errorMessage', 'failureReason'),
      raw: r,
    };
  });
  return {
    id: (d['id'] as Id) ?? '',
    kind: str(d, 'kind', 'type'),
    title: str(d, 'title', 'name'),
    status: str(d, 'status'),
    clientId: (d['clientId'] as Id) ?? (rec(d['client'])['id'] as Id) ?? null,
    clientName: str(d, 'clientName') || str(rec(d['client']), 'name'),
    appointmentId: (d['appointmentId'] as Id) ?? null,
    hash: str(d, 'hash', 'contentHash', 'sha256', 'documentHash'),
    createdAt: str(d, 'createdAt'),
    signedAt: str(d, 'signedAt'),
    finalizedAt: str(d, 'finalizedAt', 'completedAt'),
    deliveryStatus: str(d, 'deliveryStatus') || (deliveries[0]?.status ?? ''),
    signatures,
    deliveries,
    raw: d,
  };
}

export function normalizeProntuario(data: unknown): Prontuario {
  const r = rec(data);
  const root = rec(r['record']).constructor === Object && Object.keys(rec(r['record'])).length
    && !Array.isArray(r['records']) ? rec(r['record']) : r;
  return {
    anamneses: asList(root['anamneses'] ?? []).map(normalizeAnamnesisForm)
      .filter((x): x is AnamnesisForm => x !== null),
    documents: asList(root['documents'] ?? []).map(normalizeDocument),
    records: asList(root['records'] ?? root['techniqueRecords'] ?? []).map(normalizeTechniqueRecord),
    appointments: asList(root['appointments'] ?? []).map(normalizeAppointment),
    clientName: str(root, 'clientName') || str(rec(root['client']), 'name'),
    raw: root,
  };
}

/* ---------- cliente: anamnese e consentimentos ---------- */

export async function fetchMyAnamnesis(): Promise<MyAnamnesis> {
  const data = await api<unknown>('/api/me/anamnesis');
  const r = rec(data);
  const status = rec(r['status']);
  const prefill = rec(r['prefill']);
  return {
    form: normalizeAnamnesisForm(r['form']),
    draft: normalizeAnamnesisForm(r['draft']),
    status: {
      hasValid: status['hasValid'] === true,
      expired: status['expired'] === true,
      signedAt: str(status, 'signedAt'),
      validUntil: str(status, 'validUntil', 'expiresAt'),
    },
    prefill: {
      name: str(prefill, 'name'), email: str(prefill, 'email'),
      phone: str(prefill, 'phone'), whatsapp: str(prefill, 'whatsapp'),
      birthDate: str(prefill, 'birthDate'), address: str(prefill, 'address'),
      city: str(prefill, 'city'), state: str(prefill, 'state'),
      cep: str(prefill, 'cep'), cpf: str(prefill, 'cpf'),
    },
    consents: asList(r['consents'] ?? []).map(normalizeConsent),
    riskFlags: stringFlags(r['riskFlags']),
  };
}

export async function saveAnamnesisDraft(body: {
  answers: AnamnesisAnswers; nailConditions: NailConditions; appointmentId?: Id;
}): Promise<void> {
  await api('/api/me/anamnesis/draft', { method: 'PUT', body });
}

export async function submitAnamnesis(body: {
  answers: AnamnesisAnswers;
  nailConditions: NailConditions;
  consents: ConsentChoices;
  signatureImage: string;
  appointmentId?: Id;
}): Promise<{ form: AnamnesisForm | null; document: SalonDocument | null }> {
  const data = await api<unknown>('/api/me/anamnesis/submit', { method: 'POST', body });
  const r = rec(data);
  return {
    form: normalizeAnamnesisForm(r['form'] ?? data),
    document: r['document'] ? normalizeDocument(r['document']) : null,
  };
}

export async function revokeConsent(kind: ConsentKind): Promise<void> {
  await api(`/api/me/consents/${encodeURIComponent(kind)}/revoke`, { method: 'POST', body: {} });
}

/* ---------- documentos (cliente e admin) + PDF autenticado ---------- */

export type DeliveryChannel = 'whatsapp' | 'email';

export async function fetchMyDocuments(): Promise<SalonDocument[]> {
  return asList(await api('/api/me/documents')).map(normalizeDocument);
}

export async function fetchMyDocument(id: Id): Promise<SalonDocument> {
  return normalizeDocument(await api(`/api/me/documents/${encodeURIComponent(String(id))}`));
}

export async function resendMyDocument(id: Id, channel: DeliveryChannel): Promise<SalonDocument | null> {
  const data = await api<unknown>(`/api/me/documents/${encodeURIComponent(String(id))}/resend`, {
    method: 'POST', body: { channel },
  });
  const r = rec(data);
  return r['document'] || r['id'] ? normalizeDocument(r['document'] ?? data) : null;
}

export async function fetchMyRecord(): Promise<Prontuario> {
  return normalizeProntuario(await api('/api/me/record'));
}

/** Baixa binário autenticado (PDF) e dispara o download no navegador. */
export async function downloadAuthenticatedFile(
  path: string, fallbackName: string, password?: string,
): Promise<void> {
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method: password ? 'POST' : 'GET',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(password ? { 'Content-Type': 'application/json' } : {}),
      },
      body: password ? JSON.stringify({ password }) : undefined,
    });
  } catch {
    throw new ApiError('Não foi possível conectar ao servidor. Verifique sua internet e tente novamente.', 0);
  }
  if (!res.ok) {
    const data: unknown = await res.json().catch(() => null);
    const msg = (data as { message?: unknown } | null)?.message;
    throw new ApiError(
      typeof msg === 'string' && msg ? msg : 'Não foi possível baixar o documento agora. Tente novamente.',
      res.status,
    );
  }
  const blob = await res.blob();
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
  const filename = match?.[1] ? decodeURIComponent(match[1]) : fallbackName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadMyDocumentPdf(id: Id): Promise<void> {
  return downloadAuthenticatedFile(
    `/api/me/documents/${encodeURIComponent(String(id))}/pdf`, `documento-${id}.pdf`);
}

export function downloadAdminDocumentPdf(id: Id): Promise<void> {
  return downloadAuthenticatedFile(
    `/api/admin/documents/${encodeURIComponent(String(id))}/pdf`, `documento-${id}.pdf`);
}

/* ---------- termos ---------- */

export async function fetchTerms(): Promise<Term[]> {
  return asList(await api('/api/terms')).map(normalizeTerm);
}

export async function fetchAdminTerms(): Promise<Term[]> {
  return asList(await api('/api/admin/terms')).map(normalizeTerm);
}

export async function updateAdminTerm(kind: ConsentKind, body: { title: string; body: string }): Promise<Term> {
  return normalizeTerm(await api(`/api/admin/terms/${encodeURIComponent(kind)}`, { method: 'PUT', body }));
}

/* ---------- admin: anamneses, documentos, prontuário ---------- */

function normalizeAdminAnamnesisItem(data: unknown): AdminAnamnesisItem {
  const r = rec(data);
  const client = rec(r['client']);
  const status = rec(r['status']);
  const form = normalizeAnamnesisForm(r['form'] ?? (r['answers'] ? r : null));
  const hasValid = r['hasValid'] === true || status['hasValid'] === true;
  const expired = r['expired'] === true || status['expired'] === true;
  return {
    id: (r['id'] as Id) ?? form?.id ?? null,
    clientId: (r['clientId'] as Id) ?? (client['id'] as Id) ?? form?.clientId ?? null,
    clientName: str(r, 'clientName', 'name') || str(client, 'name'),
    email: str(r, 'email') || str(client, 'email'),
    phone: str(r, 'phone', 'whatsapp') || str(client, 'whatsapp', 'phone'),
    hasValid,
    expired,
    exists: Boolean(form) || hasValid || expired || r['exists'] === true
      || Boolean(str(r, 'signedAt') || str(status, 'signedAt')),
    signedAt: str(r, 'signedAt') || str(status, 'signedAt') || form?.signedAt || '',
    validUntil: str(r, 'validUntil') || str(status, 'validUntil') || form?.validUntil || '',
    riskFlags: stringFlags(r['riskFlags']),
    form,
    raw: r,
  };
}

export async function fetchAdminAnamneses(): Promise<AdminAnamnesisItem[]> {
  return asList(await api('/api/admin/anamneses')).map(normalizeAdminAnamnesisItem);
}

export async function fetchAdminAnamnesis(id: Id): Promise<{
  item: AdminAnamnesisItem; form: AnamnesisForm | null; consents: Consent[]; riskFlags: string[];
}> {
  const data = await api<unknown>(`/api/admin/anamneses/${encodeURIComponent(String(id))}`);
  const r = rec(data);
  const item = normalizeAdminAnamnesisItem(data);
  return {
    item,
    form: normalizeAnamnesisForm(r['form'] ?? data) ?? item.form,
    consents: asList(r['consents'] ?? []).map(normalizeConsent),
    riskFlags: stringFlags(r['riskFlags']).length ? stringFlags(r['riskFlags']) : item.riskFlags,
  };
}

export async function fetchAdminDocuments(): Promise<SalonDocument[]> {
  return asList(await api('/api/admin/documents')).map(normalizeDocument);
}

export async function fetchAdminDocument(id: Id): Promise<SalonDocument> {
  return normalizeDocument(await api(`/api/admin/documents/${encodeURIComponent(String(id))}`));
}

export async function resendAdminDocument(id: Id, channel: DeliveryChannel): Promise<SalonDocument | null> {
  const data = await api<unknown>(`/api/admin/documents/${encodeURIComponent(String(id))}/resend`, {
    method: 'POST', body: { channel },
  });
  const r = rec(data);
  return r['document'] || r['id'] ? normalizeDocument(r['document'] ?? data) : null;
}

export async function fetchClientRecord(clientId: Id): Promise<Prontuario> {
  return normalizeProntuario(await api(`/api/records/${encodeURIComponent(String(clientId))}`));
}

/* ---------- finalizar atendimento ---------- */

export async function finalizeAppointment(
  appointmentId: Id, technique: TechniqueInput, signatureImage: string,
): Promise<{ document: SalonDocument | null; record: TechniqueRecord | null; raw: AnyRecord }> {
  const data = await api<unknown>(`/api/appointments/${encodeURIComponent(String(appointmentId))}/finalize`, {
    method: 'POST', body: { technique, signatureImage },
  });
  const r = rec(data);
  return {
    document: r['document'] ? normalizeDocument(r['document']) : (r['id'] && r['status'] ? normalizeDocument(data) : null),
    record: r['record'] ? normalizeTechniqueRecord(r['record']) : null,
    raw: r,
  };
}

export async function fetchAppointmentDocument(appointmentId: Id): Promise<SalonDocument | null> {
  try {
    const data = await api<unknown>(`/api/appointments/${encodeURIComponent(String(appointmentId))}/document`);
    const r = rec(data);
    if (!r['document'] && !r['id']) return null;
    return normalizeDocument(r['document'] ?? data);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

/* =====================================================================
   Fase 7 — Automações, campanhas (promoções/sorteios), descontos e
   preferências de notificação/push. Contratos combinados com o backend;
   normalização defensiva dos campos ainda não detalhados no contrato.
   ===================================================================== */

export type DiscountKind = 'percent' | 'fixed';

/** "percent"/"percentage"/"porcentagem" -> percent; o resto -> valor fixo. */
export function normalizeDiscountKind(v: unknown): DiscountKind {
  const k = String(v ?? '').toLowerCase();
  return k.includes('percent') || k.includes('porcent') || k === '%' ? 'percent' : 'fixed';
}

function idList(v: unknown): Id[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => (x && typeof x === 'object'
    ? (((x as AnyRecord)['serviceId'] as Id) ?? ((x as AnyRecord)['id'] as Id))
    : (x as Id))).filter((x) => x !== undefined && x !== null && x !== '');
}

function boolOr(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

/* ---------- automações (admin) ---------- */

export interface AutomationSettings {
  /** Dias para apagar notificações já lidas; null = nunca apagar sozinho. */
  notificationRetentionDays: number | null;
  reminders: { enabled: boolean; before24h: boolean; sameDay: boolean; sameDayTime: string; before2h: boolean };
  birthday: { enabled: boolean; time: string };
  birthdayDiscount: {
    enabled: boolean; kind: DiscountKind; rawKind: string; value: number;
    serviceIds: Id[]; windowDaysBefore: number; windowDaysAfter: number; maxUsesPerClient: number;
  };
}

export interface ChannelStatus {
  channel: string; configured: boolean; missing: string[]; detail: string; raw: AnyRecord;
}

export interface AutomationsOverview {
  settings: AutomationSettings;
  channels: ChannelStatus[];
  counts: Record<string, number>;
  worker: AnyRecord;
  raw: AnyRecord;
}

export function normalizeCounts(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (Array.isArray(v)) {
    for (const item of v) {
      const r = rec(item);
      const key = str(r, 'status', 'key', 'name');
      const n = num(r['count'] ?? r['total'] ?? r['value']);
      if (key && n !== null) out[key] = n;
    }
  } else if (v && typeof v === 'object') {
    for (const [k, val] of Object.entries(v as AnyRecord)) {
      const n = num(val) ?? num(rec(val)['count']);
      if (n !== null) out[k] = n;
    }
  }
  return out;
}

function normalizeSettings(data: unknown): AutomationSettings {
  const s = rec(data);
  const rem = rec(s['reminders']);
  const bday = rec(s['birthday']);
  const disc = rec(s['birthdayDiscount']);
  return {
    notificationRetentionDays:
      s['notificationRetentionDays'] === null || s['notificationRetentionDays'] === 0
        ? null
        : (num(s['notificationRetentionDays']) ?? 90),
    reminders: {
      enabled: boolOr(rem['enabled'], true),
      before24h: boolOr(rem['before24h'], true),
      sameDay: boolOr(rem['sameDay'], true),
      sameDayTime: str(rem, 'sameDayTime') || '08:00',
      before2h: boolOr(rem['before2h'], true),
    },
    birthday: { enabled: boolOr(bday['enabled'], true), time: str(bday, 'time') || '09:00' },
    birthdayDiscount: {
      enabled: boolOr(disc['enabled'], false),
      kind: normalizeDiscountKind(disc['kind']),
      rawKind: str(disc, 'kind'),
      value: num(disc['value']) ?? 0,
      serviceIds: idList(disc['serviceIds'] ?? disc['services']),
      windowDaysBefore: num(disc['windowDaysBefore']) ?? 0,
      windowDaysAfter: num(disc['windowDaysAfter']) ?? 0,
      maxUsesPerClient: num(disc['maxUsesPerClient']) ?? 1,
    },
  };
}

function normalizeChannels(v: unknown): ChannelStatus[] {
  const one = (channel: string, r: AnyRecord): ChannelStatus => {
    const missingRaw = r['missing'] ?? r['missingConfig'] ?? r['requirements'];
    return {
      channel: str(r, 'channel', 'name', 'key') || channel,
      configured: r['configured'] === true || r['enabled'] === true && r['configured'] !== false && !missingRaw,
      missing: Array.isArray(missingRaw) ? missingRaw.map(String)
        : typeof missingRaw === 'string' && missingRaw ? [missingRaw] : [],
      detail: str(r, 'detail', 'message', 'reason', 'description'),
      raw: r,
    };
  };
  if (Array.isArray(v)) return v.map((c) => one('', rec(c))).filter((c) => c.channel);
  if (v && typeof v === 'object') {
    return Object.entries(v as AnyRecord).map(([k, val]) =>
      typeof val === 'boolean' ? one(k, { configured: val }) : one(k, rec(val)));
  }
  return [];
}

export async function fetchAutomations(): Promise<AutomationsOverview> {
  const data = await api<unknown>('/api/admin/automations');
  const r = rec(data);
  return {
    settings: normalizeSettings(r['settings'] ?? r),
    channels: normalizeChannels(r['channels']),
    counts: normalizeCounts(r['counts']),
    worker: rec(r['worker']),
    raw: r,
  };
}

export async function saveAutomationSettings(settings: AutomationSettings): Promise<void> {
  await api('/api/admin/automations/settings', {
    method: 'PUT',
    body: {
      settings: {
        notificationRetentionDays: settings.notificationRetentionDays,
        reminders: settings.reminders,
        birthday: settings.birthday,
        birthdayDiscount: {
          enabled: settings.birthdayDiscount.enabled,
          // Preserva o vocabulário do backend quando o tipo não mudou.
          kind: settings.birthdayDiscount.kind === 'percent' ? 'percentual' : 'valor_fixo',
          value: settings.birthdayDiscount.value,
          serviceIds: settings.birthdayDiscount.serviceIds,
          windowDaysBefore: settings.birthdayDiscount.windowDaysBefore,
          windowDaysAfter: settings.birthdayDiscount.windowDaysAfter,
          maxUsesPerClient: settings.birthdayDiscount.maxUsesPerClient,
        },
      },
    },
  });
}

export async function runAutomationsNow(): Promise<AnyRecord> {
  return rec(await api('/api/admin/automations/run', { method: 'POST', body: {} }));
}

export interface AdminMessage {
  id: Id; channel: string; category: string; status: string;
  recipientName: string; recipient: string; subject: string; body: string;
  scheduledAt: string; sentAt: string; createdAt: string;
  attempts: number | null; error: string; raw: AnyRecord;
}

export function normalizeAdminMessage(data: unknown): AdminMessage {
  const m = unwrap(data, 'message');
  const client = rec(m['client'] ?? m['user'] ?? m['recipient']);
  return {
    id: (m['id'] as Id) ?? '',
    channel: str(m, 'channel'),
    category: str(m, 'category', 'kind', 'type', 'templateKey'),
    status: str(m, 'status'),
    recipientName: str(m, 'recipientName', 'clientName', 'name') || str(client, 'name'),
    recipient: str(m, 'recipient', 'to', 'destination', 'phone', 'whatsapp', 'email')
      || str(client, 'whatsapp', 'phone', 'email'),
    subject: str(m, 'subject', 'title'),
    body: str(m, 'body', 'message', 'text', 'content'),
    scheduledAt: str(m, 'scheduledAt', 'sendAt', 'scheduledFor', 'nextAttemptAt'),
    sentAt: str(m, 'sentAt', 'deliveredAt'),
    createdAt: str(m, 'createdAt'),
    attempts: num(m['attempts'] ?? m['attemptCount'] ?? m['retries']),
    error: str(m, 'lastError', 'error', 'errorMessage', 'failureReason'),
    raw: m,
  };
}

export async function fetchAdminMessages(filters: {
  status?: string; channel?: string; category?: string;
}): Promise<{ messages: AdminMessage[]; total: number | null; counts: Record<string, number> }> {
  const data = await api<unknown>(`/api/admin/messages${qs(filters)}`);
  const r = rec(data);
  return {
    messages: asList(data).map(normalizeAdminMessage),
    total: num(r['total'] ?? r['totalCount']),
    counts: normalizeCounts(r['counts']),
  };
}

export async function retryAdminMessage(id: Id): Promise<void> {
  await api(`/api/admin/messages/${encodeURIComponent(String(id))}/retry`, { method: 'POST', body: {} });
}

export async function cancelAdminMessage(id: Id): Promise<void> {
  await api(`/api/admin/messages/${encodeURIComponent(String(id))}/cancel`, { method: 'POST', body: {} });
}

export interface MessageTemplate {
  key: string; name: string; channel: string; category: string;
  subject: string; body: string; variables: string[]; description: string; raw: AnyRecord;
}

export function normalizeTemplate(data: unknown): MessageTemplate {
  const t = unwrap(data, 'template');
  const vars = t['variables'] ?? t['availableVariables'] ?? t['placeholders'];
  return {
    key: str(t, 'key', 'id'),
    name: str(t, 'name', 'title', 'label') || str(t, 'key'),
    channel: str(t, 'channel'),
    category: str(t, 'category', 'kind'),
    subject: str(t, 'subject'),
    body: str(t, 'body', 'message', 'text', 'content'),
    variables: Array.isArray(vars)
      ? vars.map((v) => (v && typeof v === 'object' ? str(v as AnyRecord, 'name', 'key') : String(v))).filter(Boolean)
      : [],
    description: str(t, 'description'),
    raw: t,
  };
}

export async function fetchMessageTemplates(): Promise<MessageTemplate[]> {
  return asList(await api('/api/admin/message-templates')).map(normalizeTemplate);
}

export async function saveMessageTemplate(key: string, body: { subject: string; body: string }): Promise<void> {
  await api(`/api/admin/message-templates/${encodeURIComponent(key)}`, { method: 'PUT', body });
}

export async function previewMessageTemplate(input: {
  key: string; subject: string; body: string;
}): Promise<string> {
  const data = await api<unknown>('/api/admin/message-templates/preview', { method: 'POST', body: input });
  if (typeof data === 'string') return data;
  const r = rec(data);
  const direct = str(r, 'preview', 'body', 'message', 'text', 'rendered', 'content');
  if (direct) return direct;
  // Prévia por canal: {preview: {whatsapp: "...", email: "..."}}
  const inner = rec(r['preview'] ?? r['rendered']);
  const parts = Object.entries(inner)
    .filter(([, v]) => typeof v === 'string' && v)
    .map(([k, v]) => `${k}: ${v as string}`);
  return parts.join('\n\n');
}

export interface BirthdayClient {
  id: Id; name: string; birthDate: string; date: string;
  turningAge: number | null; daysUntil: number | null;
  consent: boolean | null; messageStatus: string; contact: string; raw: AnyRecord;
}

function normalizeBirthday(data: unknown): BirthdayClient {
  const b = unwrap(data, 'client');
  const client = rec(b['client'] ?? b['user']);
  const consentRaw = b['consent'] ?? b['marketingConsent'] ?? b['hasConsent'] ?? client['marketingConsent'];
  return {
    id: (b['clientId'] as Id) ?? (b['id'] as Id) ?? (client['id'] as Id) ?? '',
    name: str(b, 'name', 'clientName') || str(client, 'name'),
    birthDate: (str(b, 'birthDate') || str(client, 'birthDate')).slice(0, 10),
    date: str(b, 'date', 'birthdayDate', 'nextBirthday').slice(0, 10),
    turningAge: num(b['turningAge'] ?? b['age']),
    daysUntil: num(b['daysUntil'] ?? b['inDays']),
    consent: typeof consentRaw === 'boolean' ? consentRaw : null,
    messageStatus: str(b, 'messageStatus', 'lastMessageStatus', 'status'),
    contact: str(b, 'whatsapp', 'phone', 'email') || str(client, 'whatsapp', 'phone', 'email'),
    raw: b,
  };
}

export async function fetchBirthdays(days = 30): Promise<{ today: BirthdayClient[]; upcoming: BirthdayClient[] }> {
  const data = await api<unknown>(`/api/admin/birthdays${qs({ days })}`);
  const r = rec(data);
  return {
    today: asList(r['today'] ?? []).map(normalizeBirthday),
    upcoming: asList(r['upcoming'] ?? []).map(normalizeBirthday),
  };
}

/* ---------- promoções ---------- */

export interface Promotion {
  id: Id; title: string; description: string; imageUrl: string;
  kind: DiscountKind; rawKind: string; value: number;
  startsAt: string; endsAt: string; isActive: boolean;
  serviceIds: Id[]; serviceNames: string[];
  usageLimit: number | null; usedCount: number | null; perClientLimit: number | null;
  raw: AnyRecord;
}

export function normalizePromotion(data: unknown): Promotion {
  const p = unwrap(data, 'promotion');
  const services = p['services'];
  return {
    id: (p['id'] as Id) ?? '',
    title: str(p, 'title', 'name'),
    description: str(p, 'description'),
    imageUrl: str(p, 'imageUrl', 'photoUrl'),
    kind: normalizeDiscountKind(p['kind'] ?? p['discountKind'] ?? p['type']),
    rawKind: str(p, 'kind', 'discountKind', 'type'),
    value: num(p['value'] ?? p['discountValue'] ?? p['percent'] ?? p['valueCents'] ?? p['discountCents']) ?? 0,
    startsAt: str(p, 'startsAt', 'validFrom', 'startAt', 'startsOn'),
    endsAt: str(p, 'endsAt', 'validUntil', 'endAt', 'endsOn'),
    isActive: p['isActive'] !== false && p['active'] !== false && str(p, 'status') !== 'inactive',
    serviceIds: idList(p['serviceIds'] ?? services),
    serviceNames: Array.isArray(services)
      ? services.map((s) => (s && typeof s === 'object' ? str(s as AnyRecord, 'name') : '')).filter(Boolean)
      : [],
    usageLimit: num(p['usageLimit'] ?? p['maxUses'] ?? p['totalLimit'] ?? p['limit']),
    usedCount: num(p['usedCount'] ?? p['usageCount'] ?? p['uses'] ?? p['redemptions']),
    perClientLimit: num(p['perClientLimit'] ?? p['maxUsesPerClient'] ?? p['limitPerClient']),
    raw: p,
  };
}

export async function fetchPromotions(all = false): Promise<Promotion[]> {
  return asList(await api(`/api/promotions${all ? '?all=true' : ''}`)).map(normalizePromotion);
}

export interface PromotionInput {
  title: string; description: string; imageUrl: string;
  kind: DiscountKind; value: number; startsAt: string | null; endsAt: string | null;
  isActive: boolean; serviceIds: Id[];
  usageLimit: number | null; perClientLimit: number | null;
}

export interface PromotionAnnouncement {
  triggered: boolean;
  internalNotificationsCreated: number;
  whatsappMessagesQueued: number;
  whatsappAwaitingConfiguration: number;
  eligibleClients: number;
  whatsappEligibleClients: number;
  skippedNoAccount: number;
  skippedWithoutConsentOrPreferenceOrWhatsapp: number;
}

export interface PromotionSaveResult {
  promotion: Promotion;
  /** Resumo real do aviso; null quando a API não informou (não inventar). */
  announcement: PromotionAnnouncement | null;
}

function normalizeAnnouncement(data: unknown): PromotionAnnouncement | null {
  const root = rec(data);
  const a = rec(root['announcement'] ?? rec(root['promotion'])['announcement']);
  if (!Object.keys(a).length) return null;
  const n = (k: string) => num(a[k]) ?? 0;
  return {
    triggered: a['triggered'] === true,
    internalNotificationsCreated: n('internalNotificationsCreated'),
    whatsappMessagesQueued: n('whatsappMessagesQueued'),
    whatsappAwaitingConfiguration: n('whatsappAwaitingConfiguration'),
    eligibleClients: n('eligibleClients'),
    whatsappEligibleClients: n('whatsappEligibleClients'),
    skippedNoAccount: n('skippedNoAccount'),
    skippedWithoutConsentOrPreferenceOrWhatsapp: n('skippedWithoutConsentOrPreferenceOrWhatsapp'),
  };
}

function promotionPayload(body: PromotionInput): Record<string, unknown> {
  return {
    name: body.title,
    description: body.description || null,
    imageUrl: body.imageUrl || null,
    discountKind: body.kind === 'percent' ? 'percentual' : 'valor',
    discountValue: body.value,
    startsAt: body.startsAt,
    endsAt: body.endsAt,
    isActive: body.isActive,
    serviceIds: body.serviceIds,
    maxUses: body.usageLimit,
    maxUsesPerClient: body.perClientLimit,
  };
}

export async function createPromotion(body: PromotionInput): Promise<PromotionSaveResult> {
  const data = await api('/api/admin/promotions', { method: 'POST', body: promotionPayload(body) });
  return { promotion: normalizePromotion(data), announcement: normalizeAnnouncement(data) };
}

export async function updatePromotion(id: Id, body: PromotionInput): Promise<PromotionSaveResult> {
  const data = await api(`/api/admin/promotions/${encodeURIComponent(String(id))}`, { method: 'PUT', body: promotionPayload(body) });
  return { promotion: normalizePromotion(data), announcement: normalizeAnnouncement(data) };
}

export async function deletePromotion(id: Id): Promise<void> {
  await api(`/api/admin/promotions/${encodeURIComponent(String(id))}`, { method: 'DELETE' });
}

/* ---------- sorteios ---------- */

export interface Raffle {
  id: Id; title: string; description: string; prize: string; imageUrl: string;
  startsAt: string; endsAt: string; drawAt: string; status: string; isActive: boolean;
  entriesCount: number | null; entriesOpen: boolean;
  /** true: worker apura sozinho em drawAt; false: só disparo manual. */
  autoDraw: boolean;
  drawMode: string;
  eligibleCount: number | null;
  excludedPreviousWinners: number | null;
  cycleReset: boolean;
  noRepeatRule: string;
  winnerName: string; winnerClientId: Id | null; drawnAt: string;
  seed: string; hash: string; snapshotSummary: string; rules: string;
  raw: AnyRecord;
}

function auditFields(r: AnyRecord): { seed: string; hash: string; snapshotSummary: string } {
  const draw = rec(r['draw'] ?? r['result'] ?? r['audit']);
  const snapshot = r['participantsSnapshot'] ?? draw['participantsSnapshot']
    ?? r['snapshot'] ?? draw['snapshot'];
  const snapshotSummary = Array.isArray(snapshot)
    ? (snapshot.length
      ? `${snapshot.length} participante(s) elegível(is) no snapshot congelado`
      : '')
    : typeof snapshot === 'string' ? snapshot
    : snapshot && typeof snapshot === 'object'
      ? Object.entries(snapshot as AnyRecord)
          .filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v))
          .map(([k, v]) => `${k}: ${String(v)}`).join(' • ')
      : str(r, 'snapshotSummary') || str(draw, 'snapshotSummary');
  return {
    seed: str(r, 'seed', 'drawSeed') || str(draw, 'seed', 'drawSeed'),
    hash: str(r, 'hash', 'participantsHash', 'snapshotHash', 'drawHash')
      || str(draw, 'hash', 'participantsHash', 'snapshotHash', 'drawHash'),
    snapshotSummary,
  };
}

export function normalizeRaffle(data: unknown): Raffle {
  const r = unwrap(data, 'raffle');
  const draw = rec(r['draw']);
  const winner = rec(r['winner'] ?? r['winnerClient'] ?? draw['winner']);
  const audit = auditFields(r);
  const status = str(r, 'status');
  return {
    id: (r['id'] as Id) ?? '',
    title: str(r, 'title', 'name'),
    description: str(r, 'description'),
    prize: str(r, 'prize', 'prizeDescription'),
    imageUrl: str(r, 'imageUrl', 'photoUrl'),
    startsAt: str(r, 'startsAt', 'validFrom', 'startAt'),
    endsAt: str(r, 'endsAt', 'validUntil', 'endAt', 'entriesCloseAt'),
    drawAt: str(r, 'drawAt', 'drawDate', 'resultAt'),
    status,
    isActive: status ? status === 'ativa' : r['isActive'] !== false,
    entriesCount: num(r['entriesCount'] ?? r['participantsCount'] ?? r['totalEntries']),
    entriesOpen: r['entriesOpen'] === true,
    autoDraw: r['autoDraw'] !== false,
    drawMode: str(r, 'drawMode') || str(draw, 'drawMode'),
    eligibleCount: num(r['eligibleCount'] ?? draw['eligibleCount']),
    excludedPreviousWinners: num(r['excludedPreviousWinners'] ?? draw['excludedPreviousWinners']),
    cycleReset: r['cycleReset'] === true || draw['cycleReset'] === true,
    noRepeatRule: str(r, 'noRepeatRule') || str(draw, 'noRepeatRule'),
    winnerName: str(r, 'winnerName', 'winnerClientName') || str(winner, 'name', 'clientName'),
    winnerClientId: (r['winnerClientId'] as Id) ?? (winner['clientId'] as Id) ?? (winner['id'] as Id) ?? null,
    drawnAt: str(r, 'drawnAt', 'drawCompletedAt'),
    seed: audit.seed, hash: audit.hash, snapshotSummary: audit.snapshotSummary,
    rules: str(r, 'rules', 'regulation'),
    raw: r,
  };
}

export async function fetchRaffles(all = false): Promise<Raffle[]> {
  return asList(await api(`/api/raffles${all ? '?all=true' : ''}`)).map(normalizeRaffle);
}

export interface RaffleInput {
  title: string; description: string; prize: string; imageUrl: string;
  startsAt: string | null; endsAt: string | null; drawAt: string | null;
  /** Status do backend: rascunho | ativa | encerrada. */
  status: string;
  autoDraw: boolean;
  rules: string;
}

/** Contrato do backend (name/status/autoDraw) — sem isso o cadastro falhava. */
function rafflePayload(body: RaffleInput): Record<string, unknown> {
  return {
    name: body.title,
    description: body.description || null,
    prize: body.prize || null,
    imageUrl: body.imageUrl || null,
    rules: body.rules || null,
    startsAt: body.startsAt,
    endsAt: body.endsAt,
    drawAt: body.drawAt,
    status: body.status,
    autoDraw: body.autoDraw,
  };
}

export async function createRaffle(body: RaffleInput): Promise<Raffle> {
  return normalizeRaffle(await api('/api/admin/raffles', { method: 'POST', body: rafflePayload(body) }));
}

export async function updateRaffle(id: Id, body: RaffleInput): Promise<Raffle> {
  return normalizeRaffle(await api(`/api/admin/raffles/${encodeURIComponent(String(id))}`, { method: 'PUT', body: rafflePayload(body) }));
}

/** DELETE no backend CANCELA o sorteio (histórico preservado). */
export async function deleteRaffle(id: Id): Promise<void> {
  await api(`/api/admin/raffles/${encodeURIComponent(String(id))}`, { method: 'DELETE' });
}

export async function enterRaffle(id: Id): Promise<void> {
  await api(`/api/raffles/${encodeURIComponent(String(id))}/enter`, { method: 'POST', body: {} });
}

export async function leaveRaffle(id: Id): Promise<void> {
  await api(`/api/raffles/${encodeURIComponent(String(id))}/enter`, { method: 'DELETE' });
}

export interface RaffleEntry {
  id: Id; raffleId: Id | null; clientId: Id | null; clientName: string;
  ticket: string; createdAt: string;
  isWinner: boolean; hasWonBefore: boolean; eligible: boolean;
  raw: AnyRecord;
}

export function normalizeRaffleEntry(data: unknown): RaffleEntry {
  const e = unwrap(data, 'entry');
  const client = rec(e['client'] ?? e['user']);
  const raffle = rec(e['raffle']);
  return {
    id: (e['id'] as Id) ?? '',
    raffleId: (e['raffleId'] as Id) ?? (raffle['id'] as Id) ?? null,
    clientId: (e['clientId'] as Id) ?? (client['id'] as Id) ?? null,
    clientName: str(e, 'clientName', 'name') || str(client, 'name'),
    ticket: str(e, 'ticketNumber', 'ticket', 'number', 'code'),
    createdAt: str(e, 'createdAt', 'enteredAt'),
    isWinner: e['isWinner'] === true,
    hasWonBefore: e['hasWonBefore'] === true,
    eligible: e['eligible'] !== false,
    raw: e,
  };
}

export async function fetchMyRaffleEntries(): Promise<RaffleEntry[]> {
  return asList(await api('/api/me/raffle-entries')).map(normalizeRaffleEntry);
}

export async function fetchRaffleEntries(id: Id): Promise<RaffleEntry[]> {
  return asList(await api(`/api/admin/raffles/${encodeURIComponent(String(id))}/entries`)).map(normalizeRaffleEntry);
}

export async function drawRaffle(id: Id): Promise<Raffle> {
  const data = await api<unknown>(`/api/admin/raffles/${encodeURIComponent(String(id))}/draw`, { method: 'POST', body: {} });
  const r = rec(data);
  // A resposta traz o sorteio + bloco draw (seed/hash/elegíveis): mescla p/ auditar.
  const merged: AnyRecord = { ...rec(r['raffle']), ...r };
  delete merged['raffle'];
  return normalizeRaffle(Object.keys(merged).length ? merged : data);
}

export interface RaffleWinnerHistoryItem {
  raffleId: Id;
  name: string;
  prize: string;
  winnerClientId: Id | null;
  winnerClientName: string;
  drawnAt: string;
  drawMode: string;
  eligibleCount: number | null;
  excludedPreviousWinners: number | null;
  cycleReset: boolean;
}

export async function fetchRaffleWinners(): Promise<{
  noRepeatRule: string;
  items: RaffleWinnerHistoryItem[];
}> {
  const data = rec(await api('/api/admin/raffles/winners'));
  const items = (Array.isArray(data['items']) ? data['items'] : []).map((raw) => {
    const r = rec(raw);
    return {
      raffleId: (r['raffleId'] as Id) ?? '',
      name: str(r, 'name', 'title'),
      prize: str(r, 'prize'),
      winnerClientId: (r['winnerClientId'] as Id) ?? null,
      winnerClientName: str(r, 'winnerClientName', 'winnerName'),
      drawnAt: str(r, 'drawnAt'),
      drawMode: str(r, 'drawMode'),
      eligibleCount: num(r['eligibleCount']),
      excludedPreviousWinners: num(r['excludedPreviousWinners']),
      cycleReset: r['cycleReset'] === true,
    };
  });
  return { noRepeatRule: str(data, 'noRepeatRule'), items };
}

/* ---------- aprovações de desconto especial (admin) ---------- */

export interface DiscountApproval {
  id: Id; appointmentId: Id | null; clientName: string; professionalName: string;
  reason: string; status: string; kind: DiscountKind; value: number;
  originalCents: number | null; discountCents: number | null; finalCents: number | null;
  requestedByName: string; decisionReason: string; createdAt: string; raw: AnyRecord;
}

export function normalizeDiscountApproval(data: unknown): DiscountApproval {
  const a = unwrap(data, 'approval', 'discountApproval');
  const client = rec(a['client']);
  const professional = rec(a['professional']);
  const appointment = rec(a['appointment']);
  return {
    id: (a['id'] as Id) ?? '',
    appointmentId: (a['appointmentId'] as Id) ?? (appointment['id'] as Id) ?? null,
    clientName: str(a, 'clientName') || str(client, 'name'),
    professionalName: str(a, 'professionalName') || str(professional, 'name'),
    reason: str(a, 'reason', 'justification'),
    status: str(a, 'status') || 'pending',
    kind: normalizeDiscountKind(a['kind'] ?? a['discountKind']),
    value: num(a['value'] ?? a['discountValue'] ?? a['percent'] ?? a['discountCents']) ?? 0,
    originalCents: num(a['originalCents'] ?? a['priceCents'] ?? a['originalPriceCents']),
    discountCents: num(a['discountCents'] ?? a['requestedDiscountCents']),
    finalCents: num(a['finalCents'] ?? a['finalPriceCents']),
    requestedByName: str(a, 'requestedByName') || str(rec(a['requestedBy']), 'name'),
    decisionReason: str(a, 'decisionReason', 'reviewReason', 'rejectionReason'),
    createdAt: str(a, 'createdAt'),
    raw: a,
  };
}

export async function fetchDiscountApprovals(): Promise<DiscountApproval[]> {
  return asList(await api('/api/admin/discount-approvals')).map(normalizeDiscountApproval);
}

export async function createDiscountApproval(body: {
  appointmentId?: Id; clientId?: Id; professionalId?: Id; reason: string;
  kind: DiscountKind; value: number; originalCents?: number;
}): Promise<DiscountApproval> {
  const numericId = (id: Id | undefined): Id | undefined =>
    typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : id;
  return normalizeDiscountApproval(await api('/api/admin/discount-approvals', {
    method: 'POST',
    body: {
      ...body,
      appointmentId: numericId(body.appointmentId),
      clientId: numericId(body.clientId),
      professionalId: numericId(body.professionalId),
      discountKind: body.kind,
      discountValue: body.value,
      ...(body.kind === 'percent' ? { percent: body.value } : { discountCents: body.value }),
    },
  }));
}

export async function decideDiscountApproval(
  id: Id, decision: 'approve' | 'reject', reason: string,
): Promise<void> {
  await api(`/api/admin/discount-approvals/${encodeURIComponent(String(id))}/${decision}`, {
    method: 'POST', body: reason ? { reason } : {},
  });
}

/* ---------- preferências de notificação e push (usuário) ---------- */

export interface NotificationPreferences {
  internal: boolean; transactional: boolean; promotional: boolean;
  whatsapp: boolean; email: boolean; push: boolean;
}

export interface PushState { configured: boolean; publicKey: string; subscribed: boolean }

export interface NotificationPreferencesResult {
  preferences: NotificationPreferences; push: PushState;
}

function normalizePreferencesResult(data: unknown): NotificationPreferencesResult {
  const r = rec(data);
  const p = rec(r['preferences'] ?? r);
  // Backend (Fase 7) usa forma aninhada transactional/promotional; a UI usa
  // toggles planos. Canal plano = ligado nos dois grupos.
  const t = rec(p['transactional']);
  const promo = rec(p['promotional']);
  const nested = Object.keys(t).length > 0 || Object.keys(promo).length > 0;
  const push = rec(r['push']);
  return {
    preferences: nested
      ? {
          internal: boolOr(t['internal'], true),
          transactional: boolOr(t['enabled'], true),
          promotional: boolOr(promo['enabled'], true),
          whatsapp: boolOr(t['whatsapp'], true) && boolOr(promo['whatsapp'], true),
          email: boolOr(t['email'], true) && boolOr(promo['email'], true),
          push: boolOr(t['push'], true) && boolOr(promo['push'], true),
        }
      : {
          internal: boolOr(p['internal'], true),
          transactional: boolOr(p['transactional'], true),
          promotional: boolOr(p['promotional'], true),
          whatsapp: boolOr(p['whatsapp'], true),
          email: boolOr(p['email'], true),
          push: boolOr(p['push'], true),
        },
    push: {
      configured: push['configured'] === true,
      publicKey: str(push, 'publicKey', 'vapidPublicKey'),
      subscribed: push['subscribed'] === true,
    },
  };
}

export async function fetchNotificationPreferences(): Promise<NotificationPreferencesResult> {
  return normalizePreferencesResult(await api('/api/me/notification-preferences'));
}

export async function saveNotificationPreferences(
  preferences: NotificationPreferences,
): Promise<NotificationPreferencesResult> {
  return normalizePreferencesResult(await api('/api/me/notification-preferences', {
    method: 'PUT',
    body: {
      preferences: {
        transactional: {
          enabled: preferences.transactional,
          whatsapp: preferences.whatsapp,
          email: preferences.email,
          push: preferences.push,
          internal: preferences.internal,
        },
        promotional: {
          enabled: preferences.promotional,
          whatsapp: preferences.whatsapp,
          email: preferences.email,
          push: preferences.push,
        },
      },
    },
  }));
}

export async function savePushSubscription(subscription: PushSubscriptionJSON): Promise<void> {
  await api('/api/me/push-subscriptions', { method: 'POST', body: { ...subscription, subscription } });
}

export async function deletePushSubscription(endpoint: string): Promise<void> {
  await api('/api/me/push-subscriptions', { method: 'DELETE', body: { endpoint } });
}

/* =====================================================================
   Fase 8 — relatório por profissional, LGPD e backup (contratos reais).
   ===================================================================== */

export interface ReportPeriodParams { period: string; from?: string; to?: string }
export interface ReportPeriod { key: string; from: string; to: string; label: string }
export interface CommissionTotals { generatedCents: number; paidCents: number; pendingCents: number }
export interface ProfessionalReportSummary {
  completedAppointments: number;
  uniqueClients: number;
  cancelledAppointments: number;
  noShowAppointments: number;
  revenueCents: number;
  appointmentsWithoutPrice: number;
  averageTicketCents: number;
  commissions: CommissionTotals;
}
export interface ProfessionalReportItem extends ProfessionalReportSummary {
  professionalId: Id;
  professionalName: string;
  isActive: boolean;
}
export interface ProfessionalsReport {
  period: ReportPeriod;
  company: ProfessionalReportSummary;
  professionals: ProfessionalReportItem[];
  rankings: {
    byCompletedAppointments: Id[];
    byRevenueCents: Id[];
    byCommissionsGeneratedCents: Id[];
  };
}
export interface ProfessionalReportDetail {
  period: ReportPeriod;
  professional: { id: Id; name: string; isActive: boolean };
  summary: ProfessionalReportSummary;
  topServices: { serviceId: Id; serviceName: string; count: number; revenueCents: number; percent: number }[];
  charts: {
    services: { label: string; valueCents: number; count: number; percent: number }[];
    paymentMethods: { label: string; method: string; valueCents: number; count: number; percent: number }[];
  };
}

function normalizeCommissions(v: unknown): CommissionTotals {
  const c = rec(v);
  return {
    generatedCents: num(c['generatedCents']) ?? 0,
    paidCents: num(c['paidCents']) ?? 0,
    pendingCents: num(c['pendingCents']) ?? 0,
  };
}
function normalizeReportSummary(v: unknown): ProfessionalReportSummary {
  const r = rec(v);
  const n = (k: string) => num(r[k]) ?? 0;
  return {
    completedAppointments: n('completedAppointments'),
    uniqueClients: n('uniqueClients'),
    cancelledAppointments: n('cancelledAppointments'),
    noShowAppointments: n('noShowAppointments'),
    revenueCents: n('revenueCents'),
    appointmentsWithoutPrice: n('appointmentsWithoutPrice'),
    averageTicketCents: n('averageTicketCents'),
    commissions: normalizeCommissions(r['commissions']),
  };
}
function normalizeReportPeriod(v: unknown): ReportPeriod {
  const r = rec(v);
  return { key: str(r, 'key'), from: str(r, 'from'), to: str(r, 'to'), label: str(r, 'label') };
}
const idArray = (v: unknown): Id[] => (Array.isArray(v) ? v.filter((x): x is Id => typeof x === 'number' || typeof x === 'string') : []);

/** GET /api/admin/reports/professionals (somente admin; cliente recebe 403). */
export async function fetchProfessionalsReport(params: ReportPeriodParams): Promise<ProfessionalsReport> {
  const data = rec(await api(`/api/admin/reports/professionals${qs({ ...params })}`));
  const rankings = rec(data['rankings']);
  return {
    period: normalizeReportPeriod(data['period']),
    company: normalizeReportSummary(data['company']),
    professionals: asList(data['professionals']).map((raw) => {
      const r = rec(raw);
      return {
        ...normalizeReportSummary(r),
        professionalId: (r['professionalId'] as Id) ?? '',
        professionalName: str(r, 'professionalName', 'name'),
        isActive: r['isActive'] !== false,
      };
    }),
    rankings: {
      byCompletedAppointments: idArray(rankings['byCompletedAppointments']),
      byRevenueCents: idArray(rankings['byRevenueCents']),
      byCommissionsGeneratedCents: idArray(rankings['byCommissionsGeneratedCents']),
    },
  };
}

/** GET /api/admin/reports/professionals/:id (somente admin). */
export async function fetchProfessionalReport(id: Id, params: ReportPeriodParams): Promise<ProfessionalReportDetail> {
  const data = rec(await api(`/api/admin/reports/professionals/${encodeURIComponent(String(id))}${qs({ ...params })}`));
  const professional = rec(data['professional']);
  const charts = rec(data['charts']);
  const slices = (v: unknown) => asList(v).map((raw) => {
    const r = rec(raw);
    return {
      label: str(r, 'label', 'name'), method: str(r, 'method'),
      valueCents: num(r['valueCents']) ?? 0, count: num(r['count']) ?? 0,
      percent: num(r['percent']) ?? 0,
    };
  });
  return {
    period: normalizeReportPeriod(data['period']),
    professional: {
      id: (professional['id'] as Id) ?? id,
      name: str(professional, 'name', 'professionalName'),
      isActive: professional['isActive'] !== false,
    },
    summary: normalizeReportSummary(data['summary']),
    topServices: asList(data['topServices']).map((raw) => {
      const r = rec(raw);
      return {
        serviceId: (r['serviceId'] as Id) ?? '',
        serviceName: str(r, 'serviceName', 'name'),
        count: num(r['count']) ?? 0,
        revenueCents: num(r['revenueCents']) ?? 0,
        percent: num(r['percent']) ?? 0,
      };
    }),
    charts: { services: slices(charts['services']), paymentMethods: slices(charts['paymentMethods']) },
  };
}

/* ---------- LGPD: meus dados ---------- */

/** GET /api/me/data-export — baixa o JSON dos próprios dados. */
export function downloadMyDataExport(password: string): Promise<void> {
  return downloadAuthenticatedFile('/api/me/data-export', 'meus-dados-meu-salao.json', password);
}

/** POST /api/me/account/delete — exige senha + confirmação textual exata. */
export async function deleteMyAccount(password: string, confirmation: string): Promise<{ message: string }> {
  const data = rec(await api('/api/me/account/delete', { method: 'POST', body: { password, confirmation } }));
  return { message: str(data, 'message') };
}

/* ---------- Backup (somente admin) ---------- */

/** GET /api/admin/backup — baixa o backup completo versionado (JSON). */
export function downloadAdminBackup(password: string): Promise<void> {
  return downloadAuthenticatedFile('/api/admin/backup', 'meu-salao-backup.json', password);
}

/** POST /api/admin/backup/restore — só em banco vazio; confirmação + senha. */
export async function restoreAdminBackup(backup: unknown, password: string): Promise<{ message: string }> {
  const data = rec(await api('/api/admin/backup/restore', {
    method: 'POST', body: { backup, confirmation: 'RESTAURAR', password },
  }));
  return { message: str(data, 'message') };
}

/* ---------- notificações: marcar/limpar (só as próprias) ---------- */

export async function markAllNotificationsRead(): Promise<{ updated: number; unreadCount: number }> {
  const data = rec(await api('/api/me/notifications/read-all', { method: 'POST' }));
  return { updated: num(data['updated']) ?? 0, unreadCount: num(data['unreadCount']) ?? 0 };
}

/** POST /api/me/notifications/clear {scope} -> {ok, deleted, unreadCount}. */
export async function clearNotifications(scope: 'read' | 'all'): Promise<{ deleted: number; unreadCount: number }> {
  const data = rec(await api('/api/me/notifications/clear', { method: 'POST', body: { scope } }));
  return { deleted: num(data['deleted']) ?? 0, unreadCount: num(data['unreadCount']) ?? 0 };
}

/* ---------- foto de perfil (todos os papéis) ---------- */

/** PATCH /api/me/profile {avatarUrl} — null remove e volta às iniciais. */
export async function updateMyAvatar(avatarUrl: string | null): Promise<string | null> {
  const data = rec(await api('/api/me/profile', { method: 'PATCH', body: { avatarUrl } }));
  const profile = rec(data['profile']);
  const user = rec(data['user']);
  const saved = profile['avatarUrl'] ?? user['avatarUrl'] ?? avatarUrl;
  return typeof saved === 'string' && saved ? saved : null;
}

/** Convite de foto já dispensado? (marcador persistente da conta) */
export async function fetchAvatarPromptDismissed(): Promise<boolean> {
  const data = rec(await api('/api/me/preferences'));
  return Boolean(data['avatarPromptDismissedAt']);
}

export async function dismissAvatarPrompt(): Promise<void> {
  await api('/api/me/avatar-prompt/dismiss', { method: 'POST' });
}

/* =====================================================================
   Fase 8 — importar contatos, satisfação e galeria (contratos do Alex).
   Leitura tolerante de campos; nenhum contador inventado no front.
   ===================================================================== */

/* ---------- importar contatos (admin/profissional) ---------- */

export interface ImportPreviewItem {
  index: number; name: string; phone: string; whatsapp: string; email: string;
  status: 'new' | 'duplicate' | 'conflict' | 'invalid';
  existingClientId: Id | null; existingClientName: string;
  conflicts: string[]; errors: string[];
}
export interface ImportPreview {
  items: ImportPreviewItem[];
  summary: Record<string, number>;
}
export interface ImportResult {
  created: number; updated: number; skipped: number; conflicts: number; errors: number;
  results: AnyRecord[];
}

const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : str(rec(x), 'message', 'field', 'reason'))).filter(Boolean) : [];

export async function previewContactsImport(body: {
  source: 'contacts' | 'vcard';
  contacts?: { name: string; phones: string[]; emails: string[] }[];
  vcfText?: string;
}): Promise<ImportPreview> {
  const data = rec(await api('/api/admin/clients/import/preview', { method: 'POST', body }));
  return {
    items: asList(data['items']).map((raw, i) => {
      const r = rec(raw);
      const status = str(r, 'status');
      return {
        index: num(r['index']) ?? i,
        name: str(r, 'name'), phone: str(r, 'phone'), whatsapp: str(r, 'whatsapp'),
        email: str(r, 'email'),
        status: (['new', 'duplicate', 'conflict', 'invalid'].includes(status) ? status : 'invalid') as ImportPreviewItem['status'],
        existingClientId: (r['existingClientId'] as Id) ?? null,
        existingClientName: str(r, 'existingClientName'),
        conflicts: strList(r['conflicts']), errors: strList(r['errors']),
      };
    }),
    summary: normalizeCounts(data['summary']),
  };
}

export async function importContacts(items: {
  name: string; phone: string; whatsapp: string; email: string;
  action: 'create' | 'update_missing' | 'skip'; existingClientId?: Id | null;
}[]): Promise<ImportResult> {
  const data = rec(await api('/api/admin/clients/import', { method: 'POST', body: { items } }));
  const n = (k: string) => num(data[k]) ?? 0;
  return {
    created: n('created'), updated: n('updated'), skipped: n('skipped'),
    conflicts: n('conflicts'), errors: n('errors'),
    results: asList(data['results']) as AnyRecord[],
  };
}

/* ---------- pesquisa de satisfação ---------- */

export interface Review {
  id: Id; appointmentId: Id; rating: number; comment: string;
  publishConsent: boolean; publishIdentity: 'name_photo' | 'anonymous' | null;
  published: boolean; createdAt: string; updatedAt: string;
  clientName: string; clientPhotoUrl: string | null;
  serviceId: Id | null; serviceName: string;
  professionalId: Id | null; professionalName: string;
  appointmentStartsAt: string; editableUntil: string;
}
export interface PendingReview {
  appointmentId: Id; serviceName: string; professionalName: string;
  startsAt: string; editableUntil: string;
}

function normalizeReview(raw: unknown): Review {
  const r = rec(raw);
  const client = rec(r['client']); const service = rec(r['service']);
  const professional = rec(r['professional']); const appointment = rec(r['appointment']);
  const identity = str(r, 'publishIdentity');
  return {
    id: (r['id'] as Id) ?? '',
    appointmentId: (r['appointmentId'] as Id) ?? (appointment['id'] as Id) ?? '',
    rating: num(r['rating'] ?? r['stars']) ?? 0,
    comment: str(r, 'comment'),
    publishConsent: r['publishConsent'] === true,
    publishIdentity: identity === 'name_photo' || identity === 'anonymous' ? identity : null,
    published: r['published'] === true || str(r, 'publicationStatus') === 'published',
    createdAt: str(r, 'createdAt'), updatedAt: str(r, 'updatedAt'),
    clientName: str(r, 'clientName') || str(client, 'name'),
    clientPhotoUrl: str(r, 'clientPhotoUrl') || str(client, 'photoUrl', 'avatarUrl') || null,
    serviceId: (r['serviceId'] as Id) ?? (service['id'] as Id) ?? null,
    serviceName: str(r, 'serviceName') || str(service, 'name'),
    professionalId: (r['professionalId'] as Id) ?? (professional['id'] as Id) ?? null,
    professionalName: str(r, 'professionalName') || str(professional, 'name'),
    appointmentStartsAt: str(r, 'appointmentStartsAt', 'startsAt') || str(appointment, 'startsAt'),
    editableUntil: str(r, 'editableUntil'),
  };
}

export async function fetchPendingReviews(): Promise<PendingReview[]> {
  const data = await api('/api/me/reviews/pending');
  return asList(rec(data)['items'] ?? data).map((raw) => {
    const r = rec(raw); const appointment = rec(r['appointment']);
    return {
      appointmentId: (r['appointmentId'] as Id) ?? (appointment['id'] as Id) ?? (r['id'] as Id) ?? '',
      serviceName: str(r, 'serviceName') || str(rec(r['service']), 'name'),
      professionalName: str(r, 'professionalName') || str(rec(r['professional']), 'name'),
      startsAt: str(r, 'startsAt', 'appointmentStartsAt') || str(appointment, 'startsAt'),
      editableUntil: str(r, 'editableUntil'),
    };
  });
}

export async function fetchMyReviews(): Promise<Review[]> {
  const data = await api('/api/me/reviews');
  return asList(rec(data)['items'] ?? data).map(normalizeReview);
}

export async function saveMyReview(appointmentId: Id, body: {
  rating: number; comment?: string; publishConsent: boolean;
  publishIdentity: 'name_photo' | 'anonymous' | null;
}): Promise<Review> {
  const data = await api(`/api/me/reviews/${encodeURIComponent(String(appointmentId))}`, { method: 'PUT', body });
  return normalizeReview(unwrap(data, 'review'));
}

export interface AdminReviews {
  items: Review[];
  summary: {
    average: number; total: number;
    distribution: { stars: number; count: number }[];
    byService: { serviceId: Id | null; serviceName: string; average: number; count: number }[];
    byProfessional: { professionalId: Id | null; professionalName: string; average: number; count: number }[];
  };
}

export async function fetchAdminReviews(params: Record<string, string | number | undefined>): Promise<AdminReviews> {
  const data = rec(await api(`/api/admin/reviews${qs(params)}`));
  const summary = rec(data['summary']);
  const distRaw = summary['distribution'];
  const distribution = Array.isArray(distRaw)
    ? distRaw.map((raw) => { const r = rec(raw); return { stars: num(r['stars'] ?? r['rating']) ?? 0, count: num(r['count']) ?? 0 }; })
    : Object.entries(rec(distRaw)).map(([stars, count]) => ({ stars: Number(stars), count: num(count) ?? 0 }));
  const group = (v: unknown, idKey: string, nameKey: string) => asList(v).map((raw) => {
    const r = rec(raw);
    return {
      id: (r[idKey] as Id) ?? null, name: str(r, nameKey, 'name'),
      average: num(r['average']) ?? 0, count: num(r['count'] ?? r['total']) ?? 0,
    };
  });
  return {
    items: asList(data['items'] ?? data).map(normalizeReview),
    summary: {
      average: num(summary['average']) ?? 0,
      total: num(summary['total'] ?? summary['count']) ?? 0,
      distribution: distribution.sort((a, b) => b.stars - a.stars),
      byService: group(summary['byService'], 'serviceId', 'serviceName')
        .map((g) => ({ serviceId: g.id, serviceName: g.name, average: g.average, count: g.count })),
      byProfessional: group(summary['byProfessional'], 'professionalId', 'professionalName')
        .map((g) => ({ professionalId: g.id, professionalName: g.name, average: g.average, count: g.count })),
    },
  };
}

export async function setReviewPublication(id: Id, published: boolean): Promise<void> {
  await api(`/api/admin/reviews/${encodeURIComponent(String(id))}/publication`, {
    method: 'PATCH', body: { published },
  });
}

export async function fetchReviewExportText(id: Id): Promise<string> {
  const data = await api(`/api/admin/reviews/${encodeURIComponent(String(id))}/export`);
  if (typeof data === 'string') return data;
  return str(rec(data), 'text', 'exportText', 'content');
}

/* ---------- galeria de trabalhos ---------- */

export interface GalleryItem {
  id: Id; imageUrl: string; caption: string;
  shape: string; color: string; technique: string;
  serviceId: Id | null; serviceName: string;
  professionalId: Id | null; professionalName: string; professionalPhotoUrl: string | null;
  status: string; likesCount: number; likedByMe: boolean; createdAt: string;
  professionalRating: { average: number; count: number } | null;
  /** Só quando o backend envia review publicado+autorizado; senão null. */
  review: { rating: number; comment: string; clientDisplayName: string; clientPhotoUrl: string | null } | null;
}

function normalizeGalleryItem(raw: unknown): GalleryItem {
  const r = rec(raw);
  const service = rec(r['service']); const professional = rec(r['professional']);
  return {
    id: (r['id'] as Id) ?? '',
    imageUrl: str(r, 'imageUrl', 'photoUrl'),
    caption: str(r, 'caption'),
    shape: str(r, 'shape'), color: str(r, 'color'), technique: str(r, 'technique'),
    serviceId: (r['serviceId'] as Id) ?? (service['id'] as Id) ?? null,
    serviceName: str(r, 'serviceName') || str(service, 'name'),
    professionalId: (r['professionalId'] as Id) ?? (professional['id'] as Id) ?? null,
    professionalName: str(r, 'professionalName') || str(professional, 'name'),
    professionalPhotoUrl: str(r, 'professionalPhotoUrl') || str(professional, 'photoUrl', 'avatarUrl') || null,
    status: str(r, 'status') || 'approved',
    likesCount: num(r['likesCount'] ?? r['likes']) ?? 0,
    likedByMe: r['likedByMe'] === true || r['liked'] === true,
    createdAt: str(r, 'createdAt'),
    professionalRating: (() => {
      const pr = rec(r['professionalRating']);
      const average = num(pr['average']);
      const count = num(pr['count']) ?? 0;
      return average !== null && count > 0 ? { average, count } : null;
    })(),
    review: (() => {
      const rv = r['review'];
      if (!rv || typeof rv !== 'object') return null;
      const recRv = rec(rv);
      // Defesa: comentário sem autorização nunca é exibido.
      if (recRv['publishConsent'] === false) return null;
      const rating = num(recRv['rating']);
      if (!rating) return null;
      return {
        rating,
        comment: str(recRv, 'comment'),
        clientDisplayName: str(recRv, 'clientDisplayName', 'clientName') || 'Cliente',
        clientPhotoUrl: str(recRv, 'clientPhotoUrl') || null,
      };
    })(),
  };
}

export async function fetchGallery(params: { serviceId?: Id; professionalId?: Id; sort?: string; limit?: number; offset?: number }): Promise<GalleryItem[]> {
  const data = await api(`/api/gallery${qs({ ...params })}`);
  return asList(rec(data)['items'] ?? data).map(normalizeGalleryItem);
}

export async function fetchAdminGallery(status?: string): Promise<GalleryItem[]> {
  const data = await api(`/api/admin/gallery${qs({ status })}`);
  return asList(rec(data)['items'] ?? data).map(normalizeGalleryItem);
}

export async function createGalleryItem(body: {
  serviceId: Id; professionalId: Id; appointmentId?: Id | null; clientId?: Id | null;
  imageUrl: string; caption?: string; shape?: string; color?: string; technique?: string;
  noIdentifiableClient?: boolean;
}): Promise<GalleryItem> {
  const data = await api('/api/gallery', { method: 'POST', body });
  return normalizeGalleryItem(unwrap(data, 'item', 'galleryItem'));
}

export async function moderateGalleryItem(id: Id, status: 'approved' | 'hidden' | 'removed'): Promise<void> {
  await api(`/api/admin/gallery/${encodeURIComponent(String(id))}/moderation`, {
    method: 'PATCH', body: { status },
  });
}

export async function setGalleryLike(id: Id, like: boolean): Promise<{ likesCount: number | null; likedByMe: boolean }> {
  const data = rec(await api(`/api/gallery/${encodeURIComponent(String(id))}/like`, {
    method: like ? 'POST' : 'DELETE',
  }));
  return {
    likesCount: num(data['likesCount'] ?? data['likes']),
    likedByMe: typeof data['likedByMe'] === 'boolean' ? data['likedByMe'] : like,
  };
}

/* ---------- autorizações persistentes (pedir uma vez) ---------- */

export type OptionalConsentKind = 'foto_interna' | 'divulgacao_foto' | 'divulgacao_comentario' | 'marketing';
export interface ConsentState {
  kind: OptionalConsentKind;
  status: 'granted' | 'declined' | 'revoked' | 'never_answered';
  granted: boolean; answered: boolean;
  identity: 'name_photo' | 'anonymous' | null;
  grantedAt: string; revokedAt: string; updatedAt: string;
}
export interface ConsentsResult { needsConsentPrompt: boolean; consents: ConsentState[] }
export type PersistentConsentChoices = Partial<Record<OptionalConsentKind,
  boolean | { granted: boolean; identity?: 'name_photo' | 'anonymous' }>>;

export async function fetchMyConsents(): Promise<ConsentsResult> {
  const data = rec(await api('/api/me/consents'));
  return {
    needsConsentPrompt: data['needsConsentPrompt'] === true,
    consents: asList(data['consents']).map((raw) => {
      const r = rec(raw);
      const status = str(r, 'status');
      const identity = str(r, 'identity');
      return {
        kind: str(r, 'kind') as OptionalConsentKind,
        status: (['granted', 'declined', 'revoked', 'never_answered'].includes(status)
          ? status : 'never_answered') as ConsentState['status'],
        granted: r['granted'] === true,
        answered: r['answered'] === true || status !== 'never_answered',
        identity: identity === 'name_photo' || identity === 'anonymous' ? identity : null,
        grantedAt: str(r, 'grantedAt'), revokedAt: str(r, 'revokedAt'),
        updatedAt: str(r, 'updatedAt'),
      };
    }),
  };
}

export async function saveMyConsents(consents: PersistentConsentChoices): Promise<ConsentsResult> {
  await api('/api/me/consents', { method: 'PUT', body: { consents } });
  return fetchMyConsents();
}

export async function revokeMyConsent(kind: OptionalConsentKind): Promise<ConsentsResult> {
  await api(`/api/me/consents/${kind}/revoke`, { method: 'POST' });
  return fetchMyConsents();
}

/* ---------- pacotes de serviços ---------- */

export interface PackageItem { serviceId: Id; serviceName: string; sessionsPerPeriod: number }
export interface ServicePackage {
  id: Id; name: string; description: string; photoUrl: string | null;
  priceCents: number; validityKind: 'mes_civil' | 'dias_corridos'; validityDays: number | null;
  items: PackageItem[]; isActive: boolean; noShowConsumesSession: boolean;
}
export interface MyPackageItem extends PackageItem { used: number; remaining: number }
export interface MyPackage {
  id: Id; packageId: Id; name: string; status: string; priceCents: number;
  startsAt: string; expiresAt: string; items: MyPackageItem[];
}
export interface AdminClientPackage extends MyPackage {
  clientId: Id; clientName: string; revenueCents: number;
}

function normalizePackage(raw: unknown): ServicePackage {
  const r = rec(raw);
  return {
    id: (r['id'] as Id) ?? '', name: str(r, 'name'), description: str(r, 'description'),
    photoUrl: str(r, 'photoUrl') || null,
    priceCents: num(r['priceCents']) ?? 0,
    validityKind: str(r, 'validityKind') === 'dias_corridos' ? 'dias_corridos' : 'mes_civil',
    validityDays: num(r['validityDays']),
    items: asList(r['items']).map((rawItem) => {
      const i = rec(rawItem);
      return {
        serviceId: (i['serviceId'] as Id) ?? '',
        serviceName: str(i, 'serviceName') || str(rec(i['service']), 'name'),
        sessionsPerPeriod: num(i['sessionsPerPeriod'] ?? i['sessions']) ?? 0,
      };
    }),
    isActive: r['isActive'] !== false,
    noShowConsumesSession: r['noShowConsumesSession'] === true,
  };
}

function normalizeMyPackage(raw: unknown): MyPackage {
  const r = rec(raw);
  const pkg = rec(r['package']);
  const base = normalizePackage(Object.keys(pkg).length ? pkg : r);
  return {
    id: (r['id'] as Id) ?? '', packageId: (r['packageId'] as Id) ?? base.id,
    name: str(r, 'name') || base.name,
    status: str(r, 'status') || 'ativo',
    priceCents: num(r['priceCents']) ?? base.priceCents,
    startsAt: str(r, 'startsAt', 'validFrom', 'createdAt'),
    expiresAt: str(r, 'expiresAt', 'validUntil', 'endsAt'),
    items: asList(r['items']).map((rawItem) => {
      const i = rec(rawItem);
      const total = num(i['sessionsPerPeriod'] ?? i['total'] ?? i['sessions']) ?? 0;
      const used = num(i['used'] ?? i['usedSessions']) ?? 0;
      return {
        serviceId: (i['serviceId'] as Id) ?? '',
        serviceName: str(i, 'serviceName') || str(rec(i['service']), 'name'),
        sessionsPerPeriod: total, used,
        remaining: num(i['remaining'] ?? i['remainingSessions']) ?? Math.max(0, total - used),
      };
    }),
  };
}

export async function fetchPackages(): Promise<ServicePackage[]> {
  return asList(await api('/api/packages')).map(normalizePackage);
}
export async function fetchMyPackages(): Promise<MyPackage[]> {
  return asList(await api('/api/me/packages')).map(normalizeMyPackage);
}
export async function contractPackage(packageId: Id): Promise<MyPackage> {
  return normalizeMyPackage(await api('/api/me/packages', { method: 'POST', body: { packageId } }));
}
export async function fetchAdminPackages(): Promise<ServicePackage[]> {
  return asList(await api('/api/admin/packages')).map(normalizePackage);
}
export async function createAdminPackage(body: Record<string, unknown>): Promise<ServicePackage> {
  return normalizePackage(await api('/api/admin/packages', { method: 'POST', body }));
}
export async function patchAdminPackage(id: Id, body: Record<string, unknown>): Promise<ServicePackage> {
  return normalizePackage(await api(`/api/admin/packages/${id}`, { method: 'PATCH', body }));
}
export async function deleteAdminPackage(id: Id): Promise<void> {
  await api(`/api/admin/packages/${id}`, { method: 'DELETE' });
}
export async function fetchAdminClientPackages(): Promise<AdminClientPackage[]> {
  return asList(await api('/api/admin/client-packages')).map((raw) => {
    const r = rec(raw);
    return {
      ...normalizeMyPackage(raw),
      clientId: (r['clientId'] as Id) ?? '',
      clientName: str(r, 'clientName') || str(rec(r['client']), 'name'),
      revenueCents: num(r['revenueCents'] ?? r['paidCents']) ?? 0,
    };
  });
}

/* ---------- taxa de falta/cancelamento tardio ---------- */

export interface CancellationPolicyNotice {
  feeCents: number | null; feeLabel: string; minNoticeHours: number | null;
  appliesTo: string[]; text: string;
}
export interface CancellationPolicy {
  enabled: boolean; kind: 'fixed' | 'percent'; feeCents: number | null;
  percent: number | null; minNoticeHours: number;
  appliesToNoShow: boolean; appliesToLateCancel: boolean;
}

export function normalizeCancellationNotice(raw: unknown): CancellationPolicyNotice | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = rec(raw);
  const text = str(r, 'text');
  const feeCents = num(r['feeCents']);
  if (r['enabled'] === false) return null;
  if (!text && !feeCents) return null;
  return {
    feeCents, feeLabel: str(r, 'feeLabel'),
    minNoticeHours: num(r['minNoticeHours']),
    appliesTo: asList(r['appliesTo']).map(String),
    text,
  };
}

function normalizeCancellationPolicy(raw: unknown): CancellationPolicy {
  const r = rec(rec(raw)['policy'] ?? raw);
  const applies = asList(r['appliesTo']).map(String);
  return {
    enabled: r['enabled'] === true || r['isActive'] === true,
    kind: str(r, 'kind', 'type') === 'percent' || str(r, 'kind', 'type') === 'percentual' ? 'percent' : 'fixed',
    feeCents: num(r['feeCents'] ?? r['fixedCents'] ?? r['amountCents'] ?? r['valueCents']),
    percent: num(r['percent'] ?? r['percentage']),
    minNoticeHours: num(r['minNoticeHours'] ?? r['noticeHours']) ?? 12,
    appliesToNoShow: r['appliesToNoShow'] !== false && (applies.length === 0 || applies.includes('no_show') || applies.includes('falta')),
    appliesToLateCancel: r['appliesToLateCancel'] !== false && (applies.length === 0 || applies.includes('late_cancel') || applies.includes('cancelamento_tardio')),
  };
}

/**
 * Aviso p/ revisão do agendamento: política real em GET /salon/settings
 * (noShowFee). Texto/valores espelham o snapshot do backend; desligada
 * => null (nenhuma cobrança inventada).
 */
export async function fetchCancellationNotice(
  servicePriceCents?: number | null,
): Promise<CancellationPolicyNotice | null> {
  const data = rec(await api('/api/salon/settings'));
  const policy = normalizeCancellationPolicy(data['noShowFee'] ?? {});
  if (!policy.enabled) return null;
  const feeCents = policy.kind === 'fixed'
    ? (policy.feeCents ?? 0)
    : servicePriceCents ? Math.round((servicePriceCents * (policy.percent ?? 0)) / 100) : 0;
  if (!feeCents && policy.kind === 'fixed') return null;
  const feeLabel = policy.kind === 'fixed'
    ? ''
    : `${policy.percent}% do serviço${feeCents > 0 ? ` (${(feeCents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })})` : ''}`;
  const events = [
    policy.appliesToNoShow ? 'falta sem aviso' : '',
    policy.appliesToLateCancel ? 'cancelamento tardio' : '',
  ].filter(Boolean).join(', ');
  return {
    feeCents, feeLabel, minNoticeHours: policy.minNoticeHours,
    appliesTo: [],
    text: `Taxa de ${feeLabel || (feeCents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} em caso de ${events}. Cancele ou remarque com pelo menos ${policy.minNoticeHours}h de antecedência para não pagar a taxa. Pagamento presencial no salão.`,
  };
}

export async function fetchAdminCancellationPolicy(): Promise<CancellationPolicy> {
  const data = rec(await api('/api/salon/settings'));
  return normalizeCancellationPolicy(data['noShowFee'] ?? {});
}

export async function saveAdminCancellationPolicy(policy: CancellationPolicy): Promise<CancellationPolicy> {
  await api('/api/admin/settings', {
    method: 'PUT',
    body: {
      noShowFee: {
        enabled: policy.enabled, kind: policy.kind,
        fixedCents: policy.kind === 'fixed' ? (policy.feeCents ?? 0) : 0,
        percent: policy.kind === 'percent' ? (policy.percent ?? 0) : 0,
        minNoticeHours: policy.minNoticeHours,
        appliesTo: [
          ...(policy.appliesToNoShow ? ['no_show'] : []),
          ...(policy.appliesToLateCancel ? ['late_cancel'] : []),
        ],
      },
    },
  });
  return fetchAdminCancellationPolicy();
}

export async function waiveCancellationFee(appointmentId: Id, reason: string): Promise<void> {
  await api(`/api/admin/appointments/${appointmentId}/fee/waive`, {
    method: 'POST', body: { reason },
  });
}
