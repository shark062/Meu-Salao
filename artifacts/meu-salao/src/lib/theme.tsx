import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, getToken } from './api';
import { useAuth } from './auth';

/** Preferências de personalização — persistidas por usuário no servidor. */
export interface ThemePrefs {
  mode: 'dark' | 'light';
  wallpaper: string; // id de preset ou data URL de imagem enviada
  accent: string;
  font: string; // id em FONTS
  fontSize: number; // px base
  glassOpacity: number; // 0.15–0.85
  blur: number; // px
  radius: number; // px
}

export const DEFAULT_THEME: ThemePrefs = {
  mode: 'dark', wallpaper: 'ondas', accent: '#c5a15b', font: 'sistema',
  fontSize: 16, glassOpacity: 0.45, blur: 18, radius: 20,
};

// Papel de parede padrão (ref. 14): ondas douradas próprias em SVG sobre preto.
export const ONDAS_CSS = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='900' height='600' viewBox='0 0 900 600'%3E%3Cg fill='none' stroke='%23C5A15B' stroke-width='1.4'%3E%3Cpath d='M-40 470 C180 380 320 560 540 460 S860 350 960 430' opacity='.55'/%3E%3Cpath d='M-40 510 C200 420 340 600 560 500 S880 390 960 470' opacity='.38'/%3E%3Cpath d='M-40 430 C160 340 300 520 520 420 S840 310 960 390' opacity='.30'/%3E%3Cpath d='M-40 140 C220 60 380 220 600 120 S860 30 960 90' opacity='.22'/%3E%3Cpath d='M-40 180 C240 100 400 260 620 160 S880 70 960 130' opacity='.15'/%3E%3C/g%3E%3C/svg%3E"), radial-gradient(1100px 600px at 85% -10%, rgba(197,161,91,.24), transparent 60%), linear-gradient(160deg,#171717,#111111 55%,#1c1a16)`;

export const WALLPAPERS: { id: string; label: string; css: string; light?: boolean }[] = [
  { id: 'ondas', label: 'Ondas Douradas', css: ONDAS_CSS },
  { id: 'noir', label: 'Noir Dourado', css: 'radial-gradient(1100px 600px at 85% -10%, rgba(197,161,91,.30), transparent 60%), radial-gradient(800px 500px at -10% 110%, rgba(197,161,91,.16), transparent 55%), linear-gradient(160deg,#171717,#111111 55%,#1c1a16)' },
  { id: 'grafite', label: 'Grafite Luxo', css: 'radial-gradient(900px 550px at 50% -15%, rgba(216,182,107,.22), transparent 60%), linear-gradient(165deg,#292929,#171717 60%,#111111)' },
  { id: 'onix', label: 'Ônix Profundo', css: 'radial-gradient(700px 450px at 15% 0%, rgba(197,161,91,.18), transparent 55%), linear-gradient(180deg,#111111,#0c0c0c 70%,#171410)' },
  { id: 'dourado', label: 'Brilho Champagne', css: 'radial-gradient(1000px 650px at 80% 0%, rgba(216,182,107,.42), transparent 62%), linear-gradient(155deg,#241d12,#171717 55%,#111111)' },
  { id: 'champagne', label: 'Champagne Claro', light: true, css: 'radial-gradient(1000px 600px at 85% -10%, rgba(197,161,91,.35), transparent 60%), linear-gradient(160deg,#faf8f3,#f4eee5 55%,#e9dcc0), radial-gradient(600px 300px at 20% 90%, rgba(197,161,91,.22), transparent 60%)' },
  { id: 'perola', label: 'Pérola Suave', light: true, css: 'radial-gradient(800px 500px at 10% 110%, rgba(216,182,107,.30), transparent 55%), linear-gradient(165deg,#faf8f3,#f1e9da)' },
];

export const ACCENTS = ['#c5a15b', '#d8b66b', '#b08d57', '#e5c07b', '#a67c52', '#c98a7d', '#9db89a'];
export const FONTS: { id: string; label: string; stack: string }[] = [
  { id: 'sistema', label: 'Moderna (sistema)', stack: 'ui-sans-system, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif' },
  { id: 'serifada', label: 'Serifada elegante', stack: 'Georgia, "Times New Roman", Times, serif' },
  { id: 'classica', label: 'Clássica refinada', stack: '"Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif' },
  { id: 'suave', label: 'Suave arredondada', stack: '"Segoe UI", "Helvetica Neue", Arial, sans-serif' },
];

