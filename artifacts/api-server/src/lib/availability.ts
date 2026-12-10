/**
 * Disponibilidade de agenda (Fase 4) — núcleo do agendamento inteligente.
 *
 * Fuso: America/Sao_Paulo em TUDO. Grade da profissional
 * (`professional_schedules.start_time/end_time`) e funcionamento do salão
 * (`salon_settings.opening_hours`) são horários LOCAIS; `appointments`,
 * `schedule_blocks` e os `startsAt` devolvidos são instantes (timestamptz /
 * ISO 8601 UTC).
 *
 * Regras de um horário ofertável (início `s`, serviço com duração D e
 * buffer B — o bloco ocupado é [s, s+D+B) e `ends_at` gravado é s+D):
 *  1. profissional ativa e habilitada no serviço; serviço ativo;
 *  2. [s, s+D+B) cabe inteiro num intervalo (funcionamento ∩ grade do dia);
 *  3. não sobrepõe bloqueio (da profissional ou do salão, qualquer kind);
 *  4. não sobrepõe agendamento que ocupa (aguardando_confirmacao,
 *     confirmado, em_andamento) — considerando o buffer snapshot dele;
 *  5. antecedência mínima `min_booking_lead_minutes` e janela máxima
 *     `booking_advance_days` (s <= agora + N dias);
 *  6. inícios alinhados à grade do relógio a cada `slot_step_minutes`
 *     (ex.: passo 30 => :00 e :30 no horário local).
 *
 * As funções `computeAvailableSlots`/`normalizeOpeningHours`/conversões são
 * puras (testáveis sem banco); as demais consultam o banco e aceitam um
 * executor (db ou transação) para a rechecagem dentro da transação da
 * reserva enxergar o mesmo estado que vai gravar.
 */
import {
  appointmentsTable,
  db,
  DEFAULT_OPENING_HOURS,
  professionalSchedulesTable,
  professionalServicesTable,
  professionalsTable,
  salonSettingsTable,
  scheduleBlocksTable,
  servicesTable,
  type AppointmentStatus,
  type OpeningHours,
} from '@workspace/db';
import { and, asc, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { dayKey } from './dates.js';
import { ApiError, badRequest, conflict, notFound } from './errors.js';

export const SALON_TIMEZONE = 'America/Sao_Paulo';

/** Status que ocupam a agenda (bloqueiam novos horários). */
export const OCCUPYING_STATUSES: AppointmentStatus[] = [
  'aguardando_confirmacao',
  'confirmado',
  'em_andamento',
];

/** Erro de regra de negócio (política/grade/antecedência): 422. */
export const unprocessable = (message: string) => new ApiError(422, message);

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
/** `db` ou a transação corrente — mesma interface de consulta. */
/**
 * Executor pode ser o pool (`db`) ou uma transação (`tx`). Transação usa um
 * único client do pg: nunca disparar consultas concorrentes (Promise.all)
 * sobre o mesmo executor, pois isso gera DeprecationWarning e pode virar
 * erro em versões futuras do driver. Consultas em executor são sequenciais.
 */
export type DbExecutor = typeof db | Tx;

export type ServiceRow = typeof servicesTable.$inferSelect;
export type ProfessionalRow = typeof professionalsTable.$inferSelect;
export type AppointmentRow = typeof appointmentsTable.$inferSelect;
export type SettingsRow = typeof salonSettingsTable.$inferSelect;

// ---------------------------------------------------------------------------
// Horário local (America/Sao_Paulo) — conversões puras
// ---------------------------------------------------------------------------

const partsFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: SALON_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function zonedParts(date: Date) {
  const parts = partsFormatter.formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour') % 24,
    minute: get('minute'),
    second: get('second'),
  };
}

