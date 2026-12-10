import { useCallback, useEffect, useRef, useState } from 'react';
import { BadgePercent, Bell, BellRing, Check, CheckCheck, Trash2 } from 'lucide-react';
import {
  api, asList, clearNotifications, deletePushSubscription, fetchNotificationPreferences,
  markAllNotificationsRead, saveNotificationPreferences,
  savePushSubscription, str, type AnyRecord, type NotificationPreferences,
} from '../lib/api';
import type { Navigate } from './Home';
import { dateTime, errMsg, messageCategoryLabel } from '../lib/format';
import {
  ConfirmDialog, EmptyState, ErrorBox, GlassCard, Loading, Notice, PageTitle, Toggle, useFetch, useToast,
} from '../components/ui';

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(normalized);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

const PREF_FIELDS: { key: keyof NotificationPreferences; label: string; hint: string }[] = [
  { key: 'internal', label: 'Avisos no app', hint: 'Notificações dentro do app do Erides Souza Estúdio.' },
  { key: 'transactional', label: 'Confirmações e lembretes', hint: 'Agendamento confirmado, lembrete de horário e mudanças.' },
  { key: 'promotional', label: 'Promoções e novidades', hint: 'Ofertas, sorteios e aniversário. Só com sua autorização.' },
  { key: 'whatsapp', label: 'WhatsApp', hint: 'Receber pelo WhatsApp cadastrado.' },
  { key: 'email', label: 'E-mail', hint: 'Receber pelo e-mail cadastrado.' },
  { key: 'push', label: 'Push no celular', hint: 'Aviso na tela do celular, mesmo com o app fechado.' },
];

