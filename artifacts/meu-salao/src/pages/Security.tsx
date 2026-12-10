import { useState, type FormEvent } from 'react';
import {
  KeyRound, LogIn, MonitorSmartphone, ShieldAlert, ShieldCheck, Users, XCircle,
} from 'lucide-react';
import { api } from '../lib/api';
import { dateTime, errMsg } from '../lib/format';
import {
  ConfirmDialog, EmptyState, ErrorBox, GlassCard, Loading, Notice, PageTitle,
  SelectField, Tabs, TextField, useFetch, useToast,
} from '../components/ui';

/** View admin `seguranca`: sessões, tentativas de login, auditoria e senha. */

interface Overview {
  authConfigured: boolean;
  activeSessions: number;
  usersByRole: { admin: number; professional: number; client: number; inactive: number };
  totalUsers: number;
  failedLogins24h: number;
  failedLogins7d: number;
  logins7d: number;
  channels: Record<string, { configured: boolean; missing: string[] }>;
  recentAudit: AuditItem[];
}
interface SessionItem {
  id: number;
  userName: string | null;
  userEmail: string | null;
  userRole: string | null;
  userAgent: string | null;
  ip: string | null;
  createdAt: string;
  expiresAt: string;
  active: boolean;
  current: boolean;
}
interface AuditItem {
  id: number;
  action: string;
  entity: string | null;
  entityId: string | null;
  metadata?: Record<string, unknown>;
  ip: string | null;
  userName: string | null;
  userEmail?: string | null;
  createdAt: string;
}

const ACTION_LABEL: Record<string, string> = {
  'auth.login': 'Login realizado',
  'auth.login_failed': 'Tentativa de login recusada',
  'auth.register': 'Conta criada',
  'auth.change_password': 'Senha alterada',
  'auth.change_password_failed': 'Troca de senha recusada (senha atual errada)',
  'auth.forgot_password': 'Pedido de redefinição de senha',
  'auth.reset_password': 'Senha redefinida',
  'security.session_revoke': 'Sessão revogada pela admin',
  'security.sessions_revoke_others': 'Outras sessões revogadas',
  'raffle.create': 'Sorteio criado',
  'raffle.update': 'Sorteio editado',
  'raffle.cancel': 'Sorteio cancelado',
  'raffle.draw': 'Sorteio realizado (manual)',
  'raffle.draw.auto': 'Sorteio realizado (automático)',
  'automations.run': 'Automações executadas manualmente',
};

function actionLabel(action: string): string {
  return ACTION_LABEL[action] ?? action.replace(/[._]/g, ' ');
}

function roleLabel(role: string | null): string {
  return role === 'admin' ? 'Administração'
    : role === 'professional' ? 'Profissional'
    : role === 'client' ? 'Cliente' : (role ?? '—');
}

function deviceLabel(userAgent: string | null): string {
  if (!userAgent) return 'Aparelho não identificado';
  if (/Android/i.test(userAgent)) return 'Android';
  if (/iPhone|iPad/i.test(userAgent)) return 'iPhone/iPad';
  if (/Windows/i.test(userAgent)) return 'Computador Windows';
  if (/Macintosh/i.test(userAgent)) return 'Computador Mac';
  if (/Linux/i.test(userAgent)) return 'Computador Linux';
  return 'Navegador';
}

type Tab = 'sessoes' | 'tentativas' | 'auditoria' | 'senha';