/** 'YYYY-MM-DD' é uma data de calendário válida? */
export function isValidDateOnly(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** Dia da semana (0=domingo..6=sábado) de uma data de calendário. */
export function weekdayOfDateOnly(dateOnly: string): number {
  const [y, m, d] = dateOnly.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function addDaysToDateOnly(dateOnly: string, days: number): string {
  const [y, m, d] = dateOnly.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d + days));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/** 'HH:MM' -> minutos do dia (0..1440; '24:00' só faz sentido como fim). */
export function parseTimeToMinutes(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^([01]\d|2[0-4]):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return minutes <= 24 * 60 ? minutes : null;
}

export function minutesToTime(minutes: number): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/**
 * Instante UTC correspondente a `dateOnly` + `minutesOfDay` no horário
 * local do salão. Iterativo pelo deslocamento do fuso (correto mesmo se o
 * Brasil voltar a ter horário de verão).
 */
export function zonedLocalToUtc(dateOnly: string, minutesOfDay: number): Date {
  const [y, m, d] = dateOnly.split('-').map(Number) as [number, number, number];
  const targetAsUtc = Date.UTC(y, m - 1, d) + minutesOfDay * 60_000;
  let guess = targetAsUtc;
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(new Date(guess));
    const seenAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const offset = seenAsUtc - guess;
    const next = targetAsUtc - offset;
    if (next === guess) break;
    guess = next;
  }
  return new Date(guess);
}

/** Minutos do dia (horário local) de um instante; segundos ignorados. */
export function localMinutesOfDay(date: Date): number {
  const p = zonedParts(date);
  return p.hour * 60 + p.minute;
}

/** 'HH:MM' local de um instante. */
export function formatLocalTime(date: Date): string {
  return minutesToTime(localMinutesOfDay(date));
}

/** Data local 'YYYY-MM-DD' de um instante. */
export function localDateOnly(date: Date): string {
  return dayKey(date);
}

// ---------------------------------------------------------------------------
// opening_hours e políticas
// ---------------------------------------------------------------------------

/**
 * Normaliza `opening_hours` para as 7 chaves "0".."6" (null = fechado).
 * Objeto vazio/ausente/inválido por inteiro => DEFAULT_OPENING_HOURS
 * (seg–sáb 09:00–19:00, domingo fechado — o mesmo que o seed grava).
 * Dia individual inválido (formato errado ou start >= end) => fechado.
 */
export function normalizeOpeningHours(raw: unknown): OpeningHours {
  const source =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  if (Object.keys(source).length === 0) return { ...DEFAULT_OPENING_HOURS };
  const normalized: OpeningHours = {};
  for (let weekday = 0; weekday <= 6; weekday++) {
    const value = source[String(weekday)];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const { start, end } = value as { start?: unknown; end?: unknown };
      const startMin = parseTimeToMinutes(start);
      const endMin = parseTimeToMinutes(end);
      normalized[String(weekday)] =
        startMin != null && endMin != null && startMin < endMin
          ? { start: minutesToTime(startMin), end: minutesToTime(endMin) }
          : null;
    } else {
      normalized[String(weekday)] = null;
    }
  }
  return normalized;
}

export interface BookingPolicy {
  cancelMinHours: number;
  rescheduleMinHours: number;
  slotStepMinutes: number;
  bookingAdvanceDays: number;
  autoConfirm: boolean;
  minBookingLeadMinutes: number;
  openingHours: OpeningHours;
}

export function policyFromSettings(row: SettingsRow | null): BookingPolicy {
  return {
    cancelMinHours: row?.cancelMinHours ?? 2,
    rescheduleMinHours: row?.rescheduleMinHours ?? 2,
    slotStepMinutes: Math.max(1, row?.slotStepMinutes ?? 30),
    bookingAdvanceDays: Math.max(0, row?.bookingAdvanceDays ?? 60),
    autoConfirm: row?.autoConfirm ?? false,
    minBookingLeadMinutes: Math.max(0, row?.minBookingLeadMinutes ?? 60),
    openingHours: normalizeOpeningHours(row?.openingHours),
  };
}

export async function getBookingPolicy(executor: DbExecutor = db): Promise<BookingPolicy> {
  const [row] = await executor
    .select()
    .from(salonSettingsTable)
    .where(eq(salonSettingsTable.id, 1))
    .limit(1);
  return policyFromSettings(row ?? null);
}

