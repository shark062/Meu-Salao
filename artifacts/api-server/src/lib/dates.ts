/** Datas no fuso do salão (America/Sao_Paulo) para agregados do dashboard. */

const TZ = 'America/Sao_Paulo';

const dayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** 'YYYY-MM-DD' da data no fuso do salão. */
export function dayKey(date: Date): string {
  return dayFormatter.format(date);
}

/** 'YYYY-MM' da data no fuso do salão. */
export function monthKey(date: Date): string {
  return dayKey(date).slice(0, 7);
}

export function todayKey(): string {
  return dayKey(new Date());
}

export function currentMonthKey(): string {
  return monthKey(new Date());
}

/**
 * Intervalo [início, fim) em UTC correspondente ao dia 'YYYY-MM-DD'
 * no fuso do salão (para filtrar agendamentos por data).
 */
export function salonDayRange(dateOnly: string): { start: Date; end: Date } {
  const [y, m, d] = dateOnly.split('-').map(Number) as [number, number, number];
  const start = zonedMidnightUtc(y, m, d);
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  const end = zonedMidnightUtc(
    next.getUTCFullYear(),
    next.getUTCMonth() + 1,
    next.getUTCDate(),
  );
  return { start, end };
}

function zonedMidnightUtc(year: number, month: number, day: number): Date {
  // Chute inicial: meia-noite UTC; corrige pelo deslocamento do fuso.
  let guess = Date.UTC(year, month - 1, day);
  for (let i = 0; i < 2; i++) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(guess));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    const asUtc = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour'),
      get('minute'),
      get('second'),
    );
    const offset = asUtc - guess;
    guess = Date.UTC(year, month - 1, day) - offset;
  }
  return new Date(guess);
}

/** Normaliza um valor de data do banco para 'YYYY-MM-DD' ou null. */
export function toDateOnly(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  }
  if (typeof value === 'string') {
    const match = value.match(/^\d{4}-\d{2}-\d{2}/);
    return match ? match[0] : null;
  }
  return null;
}