function mergeTheme(raw: unknown): ThemePrefs | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as Partial<ThemePrefs>;
  if (!Object.keys(t).length) return null;
  return {
    mode: t.mode === 'light' ? 'light' : 'dark',
    wallpaper: typeof t.wallpaper === 'string' && t.wallpaper ? t.wallpaper : DEFAULT_THEME.wallpaper,
    accent: typeof t.accent === 'string' && t.accent ? t.accent : DEFAULT_THEME.accent,
    font: typeof t.font === 'string' && t.font ? t.font : DEFAULT_THEME.font,
    fontSize: clamp(t.fontSize, 14, 20, DEFAULT_THEME.fontSize),
    glassOpacity: clamp(t.glassOpacity, 0.15, 0.85, DEFAULT_THEME.glassOpacity),
    blur: clamp(t.blur, 0, 40, DEFAULT_THEME.blur),
    radius: clamp(t.radius, 6, 36, DEFAULT_THEME.radius),
  };
}
function clamp(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

export function applyTheme(t: ThemePrefs): void {
  const root = document.documentElement;
  root.dataset['theme'] = t.mode;
  root.style.fontSize = `${t.fontSize}px`;
  const preset = WALLPAPERS.find((w) => w.id === t.wallpaper);
  const wallpaper = preset
    ? preset.css
    : t.wallpaper.startsWith('data:')
      ? `linear-gradient(rgba(17,17,17,.35), rgba(17,17,17,.45)), url("${t.wallpaper}")`
      : (WALLPAPERS[0]?.css ?? '');
  root.style.setProperty('--wallpaper', wallpaper);
  root.style.setProperty('--accent', t.accent);
  root.style.setProperty('--accent-light', t.accent);
  // Texto dourado precisa de contraste: no claro, ouro escuro legível.
  root.style.setProperty('--accent-ink', t.mode === 'light' ? '#7d5f22' : t.accent);
  root.style.setProperty('--glass-opacity', String(t.glassOpacity));
  root.style.setProperty('--glass-blur', `${t.blur}px`);
  root.style.setProperty('--radius', `${t.radius}px`);
  root.style.setProperty('--font-family', FONTS.find((f) => f.id === t.font)?.stack ?? (FONTS[0]?.stack ?? 'sans-serif'));
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t.mode === 'light' ? '#f4eee5' : '#111111');
}

interface ThemeCtx {
  theme: ThemePrefs;
  preview: (t: ThemePrefs) => void; // aplica ao vivo (sem salvar)
  save: (t: ThemePrefs) => Promise<void>;
  restoreDefault: () => Promise<void>;
}
const Ctx = createContext<ThemeCtx | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [theme, setTheme] = useState<ThemePrefs>(DEFAULT_THEME);
  const salonTheme = useRef<ThemePrefs | null>(null);

  // Ordem: preferência do usuário > tema oficial do salão > padrão.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!salonTheme.current) {
        try {
          const r = await api<{ theme: unknown }>('/api/salon/theme');
          salonTheme.current = mergeTheme(r.theme);
        } catch { salonTheme.current = null; }
      }
      let chosen: ThemePrefs | null = null;
      if (user && getToken()) {
        try {
          const r = await api<{ theme: unknown }>('/api/me/preferences');
          chosen = mergeTheme(r.theme);
        } catch { chosen = null; }
      }
      if (cancelled) return;
      const final = chosen ?? salonTheme.current ?? DEFAULT_THEME;
      setTheme(final);
      applyTheme(final);
    })();
    return () => { cancelled = true; };
  }, [user]);

  const preview = useCallback((t: ThemePrefs) => { setTheme(t); applyTheme(t); }, []);
  const save = useCallback(async (t: ThemePrefs) => {
    preview(t);
    await api('/api/me/preferences', { method: 'PUT', body: { theme: t } });
  }, [preview]);
  const restoreDefault = useCallback(async () => { await save({ ...DEFAULT_THEME }); }, [save]);

  return <Ctx.Provider value={{ theme, preview, save, restoreDefault }}>{children}</Ctx.Provider>;
}

export function useTheme(): ThemeCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useTheme fora do ThemeProvider');
  return ctx;
}
