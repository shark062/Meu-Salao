import { useEffect, useMemo, useState } from 'react';
import { dateShort, money } from '../lib/format';

/**
 * Gráficos pizza/rosca e evolução em SVG próprio (Fase 6 — Financeiro).
 * Identidade Black & Gold: fatias em tons de dourado, champagne e grafite,
 * alternando claro/escuro para fatias vizinhas ficarem distinguíveis.
 * Acessível: legenda textual com label + valor + percentual (não só cor),
 * fatias focáveis por teclado e destacáveis por hover/toque.
 */

export interface ChartSlice {
  label: string;
  valueCents: number;
  percent?: number | null;
}

export const SLICE_PALETTE = [
  '#D8B66B', // dourado claro
  '#5C4A26', // bronze escuro
  '#F4EEE5', // champagne
  '#A37F3E', // dourado profundo
  '#292929', // grafite
  '#C5A15B', // dourado da marca
  '#7A6234', // bronze médio
  '#E7D3A1', // champagne dourado
  '#3D3423', // grafite quente
  '#96762F', // ouro envelhecido
  '#B8A888', // areia
  '#171717', // preto
];

export function sliceColor(index: number): string {
  return SLICE_PALETTE[index % SLICE_PALETTE.length] ?? '#C5A15B';
}

