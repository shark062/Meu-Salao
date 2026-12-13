import { useEffect, useState, type ReactNode } from 'react';
import { AlertCircle, CheckCircle2, Loader2, Sparkles } from 'lucide-react';
import { initials } from '../lib/format';

export function GlassCard({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`glass p-5 sm:p-6 ${className}`}>{children}</section>;
}

export function PageTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="anim-rise mb-5">
      <h2 className="text-2xl sm:text-3xl font-bold">{title}</h2>
      {subtitle && <p className="text-muted mt-1">{subtitle}</p>}
      <hr className="gold-line mt-4 w-28 !mx-0" style={{ marginLeft: 0 }} />
    </div>
  );
}

export function Loading({ label = 'Carregando…' }: { label?: string }) {
  return (
    <div className="glass flex items-center justify-center gap-3 p-10" role="status">
      <Loader2 className="animate-spin text-gold" size={24} aria-hidden /> <span>{label}</span>
    </div>
  );
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="glass p-6 text-center" role="alert">
      <AlertCircle className="mx-auto mb-3" size={30} style={{ color: 'var(--danger)' }} aria-hidden />
      <p>{message}</p>
      {onRetry && <button type="button" className="btn-ghost mt-4" onClick={onRetry}>Tentar novamente</button>}
    </div>
  );
}

export function EmptyState({ title, text }: { title: string; text: string }) {
  return (
    <div className="glass p-8 text-center">
      <Sparkles className="mx-auto mb-3 text-gold" size={32} aria-hidden />
      <h3 className="text-lg font-semibold">{title}</h3>
      <p className="text-muted mt-1 max-w-md mx-auto">{text}</p>
    </div>
  );
}

export function Notice({ kind, children }: { kind: 'error' | 'success' | 'info'; children: ReactNode }) {
  const color = kind === 'error' ? 'var(--danger)' : kind === 'success' ? 'var(--success)' : 'var(--accent-ink)';
  return (
    <div className="flex gap-2 items-start rounded-2xl border p-3 text-sm" role={kind === 'error' ? 'alert' : 'status'}
      style={{ borderColor: color, color }}>
      {kind === 'success' ? <CheckCircle2 size={18} aria-hidden /> : <AlertCircle size={18} aria-hidden />}
      <span>{children}</span>
    </div>
  );
}