// ---------------------------------------------------------------------------
// Serviço efetivo (override da profissional) e grade
// ---------------------------------------------------------------------------

export interface EffectiveService {
  service: ServiceRow;
  professional: ProfessionalRow;
  /** Linha professional_services, ou null se não habilitada. */
  link: typeof professionalServicesTable.$inferSelect | null;
  /** Preço efetivo: override da profissional ou preço do serviço (null = a definir). */
  priceCents: number | null;
  durationMinutes: number;
  bufferMinutes: number;
}

export async function loadEffectiveService(
  executor: DbExecutor,
  serviceId: number,
  professionalId: number,
): Promise<EffectiveService> {
  const [service] = await executor
    .select()
    .from(servicesTable)
    .where(eq(servicesTable.id, serviceId))
    .limit(1);
  if (!service) throw notFound('Serviço não encontrado.');
  const [professional] = await executor
    .select()
    .from(professionalsTable)
    .where(eq(professionalsTable.id, professionalId))
    .limit(1);
  if (!professional) throw notFound('Profissional não encontrada.');
  const [link] = await executor
    .select()
    .from(professionalServicesTable)
    .where(
      and(
        eq(professionalServicesTable.professionalId, professionalId),
        eq(professionalServicesTable.serviceId, serviceId),
      ),
    )
    .limit(1);
  return {
    service,
    professional,
    link: link ?? null,
    priceCents: link?.priceCents ?? service.priceCents,
    durationMinutes: service.durationMinutes,
    bufferMinutes: service.bufferMinutes,
  };
}

/** Serviço/profissional ativos e habilitação (encaixe admin pode dispensar só a habilitação). */
export function assertCatalogBookable(
  effective: EffectiveService,
  options: { allowNotEnabled?: boolean } = {},
): void {
  if (!effective.service.isActive) {
    throw unprocessable('Este serviço não está disponível para agendamento no momento.');
  }
  if (!effective.professional.isActive) {
    throw unprocessable('Esta profissional não está atendendo no momento.');
  }
  if (!effective.link && !options.allowNotEnabled) {
    throw unprocessable('Esta profissional não realiza este serviço.');
  }
}

export interface MinuteInterval {
  startMin: number;
  endMin: number;
}

/** Grade semanal ativa da profissional, agrupada por weekday (0..6). */
export async function loadWeeklySchedule(
  executor: DbExecutor,
  professionalId: number,
): Promise<Map<number, MinuteInterval[]>> {
  const rows = await executor
    .select()
    .from(professionalSchedulesTable)
    .where(
      and(
        eq(professionalSchedulesTable.professionalId, professionalId),
        eq(professionalSchedulesTable.isActive, true),
      ),
    )
    .orderBy(asc(professionalSchedulesTable.weekday), asc(professionalSchedulesTable.startTime));
  const byWeekday = new Map<number, MinuteInterval[]>();
  for (const row of rows) {
    const startMin = parseTimeToMinutes(row.startTime);
    const endMin = parseTimeToMinutes(row.endTime);
    if (startMin == null || endMin == null || startMin >= endMin) continue;
    const list = byWeekday.get(row.weekday) ?? [];
    list.push({ startMin, endMin });
    byWeekday.set(row.weekday, list);
  }
  return byWeekday;
}

// ---------------------------------------------------------------------------
// Ocupação (agendamentos que ocupam + bloqueios)
// ---------------------------------------------------------------------------

export interface BusyInterval {
  start: Date;
  /** Fim do bloco ocupado (agendamento: ends_at + buffer snapshot). */
  end: Date;
  kind: 'appointment' | 'block';
  id: number;
}

/** Duração snapshot; linhas legadas (NULL) derivam de ends_at - starts_at. */
export function appointmentDurationMinutes(appointment: AppointmentRow): number {
  if (appointment.durationMinutes != null) return appointment.durationMinutes;
  return Math.max(
    0,
    Math.round((appointment.endsAt.getTime() - appointment.startsAt.getTime()) / 60_000),
  );
}