function formatPercent(p: number): string {
  return `${p.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}

interface PreparedSlice extends ChartSlice {
  color: string;
  share: number; // 0..1 calculado dos valores (verdade do gráfico)
  displayPercent: number;
}

function prepare(slices: ChartSlice[]): { items: PreparedSlice[]; total: number } {
  const valid = slices.filter((s) => Number.isFinite(s.valueCents) && s.valueCents > 0);
  const total = valid.reduce((acc, s) => acc + s.valueCents, 0);
  const items = valid.map((s, i) => {
    const share = total > 0 ? s.valueCents / total : 0;
    const fromApi = typeof s.percent === 'number' && Number.isFinite(s.percent) ? s.percent : null;
    return {
      ...s,
      label: s.label?.trim() || 'Sem nome',
      color: sliceColor(i),
      share,
      displayPercent: fromApi ?? share * 100,
    };
  });
  return { items, total };
}

/** Caminho de uma fatia de rosca (innerR > 0) ou pizza (innerR = 0). Ângulos em rad, 0 = topo, sentido horário. */
function slicePath(cx: number, cy: number, outerR: number, innerR: number, start: number, end: number): string {
  const pt = (r: number, a: number) => `${(cx + r * Math.sin(a)).toFixed(2)} ${(cy - r * Math.cos(a)).toFixed(2)}`;
  const sweep = end - start;
  if (sweep >= Math.PI * 2 - 0.0001) {
    // Fatia única de 100%: dois semicírculos.
    const mid = start + Math.PI;
    if (innerR <= 0) {
      return `M ${pt(outerR, start)} A ${outerR} ${outerR} 0 1 1 ${pt(outerR, mid)} A ${outerR} ${outerR} 0 1 1 ${pt(outerR, start)} Z`;
    }
    return [
      `M ${pt(outerR, start)} A ${outerR} ${outerR} 0 1 1 ${pt(outerR, mid)} A ${outerR} ${outerR} 0 1 1 ${pt(outerR, start)}`,
      `L ${pt(innerR, start)} A ${innerR} ${innerR} 0 1 0 ${pt(innerR, mid)} A ${innerR} ${innerR} 0 1 0 ${pt(innerR, start)} Z`,
    ].join(' ');
  }
  const large = sweep > Math.PI ? 1 : 0;
  if (innerR <= 0) {
    return `M ${cx} ${cy} L ${pt(outerR, start)} A ${outerR} ${outerR} 0 ${large} 1 ${pt(outerR, end)} Z`;
  }
  return [
    `M ${pt(outerR, start)} A ${outerR} ${outerR} 0 ${large} 1 ${pt(outerR, end)}`,
    `L ${pt(innerR, end)} A ${innerR} ${innerR} 0 ${large} 0 ${pt(innerR, start)} Z`,
  ].join(' ');
}

export function DonutChart({ title, slices, centerLabel = 'Total', emptyText = 'Sem dados no período', size = 220 }: {
  title: string;
  slices: ChartSlice[];
  centerLabel?: string;
  emptyText?: string;
  size?: number;
}) {
  const { items, total } = useMemo(() => prepare(slices), [slices]);
  const [active, setActive] = useState<number | null>(null);
  useEffect(() => { setActive(null); }, [slices]);
  const selected = active !== null ? items[active] : undefined;

  const cx = 100; const cy = 100; const outerR = 88; const innerR = 55;
  let cursor = 0;
  const arcs = items.map((item) => {
    const start = cursor;
    const end = cursor + item.share * Math.PI * 2;
    cursor = end;
    return { item, start, end, mid: (start + end) / 2 };
  });

  const summary = items.length
    ? `${title}. Total ${money(total)}. ` + items.map((i) => `${i.label}: ${money(i.valueCents)} (${formatPercent(i.displayPercent)})`).join('; ')
    : `${title}. ${emptyText}.`;

  return (
    <div>
      <div className="relative mx-auto" style={{ width: 'min(100%, ' + size + 'px)' }}>
        <svg viewBox="0 0 200 200" className="w-full h-auto block" role="group" aria-label={summary}>
          {items.length === 0 ? (
            <>
              <circle cx={cx} cy={cy} r={(outerR + innerR) / 2} fill="none"
                stroke="var(--glass-border)" strokeWidth={outerR - innerR} strokeDasharray="4 6" />
              <text x={cx} y={cy - 4} textAnchor="middle" fontSize="11" fill="var(--text-muted)">{emptyText}</text>
              <text x={cx} y={cy + 12} textAnchor="middle" fontSize="10" fill="var(--text-muted)">Nada para exibir ainda</text>
            </>
          ) : (
            arcs.map(({ item, start, end, mid }, i) => {
              const isActive = active === i;
              const dx = isActive ? Math.sin(mid) * 6 : 0;
              const dy = isActive ? -Math.cos(mid) * 6 : 0;
              return (
                <path key={`${item.label}-${i}`}
                  d={slicePath(cx, cy, outerR, innerR, start, end)}
                  fill={item.color}
                  stroke="rgba(197,161,91,.55)" strokeWidth={isActive ? 2 : 1.2}
                  opacity={active === null || isActive ? 1 : 0.45}
                  transform={`translate(${dx.toFixed(2)} ${dy.toFixed(2)})`}
                  className="pie-slice" style={{ cursor: 'pointer', transition: 'opacity .2s ease, transform .2s ease' }}
                  tabIndex={0} role="button" aria-pressed={isActive}
                  aria-label={`${item.label}: ${money(item.valueCents)}, ${formatPercent(item.displayPercent)}`}
                  onMouseEnter={() => setActive(i)}
                  onMouseLeave={() => setActive(null)}
                  onFocus={() => setActive(i)}
                  onBlur={() => setActive(null)}
                  onClick={() => setActive(isActive ? null : i)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setActive(isActive ? null : i); }
                  }}>
                  <title>{`${item.label}: ${money(item.valueCents)} (${formatPercent(item.displayPercent)})`}</title>
                </path>
              );
            })
          )}
        </svg>
        {items.length > 0 && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none px-10" aria-live="polite">
            <span className="text-muted text-[11px] uppercase tracking-wide leading-tight">
              {selected ? selected.label : centerLabel}
            </span>
            <span className="font-display font-bold text-lg leading-tight break-words">
              {money(selected ? selected.valueCents : total)}
            </span>
            {selected && <span className="text-gold text-xs font-bold">{formatPercent(selected.displayPercent)}</span>}
          </div>
        )}
      </div>

      {items.length > 0 && (
        <ul className="mt-4 flex flex-col gap-1" aria-label={`Legenda: ${title}`}>
          {items.map((item, i) => (
            <li key={`${item.label}-${i}`}>
              <button type="button" aria-pressed={active === i}
                className="w-full flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-left cursor-pointer transition-colors min-h-11"
                style={active === i ? { background: 'rgba(197,161,91,.16)' } : undefined}
                onMouseEnter={() => setActive(i)} onMouseLeave={() => setActive(null)}
                onFocus={() => setActive(i)} onBlur={() => setActive(null)}
                onClick={() => setActive(active === i ? null : i)}>
                <span aria-hidden className="w-3.5 h-3.5 rounded shrink-0 border"
                  style={{ background: item.color, borderColor: 'rgba(197,161,91,.55)' }} />
                <span className="flex-1 min-w-0 truncate text-sm font-medium">{item.label}</span>
                <span className="text-sm font-bold whitespace-nowrap">{money(item.valueCents)}</span>
                <span className="text-gold text-xs font-bold whitespace-nowrap w-14 text-right">{formatPercent(item.displayPercent)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Pizza cheia (mesmo componente, sem furo central seria só variação visual; mantemos rosca por legibilidade). */
export const PieChart = DonutChart;

/* ---------------- Evolução: barras receitas x despesas ---------------- */

export interface EvolutionPoint {
  date: string;
  receitasCents: number;
  despesasCents: number;
}

const MONTHS_SHORT = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

/** Agrupa por mês quando há pontos demais para o celular (ex.: período de um ano). */
function groupEvolution(points: EvolutionPoint[]): { label: string; receitasCents: number; despesasCents: number }[] {
  const sorted = [...points]
    .filter((p) => p.date)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (sorted.length <= 31) {
    return sorted.map((p) => ({
      label: dateShort(p.date.slice(0, 10)),
      receitasCents: Math.max(0, p.receitasCents || 0),
      despesasCents: Math.max(0, p.despesasCents || 0),
    }));
  }
  const byMonth = new Map<string, { receitasCents: number; despesasCents: number }>();
  for (const p of sorted) {
    const key = p.date.slice(0, 7);
    const cur = byMonth.get(key) ?? { receitasCents: 0, despesasCents: 0 };
    cur.receitasCents += Math.max(0, p.receitasCents || 0);
    cur.despesasCents += Math.max(0, p.despesasCents || 0);
    byMonth.set(key, cur);
  }
  return [...byMonth.entries()].map(([key, v]) => {
    const month = Number(key.slice(5, 7));
    return { label: `${MONTHS_SHORT[month - 1] ?? key}/${key.slice(2, 4)}`, ...v };
  });
}

export function EvolutionChart({ points, emptyText = 'Sem dados no período' }: {
  points: EvolutionPoint[];
  emptyText?: string;
}) {
  const bars = useMemo(() => groupEvolution(points), [points]);
  const max = Math.max(0, ...bars.flatMap((b) => [b.receitasCents, b.despesasCents]));
  const totalReceitas = bars.reduce((a, b) => a + b.receitasCents, 0);
  const totalDespesas = bars.reduce((a, b) => a + b.despesasCents, 0);
  // Rótulos espaçados para não poluir o celular.
  const labelStep = bars.length > 14 ? Math.ceil(bars.length / 7) : 1;

  if (!bars.length || max <= 0) {
    return (
      <div className="text-center py-8">
        <p className="text-muted">{emptyText}</p>
        <p className="text-muted text-sm mt-1">Assim que houver movimentação real, a evolução aparece aqui.</p>
      </div>
    );
  }

  return (
    <div>
      <div className="flex flex-wrap gap-x-5 gap-y-1 mb-4 text-sm">
        <span className="inline-flex items-center gap-2">
          <span aria-hidden className="w-3.5 h-3.5 rounded" style={{ background: 'linear-gradient(180deg,#f0dcab,#c5a15b)' }} />
          Receitas <strong>{money(totalReceitas)}</strong>
        </span>
        <span className="inline-flex items-center gap-2">
          <span aria-hidden className="w-3.5 h-3.5 rounded border" style={{ background: '#3d3423', borderColor: 'rgba(197,161,91,.55)' }} />
          Despesas <strong>{money(totalDespesas)}</strong>
        </span>
      </div>
      <div className="flex items-end gap-1 sm:gap-2 overflow-x-auto pb-1" role="img"
        aria-label={'Evolução do período. ' + bars.map((b) => `${b.label}: receitas ${money(b.receitasCents)}, despesas ${money(b.despesasCents)}`).join('; ')}>
        {bars.map((b, i) => (
          <div key={`${b.label}-${i}`} className="flex-1 min-w-7 flex flex-col items-center gap-1.5"
            title={`${b.label} — Receitas ${money(b.receitasCents)} • Despesas ${money(b.despesasCents)}`}>
            <div className="flex items-end gap-0.5 h-36 w-full justify-center">
              <div className="gold-bar w-2.5 sm:w-3.5" style={{ height: `${Math.max(b.receitasCents > 0 ? 4 : 0, (b.receitasCents / max) * 144)}px` }} />
              <div className="w-2.5 sm:w-3.5 rounded-t-md border"
                style={{
                  height: `${Math.max(b.despesasCents > 0 ? 4 : 0, (b.despesasCents / max) * 144)}px`,
                  background: 'linear-gradient(180deg,#5c4a26,#292929)',
                  borderColor: 'rgba(197,161,91,.45)',
                }} />
            </div>
            <span className="text-muted text-[10px] sm:text-[11px] whitespace-nowrap">
              {i % labelStep === 0 ? b.label : ' '}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
