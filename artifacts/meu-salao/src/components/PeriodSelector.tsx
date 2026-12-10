import { useState } from 'react';
import { CalendarRange } from 'lucide-react';
import { TextField } from './ui';

/**
 * Seletor de período do financeiro (Fase 6).
 * Valores do contrato: hoje|ontem|7d|30d|mes|mes_anterior|ano|custom (+from&to).
 */

export type PeriodKey = 'hoje' | 'ontem' | '7d' | '30d' | 'mes' | 'mes_anterior' | 'ano' | 'custom';

export interface PeriodState {
  period: PeriodKey;
  from: string; // YYYY-MM-DD (custom)
  to: string;   // YYYY-MM-DD (custom)
}

export const PERIOD_OPTIONS: { value: PeriodKey; label: string }[] = [
  { value: 'hoje', label: 'Hoje' },
  { value: 'ontem', label: 'Ontem' },
  { value: '7d', label: '7 dias' },
  { value: '30d', label: '30 dias' },
  { value: 'mes', label: 'Este mês' },
  { value: 'mes_anterior', label: 'Mês anterior' },
  { value: 'ano', label: 'Este ano' },
  { value: 'custom', label: 'Personalizado' },
];

export function periodLabel(state: PeriodState): string {
  return PERIOD_OPTIONS.find((o) => o.value === state.period)?.label ?? state.period;
}

/** Parâmetros de query do período; null quando personalizado está incompleto/inválido (não buscar). */
export function periodParams(state: PeriodState): { period: PeriodKey; from?: string; to?: string } | null {
  if (state.period !== 'custom') return { period: state.period };
  if (!state.from || !state.to || state.from > state.to) return null;
  return { period: 'custom', from: state.from, to: state.to };
}

/** Chave estável para dependências de useFetch. */
export function periodKey(state: PeriodState): string {
  return `${state.period}|${state.from}|${state.to}`;
}

export function usePeriodState(initial: PeriodKey = 'mes'): [PeriodState, (next: PeriodState) => void] {
  const [state, setState] = useState<PeriodState>({ period: initial, from: '', to: '' });
  return [state, setState];
}

export function PeriodSelector({ value, onChange }: {
  value: PeriodState;
  onChange: (next: PeriodState) => void;
}) {
  const customInvalid = value.period === 'custom' && periodParams(value) === null;
  return (
    <div className="glass p-4 sm:p-5">
      <p className="field-label !mb-3 flex items-center gap-2">
        <CalendarRange size={16} className="text-gold" aria-hidden /> Período
      </p>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Selecionar período">
        {PERIOD_OPTIONS.map((o) => {
          const selected = value.period === o.value;
          return (
            <button key={o.value} type="button" aria-pressed={selected}
              className={`min-h-11 px-4 rounded-full font-semibold cursor-pointer border transition-all ${selected ? 'text-[#1c1608]' : 'text-muted'}`}
              style={selected
                ? { background: 'linear-gradient(135deg,#d8b66b,#c5a15b)', borderColor: '#d8b66b', boxShadow: '0 8px 20px rgba(197,161,91,.35)' }
                : { background: 'var(--glass-bg)', borderColor: 'var(--glass-border)' }}
              onClick={() => onChange({ ...value, period: o.value })}>
              {o.label}
            </button>
          );
        })}
      </div>
      {value.period === 'custom' && (
        <div className="grid grid-cols-2 gap-3 mt-4 max-w-md">
          <TextField label="De" type="date" value={value.from}
            onChange={(from) => onChange({ ...value, from })} />
          <TextField label="Até" type="date" value={value.to}
            onChange={(to) => onChange({ ...value, to })} />
          {customInvalid && (
            <p className="col-span-2 text-sm" role="alert" style={{ color: 'var(--danger)' }}>
              {value.from && value.to
                ? 'A data inicial precisa ser anterior ou igual à final.'
                : 'Escolha as duas datas para ver o período personalizado.'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