export function appointmentOccupiedEnd(appointment: AppointmentRow): Date {
  return new Date(appointment.endsAt.getTime() + appointment.bufferMinutes * 60_000);
}

const overlaps = (aStart: number, aEnd: number, bStart: number, bEnd: number) =>
  aStart < bEnd && bStart < aEnd;

/**
 * Intervalos ocupados da profissional em [rangeStart, rangeEnd):
 * agendamentos que ocupam (com buffer) e bloqueios dela ou do salão.
 */
export async function loadBusyIntervals(
  executor: DbExecutor,
  professionalId: number,
  rangeStart: Date,
  rangeEnd: Date,
  options: { ignoreAppointmentId?: number } = {},
): Promise<BusyInterval[]> {
  // Janela alargada p/ trás: um agendamento pode começar antes e ocupar
  // até dentro da faixa (duração+buffer). Filtro exato é feito em memória.
  const widenedStart = new Date(rangeStart.getTime() - 48 * 60 * 60 * 1000);
  const appointmentRows = await executor
      .select()
      .from(appointmentsTable)
      .where(
        and(
          eq(appointmentsTable.professionalId, professionalId),
          inArray(appointmentsTable.status, OCCUPYING_STATUSES),
          lt(appointmentsTable.startsAt, rangeEnd),
          gt(appointmentsTable.endsAt, widenedStart),
        ),
      );
  const blockRows = await executor
      .select()
      .from(scheduleBlocksTable)
      .where(
        and(
          or(
            eq(scheduleBlocksTable.professionalId, professionalId),
            isNull(scheduleBlocksTable.professionalId),
          ),
          lt(scheduleBlocksTable.startsAt, rangeEnd),
          gt(scheduleBlocksTable.endsAt, rangeStart),
        ),
      );

  const busy: BusyInterval[] = [];
  for (const row of appointmentRows) {
    if (options.ignoreAppointmentId != null && row.id === options.ignoreAppointmentId) continue;
    const end = appointmentOccupiedEnd(row);
    if (overlaps(row.startsAt.getTime(), end.getTime(), rangeStart.getTime(), rangeEnd.getTime())) {
      busy.push({ start: row.startsAt, end, kind: 'appointment', id: row.id });
    }
  }
  for (const row of blockRows) {
    busy.push({ start: row.startsAt, end: row.endsAt, kind: 'block', id: row.id });
  }
  return busy.sort((a, b) => a.start.getTime() - b.start.getTime());
}

// ---------------------------------------------------------------------------
// Geração pura de horários
// ---------------------------------------------------------------------------

export interface ComputeSlotsInput {
  dateOnly: string;
  /** Funcionamento do salão no dia (null = fechado). */
  opening: MinuteInterval | null;
  /** Intervalos da grade da profissional no weekday (pode ter vários). */
  scheduleIntervals: MinuteInterval[];
  busy: Array<{ start: Date; end: Date }>;
  durationMinutes: number;
  bufferMinutes: number;
  stepMinutes: number;
  now: Date;
  minLeadMinutes: number;
  bookingAdvanceDays: number;
}