export function SecurityPage() {
  const { toast, show } = useToast();
  const [tab, setTab] = useState<Tab>('sessoes');
  const overview = useFetch(() => api<Overview>('/api/admin/security/overview'));

  const o = overview.data;

  return (
    <div className="flex flex-col gap-6 anim-rise">
      <PageTitle title="Segurança"
        subtitle="Quem está conectado, tentativas de acesso e o registro de atividades do salão." />

      {overview.loading ? <Loading label="Carregando segurança…" />
        : overview.error || !o
          ? <ErrorBox message={overview.error || 'Não foi possível carregar agora.'} onRetry={overview.reload} />
          : (
            <>
              {!o.authConfigured && (
                <Notice kind="error">
                  Autenticação não configurada no servidor (AUTH_JWT_SECRET) — logins estão bloqueados.
                </Notice>
              )}
              <section aria-label="Resumo de segurança" className="grid gap-4 grid-cols-2 lg:grid-cols-4">
                <GlassCard className="glass-hover !p-4 sm:!p-5">
                  <MonitorSmartphone className="text-gold mb-2" size={22} aria-hidden />
                  <p className="font-bold text-2xl">{o.activeSessions}</p>
                  <p className="font-semibold text-sm mt-0.5">Sessões ativas</p>
                  <p className="text-muted text-xs mt-0.5">Aparelhos conectados agora</p>
                </GlassCard>
                <GlassCard className="glass-hover !p-4 sm:!p-5">
                  <ShieldAlert size={22} aria-hidden className="mb-2"
                    style={{ color: o.failedLogins24h ? 'var(--danger)' : undefined }} />
                  <p className="font-bold text-2xl">{o.failedLogins24h}</p>
                  <p className="font-semibold text-sm mt-0.5">Logins recusados (24h)</p>
                  <p className="text-muted text-xs mt-0.5">{o.failedLogins7d} nos últimos 7 dias</p>
                </GlassCard>
                <GlassCard className="glass-hover !p-4 sm:!p-5">
                  <LogIn className="text-gold mb-2" size={22} aria-hidden />
                  <p className="font-bold text-2xl">{o.logins7d}</p>
                  <p className="font-semibold text-sm mt-0.5">Logins (7 dias)</p>
                  <p className="text-muted text-xs mt-0.5">Acessos realizados com sucesso</p>
                </GlassCard>
                <GlassCard className="glass-hover !p-4 sm:!p-5">
                  <Users className="text-gold mb-2" size={22} aria-hidden />
                  <p className="font-bold text-2xl">{o.totalUsers}</p>
                  <p className="font-semibold text-sm mt-0.5">Contas cadastradas</p>
                  <p className="text-muted text-xs mt-0.5">
                    {o.usersByRole.admin} admin • {o.usersByRole.professional} profissional(is) •{' '}
                    {o.usersByRole.client} cliente(s)
                    {o.usersByRole.inactive > 0 ? ` • ${o.usersByRole.inactive} inativa(s)` : ''}
                  </p>
                </GlassCard>
              </section>

              <GlassCard>
                <h3 className="text-lg font-bold flex items-center gap-2">
                  <ShieldCheck className="text-gold" size={20} aria-hidden /> Canais de aviso
                </h3>
                <ul className="mt-3 flex flex-col gap-2 text-sm">
                  {([['whatsapp', 'WhatsApp'], ['email', 'E-mail'], ['push', 'Push no aparelho']] as const)
                    .map(([key, label]) => {
                      const channel = o.channels[key];
                      return (
                        <li key={key} className="flex flex-wrap justify-between gap-2">
                          <span className="font-medium">{label}</span>
                          {channel?.configured
                            ? <span style={{ color: 'var(--success)' }} className="font-semibold">Configurado</span>
                            : <span className="text-muted">
                                Aguardando configuração
                                {channel?.missing?.length ? ` (faltam: ${channel.missing.join(', ')})` : ''}
                                {' '}— mensagens ficam na fila, sem envio simulado
                              </span>}
                        </li>
                      );
                    })}
                </ul>
              </GlassCard>
            </>
          )}

      <Tabs label="Seções de segurança" value={tab} onChange={setTab} options={[
        { value: 'sessoes', label: 'Sessões ativas' },
        { value: 'tentativas', label: 'Tentativas de login' },
        { value: 'auditoria', label: 'Auditoria' },
        { value: 'senha', label: 'Trocar minha senha' },
      ]} />

      {tab === 'sessoes' && <SessionsTab show={show} onChanged={overview.reload} />}
      {tab === 'tentativas' && <AuditTab mode="login" />}
      {tab === 'auditoria' && <AuditTab mode="all" />}
      {tab === 'senha' && <ChangePasswordTab show={show} />}
      {toast}
    </div>
  );
}

