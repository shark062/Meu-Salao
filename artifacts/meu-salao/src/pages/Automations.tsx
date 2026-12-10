import { useEffect, useState } from 'react';
import {
  Cake, Check, Clock, Gift, MessageSquare, Play, RotateCcw, Send, Settings, X, Bell } from 'lucide-react';
import {
  cancelAdminMessage, createDiscountApproval, decideDiscountApproval, fetchAdminClients,
  fetchAdminMessages, fetchAdminProfessionals, fetchAutomations, fetchBirthdays,
  fetchDiscountApprovals, fetchMessageTemplates, fetchServices, previewMessageTemplate,
  retryAdminMessage, runAutomationsNow, saveAutomationSettings, saveMessageTemplate,
  type AdminMessage, type AutomationSettings, type BirthdayClient, type DiscountApproval,
  type DiscountKind, type MessageTemplate,
} from '../lib/api';
import {
  approvalStatusLabel, centsToInput, channelLabel, dateOnly, dateTime, discountLabel,
  errMsg, messageCategoryLabel, messageStatusLabel, money, parseMoneyInput,
} from '../lib/format';
import {
  ConfirmDialog, EmptyState, ErrorBox, GlassCard, Loading, Notice, PageTitle,
  SelectField, Tabs, TextField, Toggle, useFetch, useToast,
} from '../components/ui';
import type { Navigate } from './Home';

type Tab = 'geral' | 'mensagens' | 'modelos' | 'descontos';

/** Admin `mensagens` / `central-notificacoes`: automações reais da Fase 7. */
export function AutomationsPage() {
  const [tab, setTab] = useState<Tab>('geral');
  return (
    <div className="anim-rise">
      <PageTitle title="Mensagens automáticas"
        subtitle="Lembretes, aniversários e campanhas — com o estado real de cada canal." />
      <div className="mb-5">
        <Tabs<Tab> label="Seções das automações" value={tab} onChange={setTab} options={[
          { value: 'geral', label: 'Canais e configurações' },
          { value: 'mensagens', label: 'Mensagens' },
          { value: 'modelos', label: 'Modelos' },
          { value: 'descontos', label: 'Descontos especiais' },
        ]} />
      </div>
      {tab === 'geral' && <OverviewPanel />}
      {tab === 'mensagens' && <MessagesPanel />}
      {tab === 'modelos' && <TemplatesPanel />}
      {tab === 'descontos' && <DiscountsPanel />}
    </div>
  );
}

function StatusPill({ ok, okText, badText }: { ok: boolean; okText: string; badText: string }) {
  return (
    <span className="inline-flex rounded-full px-3 py-1 text-xs font-bold uppercase tracking-wide border"
      style={ok
        ? { background: 'linear-gradient(135deg,#d8b66b,#c5a15b)', color: '#1c1608', borderColor: '#d8b66b' }
        : { color: 'var(--accent-ink)', borderColor: 'var(--accent)', background: 'rgba(197,161,91,.14)' }}>
      {ok ? okText : badText}
    </span>
  );
}

function CountsChips({ counts, onPick }: { counts: Record<string, number>; onPick?: (status: string) => void }) {
  const entries = Object.entries(counts);
  if (!entries.length) return <p className="text-muted text-sm">Nenhuma mensagem registrada ainda.</p>;
  return (
    <div className="flex flex-wrap gap-2">
      {entries.map(([status, n]) => (
        <button key={status} type="button" disabled={!onPick}
          className="rounded-full border px-3.5 min-h-11 text-sm font-semibold disabled:cursor-default cursor-pointer"
          style={{ borderColor: 'var(--glass-border)', background: 'var(--glass-bg)' }}
          onClick={() => onPick?.(status)}>
          {messageStatusLabel(status)}: <span className="text-gold font-bold">{n}</span>
        </button>
      ))}
    </div>
  );
}