/** Horários de início livres do dia (instantes UTC, em ordem). Função pura. */
export function computeAvailableSlots(input: ComputeSlotsInput): Date[] {
  if (!input.opening || input.scheduleIntervals.length === 0) return [];
  const blockMinutes = input.durationMinutes + input.bufferMinutes;
  const step = Math.max(1, input.stepMinutes);
  const earliest = input.now.getTime() + input.minLeadMinutes * 60_000;
  const latest = input.now.getTime() + input.bookingAdvanceDays * 24 * 60 * 60 * 1000;

  // Intervalos permitidos = funcionamento ∩ grade (mesclados se encostam).
  const allowed: MinuteInterval[] = [];
  for (const interval of input.scheduleIntervals) {
    const startMin = Math.max(interval.startMin, input.opening.startMin);
    const endMin = Math.min(interval.endMin, input.opening.endMin);
    if (startMin < endMin) allowed.push({ startMin, endMin });
  }
  allowed.sort((a, b) => a.startMin - b.startMin);
  const merged: MinuteInterval[] = [];
  for (const interval of allowed) {
    const last = merged[merged.length - 1];
    if (last && interval.startMin <= last.endMin) {
      last.endMin = Math.max(last.endMin, interval.endMin);
    } else {
      merged.push({ ...interval });
    }
  }

  const slots: Date[] = [];
  for (const interval of merged) {
    // Alinhamento à grade do relógio local (passo a partir da meia-noite).
    const first = Math.ceil(interval.startMin / step) * step;
    for (let startMin = first; startMin + blockMinutes <= interval.endMin; startMin += step) {
      const startsAt = zonedLocalToUtc(input.dateOnly, startMin);
      const startMs = startsAt.getTime();
      const endMs = startMs + blockMinutes * 60_000;
      if (startMs < earliest || startMs > latest) continue;
      if (input.busy.some((b) => overlaps(startMs, endMs, b.start.getTime(), b.end.getTime()))) {
        continue;
      }
      slots.push(startsAt);
    }
  }
  return slots;
}

function openingIntervalFor(policy: BookingPolicy, weekday: number): MinuteInterval | null {
  const day = policy.openingHours[String(weekday)];
  if (!day) return null;
  const startMin = parseTimeToMinutes(day.start);
  const endMin = parseTimeToMinutes(day.end);
  return startMin != null && endMin != null && startMin < endMin ? { startMin, endMin } : null;
}

// ---------------------------------------------------------------------------
// Consultas de disponibilidade (banco)
// ---------------------------------------------------------------------------

export interface AvailabilitySlot {
  startsAt: string;
  /** Fim do atendimento (início + duração, sem buffer). */
  endsAt: string;
  /** 'HH:MM' local, p/ exibição direta. */
  time: string;
}

export interface DayAvailability {
  date: string;
  weekday: number;
  timezone: string;
  serviceId: number;
  professionalId: number;
  priceCents: number | null;
  durationMinutes: number;
  bufferMinutes: number;
  slotStepMinutes: number;
  slots: AvailabilitySlot[];
}

async function loadAvailabilityContext(
  executor: DbExecutor,
  serviceId: number,
  professionalId: number,
) {
  const policy = await getBookingPolicy(executor);
  const effective = await loadEffectiveService(executor, serviceId, professionalId);
  const weekly = await loadWeeklySchedule(executor, professionalId);
  assertCatalogBookable(effective);
  return { policy, effective, weekly };
}

function toSlot(startsAt: Date, durationMinutes: number): AvailabilitySlot {
  return {
    startsAt: startsAt.toISOString(),
    endsAt: new Date(startsAt.getTime() + durationMinutes * 60_000).toISOString(),
    time: formatLocalTime(startsAt),
  };
}

export async function getDayAvailability(
  serviceId: number,
  professionalId: number,
  dateOnly: string,
  now: Date = new Date(),
): Promise<DayAvailability> {
  if (!isValidDateOnly(dateOnly)) throw badRequest('Data inválida (use AAAA-MM-DD).');
  const { policy, effective, weekly } = await loadAvailabilityContext(
    db,
    serviceId,
    professionalId,
  );
  const weekday = weekdayOfDateOnly(dateOnly);
  const dayStart = zonedLocalToUtc(dateOnly, 0);
  const dayEnd = zonedLocalToUtc(addDaysToDateOnly(dateOnly, 1), 0);
  const busy = await loadBusyIntervals(db, professionalId, dayStart, dayEnd);
  const starts = computeAvailableSlots({
    dateOnly,
    opening: openingIntervalFor(policy, weekday),
    scheduleIntervals: weekly.get(weekday) ?? [],
    busy,
    durationMinutes: effective.durationMinutes,
    bufferMinutes: effective.bufferMinutes,
    stepMinutes: policy.slotStepMinutes,
    now,
    minLeadMinutes: policy.minBookingLeadMinutes,
    bookingAdvanceDays: policy.bookingAdvanceDays,
  });
  return {
    date: dateOnly,
    weekday,
    timezone: SALON_TIMEZONE,
    serviceId,
    professionalId,
    priceCents: effective.priceCents,
    durationMinutes: effective.durationMinutes,
    bufferMinutes: effective.bufferMinutes,
    slotStepMinutes: policy.slotStepMinutes,
    slots: starts.map((startsAt) => toSlot(startsAt, effective.durationMinutes)),
  };
}