export function Avatar({ name, src, size = 44 }: { name?: string | null; src?: string | null; size?: number }) {
  if (src) {
    return <img src={src} alt={name ? `Foto de ${name}` : 'Foto'} width={size} height={size}
      className="gold-ring rounded-full object-cover shrink-0" style={{ width: size, height: size }} />;
  }
  return (
    <span aria-hidden className="gold-ring rounded-full shrink-0 flex items-center justify-center font-bold"
      style={{ width: size, height: size, background: 'linear-gradient(135deg,#292929,#171717)', color: '#d8b66b', fontSize: size * 0.36 }}>
      {initials(name)}
    </span>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block"><span className="field-label">{label}</span>{children}</label>;
}

/** Busca simples com estados honestos de carregamento/erro. */
export function useFetch<T>(fn: () => Promise<T>, deps: unknown[] = []): {
  data: T | null; error: string; loading: boolean; reload: () => void;
} {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError('');
    fn().then((d) => { if (!cancelled) { setData(d); setLoading(false); } })
      .catch((e: unknown) => {
        if (!cancelled) { setError(e instanceof Error ? e.message : 'Erro inesperado.'); setLoading(false); }
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, ...deps]);
  return { data, error, loading, reload: () => setTick((t) => t + 1) };
}

/* =====================================================================
   Fase 4 — componentes reutilizáveis (modal/sheet, confirmação, toast,
   selo de status, busca, abas, campos, calendário e grade de horários)
   ===================================================================== */
import { useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Camera, ChevronLeft, ChevronRight, ImagePlus, Search, X } from 'lucide-react';
import {
  MONTHS_LONG, WEEKDAYS_SHORT, addDaysISO, cropSquareImage, errMsg, monthRangeISO,
  statusLabel, timeOf, todayISO, weekdayOf,
} from '../lib/format';
import type { Slot } from '../lib/api';

/** Modal: folha inferior no celular, cartão centralizado no desktop.
 * Acessível: foco entra ao abrir, fica preso (Tab), Escape fecha e o foco
 * volta para quem abriu. */
export function Modal({ title, onClose, children, wide = false }: {
  title: string; onClose: () => void; children: ReactNode; wide?: boolean;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  // onClose costuma vir inline (função nova a cada render da página).
  // Se o efeito de foco dependesse dele, cada tecla digitada num campo
  // do modal reexecutaria o efeito, roubaria o foco do input e fecharia
  // o teclado do celular. Por isso o efeito roda só na abertura e o
  // Escape chama a versão mais recente via ref.
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const box = boxRef.current;
    const focusables = () => [...(box?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ) ?? [])].filter((el) => el.offsetParent !== null || el === document.activeElement);
    (focusables()[0] ?? box)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onCloseRef.current(); return; }
      if (e.key !== 'Tab') return;
      const items = focusables();
      if (!items.length) return;
      const first = items[0]!; const last = items[items.length - 1]!;
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = '';
      previouslyFocused?.focus?.();
    };
    // Só na abertura/fechamento do modal — nunca a cada render/tecla.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Portal no body: páginas usam anim-rise (transform retido), o que criaria
  // um containing block/stacking context e deixaria um modal fixed preso
  // atrás do cabeçalho sticky. Fora da árvore da página, o diálogo sempre
  // fica acima do cabeçalho/menu, com margem da viewport e scroll interno.
  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center sm:p-6" role="dialog" aria-modal="true" aria-label={title}>
      <div aria-hidden className="absolute inset-0 anim-fade-in"
        style={{ background: 'rgba(10,10,10,.6)', backdropFilter: 'blur(3px)' }} onClick={onClose} />
      <div ref={boxRef} tabIndex={-1} className={`glass-strong anim-rise relative flex w-full flex-col overflow-hidden ${wide ? 'sm:max-w-2xl' : 'sm:max-w-lg'} max-h-[92dvh] sm:max-h-[calc(100dvh-3rem)] !rounded-b-none sm:!rounded-b-[var(--radius)]`}>
        <div className="flex shrink-0 items-start justify-between gap-3 px-5 pt-5 sm:px-6 sm:pt-6 mb-4">
          <h3 className="text-xl font-bold">{title}</h3>
          <button type="button" aria-label="Fechar" className="btn-ghost !min-h-11 !min-w-11 !px-2.5 shrink-0" onClick={onClose}>
            <X size={20} aria-hidden />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto px-5 pb-5 sm:px-6 sm:pb-6">
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function ConfirmDialog({ title, text, confirmLabel = 'Confirmar', danger = false, busy = false, onConfirm, onClose, children }: {
  title: string; text: string; confirmLabel?: string; danger?: boolean; busy?: boolean;
  onConfirm: () => void; onClose: () => void; children?: ReactNode;
}) {
  return (
    <Modal title={title} onClose={onClose}>
      <p className="text-muted">{text}</p>
      {children}
      <div className="flex flex-col-reverse sm:flex-row gap-3 mt-6">
        <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={onClose}>Voltar</button>
        <button type="button" className="btn-gold flex-1" disabled={busy} onClick={onConfirm}
          style={danger ? { background: 'linear-gradient(135deg,#e8b4b4,#c96a6a)', borderColor: '#e8b4b4' } : undefined}>
          {busy ? 'Aguarde…' : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

/** Toast simples no rodapé; `show` exibe, `toast` renderiza. */
export function useToast(): { toast: ReactNode; show: (text: string, kind?: 'success' | 'error') => void } {
  const [state, setState] = useState<{ text: string; kind: 'success' | 'error' } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const show = useCallback((text: string, kind: 'success' | 'error' = 'success') => {
    setState({ text, kind });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState(null), 4500);
  }, []);
  const toast = state ? (
    <div className="fixed left-1/2 -translate-x-1/2 bottom-5 z-[90] w-[calc(100%-2rem)] max-w-md anim-rise" role="status">
      <div className="glass-strong px-5 py-4 flex items-start gap-3">
        {state.kind === 'success'
          ? <CheckCircle2 className="shrink-0 mt-0.5" size={20} style={{ color: 'var(--success)' }} aria-hidden />
          : <AlertCircle className="shrink-0 mt-0.5" size={20} style={{ color: 'var(--danger)' }} aria-hidden />}
        <p className="text-sm font-medium">{state.text}</p>
      </div>
    </div>
  ) : null;
  return { toast, show };
}

/** Selo de status: dourado para confirmado/aguardando, neutro para o resto. */
export function StatusBadge({ status }: { status: string }) {
  const gold = status === 'confirmado' || status === 'em_andamento';
  const waiting = status === 'aguardando_confirmacao';
  const bad = status === 'cancelado' || status === 'nao_compareceu';
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold uppercase tracking-wide border"
      style={gold
        ? { background: 'linear-gradient(135deg,#d8b66b,#c5a15b)', color: '#1c1608', borderColor: '#d8b66b' }
        : waiting
          ? { color: 'var(--accent-ink)', borderColor: 'var(--accent)', background: 'rgba(197,161,91,.14)' }
          : bad
            ? { color: 'var(--danger)', borderColor: 'var(--danger)', background: 'transparent' }
            : { color: 'var(--text-muted)', borderColor: 'var(--glass-border)', background: 'var(--glass-bg)' }}>
      {statusLabel(status) || '—'}
    </span>
  );
}

export function SearchInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div className="relative">
      <Search size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-gold" aria-hidden />
      <input className="input-glass !pl-10" type="search" aria-label={label} placeholder={label}
        value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

export function Tabs<T extends string>({ options, value, onChange, label }: {
  options: { value: T; label: string }[]; value: T; onChange: (v: T) => void; label: string;
}) {
  return (
    <div className="glass !p-1.5 flex gap-1 overflow-x-auto" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value}
          className={`flex-1 whitespace-nowrap rounded-full px-4 min-h-11 font-semibold cursor-pointer transition-colors ${value === o.value ? 'text-[#1c1608]' : 'text-muted'}`}
          style={value === o.value ? { background: 'linear-gradient(135deg,#d8b66b,#c5a15b)' } : undefined}
          onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label, ariaLabel }: { checked: boolean; onChange: (v: boolean) => void; label: string; ariaLabel?: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={ariaLabel ?? label}
      className="inline-flex items-center gap-3 cursor-pointer min-h-11" onClick={() => onChange(!checked)}>
      <span className="relative w-14 h-8 rounded-full border shrink-0 transition-colors"
        style={{
          borderColor: checked ? 'var(--accent)' : 'var(--glass-border)',
          background: checked ? 'linear-gradient(135deg,#d8b66b,#c5a15b)' : 'var(--input-bg)',
        }}>
        <span className="absolute top-1 w-6 h-6 rounded-full transition-all"
          style={{ left: checked ? 'calc(100% - 1.75rem)' : '0.25rem', background: checked ? '#1c1608' : 'var(--text-muted)' }} />
      </span>
      {label && <span className="font-medium text-left">{label}</span>}
    </button>
  );
}