function SessionsTab({ show, onChanged }: {
  show: (text: string, kind?: 'success' | 'error') => void;
  onChanged: () => void;
}) {
  const [filter, setFilter] = useState('true');
  const [revoking, setRevoking] = useState<SessionItem | null>(null);
  const [revokeOthers, setRevokeOthers] = useState(false);
  const [busy, setBusy] = useState(false);
  const sessions = useFetch(
    () => api<SessionItem[]>(`/api/admin/security/sessions?active=${filter}&limit=100`),
    [filter],
  );

  async function doRevoke() {
    if (!revoking) return;
    setBusy(true);
    try {
      await api(`/api/admin/security/sessions/${revoking.id}/revoke`, { method: 'POST', body: {} });
      show(revoking.current
        ? 'Sua sessão atual foi revogada — você precisará entrar de novo.'
        : 'Sessão revogada. O aparelho foi desconectado.');
      setRevoking(null);
      sessions.reload();
      onChanged();
    } catch (e) {
      show(errMsg(e), 'error');
    } finally { setBusy(false); }
  }

  async function doRevokeOthers() {
    setBusy(true);
    try {
      const r = await api<{ revoked: number }>('/api/admin/security/sessions/revoke-others',
        { method: 'POST', body: {} });
      show(r.revoked
        ? `${r.revoked} outra(s) sessão(ões) da sua conta revogada(s).`
        : 'Nenhuma outra sessão da sua conta estava ativa.');
      setRevokeOthers(false);
      sessions.reload();
      onChanged();
    } catch (e) {
      show(errMsg(e), 'error');
    } finally { setBusy(false); }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col sm:flex-row gap-3 sm:items-end">
        <div className="sm:w-64">
          <SelectField label="Mostrar" value={filter} onChange={setFilter} options={[
            { value: 'true', label: 'Só sessões ativas' },
            { value: 'all', label: 'Todas as sessões' },
            { value: 'false', label: 'Encerradas/expiradas' },
          ]} />
        </div>
        <button type="button" className="btn-ghost" onClick={() => setRevokeOthers(true)}>
          <XCircle size={17} className="text-gold" aria-hidden />
          Desconectar meus outros aparelhos
        </button>
      </div>

      {sessions.loading ? <Loading label="Carregando sessões…" />
        : sessions.error || !sessions.data
          ? <ErrorBox message={sessions.error || 'Não foi possível carregar as sessões.'} onRetry={sessions.reload} />
          : sessions.data.length === 0
            ? <EmptyState title="Nenhuma sessão aqui"
                text="Nenhuma sessão encontrada com esse filtro." />
            : (
              <ul className="flex flex-col gap-3" aria-label="Sessões">
                {sessions.data.map((s) => (
                  <li key={s.id} className="glass glass-hover p-4 sm:p-5">
                    <div className="flex items-start gap-3">
                      <MonitorSmartphone className="text-gold shrink-0 mt-0.5" size={22} aria-hidden />
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold">
                          {s.userName || 'Usuária'} <span className="text-muted font-normal">
                            • {roleLabel(s.userRole)}{s.current ? ' • este aparelho' : ''}
                          </span>
                        </p>
                        <p className="text-muted text-sm break-words">
                          {[s.userEmail, deviceLabel(s.userAgent), s.ip ? `IP ${s.ip}` : '']
                            .filter(Boolean).join(' • ')}
                        </p>
                        <p className="text-muted text-xs mt-1">
                          Entrou em {dateTime(s.createdAt)} • expira em {dateTime(s.expiresAt)}
                          {' '}• {s.active ? 'ativa' : 'encerrada'}
                        </p>
                      </div>
                      {s.active && (
                        <button type="button" className="btn-ghost !min-h-11 text-sm shrink-0"
                          onClick={() => setRevoking(s)}>
                          Revogar
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}

      {revoking && (
        <ConfirmDialog title="Revogar esta sessão?" danger busy={busy}
          text={revoking.current
            ? 'Esta é a sua sessão atual: ao revogar, você será desconectada e precisará entrar de novo.'
            : `${revoking.userName || 'A usuária'} será desconectada deste aparelho imediatamente e precisará entrar de novo.`}
          confirmLabel="Revogar sessão" onClose={() => setRevoking(null)}
          onConfirm={() => void doRevoke()} />
      )}
      {revokeOthers && (
        <ConfirmDialog title="Desconectar outros aparelhos?" busy={busy}
          text="Todas as outras sessões da sua conta serão encerradas. Este aparelho continua conectado."
          confirmLabel="Desconectar outros" onClose={() => setRevokeOthers(false)}
          onConfirm={() => void doRevokeOthers()} />
      )}
    </div>
  );
}

function AuditTab({ mode }: { mode: 'login' | 'all' }) {
  const [action, setAction] = useState('');
  const path = mode === 'login'
    ? '/api/admin/security/login-attempts?limit=100'
    : `/api/admin/security/audit?limit=100${action ? `&action=${encodeURIComponent(action)}` : ''}`;
  const data = useFetch(
    () => api<{ total: number; items: AuditItem[] }>(path),
    [mode, action],
  );

  return (
    <div className="flex flex-col gap-4">
      {mode === 'all' && (
        <div className="sm:w-80">
          <SelectField label="Filtrar por atividade" value={action} onChange={setAction} options={[
            { value: '', label: 'Todas as atividades' },
            { value: 'auth.login', label: 'Logins realizados' },
            { value: 'auth.login_failed', label: 'Logins recusados' },
            { value: 'auth.change_password', label: 'Senhas alteradas' },
            { value: 'raffle.draw', label: 'Sorteios manuais' },
            { value: 'raffle.draw.auto', label: 'Sorteios automáticos' },
            { value: 'security.session_revoke', label: 'Sessões revogadas' },
          ]} />
        </div>
      )}
      {data.loading ? <Loading label="Carregando registro…" />
        : data.error || !data.data
          ? <ErrorBox message={data.error || 'Não foi possível carregar o registro.'} onRetry={data.reload} />
          : data.data.items.length === 0
            ? <EmptyState title="Nenhum registro ainda"
                text={mode === 'login'
                  ? 'Tentativas de login (aceitas e recusadas) aparecerão aqui a partir de agora.'
                  : 'As atividades registradas aparecerão aqui.'} />
            : (
              <>
                <p className="text-muted text-sm">{data.data.total} registro(s) no total — mostrando os mais recentes.</p>
                <ul className="flex flex-col gap-3" aria-label="Registro de atividades">
                  {data.data.items.map((item) => {
                    const failed = item.action.includes('failed');
                    const email = typeof item.metadata?.['email'] === 'string'
                      ? (item.metadata['email'] as string) : null;
                    const reason = typeof item.metadata?.['reason'] === 'string'
                      ? (item.metadata['reason'] as string) : null;
                    return (
                      <li key={item.id} className="glass p-4">
                        <p className="font-semibold" style={failed ? { color: 'var(--danger)' } : undefined}>
                          {actionLabel(item.action)}
                        </p>
                        <p className="text-muted text-sm break-words">
                          {[
                            item.userName || email || '',
                            item.userEmail && item.userEmail !== email ? item.userEmail : '',
                            reason === 'senha_incorreta' ? 'senha incorreta'
                              : reason === 'email_nao_cadastrado' ? 'e-mail não cadastrado'
                              : reason === 'conta_inativa' ? 'conta inativa' : '',
                            item.ip ? `IP ${item.ip}` : '',
                          ].filter(Boolean).join(' • ')}
                        </p>
                        <p className="text-muted text-xs mt-0.5">{dateTime(item.createdAt)}</p>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
    </div>
  );
}

function ChangePasswordTab({ show }: { show: (text: string, kind?: 'success' | 'error') => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (next.length < 6) { setError('A nova senha precisa ter pelo menos 6 caracteres.'); return; }
    if (next !== confirm) { setError('As senhas não conferem.'); return; }
    setBusy(true); setError('');
    try {
      await api('/api/auth/change-password', {
        method: 'POST', body: { currentPassword: current, newPassword: next },
      });
      setCurrent(''); setNext(''); setConfirm('');
      show('Senha alterada. Suas outras sessões foram desconectadas.');
    } catch (err) {
      setError(errMsg(err));
    } finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit} className="glass p-5 sm:p-6 flex flex-col gap-4 max-w-xl"
      aria-label="Alterar minha senha">
      <h3 className="text-lg font-bold flex items-center gap-2">
        <KeyRound className="text-gold" size={20} aria-hidden /> Trocar minha senha
      </h3>
      <p className="text-muted text-sm -mt-2">
        Ao trocar, todos os outros aparelhos conectados na sua conta são desconectados.
      </p>
      {error && <Notice kind="error">{error}</Notice>}
      <TextField label="Senha atual" type="password" required autoComplete="current-password"
        value={current} onChange={setCurrent} />
      <TextField label="Nova senha" type="password" required autoComplete="new-password"
        value={next} onChange={setNext} hint="Pelo menos 6 caracteres." />
      <TextField label="Confirmar nova senha" type="password" required autoComplete="new-password"
        value={confirm} onChange={setConfirm} />
      <button type="submit" className="btn-gold self-start" disabled={busy}>
        {busy ? 'Alterando…' : 'Alterar senha'}
      </button>
    </form>
  );
}