export interface AvailabilityDaySummary {
  date: string;
  weekday: number;
  available: boolean;
  slotsCount: number;
  firstSlotAt: string | null;
}

export interface DaysAvailability {
  from: string;
  to: string;
  timezone: string;
  serviceId: number;
  professionalId: number;
  priceCents: number | null;
  durationMinutes: number;
  bufferMinutes: number;
  days: AvailabilityDaySummary[];
}

/** Resumo por dia p/ o calendário da cliente (todos os dias da faixa, com flag). */
export async function getDaysAvailability(
  serviceId: number,
  professionalId: number,
  from: string,
  to: string,
  now: Date = new Date(),
): Promise<DaysAvailability> {
  if (!isValidDateOnly(from) || !isValidDateOnly(to)) {
    throw badRequest('Datas inválidas (use AAAA-MM-DD).');
  }
  if (from > to) throw badRequest('A data inicial deve ser anterior ou igual à final.');
  const MAX_DAYS = 92;
  const dates: string[] = [];
  for (let date = from; date <= to; date = addDaysToDateOnly(date, 1)) {
    dates.push(date);
    if (dates.length > MAX_DAYS) {
      throw badRequest(`Período muito longo: no máximo ${MAX_DAYS} dias por consulta.`);
    }
  }

  const { policy, effective, weekly } = await loadAvailabilityContext(
    db,
    serviceId,
    professionalId,
  );
  const rangeStart = zonedLocalToUtc(from, 0);
  const rangeEnd = zonedLocalToUtc(addDaysToDateOnly(to, 1), 0);
  const busy = await loadBusyIntervals(db, professionalId, rangeStart, rangeEnd);

  const days = dates.map((dateOnly) => {
    const weekday = weekdayOfDateOnly(dateOnly);
    const starts = computeAvailableSlots({
      dateOnly,
      opening: openingIntervalFor(policy, weekday),
      scheduleIntervals: weekly.get(weekday) ?? [],
      busy,
      durationMinutes: effective.durationMinutes,
      bufferMinutes: effective.bufferMinutes,
      stepMinutes: policy.slotStepMinutes,
      now,
      minLeadMinutes: policy.minBookingLeadMinutes,
      bookingAdvanceDays: policy.bookingAdvanceDays,
    });
    return {
      date: dateOnly,
      weekday,
      available: starts.length > 0,
      slotsCount: starts.length,
      firstSlotAt: starts[0]?.toISOString() ?? null,
    };
  });

  return {
    from,
    to,
    timezone: SALON_TIMEZONE,
    serviceId,
    professionalId,
    priceCents: effective.priceCents,
    durationMinutes: effective.durationMinutes,
    bufferMinutes: effective.bufferMinutes,
    days,
  };
}

// ---------------------------------------------------------------------------
// Trava anti-conflito + rechecagem (dentro da transação da reserva)
// ---------------------------------------------------------------------------

/**
 * Advisory locks transacionais (liberados no COMMIT/ROLLBACK):
 * - `salon`: serializa reservas com a criação de bloqueio do salão inteiro;
 * - `professional:<id>`: serializa reservas da mesma profissional entre
 *   conexões do pool — duas reservas simultâneas no mesmo horário: uma
 *   grava, a outra espera o lock e, ao rechecar, enxerga a primeira e
 *   recebe 409. Ordem de aquisição sempre salon -> profissionais (ids
 *   crescentes) p/ não haver deadlock.
 */