let fieldSeq = 0;
export function TextField({ label, value, onChange, type = 'text', placeholder, error, hint, required, inputMode, autoComplete, rows }: {
  label: string; value: string; onChange: (v: string) => void; type?: string; placeholder?: string;
  error?: string; hint?: string; required?: boolean; inputMode?: 'decimal' | 'numeric' | 'tel' | 'email';
  autoComplete?: string; rows?: number;
}) {
  const [id] = useState(() => `field-${++fieldSeq}`);
  const common = {
    id, className: 'input-glass', value, placeholder, required, autoComplete,
    'aria-invalid': Boolean(error) || undefined,
    style: error ? { borderColor: 'var(--danger)' } : undefined,
  };
  return (
    <div>
      <label className="field-label" htmlFor={id}>{label}{required ? ' *' : ''}</label>
      {rows
        ? <textarea {...common} rows={rows} onChange={(e) => onChange(e.target.value)} />
        : <input {...common} type={type} inputMode={inputMode} onChange={(e) => onChange(e.target.value)} />}
      {error
        ? <p className="text-sm mt-1" role="alert" style={{ color: 'var(--danger)' }}>{error}</p>
        : hint ? <p className="text-muted text-xs mt-1">{hint}</p> : null}
    </div>
  );
}

export function SelectField({ label, value, onChange, options, required, error }: {
  label: string; value: string; onChange: (v: string) => void;
  options: { value: string; label: string }[]; required?: boolean; error?: string;
}) {
  const [id] = useState(() => `field-${++fieldSeq}`);
  return (
    <div>
      <label className="field-label" htmlFor={id}>{label}{required ? ' *' : ''}</label>
      <select id={id} className="input-glass" value={value} required={required}
        aria-invalid={Boolean(error) || undefined}
        style={error ? { borderColor: 'var(--danger)' } : undefined}
        onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      {error && <p className="text-sm mt-1" role="alert" style={{ color: 'var(--danger)' }}>{error}</p>}
    </div>
  );
}