function PreferencesPanel() {
  const prefs = useFetch(fetchNotificationPreferences);
  const [local, setLocal] = useState<NotificationPreferences | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [browserSubscribed, setBrowserSubscribed] = useState<boolean | null>(null);
  const { toast, show } = useToast();

  useEffect(() => {
    if (prefs.data && !local) setLocal(prefs.data.preferences);
  }, [prefs.data, local]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
          if (!cancelled) setBrowserSubscribed(false);
          return;
        }
        const reg = await navigator.serviceWorker.getRegistration();
        const sub = reg ? await reg.pushManager.getSubscription() : null;
        if (!cancelled) setBrowserSubscribed(Boolean(sub));
      } catch { if (!cancelled) setBrowserSubscribed(false); }
    })();
    return () => { cancelled = true; };
  }, []);

  if (prefs.loading) return <Loading label="Carregando suas preferências…" />;
  if (prefs.error || !prefs.data || !local) {
    return (
      <GlassCard>
        <h3 className="text-lg font-bold mb-3">Preferências de notificação</h3>
        <ErrorBox message={prefs.error || 'Sem dados de preferências.'} onRetry={prefs.reload} />
      </GlassCard>
    );
  }
  const push = prefs.data.push;
  const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const subscribed = browserSubscribed ?? push.subscribed;

  async function change(key: keyof NotificationPreferences, value: boolean) {
    if (!local) return;
    const next = { ...local, [key]: value };
    setLocal(next);
    setBusy(`pref-${key}`); setError('');
    try {
      const saved = await saveNotificationPreferences(next);
      setLocal(saved.preferences);
      show('Preferência salva.');
    } catch (e) {
      setLocal(local);
      setError(errMsg(e));
    } finally { setBusy(''); }
  }

  async function enablePush() {
    setBusy('push'); setError('');
    try {
      if (!push.configured || !push.publicKey) {
        throw new Error('O push ainda está aguardando configuração no servidor (chaves VAPID). Nada foi ativado.');
      }
      if (!pushSupported) {
        throw new Error('Este navegador não suporta notificações push. No iPhone, instale o app na tela de início e tente por ele.');
      }
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        throw new Error('Permissão de notificação negada no aparelho. Você pode liberar nas configurações do navegador/app.');
      }
      const registration = (await navigator.serviceWorker.getRegistration())
        ?? (await navigator.serviceWorker.register('/sw.js'));
      const ready = await navigator.serviceWorker.ready.catch(() => registration);
      const existing = await ready.pushManager.getSubscription();
      const subscription = existing ?? await ready.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(push.publicKey) as BufferSource,
      });
      await savePushSubscription(subscription.toJSON());
      setBrowserSubscribed(true);
      if (local && !local.push) {
        const saved = await saveNotificationPreferences({ ...local, push: true });
        setLocal(saved.preferences);
      }
      show('Push ativado neste aparelho.');
      prefs.reload();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(''); }
  }

  async function disablePush() {
    setBusy('push'); setError('');
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = registration ? await registration.pushManager.getSubscription() : null;
      if (subscription) {
        const { endpoint } = subscription;
        await subscription.unsubscribe();
        await deletePushSubscription(endpoint);
      } else if (push.subscribed) {
        // Assinatura existe no servidor, mas não neste navegador.
        throw new Error('A assinatura ativa não está neste aparelho; desative pelo aparelho onde o push foi ligado.');
      }
      setBrowserSubscribed(false);
      if (local?.push) {
        const saved = await saveNotificationPreferences({ ...local, push: false });
        setLocal(saved.preferences);
      }
      show('Push desativado neste aparelho.');
      prefs.reload();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(''); }
  }

  return (
    <GlassCard>
      {toast}
      <h3 className="text-lg font-bold flex items-center gap-2 mb-1">
        <BellRing className="text-gold" size={20} aria-hidden /> Preferências de notificação
      </h3>
      <p className="text-muted text-sm mb-4">Você escolhe o que recebe e por onde. Mudanças salvam na hora.</p>
      {error && <div className="mb-4"><Notice kind="error">{error}</Notice></div>}
      <div className="flex flex-col gap-1">
        {PREF_FIELDS.map((f) => (
          <div key={f.key} className="flex items-center justify-between gap-3 py-1">
            <div className="min-w-0">
              <p className="font-medium">{f.label}</p>
              <p className="text-muted text-sm">{f.hint}</p>
            </div>
            <Toggle label="" ariaLabel={f.label} checked={local[f.key]}
              onChange={(v) => { if (!busy) void change(f.key, v); }} />
          </div>
        ))}
      </div>

      <hr className="gold-line my-5" />
      <h4 className="font-bold mb-2">Push neste aparelho</h4>
      {!push.configured || !push.publicKey ? (
        <Notice kind="info">
          Aguardando configuração: o servidor ainda não tem as chaves de push (VAPID) ativas.
          Quando forem configuradas, o botão de ativar aparece aqui — por enquanto, nenhum push é enviado.
        </Notice>
      ) : !pushSupported ? (
        <Notice kind="info">
          Este navegador não suporta notificações push. No iPhone, adicione o Erides Souza Estúdio à tela de
          início e abra pelo ícone para ativar.
        </Notice>
      ) : subscribed ? (
        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <p className="text-sm font-semibold flex items-center gap-2 flex-1" style={{ color: 'var(--success)' }}>
            <Check size={17} aria-hidden /> Push ativo neste aparelho.
          </p>
          <button type="button" className="btn-ghost" disabled={busy === 'push'} onClick={() => void disablePush()}>
            {busy === 'push' ? 'Desativando…' : 'Desativar push'}
          </button>
        </div>
      ) : (
        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <p className="text-muted text-sm flex-1">
            Ative para receber confirmações e lembretes na tela do celular.
            {push.subscribed && ' Já existe uma assinatura em outro aparelho.'}
          </p>
          <button type="button" className="btn-gold" disabled={busy === 'push'} onClick={() => void enablePush()}>
            <BellRing size={18} aria-hidden /> {busy === 'push' ? 'Ativando…' : 'Ativar push'}
          </button>
        </div>
      )}
    </GlassCard>
  );
}