export async function lockSalonAgenda(tx: Tx): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended('meu-salao:agenda:salon', 0))`,
  );
}

export async function lockProfessionalsAgenda(tx: Tx, professionalIds: number[]): Promise<void> {
  const sorted = [...new Set(professionalIds)].sort((a, b) => a - b);
  for (const professionalId of sorted) {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`meu-salao:agenda:professional:${professionalId}`}, 0))`,
    );
  }
}

export interface AssertSlotOptions {
  professionalId: number;
  startsAt: Date;
  durationMinutes: number;
  bufferMinutes: number;
  policy: BookingPolicy;
  /** Ignora o próprio agendamento (remarcação/edição). */
  ignoreAppointmentId?: number;
  /**
   * Encaixe do admin: ignora grade/funcionamento, bloqueios, antecedência
   * mínima e janela máxima. NUNCA ignora conflito com outro atendimento
   * nem horário no passado.
   */
  force?: boolean;
  now?: Date;
}

/**
 * Valida um horário concreto contra todas as regras. Deve rodar DENTRO da
 * transação, depois dos advisory locks (rechecagem anti-conflito).
 * Conflito com atendimento/bloqueio => 409; demais regras => 422.
 */
export async function assertSlotAvailable(
  executor: DbExecutor,
  options: AssertSlotOptions,
): Promise<void> {
  const now = options.now ?? new Date();
  const { startsAt, durationMinutes, bufferMinutes, policy } = options;
  const blockEnd = new Date(startsAt.getTime() + (durationMinutes + bufferMinutes) * 60_000);

  if (startsAt.getTime() % 60_000 !== 0) {
    throw unprocessable('O horário deve ser em minutos exatos (sem segundos).');
  }
  if (startsAt.getTime() <= now.getTime()) {
    throw unprocessable('Este horário já passou. Escolha um horário futuro.');
  }
  if (!options.force) {
    if (startsAt.getTime() < now.getTime() + policy.minBookingLeadMinutes * 60_000) {
      throw unprocessable(
        `É preciso agendar com pelo menos ${policy.minBookingLeadMinutes} minutos de antecedência.`,
      );
    }
    if (startsAt.getTime() > now.getTime() + policy.bookingAdvanceDays * 24 * 60 * 60 * 1000) {
      throw unprocessable(
        `Só é possível agendar com até ${policy.bookingAdvanceDays} dias de antecedência.`,
      );
    }
  }

  const busy = await loadBusyIntervals(executor, options.professionalId, startsAt, blockEnd, {
    ignoreAppointmentId: options.ignoreAppointmentId,
  });
  const appointmentConflict = busy.find((b) => b.kind === 'appointment');
  if (appointmentConflict) {
    throw conflict(
      'Este horário acabou de ser reservado para esta profissional. Escolha outro horário.',
    );
  }
  if (!options.force && busy.some((b) => b.kind === 'block')) {
    throw conflict('Este horário está bloqueado na agenda da profissional. Escolha outro horário.');
  }
  if (options.force) return;

  // Grade/funcionamento: o bloco inteiro precisa caber num intervalo.
  const dateOnly = localDateOnly(startsAt);
  const weekday = weekdayOfDateOnly(dateOnly);
  const opening = openingIntervalFor(policy, weekday);
  const weekly = await loadWeeklySchedule(executor, options.professionalId);
  const startMin = localMinutesOfDay(startsAt);
  const endMin = startMin + durationMinutes + bufferMinutes;
  const fits =
    opening != null &&
    (weekly.get(weekday) ?? []).some((interval) => {
      const allowedStart = Math.max(interval.startMin, opening.startMin);
      const allowedEnd = Math.min(interval.endMin, opening.endMin);
      return startMin >= allowedStart && endMin <= allowedEnd;
    });
  if (!fits) {
    throw unprocessable(
      'Este horário está fora do horário de atendimento da profissional ou do funcionamento do salão.',
    );
  }
}