function OverviewPanel() {
  const overview = useFetch(fetchAutomations);
  const services = useFetch(fetchServices);
  const [settings, setSettings] = useState<AutomationSettings | null>(null);
  const [discValueText, setDiscValueText] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const { toast, show } = useToast();

  useEffect(() => {
    if (overview.data && !settings) {
      setSettings(overview.data.settings);
      const d = overview.data.settings.birthdayDiscount;
      setDiscValueText(d.kind === 'percent' ? String(d.value || '') : centsToInput(d.value));
    }
  }, [overview.data, settings]);

  if (overview.loading) return <Loading label="Carregando automações…" />;
  if (overview.error || !overview.data || !settings) {
    return <ErrorBox message={overview.error || 'Sem dados das automações.'} onRetry={overview.reload} />;
  }
  const { channels, counts, worker } = overview.data;
  const set = (patch: Partial<AutomationSettings>) => setSettings({ ...settings, ...patch });
  const disc = settings.birthdayDiscount;

  function changeDiscKind(kind: DiscountKind) {
    if (!settings) return;
    set({ birthdayDiscount: { ...disc, kind, value: 0 } });
    setDiscValueText('');
  }

  async function save() {
    if (!settings) return;
    const value = disc.kind === 'percent'
      ? Number(discValueText.replace(',', '.')) || 0
      : parseMoneyInput(discValueText) ?? 0;
    if (disc.enabled && value <= 0) { setError('Informe o valor do desconto de aniversário.'); return; }
    if (disc.kind === 'percent' && value > 100) { setError('O percentual não pode passar de 100%.'); return; }
    setBusy('save'); setError('');
    try {
      await saveAutomationSettings({ ...settings, birthdayDiscount: { ...disc, value } });
      show('Configurações de automação salvas.');
      overview.reload();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(''); }
  }

  async function runNow() {
    setBusy('run'); setError('');
    try {
      const r = await runAutomationsNow();
      const parts = Object.entries(r)
        .filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v))
        .map(([k, v]) => `${k}: ${String(v)}`);
      show(parts.length ? `Execução concluída — ${parts.join(' • ')}` : 'Automações executadas agora.');
      overview.reload();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(''); }
  }

  const workerEnabled = worker['enabled'] === true;
  const workerIntervalSec = typeof worker['intervalMs'] === 'number'
    ? Math.round((worker['intervalMs'] as number) / 1000) : null;

  return (
    <div className="flex flex-col gap-5">
      {toast}
      {error && <Notice kind="error">{error}</Notice>}

      <GlassCard>
        <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
          <h3 className="text-lg font-bold flex items-center gap-2">
            <Send className="text-gold" size={20} aria-hidden /> Canais de envio
          </h3>
          <button type="button" className="btn-gold" disabled={busy === 'run'} onClick={() => void runNow()}>
            <Play size={18} aria-hidden /> {busy === 'run' ? 'Executando…' : 'Executar agora'}
          </button>
        </div>
        {channels.length ? (
          <div className="grid gap-3 sm:grid-cols-2">
            {channels.map((c) => (
              <div key={c.channel} className="glass !rounded-2xl p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-semibold">{channelLabel(c.channel)}</p>
                  <StatusPill ok={c.configured} okText="Configurado" badText="Aguardando configuração" />
                </div>
                {!c.configured && (
                  <p className="text-muted text-sm mt-2">
                    {c.missing.length
                      ? <>Falta configurar: <strong>{c.missing.join(', ')}</strong>. Enquanto isso, nada é enviado por este canal.</>
                      : 'Este canal ainda não está configurado no servidor; nada é enviado por ele.'}
                  </p>
                )}
                {c.detail && <p className="text-muted text-sm mt-1">{c.detail}</p>}
              </div>
            ))}
          </div>
        ) : (
          <Notice kind="info">O servidor não informou o estado dos canais. Sem essa confirmação, não afirmamos que algum canal esteja enviando.</Notice>
        )}
        <div className="mt-5">
          <p className="font-semibold mb-2">Mensagens por status</p>
          <CountsChips counts={counts} />
        </div>
        <p className="text-muted text-sm mt-4">
          Processamento automático da fila:{' '}
          <strong className="text-cream">{workerEnabled ? 'ligado' : 'desligado'}</strong>
          {workerEnabled && workerIntervalSec
            ? ` — verifica a fila a cada ${workerIntervalSec} segundos.`
            : ' — use "Executar agora" ou ligue o worker no servidor.'}
        </p>
      </GlassCard>

      <GlassCard>
        <h3 className="text-lg font-bold flex items-center gap-2 mb-4">
          <Clock className="text-gold" size={20} aria-hidden /> Lembretes de agendamento
        </h3>
        <div className="flex flex-col gap-3">
          <Toggle label="Lembretes automáticos ativos" checked={settings.reminders.enabled}
            onChange={(v) => set({ reminders: { ...settings.reminders, enabled: v } })} />
          <Toggle label="Lembrar 24 horas antes" checked={settings.reminders.before24h}
            onChange={(v) => set({ reminders: { ...settings.reminders, before24h: v } })} />
          <div className="flex flex-wrap items-center gap-4">
            <Toggle label="Lembrar no dia do atendimento" checked={settings.reminders.sameDay}
              onChange={(v) => set({ reminders: { ...settings.reminders, sameDay: v } })} />
            <label className="flex items-center gap-2 text-sm">
              <span className="text-muted">às</span>
              <input type="time" className="input-glass !w-auto" aria-label="Horário do lembrete no dia"
                value={settings.reminders.sameDayTime}
                onChange={(e) => set({ reminders: { ...settings.reminders, sameDayTime: e.target.value } })} />
            </label>
          </div>
          <Toggle label="Lembrar 2 horas antes" checked={settings.reminders.before2h}
            onChange={(v) => set({ reminders: { ...settings.reminders, before2h: v } })} />
        </div>
      </GlassCard>

      <GlassCard>
        <h3 className="text-lg font-bold flex items-center gap-2 mb-4">
          <Cake className="text-gold" size={20} aria-hidden /> Aniversário
        </h3>
        <div className="flex flex-wrap items-center gap-4">
          <Toggle label="Mensagem de aniversário ativa" checked={settings.birthday.enabled}
            onChange={(v) => set({ birthday: { ...settings.birthday, enabled: v } })} />
          <label className="flex items-center gap-2 text-sm">
            <span className="text-muted">enviar às</span>
            <input type="time" className="input-glass !w-auto" aria-label="Horário da mensagem de aniversário"
              value={settings.birthday.time}
              onChange={(e) => set({ birthday: { ...settings.birthday, time: e.target.value } })} />
          </label>
        </div>
        <p className="text-muted text-sm mt-2">Horários no fuso de São Paulo. Só recebe quem autorizou comunicações.</p>

        <hr className="gold-line my-5" />
        <h4 className="font-bold flex items-center gap-2 mb-3">
          <Gift className="text-gold" size={19} aria-hidden /> Desconto de aniversário
        </h4>
        <Toggle label="Oferecer desconto de aniversário" checked={disc.enabled}
          onChange={(v) => set({ birthdayDiscount: { ...disc, enabled: v } })} />
        <div className="grid gap-4 sm:grid-cols-2 mt-4">
          <SelectField label="Tipo de desconto" value={disc.kind}
            onChange={(v) => changeDiscKind(v as DiscountKind)}
            options={[{ value: 'percent', label: 'Percentual (%)' }, { value: 'fixed', label: 'Valor fixo (R$)' }]} />
          <TextField label={disc.kind === 'percent' ? 'Percentual (%)' : 'Valor (R$)'}
            value={discValueText} onChange={setDiscValueText} inputMode="decimal"
            placeholder={disc.kind === 'percent' ? 'Ex.: 15' : 'Ex.: 20,00'} />
          <TextField label="Vale a partir de (dias antes)" type="number" inputMode="numeric"
            value={String(disc.windowDaysBefore)}
            onChange={(v) => set({ birthdayDiscount: { ...disc, windowDaysBefore: Math.max(0, Number(v) || 0) } })} />
          <TextField label="Vale até (dias depois)" type="number" inputMode="numeric"
            value={String(disc.windowDaysAfter)}
            onChange={(v) => set({ birthdayDiscount: { ...disc, windowDaysAfter: Math.max(0, Number(v) || 0) } })} />
          <TextField label="Usos por cliente" type="number" inputMode="numeric"
            value={String(disc.maxUsesPerClient)}
            onChange={(v) => set({ birthdayDiscount: { ...disc, maxUsesPerClient: Math.max(1, Number(v) || 1) } })} />
        </div>
        <div className="mt-4">
          <p className="field-label">Serviços participantes</p>
          {services.loading ? <p className="text-muted text-sm">Carregando serviços…</p>
            : services.error ? <Notice kind="info">Não foi possível listar os serviços ({services.error}). A seleção atual é mantida ao salvar.</Notice>
            : (
              <>
                <div className="flex flex-wrap gap-2">
                  {(services.data ?? []).map((s) => {
                    const active = disc.serviceIds.some((id) => String(id) === String(s.id));
                    return (
                      <button key={String(s.id)} type="button" aria-pressed={active}
                        className="rounded-full border px-3.5 min-h-11 text-sm font-semibold cursor-pointer"
                        style={active
                          ? { background: 'linear-gradient(135deg,#d8b66b,#c5a15b)', color: '#1c1608', borderColor: '#d8b66b' }
                          : { borderColor: 'var(--glass-border)', background: 'var(--glass-bg)' }}
                        onClick={() => set({
                          birthdayDiscount: {
                            ...disc,
                            serviceIds: active
                              ? disc.serviceIds.filter((id) => String(id) !== String(s.id))
                              : [...disc.serviceIds, s.id],
                          },
                        })}>
                        {s.name}
                      </button>
                    );
                  })}
                </div>
                <p className="text-muted text-xs mt-2">
                  {disc.serviceIds.length
                    ? `${disc.serviceIds.length} serviço(s) selecionado(s).`
                    : 'Nenhum serviço selecionado — confirme com o servidor se isso significa “todos” ou “nenhum”.'}
                </p>
              </>
            )}
        </div>
        <p className="text-muted text-sm mt-4">
          Desconto de aniversário e promoção <strong>não acumulam</strong>: vale o maior desconto.
        </p>
      </GlassCard>

      <GlassCard>
        <h3 className="text-lg font-bold flex items-center gap-2 mb-2">
          <Bell className="text-gold" size={20} aria-hidden /> Limpeza de notificações
        </h3>
        <p className="text-muted text-sm mb-4">
          Notificações já lidas podem ser apagadas sozinhas depois de um tempo, para a central
          não acumular avisos antigos. Não lidas nunca são apagadas pela limpeza automática.
        </p>
        <Toggle label="Apagar notificações lidas antigas automaticamente"
          checked={settings.notificationRetentionDays !== null}
          onChange={(v) => set({ notificationRetentionDays: v ? 90 : null })} />
        {settings.notificationRetentionDays !== null && (
          <div className="mt-4 max-w-xs">
            <TextField label="Apagar lidas com mais de (dias)" type="number" inputMode="numeric"
              value={String(settings.notificationRetentionDays)}
              onChange={(v) => set({
                notificationRetentionDays: Math.min(3650, Math.max(1, Number(v) || 1)),
              })}
              hint="Entre 1 e 3650 dias. O padrão é 90." />
          </div>
        )}
      </GlassCard>

      <button type="button" className="btn-gold w-full sm:w-auto" disabled={busy === 'save'} onClick={() => void save()}>
        <Settings size={18} aria-hidden /> {busy === 'save' ? 'Salvando…' : 'Salvar configurações'}
      </button>
    </div>
  );
}