/** Foto de perfil: tirar foto (câmera) ou escolher da galeria, com recorte
 * quadrado e compressão no aparelho antes de salvar. */
export function PhotoInput({ name, src, onChange, label = 'Foto de perfil', size = 88 }: {
  name?: string; src: string | null; onChange: (dataUrl: string | null) => void;
  label?: string; size?: number; maxSize?: number;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [id] = useState(() => `photo-${++fieldSeq}`);
  async function onFile(file: File | undefined) {
    if (!file) return;
    setError(''); setBusy(true);
    try { onChange(await cropSquareImage(file)); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(false); }
  }
  return (
    <div>
      <div className="flex items-center gap-4 flex-wrap">
        <Avatar name={name} src={src} size={size} />
        <div className="flex flex-col gap-2">
          <span className="field-label !mb-0">{label}</span>
          <div className="flex flex-wrap gap-2">
            <label htmlFor={`${id}-camera`} className="btn-ghost cursor-pointer !min-h-11 text-sm">
              <Camera size={17} aria-hidden /> Tirar foto
            </label>
            <label htmlFor={`${id}-galeria`} className="btn-ghost cursor-pointer !min-h-11 text-sm">
              <ImagePlus size={17} aria-hidden /> Escolher da galeria
            </label>
          </div>
          {busy && <p className="text-muted text-sm" role="status">Preparando a foto…</p>}
          {src && !busy && (
            <button type="button" className="text-muted text-sm underline cursor-pointer text-left min-h-11 inline-flex items-center px-1 -ml-1"
              onClick={() => onChange(null)}>Remover foto</button>
          )}
        </div>
        <input id={`${id}-camera`} type="file" accept="image/*" capture="environment" className="sr-only"
          aria-label="Tirar foto com a câmera"
          onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
        <input id={`${id}-galeria`} type="file" accept="image/*" className="sr-only"
          aria-label="Escolher foto da galeria"
          onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
      {error && <p className="text-sm mt-2" role="alert" style={{ color: 'var(--danger)' }}>{error}</p>}
    </div>
  );
}

export function StepProgress({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="flex items-center gap-1.5 sm:gap-2 mb-6" aria-label={`Etapa ${current + 1} de ${steps.length}: ${steps[current] ?? ''}`}>
      {steps.map((label, i) => (
        <li key={label} className="flex-1 min-w-0">
          <div className="h-1.5 rounded-full transition-all"
            style={{ background: i <= current ? 'linear-gradient(90deg,#d8b66b,#c5a15b)' : 'var(--glass-border)' }} />
          <p className={`text-[11px] sm:text-xs mt-1.5 truncate ${i === current ? 'text-gold font-bold' : 'text-muted'}`}
            aria-current={i === current ? 'step' : undefined}>{label}</p>
        </li>
      ))}
    </ol>
  );
}

/**
 * Calendário do mês. `daysMap` (data -> tem horário) desabilita dias sem
 * horário quando informado; null = disponibilidade desconhecida (só passado
 * é desabilitado) e a verdade vem da busca de horários.
 */
export function MonthCalendar({ value, onSelect, daysMap, loadingDays = false, minDate, onMonthChange }: {
  value: string; onSelect: (dateISO: string) => void;
  daysMap: Map<string, boolean> | null; loadingDays?: boolean;
  minDate?: string; onMonthChange?: (year: number, month0: number) => void;
}) {
  const today = todayISO();
  const base = value || today;
  const [cursor, setCursor] = useState(() => {
    const [y, m] = base.split('-').map(Number);
    return { year: y ?? 2000, month0: (m ?? 1) - 1 };
  });
  useEffect(() => { onMonthChange?.(cursor.year, cursor.month0); }, [cursor, onMonthChange]);

  const { from, to } = monthRangeISO(cursor.year, cursor.month0);
  const firstWeekday = weekdayOf(from);
  const lastDay = Number(to.slice(8, 10));
  const cells: (string | null)[] = [
    ...Array.from({ length: firstWeekday }, () => null),
    ...Array.from({ length: lastDay }, (_, i) => addDaysISO(from, i)),
  ];
  const min = minDate ?? today;
  const canPrev = monthRangeISO(cursor.year, cursor.month0).to >= min &&
    !(cursor.year === Number(min.slice(0, 4)) && cursor.month0 === Number(min.slice(5, 7)) - 1);
  const move = (delta: number) => {
    const d = new Date(Date.UTC(cursor.year, cursor.month0 + delta, 1));
    setCursor({ year: d.getUTCFullYear(), month0: d.getUTCMonth() });
  };

  return (
    <div className="glass p-4 sm:p-5">
      <div className="flex items-center justify-between mb-3">
        <button type="button" aria-label="Mês anterior" disabled={!canPrev}
          className="btn-ghost !min-h-11 !px-3 disabled:opacity-40" onClick={() => move(-1)}>
          <ChevronLeft size={20} aria-hidden />
        </button>
        <p className="font-display font-bold text-lg capitalize">
          {MONTHS_LONG[cursor.month0]} <span className="text-gold">{cursor.year}</span>
        </p>
        <button type="button" aria-label="Próximo mês" className="btn-ghost !min-h-11 !px-3" onClick={() => move(1)}>
          <ChevronRight size={20} aria-hidden />
        </button>
      </div>
      {loadingDays && <p className="text-muted text-sm text-center mb-2">Verificando dias disponíveis…</p>}
      <div className="grid grid-cols-7 gap-1 text-center" role="group" aria-label="Calendário">
        {WEEKDAYS_SHORT.map((d) => (
          <span key={d} className="text-muted text-xs font-semibold uppercase py-1" aria-hidden>{d}</span>
        ))}
        {cells.map((date, i) => {
          if (!date) return <span key={`empty-${i}`} aria-hidden />;
          const past = date < min;
          const known = daysMap?.has(date);
          const hasSlots = daysMap?.get(date);
          const disabled = past || (known && !hasSlots);
          const selected = date === value;
          return (
            <button key={date} type="button" disabled={disabled} aria-pressed={selected}
              aria-label={`${Number(date.slice(8, 10))} de ${MONTHS_LONG[cursor.month0]}${disabled && !past ? ', sem horários' : ''}`}
              className="relative min-h-11 rounded-xl font-semibold cursor-pointer transition-all disabled:cursor-not-allowed"
              style={selected
                ? { background: 'linear-gradient(135deg,#d8b66b,#c5a15b)', color: '#1c1608', boxShadow: '0 8px 20px rgba(197,161,91,.4)' }
                : {
                    color: disabled ? 'var(--text-muted)' : 'var(--text)',
                    opacity: disabled ? 0.38 : 1,
                    border: date === today ? '1px solid var(--accent)' : '1px solid transparent',
                    background: 'var(--glass-bg)',
                  }}
              onClick={() => onSelect(date)}>
              {Number(date.slice(8, 10))}
              {known && hasSlots && !selected && (
                <span aria-hidden className="absolute bottom-1 left-1/2 -translate-x-1/2 w-1.5 h-1.5 rounded-full"
                  style={{ background: 'var(--accent-light)' }} />
              )}
            </button>
          );
        })}
      </div>
      {daysMap && <p className="text-muted text-xs mt-3 text-center">Dias com ponto dourado têm horários livres.</p>}
    </div>
  );
}

/** Grade de horários livres reais. */
export function SlotGrid({ slots, value, onSelect, showProfessional = false }: {
  slots: Slot[]; value: string; onSelect: (slot: Slot) => void; showProfessional?: boolean;
}) {
  return (
    <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5" role="group" aria-label="Horários livres">
      {slots.map((slot) => {
        const key = `${slot.startsAt}|${slot.professionalId ?? ''}`;
        const selected = value === key;
        return (
          <button key={key} type="button" aria-pressed={selected}
            className="min-h-14 rounded-2xl border px-2 py-2 cursor-pointer transition-all"
            style={selected
              ? { background: 'linear-gradient(135deg,#d8b66b,#c5a15b)', color: '#1c1608', borderColor: '#d8b66b', boxShadow: '0 8px 20px rgba(197,161,91,.4)' }
              : { background: 'var(--glass-bg)', borderColor: 'var(--glass-border)', color: 'var(--text)' }}
            onClick={() => onSelect(slot)}>
            <span className="block font-bold text-base leading-tight">{timeOf(slot.startsAt)}</span>
            {showProfessional && slot.professionalName && (
              <span className={`block text-[11px] truncate ${selected ? '' : 'text-muted'}`}>{slot.professionalName}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function slotKey(slot: Slot): string {
  return `${slot.startsAt}|${slot.professionalId ?? ''}`;
}
