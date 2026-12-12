import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, getToken, setToken, type SalonSettings, type User } from './api';

interface AuthCtx {
  user: User | null;
  loading: boolean;
  salon: SalonSettings;
  salonName: string;
  login: (email: string, password: string) => Promise<User>;
  register: (body: Record<string, unknown>) => Promise<User & { pendingClientLink?: boolean; linkVerificationSent?: boolean; linkEmailConfigured?: boolean }>;
  logout: () => Promise<void>;
  setUser: (u: User) => void;
  reloadSalon: () => Promise<void>;
}
const Ctx = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUserState] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [salon, setSalon] = useState<SalonSettings>({});

  const reloadSalon = useCallback(async () => {
    try { setSalon(await api<SalonSettings>('/api/salon/settings')); } catch { /* mantém padrão */ }
  }, []);

  useEffect(() => {
    void reloadSalon();
    (async () => {
      if (!getToken()) { setLoading(false); return; }
      try {
        const r = await api<{ user: User }>('/api/auth/me');
        setUserState(r.user);
      } catch { setToken(null); }
      setLoading(false);
    })();
  }, [reloadSalon]);

  const login = useCallback(async (email: string, password: string) => {
    const r = await api<{ token: string; user: User }>('/api/auth/login', { method: 'POST', body: { email, password } });
    setToken(r.token); setUserState(r.user);
    return r.user;
  }, []);

  const register = useCallback(async (body: Record<string, unknown>) => {
    const r = await api<{ token: string; user: User; pendingClientLink?: boolean; linkVerificationSent?: boolean; linkEmailConfigured?: boolean }>(
      '/api/auth/register', { method: 'POST', body });
    setToken(r.token); setUserState(r.user);
    return { ...r.user, pendingClientLink: r.pendingClientLink, linkVerificationSent: r.linkVerificationSent, linkEmailConfigured: r.linkEmailConfigured };
  }, []);

  const logout = useCallback(async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* sai mesmo assim */ }
    setToken(null); setUserState(null);
  }, []);

  const setUser = useCallback((u: User) => setUserState(u), []);

  return (
    <Ctx.Provider value={{
      user, loading, salon, salonName: salon.salonName?.trim() || 'Erides Souza Estúdio',
      login, register, logout, setUser, reloadSalon,
    }}>
      {children}
    </Ctx.Provider>
  );
}

export function useAuth(): AuthCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useAuth fora do AuthProvider');
  return ctx;
}