const STATUS_OPTIONS = ['', 'pending', 'scheduled', 'queued', 'sending', 'sent', 'delivered', 'failed', 'cancelled', 'skipped'];
const CHANNEL_OPTIONS = ['', 'internal', 'whatsapp', 'email', 'push'];
const CATEGORY_OPTIONS = ['', 'appointment_reminder', 'appointment_confirmation', 'birthday', 'promotional', 'transactional'];

function MessagesPanel() {
  const [status, setStatus] = useState('');
  const [channel, setChannel] = useState('');
  const [category, setCategory] = useState('');
  const [busyId, setBusyId] = useState('');
  const [cancelTarget, setCancelTarget] = useState<AdminMessage | null>(null);
  const [error, setError] = useState('');
  const { toast, show } = useToast();
  const list = useFetch(
    () => fetchAdminMessages({ status: status || undefined, channel: channel || undefined, category: category || undefined }),
    [status, channel, category],
  );

  async function act(m: AdminMessage, kind: 'retry' | 'cancel') {
    setBusyId(String(m.id)); setError('');
    try {
      if (kind === 'retry') { await retryAdminMessage(m.id); show('Mensagem recolocada na fila de envio.'); }
      else { await cancelAdminMessage(m.id); show('Mensagem cancelada.'); setCancelTarget(null); }
      list.reload();
    } catch (e) { setError(errMsg(e)); } finally { setBusyId(''); }
  }

  return (
    <div className="flex flex-col gap-4">
      {toast}
      {error && <Notice kind="error">{error}</Notice>}
      <div className="grid gap-3 sm:grid-cols-3">
        <SelectField label="Status" value={status} onChange={setStatus}
          options={STATUS_OPTIONS.map((s) => ({ value: s, label: s ? messageStatusLabel(s) : 'Todos' }))} />
        <SelectField label="Canal" value={channel} onChange={setChannel}
          options={CHANNEL_OPTIONS.map((c) => ({ value: c, label: c ? channelLabel(c) : 'Todos' }))} />
        <SelectField label="Categoria" value={category} onChange={setCategory}
          options={CATEGORY_OPTIONS.map((c) => ({ value: c, label: c ? messageCategoryLabel(c) : 'Todas' }))} />
      </div>
      {list.data && Object.keys(list.data.counts).length > 0 && (
        <CountsChips counts={list.data.counts} onPick={(s) => setStatus(s === status ? '' : s)} />
      )}
      {list.loading ? <Loading label="Carregando mensagens…" />
        : list.error ? <ErrorBox message={list.error} onRetry={list.reload} />
        : list.data && list.data.messages.length ? (
          <>
            <p className="text-muted text-sm">
              {list.data.total !== null ? `${list.data.total} mensagem(ns) no filtro` : `${list.data.messages.length} mensagem(ns)`}
            </p>
            <div className="flex flex-col gap-3">
              {list.data.messages.map((m) => {
                const st = m.status.toLowerCase();
                const canRetry = ['failed', 'error', 'falhou'].includes(st);
                const canCancel = ['pending', 'queued', 'scheduled', 'pendente', 'agendada'].includes(st);
                return (
                  <GlassCard key={String(m.id)} className="!p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <p className="font-semibold flex items-center gap-2">
                        <MessageSquare size={17} className="text-gold" aria-hidden />
                        {m.recipientName || m.recipient || 'Destinatária não informada'}
                        {m.recipientName && m.recipient && <span className="text-muted text-sm font-normal">{m.recipient}</span>}
                      </p>
                      <StatusPill ok={['sent', 'delivered', 'read', 'enviada'].includes(st)}
                        okText={messageStatusLabel(m.status)} badText={messageStatusLabel(m.status)} />
                    </div>
                    <p className="text-muted text-sm mt-1">
                      {channelLabel(m.channel)} • {messageCategoryLabel(m.category)}
                      {m.scheduledAt && <> • agendada para {dateTime(m.scheduledAt)}</>}
                      {m.sentAt && <> • enviada em {dateTime(m.sentAt)}</>}
                      {m.attempts !== null && <> • {m.attempts} tentativa(s)</>}
                    </p>
                    {m.subject && <p className="font-medium mt-2">{m.subject}</p>}
                    {m.body && <p className="text-sm mt-1 whitespace-pre-wrap">{m.body}</p>}
                    {m.error && <p className="text-sm mt-2" role="alert" style={{ color: 'var(--danger)' }}>Erro: {m.error}</p>}
                    {(canRetry || canCancel) && (
                      <div className="flex gap-2 mt-3">
                        {canRetry && (
                          <button type="button" className="btn-ghost !min-h-11 text-sm" disabled={busyId === String(m.id)}
                            onClick={() => void act(m, 'retry')}>
                            <RotateCcw size={16} aria-hidden /> Tentar de novo
                          </button>
                        )}
                        {canCancel && (
                          <button type="button" className="btn-ghost !min-h-11 text-sm" disabled={busyId === String(m.id)}
                            onClick={() => setCancelTarget(m)}>
                            <X size={16} aria-hidden /> Cancelar envio
                          </button>
                        )}
                      </div>
                    )}
                  </GlassCard>
                );
              })}
            </div>
          </>
        ) : (
          <EmptyState title="Nenhuma mensagem aqui"
            text="Nada encontrado com esses filtros. Quando as automações gerarem mensagens, elas aparecem nesta lista com status e tentativas." />
        )}
      {cancelTarget && (
        <ConfirmDialog title="Cancelar esta mensagem?" danger busy={busyId === String(cancelTarget.id)}
          text={`A mensagem para ${cancelTarget.recipientName || cancelTarget.recipient || 'a destinatária'} não será enviada.`}
          confirmLabel="Cancelar envio" onClose={() => setCancelTarget(null)}
          onConfirm={() => void act(cancelTarget, 'cancel')} />
      )}
    </div>
  );
}