export function NotificationsPage({ navigate, onChanged }: { navigate: Navigate; onChanged: () => void }) {
  const [data, setData] = useState<AnyRecord[] | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [feedback, setFeedback] = useState('');
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const { toast, show } = useToast();
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  const refresh = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      setData(asList<AnyRecord>(await api('/api/me/notifications')));
      setError('');
    } catch (e) {
      if (!silent) setError(errMsg(e));
    } finally { setLoading(false); }
  }, []);

  // Tempo real: polling de 12s sem piscar a lista, pausado com aba oculta,
  // refresh imediato ao voltar/focar (promoção nova aparece sem reload).
  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => { if (!document.hidden) void refresh(true); }, 12_000);
    const onVisible = () => { if (!document.hidden) void refresh(true); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [refresh]);

  const isRead = (n: AnyRecord) => n['read'] === true || n['isRead'] === true || Boolean(n['readAt']);
  const items = data ?? [];
  const unread = items.filter((n) => !isRead(n)).length;
  const readCount = items.length - unread;

  async function run(action: string, fn: () => Promise<string>) {
    setBusy(action); setFeedback(''); setError('');
    try {
      const message = await fn();
      await refresh(true);
      onChangedRef.current();
      setFeedback(message);
      show(message);
    } catch (e) {
      setError(errMsg(e));
    } finally { setBusy(''); }
  }

  const markRead = (n: AnyRecord) => {
    const id = String(n['id'] ?? '');
    if (!id || isRead(n)) return;
    void run(`read-${id}`, async () => {
      await api(`/api/me/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' });
      return 'Notificação marcada como lida.';
    });
  };

  const promotionIdOf = (n: AnyRecord): string => {
    const dataRec = (n['data'] && typeof n['data'] === 'object' ? n['data'] : {}) as AnyRecord;
    const meta = (n['metadata'] && typeof n['metadata'] === 'object' ? n['metadata'] : {}) as AnyRecord;
    return String(n['promotionId'] ?? dataRec['promotionId'] ?? meta['promotionId'] ?? '');
  };
  const isPromotion = (n: AnyRecord) =>
    String(n['kind'] ?? n['type'] ?? '').includes('promotion') || Boolean(promotionIdOf(n));
  const isReview = (n: AnyRecord) =>
    String(n['kind'] ?? n['type'] ?? '').includes('review');

  return (
    <div className="anim-rise">
      {toast}
      <PageTitle title="Notificações"
        subtitle={unread ? `${unread} aviso(s) novo(s) do seu salão.` : 'Avisos e novidades do seu salão.'} />
      {error && <div className="mb-4"><ErrorBox message={error} onRetry={() => void refresh()} /></div>}
      {feedback && <div className="mb-4"><Notice kind="success">{feedback}</Notice></div>}
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Ações das notificações">
          <button type="button" className="btn-ghost !min-h-11 text-sm"
            disabled={!unread || Boolean(busy)}
            onClick={() => void run('read-all', async () => {
              const r = await markAllNotificationsRead();
              return r.updated === 1 ? '1 notificação marcada como lida.'
                : `${r.updated} notificações marcadas como lidas.`;
            })}>
            <CheckCheck size={16} aria-hidden />
            {busy === 'read-all' ? 'Marcando…' : 'Marcar todas como lidas'}
          </button>
          <button type="button" className="btn-ghost !min-h-11 text-sm"
            disabled={!readCount || Boolean(busy)}
            onClick={() => void run('clear-read', async () => {
              const r = await clearNotifications('read');
              return r.deleted === 1 ? '1 notificação lida removida.'
                : `${r.deleted} notificações lidas removidas.`;
            })}>
            <Trash2 size={16} aria-hidden />
            {busy === 'clear-read' ? 'Limpando…' : 'Limpar lidas'}
          </button>
          <button type="button" className="btn-ghost !min-h-11 text-sm"
            disabled={!items.length || Boolean(busy)}
            style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }}
            onClick={() => setConfirmClearAll(true)}>
            <Trash2 size={16} aria-hidden /> Limpar todas
          </button>
        </div>

        {loading && !data ? <Loading />
          : items.length
            ? <div className="flex flex-col gap-3">
                {items.map((n, i) => {
                  const read = isRead(n);
                  const category = str(n, 'category', 'kind', 'type');
                  const promo = isPromotion(n);
                  const card = (
                    <div className="flex items-start gap-3">
                      <span className="rounded-full p-2.5 shrink-0" style={{ background: 'rgba(197,161,91,.18)' }}>
                        {promo
                          ? <BadgePercent className="text-gold" size={18} aria-hidden />
                          : <Bell className="text-gold" size={18} aria-hidden />}
                      </span>
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold">{str(n, 'title') || 'Aviso do salão'}
                          {!read && <span className="text-gold text-xs font-bold uppercase ml-2">nova</span>}</p>
                        {str(n, 'message', 'body') && <p className="text-muted text-sm mt-0.5 whitespace-pre-wrap">{str(n, 'message', 'body')}</p>}
                        <p className="text-muted text-xs mt-1">
                          {promo ? 'Promoção' : isReview(n) ? 'Satisfação' : category ? messageCategoryLabel(category) : 'Aviso'}
                          {' • '}{dateTime(n['createdAt'])}
                        </p>
                        {promo && <p className="text-gold text-sm font-semibold mt-1.5">Ver promoções</p>}
                        {isReview(n) && <p className="text-gold text-sm font-semibold mt-1.5">Avaliar agora</p>}
                      </div>
                    </div>
                  );
                  return (
                    <GlassCard key={String(n['id'] ?? i)} className={`!p-4 ${read ? 'opacity-75' : ''}`}>
                      <div className="flex items-start gap-2">
                        {promo || isReview(n) ? (
                          <button type="button" className="flex-1 min-w-0 text-left cursor-pointer rounded-2xl"
                            aria-label={promo
                              ? `Abrir promoções: ${str(n, 'title') || 'promoção nova'}`
                              : `Avaliar atendimento: ${str(n, 'title') || 'pesquisa de satisfação'}`}
                            onClick={() => { markRead(n); navigate(promo ? 'promocoes' : 'avaliacoes'); }}>
                            {card}
                          </button>
                        ) : (
                          <div className="flex-1 min-w-0">{card}</div>
                        )}
                        {!read && (
                          <button type="button" className="btn-ghost !min-h-11 !py-1.5 !px-3 text-sm shrink-0"
                            aria-label={`Marcar como lida: ${str(n, 'title') || 'aviso'}`}
                            disabled={busy === `read-${String(n['id'])}`} onClick={() => markRead(n)}>
                            <Check size={16} aria-hidden /> Lida
                          </button>
                        )}
                      </div>
                    </GlassCard>
                  );
                })}
              </div>
            : !error && <EmptyState title="Tudo tranquilo por aqui" text="Você não tem notificações no momento. Avisaremos quando houver novidades." />}
        <PreferencesPanel />
      </div>

      {confirmClearAll && (
        <ConfirmDialog title="Limpar todas as notificações?" danger
          busy={busy === 'clear-all'}
          text={`Isso apaga todas as suas ${items.length} notificação(ões), inclusive as não lidas. Só as suas são apagadas — as de outras pessoas não são tocadas.`}
          confirmLabel="Sim, limpar todas"
          onClose={() => setConfirmClearAll(false)}
          onConfirm={() => {
            setConfirmClearAll(false);
            void run('clear-all', async () => {
              const r = await clearNotifications('all');
              return r.deleted === 1 ? '1 notificação removida.'
                : `${r.deleted} notificações removidas.`;
            });
          }} />
      )}
    </div>
  );
}