function TemplatesPanel() {
  const templates = useFetch(fetchMessageTemplates);
  const [key, setKey] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const { toast, show } = useToast();

  const current: MessageTemplate | undefined = (templates.data ?? []).find((t) => t.key === key)
    ?? (templates.data ?? [])[0];

  useEffect(() => {
    if (current && current.key !== key) {
      setKey(current.key); setSubject(current.subject); setBody(current.body); setPreview('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.key]);

  if (templates.loading) return <Loading label="Carregando modelos…" />;
  if (templates.error) return <ErrorBox message={templates.error} onRetry={templates.reload} />;
  if (!templates.data?.length || !current) {
    return <EmptyState title="Nenhum modelo cadastrado"
      text="O servidor ainda não devolveu modelos de mensagem. Assim que existirem, você edita e pré-visualiza por aqui." />;
  }

  function pick(t: MessageTemplate) {
    setKey(t.key); setSubject(t.subject); setBody(t.body); setPreview(''); setError('');
  }

  async function doPreview() {
    setBusy('preview'); setError('');
    try {
      const text = await previewMessageTemplate({ key: current!.key, subject, body });
      setPreview(text || 'O servidor não devolveu texto de pré-visualização.');
    } catch (e) { setError(errMsg(e)); } finally { setBusy(''); }
  }

  async function save() {
    if (!body.trim()) { setError('O texto do modelo não pode ficar vazio.'); return; }
    setBusy('save'); setError('');
    try {
      await saveMessageTemplate(current!.key, { subject, body });
      show(`Modelo “${current!.name}” salvo.`);
      templates.reload();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(''); }
  }

  return (
    <div className="flex flex-col gap-4">
      {toast}
      {error && <Notice kind="error">{error}</Notice>}
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Modelos de mensagem">
        {templates.data.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={t.key === current.key}
            className="rounded-full border px-4 min-h-11 font-semibold cursor-pointer"
            style={t.key === current.key
              ? { background: 'linear-gradient(135deg,#d8b66b,#c5a15b)', color: '#1c1608', borderColor: '#d8b66b' }
              : { borderColor: 'var(--glass-border)', background: 'var(--glass-bg)' }}
            onClick={() => pick(t)}>
            {t.name}
          </button>
        ))}
      </div>
      <GlassCard>
        <p className="text-muted text-sm">
          {current.channel && <>{channelLabel(current.channel)} • </>}
          {current.category && <>{messageCategoryLabel(current.category)} • </>}
          chave: {current.key}
        </p>
        {current.description && <p className="text-muted text-sm mt-1">{current.description}</p>}
        <div className="flex flex-col gap-4 mt-4">
          <TextField label="Assunto (e-mail/push)" value={subject} onChange={setSubject}
            placeholder="Assunto da mensagem" />
          <TextField label="Texto da mensagem" value={body} onChange={setBody} rows={6} required
            placeholder="Escreva a mensagem usando as variáveis abaixo." />
        </div>
        {current.variables.length > 0 && (
          <div className="mt-4">
            <p className="field-label">Variáveis disponíveis (toque para inserir)</p>
            <div className="flex flex-wrap gap-2">
              {current.variables.map((v) => {
                const token = v.startsWith('{{') ? v : `{{${v}}}`;
                return (
                  <button key={v} type="button"
                    className="rounded-full border px-3 min-h-9 text-sm font-mono cursor-pointer"
                    style={{ borderColor: 'var(--accent)', color: 'var(--accent-ink)', background: 'rgba(197,161,91,.12)' }}
                    onClick={() => setBody((b) => `${b}${b && !b.endsWith(' ') ? ' ' : ''}${token}`)}>
                    {token}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <div className="flex flex-col sm:flex-row gap-3 mt-5">
          <button type="button" className="btn-ghost flex-1" disabled={busy === 'preview'} onClick={() => void doPreview()}>
            {busy === 'preview' ? 'Gerando…' : 'Pré-visualizar'}
          </button>
          <button type="button" className="btn-gold flex-1" disabled={busy === 'save'} onClick={() => void save()}>
            <Check size={18} aria-hidden /> {busy === 'save' ? 'Salvando…' : 'Salvar modelo'}
          </button>
        </div>
        {preview && (
          <div className="glass !rounded-2xl p-4 mt-4">
            <p className="field-label">Pré-visualização</p>
            <p className="whitespace-pre-wrap text-sm">{preview}</p>
          </div>
        )}
      </GlassCard>
    </div>
  );
}

function DiscountsPanel() {
  const approvals = useFetch(fetchDiscountApprovals);
  const clients = useFetch(async () => (await fetchAdminClients('', 1)).items);
  const professionals = useFetch(fetchAdminProfessionals);
  const [decision, setDecision] = useState<{ item: DiscountApproval; kind: 'approve' | 'reject' } | null>(null);
  const [decisionReason, setDecisionReason] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const { toast, show } = useToast();

  const [appointmentId, setAppointmentId] = useState('');
  const [clientId, setClientId] = useState('');
  const [professionalId, setProfessionalId] = useState('');
  const [reason, setReason] = useState('');
  const [kind, setKind] = useState<DiscountKind>('percent');
  const [valueText, setValueText] = useState('');
  const [originalText, setOriginalText] = useState('');

  const isPending = (a: DiscountApproval) => ['pending', 'pendente'].includes(a.status.toLowerCase());
  const sorted = [...(approvals.data ?? [])].sort((a, b) => Number(isPending(b)) - Number(isPending(a)));

  async function decide() {
    if (!decision) return;
    if (decision.kind === 'reject' && !decisionReason.trim()) {
      setError('Informe o motivo da recusa.'); return;
    }
    setBusy('decide'); setError('');
    try {
      await decideDiscountApproval(decision.item.id, decision.kind, decisionReason.trim());
      show(decision.kind === 'approve' ? 'Desconto aprovado.' : 'Desconto recusado.');
      setDecision(null); setDecisionReason('');
      approvals.reload();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(''); }
  }

  async function request() {
    const value = kind === 'percent'
      ? Number(valueText.replace(',', '.')) || 0
      : parseMoneyInput(valueText) ?? 0;
    if (!reason.trim()) { setError('Informe o motivo do desconto especial.'); return; }
    if (value <= 0) { setError('Informe o valor do desconto.'); return; }
    if (kind === 'percent' && value > 100) { setError('O percentual não pode passar de 100%.'); return; }
    setBusy('create'); setError('');
    try {
      await createDiscountApproval({
        appointmentId: appointmentId.trim() || undefined,
        clientId: clientId || undefined,
        professionalId: professionalId || undefined,
        reason: reason.trim(), kind, value,
        originalCents: parseMoneyInput(originalText) ?? undefined,
      });
      show('Solicitação de desconto registrada para aprovação.');
      setAppointmentId(''); setReason(''); setValueText(''); setOriginalText('');
      approvals.reload();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(''); }
  }

  return (
    <div className="flex flex-col gap-5">
      {toast}
      {error && <Notice kind="error">{error}</Notice>}

      <GlassCard>
        <h3 className="text-lg font-bold mb-1">Solicitar desconto especial</h3>
        <p className="text-muted text-sm mb-4">
          Vincule ao agendamento quando houver. A solicitação fica pendente até ser aprovada ou recusada abaixo.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label="ID do agendamento (opcional)" value={appointmentId} onChange={setAppointmentId}
            placeholder="Ex.: 123" />
          <SelectField label="Cliente (opcional)" value={clientId} onChange={setClientId}
            options={[{ value: '', label: 'Não vincular' },
              ...(clients.data ?? []).filter((c) => c.id !== null)
                .map((c) => ({ value: String(c.id), label: c.name || `Cliente ${String(c.id)}` }))]} />
          <SelectField label="Profissional (opcional)" value={professionalId} onChange={setProfessionalId}
            options={[{ value: '', label: 'Não vincular' },
              ...(professionals.data?.items ?? []).map((p) => ({ value: String(p.id), label: p.name }))]} />
          <SelectField label="Tipo de desconto" value={kind} onChange={(v) => setKind(v as DiscountKind)}
            options={[{ value: 'percent', label: 'Percentual (%)' }, { value: 'fixed', label: 'Valor fixo (R$)' }]} />
          <TextField label={kind === 'percent' ? 'Percentual (%)' : 'Valor do desconto (R$)'}
            value={valueText} onChange={setValueText} inputMode="decimal" required
            placeholder={kind === 'percent' ? 'Ex.: 20' : 'Ex.: 30,00'} />
          <TextField label="Valor original (R$, opcional)" value={originalText} onChange={setOriginalText}
            inputMode="decimal" placeholder="Ex.: 150,00" />
        </div>
        <div className="mt-4">
          <TextField label="Motivo" value={reason} onChange={setReason} rows={3} required
            placeholder="Por que este desconto especial está sendo pedido?" />
        </div>
        {(clients.error || professionals.error) && (
          <p className="text-muted text-sm mt-3">
            Não foi possível carregar clientes/profissionais para vincular; você ainda pode informar o ID do agendamento.
          </p>
        )}
        <button type="button" className="btn-gold mt-5 w-full sm:w-auto" disabled={busy === 'create'}
          onClick={() => void request()}>
          {busy === 'create' ? 'Registrando…' : 'Registrar solicitação'}
        </button>
      </GlassCard>

      {approvals.loading ? <Loading label="Carregando aprovações…" />
        : approvals.error ? <ErrorBox message={approvals.error} onRetry={approvals.reload} />
        : sorted.length ? (
          <div className="flex flex-col gap-3">
            {sorted.map((a) => (
              <GlassCard key={String(a.id)} className="!p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="font-semibold">{a.clientName || 'Cliente não informada'}
                    {a.professionalName && <span className="text-muted font-normal"> • com {a.professionalName}</span>}</p>
                  <StatusPill ok={a.status.toLowerCase().startsWith('approv') || a.status.toLowerCase() === 'aprovado'}
                    okText={approvalStatusLabel(a.status)} badText={approvalStatusLabel(a.status)} />
                </div>
                <p className="text-gold font-bold mt-1">{discountLabel(a.kind, a.value)}</p>
                <p className="text-muted text-sm mt-1">
                  {a.appointmentId !== null && <>Agendamento #{String(a.appointmentId)} • </>}
                  {a.originalCents !== null && <>original {money(a.originalCents)} </>}
                  {a.discountCents !== null && a.kind === 'percent' && <>• desconto {money(a.discountCents)} </>}
                  {a.finalCents !== null && <>• final {money(a.finalCents)} </>}
                  {a.createdAt && <>• pedido em {dateTime(a.createdAt)}</>}
                  {a.requestedByName && <> • por {a.requestedByName}</>}
                </p>
                {a.reason && <p className="text-sm mt-2">Motivo: {a.reason}</p>}
                {a.decisionReason && <p className="text-muted text-sm mt-1">Decisão: {a.decisionReason}</p>}
                {isPending(a) && (
                  <div className="flex gap-2 mt-3">
                    <button type="button" className="btn-gold !min-h-11 text-sm"
                      onClick={() => { setDecision({ item: a, kind: 'approve' }); setDecisionReason(''); }}>
                      <Check size={16} aria-hidden /> Aprovar
                    </button>
                    <button type="button" className="btn-ghost !min-h-11 text-sm"
                      onClick={() => { setDecision({ item: a, kind: 'reject' }); setDecisionReason(''); }}>
                      <X size={16} aria-hidden /> Recusar
                    </button>
                  </div>
                )}
              </GlassCard>
            ))}
          </div>
        ) : (
          <EmptyState title="Nenhuma solicitação de desconto"
            text="Quando um desconto especial for solicitado, ele aparece aqui para aprovação ou recusa com motivo." />
        )}

      {decision && (
        <ConfirmDialog
          title={decision.kind === 'approve' ? 'Aprovar desconto?' : 'Recusar desconto?'}
          danger={decision.kind === 'reject'} busy={busy === 'decide'}
          text={`${discountLabel(decision.item.kind, decision.item.value)} para ${decision.item.clientName || 'a cliente'}.`}
          confirmLabel={decision.kind === 'approve' ? 'Aprovar' : 'Recusar'}
          onClose={() => setDecision(null)} onConfirm={() => void decide()}>
          <div className="mt-4">
            <TextField label={decision.kind === 'reject' ? 'Motivo da recusa *' : 'Observação (opcional)'}
              value={decisionReason} onChange={setDecisionReason} rows={3}
              placeholder={decision.kind === 'reject' ? 'Explique por que o desconto foi recusado.' : 'Algo a registrar sobre a aprovação.'} />
          </div>
        </ConfirmDialog>
      )}
    </div>
  );
}

/* ---------- aniversariantes (admin) ---------- */

function BirthdayRow({ b }: { b: BirthdayClient }) {
  return (
    <GlassCard className="!p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="font-semibold flex items-center gap-2">
          <Cake size={18} className="text-gold" aria-hidden /> {b.name || 'Cliente'}
        </p>
        {b.daysUntil !== null && (
          <span className="text-gold text-sm font-bold">
            {b.daysUntil === 0 ? 'hoje!' : b.daysUntil === 1 ? 'amanhã' : `em ${b.daysUntil} dias`}
          </span>
        )}
      </div>
      <p className="text-muted text-sm mt-1">
        {(b.date || b.birthDate) && <>Aniversário: {dateOnly(b.date || b.birthDate)}</>}
        {b.turningAge !== null && <> • faz {b.turningAge} anos</>}
        {b.contact && <> • {b.contact}</>}
      </p>
      <p className="text-sm mt-2 flex flex-wrap gap-x-4 gap-y-1">
        <span>
          Consentimento:{' '}
          <strong className={b.consent ? 'text-gold' : ''}>
            {b.consent === null ? 'não informado' : b.consent ? 'autorizado' : 'sem autorização'}
          </strong>
        </span>
        <span>
          Mensagem:{' '}
          <strong>{b.messageStatus ? messageStatusLabel(b.messageStatus) : 'sem registro'}</strong>
        </span>
      </p>
      {b.consent === false && (
        <p className="text-muted text-sm mt-1">Sem autorização de comunicação — a automação não deve enviar mensagem promocional.</p>
      )}
    </GlassCard>
  );
}

export function BirthdaysPage({ navigate }: { navigate: Navigate }) {
  const data = useFetch(() => fetchBirthdays(30));
  return (
    <div className="anim-rise">
      <PageTitle title="Aniversariantes" subtitle="Quem celebra hoje e nos próximos 30 dias." />
      {data.loading ? <Loading label="Buscando aniversariantes…" />
        : data.error ? <ErrorBox message={data.error} onRetry={data.reload} />
        : data.data ? (
          <div className="flex flex-col gap-6">
            <section>
              <h3 className="text-lg font-bold mb-3">Hoje</h3>
              {data.data.today.length
                ? <div className="flex flex-col gap-3">{data.data.today.map((b, i) => <BirthdayRow key={String(b.id || i)} b={b} />)}</div>
                : <EmptyState title="Ninguém faz aniversário hoje" text="Confira abaixo quem celebra nos próximos dias." />}
            </section>
            <section>
              <h3 className="text-lg font-bold mb-3">Próximos 30 dias</h3>
              {data.data.upcoming.length
                ? <div className="flex flex-col gap-3">{data.data.upcoming.map((b, i) => <BirthdayRow key={String(b.id || i)} b={b} />)}</div>
                : <EmptyState title="Nenhum aniversário próximo" text="Nenhuma cliente com aniversário nos próximos 30 dias (ou sem data de nascimento cadastrada)." />}
            </section>
            <button type="button" className="btn-gold w-full sm:w-auto" onClick={() => navigate('mensagens')}>
              <MessageSquare size={18} aria-hidden /> Configurar mensagem e desconto de aniversário
            </button>
          </div>
        ) : null}
    </div>
  );
}

