import { useEffect, useState, type FormEvent } from 'react';
import { Camera, Construction, Download, Mail, MapPin, MessageCircle, Phone, ShieldCheck, Trash2, Upload } from 'lucide-react';
import {
  api, deleteMyAccount, downloadAdminBackup, downloadMyDataExport, restoreAdminBackup,
  type SalonSettings, type User,
} from '../lib/api';
import { useAuth } from '../lib/auth';
import { ACCENTS, DEFAULT_THEME, FONTS, WALLPAPERS, useTheme, type ThemePrefs } from '../lib/theme';
import { resizeImage } from '../lib/format';
import { Avatar, EmptyState, GlassCard, Notice, PageTitle, TextField } from '../components/ui';

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : 'Algo não saiu como esperado. Tente novamente.';
}

/* ---------------- Meu perfil ---------------- */
export function ProfilePage() {
  const { user, setUser } = useAuth();
  const [form, setForm] = useState({ name: '', phone: '', whatsapp: '', birthDate: '', avatarUrl: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [pass, setPass] = useState({ current: '', next: '', confirm: '' });
  const [passMsg, setPassMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  useEffect(() => {
    if (user) setForm({
      name: user.name ?? '', phone: user.phone ?? '', whatsapp: user.whatsapp ?? '',
      birthDate: (user.birthDate ?? '').slice(0, 10), avatarUrl: user.avatarUrl ?? '',
    });
  }, [user]);

  async function onPhoto(file: File | undefined) {
    if (!file) return;
    setError('');
    try {
      const dataUrl = await resizeImage(file, 384, 0.85);
      setForm((f) => ({ ...f, avatarUrl: dataUrl }));
    } catch (e) { setError(errMsg(e)); }
  }

  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError(''); setOk('');
    try {
      const r = await api<{ user: User }>('/api/auth/me', {
        method: 'PATCH',
        body: {
          name: form.name.trim(), phone: form.phone.trim() || null,
          whatsapp: form.whatsapp.trim() || null, birthDate: form.birthDate || null,
          avatarUrl: form.avatarUrl || null,
        },
      });
      setUser(r.user);
      setOk('Perfil atualizado com sucesso.');
    } catch (err) { setError(errMsg(err)); } finally { setBusy(false); }
  }

  async function changePassword(e: FormEvent) {
    e.preventDefault(); setPassMsg(null);
    if (pass.next.length < 6) { setPassMsg({ kind: 'error', text: 'A nova senha precisa ter pelo menos 6 caracteres.' }); return; }
    if (pass.next !== pass.confirm) { setPassMsg({ kind: 'error', text: 'As senhas não conferem.' }); return; }
    try {
      await api('/api/auth/change-password', { method: 'POST', body: { currentPassword: pass.current, newPassword: pass.next } });
      setPass({ current: '', next: '', confirm: '' });
      setPassMsg({ kind: 'success', text: 'Senha alterada com sucesso.' });
    } catch (err) { setPassMsg({ kind: 'error', text: errMsg(err) }); }
  }

  if (!user) return null;
  return (
    <div className="anim-rise max-w-2xl">
      <PageTitle title="Meu perfil" subtitle="Suas informações, do seu jeito." />
      <form onSubmit={submit} className="glass p-6 flex flex-col gap-4">
        {error && <Notice kind="error">{error}</Notice>}
        {ok && <Notice kind="success">{ok}</Notice>}
        <div className="flex items-center gap-4">
          <Avatar name={form.name || user.name} src={form.avatarUrl || null} size={88} />
          <div>
            <label htmlFor="profile-photo" className="btn-ghost cursor-pointer !min-h-11">
              <Camera size={18} aria-hidden /> Trocar foto
            </label>
            <input id="profile-photo" type="file" accept="image/*" className="sr-only"
              onChange={(e) => void onPhoto(e.target.files?.[0])} />
            <p className="text-muted text-sm mt-2">{user.email}</p>
          </div>
        </div>
        <div>
          <label className="field-label" htmlFor="profile-name">Nome</label>
          <input id="profile-name" className="input-glass" required autoComplete="name"
            value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </div>
        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label className="field-label" htmlFor="profile-phone">Telefone</label>
            <input id="profile-phone" className="input-glass" type="tel" autoComplete="tel"
              value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="(00) 00000-0000" />
          </div>
          <div>
            <label className="field-label" htmlFor="profile-whatsapp">WhatsApp</label>
            <input id="profile-whatsapp" className="input-glass" type="tel" autoComplete="tel"
              value={form.whatsapp} onChange={(e) => setForm({ ...form, whatsapp: e.target.value })} placeholder="(00) 00000-0000" />
          </div>
        </div>
        <div>
          <label className="field-label" htmlFor="profile-birth">Data de nascimento</label>
          <input id="profile-birth" className="input-glass" type="date" autoComplete="bday"
            value={form.birthDate} onChange={(e) => setForm({ ...form, birthDate: e.target.value })} />
        </div>
        <button type="submit" className="btn-gold" disabled={busy}>{busy ? 'Salvando…' : 'Salvar alterações'}</button>
      </form>

      <form onSubmit={changePassword} className="glass p-6 flex flex-col gap-4 mt-6" aria-label="Alterar senha">
        <h3 className="text-xl font-bold">Alterar senha</h3>
        {passMsg && <Notice kind={passMsg.kind}>{passMsg.text}</Notice>}
        <div>
          <label className="field-label" htmlFor="pass-current">Senha atual</label>
          <input id="pass-current" className="input-glass" type="password" autoComplete="current-password" required
            value={pass.current} onChange={(e) => setPass({ ...pass, current: e.target.value })} />
        </div>
        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label className="field-label" htmlFor="pass-next">Nova senha</label>
            <input id="pass-next" className="input-glass" type="password" autoComplete="new-password" required
              value={pass.next} onChange={(e) => setPass({ ...pass, next: e.target.value })} />
          </div>
          <div>
            <label className="field-label" htmlFor="pass-confirm">Confirmar nova senha</label>
            <input id="pass-confirm" className="input-glass" type="password" autoComplete="new-password" required
              value={pass.confirm} onChange={(e) => setPass({ ...pass, confirm: e.target.value })} />
          </div>
        </div>
        <button type="submit" className="btn-ghost self-start">Alterar senha</button>
      </form>
    </div>
  );
}

/* ---------------- Configurações / informações do salão ---------------- */
function asText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(', ');
  if (v && typeof v === 'object') {
    return Object.entries(v as Record<string, unknown>)
      .map(([k, val]) => `${k}: ${typeof val === 'string' ? val : JSON.stringify(val)}`).join('\n');
  }
  return '';
}


const WEEKDAY_NAMES = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
type OpeningHours = Record<string, { start: string; end: string } | null>;
function formatOpeningHours(v: unknown): string {
  if (!v || typeof v !== 'object') return '';
  const oh = v as OpeningHours;
  return WEEKDAY_NAMES.map((name, i) => {
    const d = oh[String(i)];
    return d ? `${name}: ${d.start} às ${d.end}` : `${name}: fechado`;
  }).join('\n');
}
function normalizeOpeningHours(v: unknown): OpeningHours {
  const out: OpeningHours = {};
  const src = (v && typeof v === 'object') ? v as OpeningHours : {};
  for (let i = 0; i < 7; i++) {
    const d = src[String(i)];
    out[String(i)] = d && d.start && d.end ? { start: d.start, end: d.end } : (i === 0 ? null : { start: '09:00', end: '19:00' });
  }
  return out;
}

export function SalonInfo({ salon }: { salon: SalonSettings }) {
  const rows: [string, string][] = [
    ['Endereço', salon.address ?? ''], ['Telefone', salon.phone ?? ''],
    ['WhatsApp', salon.whatsapp ?? ''], ['E-mail', salon.email ?? ''],
    ['Horários de funcionamento', formatOpeningHours(salon.openingHours)],
    ['Formas de pagamento', asText(salon.paymentMethods)],
    ['Política de cancelamento', salon.cancellationPolicy ?? ''],
    ['Política de atraso', salon.latePolicy ?? ''],
    ['Tolerância de atraso', salon.toleranceMinutes != null ? `${salon.toleranceMinutes} minutos` : ''],
  ].filter((row): row is [string, string] => Boolean(row[1]?.trim()));
  if (!rows.length) {
    return <EmptyState title="Informações em breve" text="O salão ainda não publicou suas informações de contato e funcionamento." />;
  }
  return (
    <GlassCard>
      <dl className="flex flex-col gap-4">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-gold text-sm font-semibold uppercase tracking-wide">{label}</dt>
            <dd className="mt-0.5 whitespace-pre-line">{value}</dd>
          </div>
        ))}
      </dl>
    </GlassCard>
  );
}

import { CancellationPolicySection } from '../components/CancellationFee';

export function SettingsPage() {
  const { user, salon, reloadSalon } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [form, setForm] = useState({
    salonName: '', address: '', phone: '', whatsapp: '', email: '',
    cancellationPolicy: '', latePolicy: '', toleranceMinutes: '', paymentMethods: '',
    cancelMinHours: '2', rescheduleMinHours: '2', slotStepMinutes: '30',
    bookingAdvanceDays: '60', minBookingLeadMinutes: '60', autoConfirm: false,
  });
  const [hours, setHours] = useState<OpeningHours>(() => normalizeOpeningHours(null));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  useEffect(() => {
    setForm({
      salonName: salon.salonName ?? '', address: salon.address ?? '', phone: salon.phone ?? '',
      whatsapp: salon.whatsapp ?? '', email: salon.email ?? '',
      cancellationPolicy: salon.cancellationPolicy ?? '',
      cancelMinHours: String(salon.cancelMinHours ?? 2),
      rescheduleMinHours: String(salon.rescheduleMinHours ?? 2),
      slotStepMinutes: String(salon.slotStepMinutes ?? 30),
      bookingAdvanceDays: String(salon.bookingAdvanceDays ?? 60),
      minBookingLeadMinutes: String(salon.minBookingLeadMinutes ?? 60),
      autoConfirm: salon.autoConfirm ?? false,
      latePolicy: salon.latePolicy ?? '',
      toleranceMinutes: salon.toleranceMinutes != null ? String(salon.toleranceMinutes) : '',
      paymentMethods: asText(salon.paymentMethods),
    });
    setHours(normalizeOpeningHours(salon.openingHours));
  }, [salon]);

  if (!isAdmin) {
    return (
      <div className="anim-rise max-w-2xl">
        <PageTitle title="Configurações" subtitle="Informações do seu salão." />
        <SalonInfo salon={salon} />
        <p className="text-muted text-sm mt-4">
          Para mudar sua foto, dados ou senha, use <strong>Meu perfil</strong>. Para deixar o app com a sua cara, use <strong>Personalização</strong>.
        </p>
        <PrivacySection />
      </div>
    );
  }

  const field = (label: string, key: Exclude<keyof typeof form, 'autoConfirm'>, opts: { area?: boolean; type?: string; hint?: string } = {}) => (
    <div>
      <label className="field-label" htmlFor={`set-${key}`}>{label}</label>
      {opts.area
        ? <textarea id={`set-${key}`} className="input-glass" rows={3} value={form[key]}
            onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
        : <input id={`set-${key}`} className="input-glass" type={opts.type ?? 'text'} value={form[key]}
            onChange={(e) => setForm({ ...form, [key]: e.target.value })} />}
      {opts.hint && <p className="text-muted text-xs mt-1">{opts.hint}</p>}
    </div>
  );

  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setMsg(null);
    try {
      await api('/api/admin/settings', {
        method: 'PUT',
        body: {
          salonName: form.salonName.trim(), address: form.address.trim() || null,
          phone: form.phone.trim() || null, whatsapp: form.whatsapp.trim() || null,
          email: form.email.trim() || null, openingHours: hours,
          cancelMinHours: Number(form.cancelMinHours), rescheduleMinHours: Number(form.rescheduleMinHours),
          slotStepMinutes: Number(form.slotStepMinutes), bookingAdvanceDays: Number(form.bookingAdvanceDays),
          minBookingLeadMinutes: Number(form.minBookingLeadMinutes), autoConfirm: form.autoConfirm,
          cancellationPolicy: form.cancellationPolicy.trim() || null,
          latePolicy: form.latePolicy.trim() || null,
          toleranceMinutes: form.toleranceMinutes ? Number(form.toleranceMinutes) : null,
          paymentMethods: form.paymentMethods.split(',').map((s) => s.trim()).filter(Boolean),
        },
      });
      await reloadSalon();
      setMsg({ kind: 'success', text: 'Configurações do salão salvas.' });
    } catch (err) { setMsg({ kind: 'error', text: errMsg(err) }); } finally { setBusy(false); }
  }

  return (
    <div className="anim-rise max-w-2xl">
      <PageTitle title="Configurações do salão" subtitle="Nome, horários e políticas exibidos para as clientes." />
      <form onSubmit={submit} className="glass p-6 flex flex-col gap-4">
        {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
        {field('Nome do salão', 'salonName')}
        {field('Endereço', 'address')}
        <div className="grid sm:grid-cols-2 gap-4">
          {field('Telefone', 'phone', { type: 'tel' })}
          {field('WhatsApp', 'whatsapp', { type: 'tel' })}
        </div>
        {field('E-mail', 'email', { type: 'email' })}
        <div>
          <span className="field-label">Horários de funcionamento</span>
          <div className="flex flex-col gap-2">
            {WEEKDAY_NAMES.map((name, i) => {
              const d = hours[String(i)];
              return (
                <div key={name} className="flex items-center gap-2 flex-wrap">
                  <label className="flex items-center gap-2 min-w-28">
                    <input type="checkbox" checked={Boolean(d)} className="accent-[#C5A15B] w-5 h-5"
                      onChange={(e) => setHours({ ...hours, [String(i)]: e.target.checked ? { start: '09:00', end: '19:00' } : null })} />
                    <span>{name}</span>
                  </label>
                  {d ? (<>
                    <input type="time" className="input-glass !w-auto" value={d.start}
                      onChange={(e) => setHours({ ...hours, [String(i)]: { ...d, start: e.target.value } })} />
                    <span className="text-muted">às</span>
                    <input type="time" className="input-glass !w-auto" value={d.end}
                      onChange={(e) => setHours({ ...hours, [String(i)]: { ...d, end: e.target.value } })} />
                  </>) : <span className="text-muted text-sm">Fechado</span>}
                </div>
              );
            })}
          </div>
          <p className="text-muted text-xs mt-1">A agenda online só oferece horários dentro do funcionamento e da grade de cada profissional.</p>
        </div>
        <div className="grid sm:grid-cols-2 gap-4">
          {field('Cancelamento: antecedência mínima (horas)', 'cancelMinHours', { type: 'number' })}
          {field('Remarcação: antecedência mínima (horas)', 'rescheduleMinHours', { type: 'number' })}
          {field('Intervalo entre horários ofertados (min)', 'slotStepMinutes', { type: 'number' })}
          {field('Antecedência mínima p/ agendar (min)', 'minBookingLeadMinutes', { type: 'number' })}
          {field('Janela máxima de agendamento (dias)', 'bookingAdvanceDays', { type: 'number' })}
          <label className="flex items-center gap-2 self-end pb-2">
            <input type="checkbox" checked={form.autoConfirm} className="accent-[#C5A15B] w-5 h-5"
              onChange={(e) => setForm({ ...form, autoConfirm: e.target.checked })} />
            <span>Confirmar agendamentos automaticamente</span>
          </label>
        </div>
        {field('Política de cancelamento', 'cancellationPolicy', { area: true })}
        {field('Política de atraso', 'latePolicy', { area: true })}
        {field('Tolerância de atraso (minutos)', 'toleranceMinutes', { type: 'number' })}
        {field('Formas de pagamento', 'paymentMethods', { hint: 'Separe por vírgulas. Ex.: Pix, Cartão de crédito, Dinheiro.' })}
        <button type="submit" className="btn-gold" disabled={busy}>{busy ? 'Salvando…' : 'Salvar configurações'}</button>
      </form>
      {isAdmin && <CancellationPolicySection />}
      <PrivacySection />
    </div>
  );
}

/* ---------------- Ajuda ---------------- */
export function HelpPage() {
  const { salon, salonName } = useAuth();
  const digits = (salon.whatsapp ?? '').replace(/\D/g, '');
  return (
    <div className="anim-rise max-w-2xl">
      <PageTitle title="Ajuda" subtitle={`Fale com o ${salonName} — estamos aqui para você.`} />
      <div className="flex flex-col gap-4">
        {digits && (
          <a className="glass glass-hover p-5 flex items-center gap-4" target="_blank" rel="noreferrer"
            href={`https://wa.me/${digits.startsWith('55') ? digits : `55${digits}`}`}>
            <MessageCircle className="text-gold" size={26} aria-hidden />
            <span><strong className="block">WhatsApp do salão</strong><span className="text-muted">{salon.whatsapp}</span></span>
          </a>
        )}
        {salon.phone && (
          <a className="glass glass-hover p-5 flex items-center gap-4" href={`tel:${salon.phone.replace(/[^\d+]/g, '')}`}>
            <Phone className="text-gold" size={26} aria-hidden />
            <span><strong className="block">Telefone</strong><span className="text-muted">{salon.phone}</span></span>
          </a>
        )}
        {salon.email && (
          <a className="glass glass-hover p-5 flex items-center gap-4" href={`mailto:${salon.email}`}>
            <Mail className="text-gold" size={26} aria-hidden />
            <span><strong className="block">E-mail</strong><span className="text-muted">{salon.email}</span></span>
          </a>
        )}
        {salon.address && (
          <GlassCard className="flex items-center gap-4">
            <MapPin className="text-gold shrink-0" size={26} aria-hidden />
            <span><strong className="block">Onde estamos</strong><span className="text-muted">{salon.address}</span></span>
          </GlassCard>
        )}
        {!digits && !salon.phone && !salon.email && !salon.address && (
          <EmptyState title="Contatos em breve" text="O salão ainda não publicou os canais de atendimento. Tente novamente mais tarde." />
        )}
        {(salon.cancellationPolicy || salon.latePolicy) && (
          <GlassCard>
            <h3 className="font-bold text-lg mb-2">Nossas políticas</h3>
            {salon.cancellationPolicy && <p className="text-muted"><strong>Cancelamento:</strong> {salon.cancellationPolicy}</p>}
            {salon.latePolicy && <p className="text-muted mt-2"><strong>Atrasos:</strong> {salon.latePolicy}</p>}
          </GlassCard>
        )}
      </div>
    </div>
  );
}

/* ---------------- Personalização ---------------- */
export function PersonalizationPage() {
  const { user } = useAuth();
  const { theme, preview, save, restoreDefault } = useTheme();
  const [draft, setDraft] = useState<ThemePrefs>(theme);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success' | 'info'; text: string } | null>(null);
  const isAdmin = user?.role === 'admin';

  useEffect(() => { setDraft(theme); }, [theme]);

  const update = (patch: Partial<ThemePrefs>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    preview(next); // pré-visualização ao vivo
  };

  async function onWallpaper(file: File | undefined) {
    if (!file) return;
    try {
      const dataUrl = await resizeImage(file, 1280, 0.8);
      update({ wallpaper: dataUrl });
    } catch (e) { setMsg({ kind: 'error', text: errMsg(e) }); }
  }

  async function run(action: () => Promise<void>, success: string) {
    setBusy(true); setMsg(null);
    try { await action(); setMsg({ kind: 'success', text: success }); }
    catch (e) { setMsg({ kind: 'error', text: errMsg(e) }); }
    finally { setBusy(false); }
  }

  const slider = (label: string, key: 'fontSize' | 'glassOpacity' | 'blur' | 'radius',
    min: number, max: number, step: number, format: (v: number) => string) => (
    <div>
      <label className="field-label" htmlFor={`pers-${key}`}>{label}: {format(draft[key])}</label>
      <input id={`pers-${key}`} type="range" min={min} max={max} step={step} value={draft[key]}
        onChange={(e) => update({ [key]: Number(e.target.value) } as Partial<ThemePrefs>)} />
    </div>
  );

  return (
    <div className="anim-rise max-w-3xl">
      <PageTitle title="Personalização" subtitle="Deixe o app com a sua cara — a pré-visualização é ao vivo." />
      <div className="flex flex-col gap-6">
        {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}

        <GlassCard>
          <h3 className="font-bold text-lg mb-3">Tema</h3>
          <div className="flex gap-3" role="group" aria-label="Tema claro ou escuro">
            {(['dark', 'light'] as const).map((m) => (
              <button key={m} type="button" aria-pressed={draft.mode === m}
                className={draft.mode === m ? 'btn-gold flex-1' : 'btn-ghost flex-1'}
                onClick={() => {
                  const preset = WALLPAPERS.find((w) => w.id === draft.wallpaper);
                  update({
                    mode: m,
                    ...(preset && Boolean(preset.light) !== (m === 'light')
                      ? { wallpaper: m === 'light' ? 'champagne' : 'ondas' } : {}),
                  });
                }}>
                {m === 'dark' ? 'Escuro luxo' : 'Claro champagne'}
              </button>
            ))}
          </div>
        </GlassCard>

        <GlassCard>
          <h3 className="font-bold text-lg mb-3">Papel de parede</h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {WALLPAPERS.map((w) => (
              <button key={w.id} type="button" aria-pressed={draft.wallpaper === w.id}
                className="rounded-2xl h-20 border-2 cursor-pointer relative overflow-hidden"
                style={{ background: w.css, backgroundSize: 'cover', borderColor: draft.wallpaper === w.id ? 'var(--accent)' : 'transparent' }}
                onClick={() => update({ wallpaper: w.id, ...(w.light ? { mode: 'light' as const } : {}) })}>
                <span className="absolute bottom-1 left-2 text-xs font-semibold" style={{ color: w.light ? '#4a3a18' : '#f4eee5' }}>{w.label}</span>
              </button>
            ))}
          </div>
          <label htmlFor="pers-wallpaper-upload" className="btn-ghost mt-4 cursor-pointer">
            <Camera size={18} aria-hidden /> Usar imagem da minha galeria
          </label>
          <input id="pers-wallpaper-upload" type="file" accept="image/*" className="sr-only"
            onChange={(e) => void onWallpaper(e.target.files?.[0])} />
          {draft.wallpaper.startsWith('data:') && <p className="text-gold text-sm mt-2">Imagem personalizada aplicada.</p>}
        </GlassCard>

        <GlassCard>
          <h3 className="font-bold text-lg mb-3">Cor de destaque</h3>
          <div className="flex flex-wrap gap-3" role="group" aria-label="Cor de destaque">
            {ACCENTS.map((c) => (
              <button key={c} type="button" aria-label={`Cor ${c}`} aria-pressed={draft.accent === c}
                className="w-11 h-11 rounded-full cursor-pointer border-2"
                style={{ background: `linear-gradient(135deg, ${c}, #171717)`, borderColor: draft.accent === c ? '#f4eee5' : 'transparent', boxShadow: draft.accent === c ? `0 0 0 2px ${c}` : undefined }}
                onClick={() => update({ accent: c })} />
            ))}
          </div>
          <div className="grid sm:grid-cols-2 gap-4 mt-5">
            <div>
              <label className="field-label" htmlFor="pers-font">Fonte</label>
              <select id="pers-font" className="input-glass" value={draft.font}
                onChange={(e) => update({ font: e.target.value })}>
                {FONTS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
              </select>
            </div>
            {slider('Tamanho da letra', 'fontSize', 14, 20, 1, (v) => `${v}px`)}
          </div>
        </GlassCard>

        <GlassCard>
          <h3 className="font-bold text-lg mb-3">Vidro e formas</h3>
          <div className="grid sm:grid-cols-3 gap-4">
            {slider('Transparência do vidro', 'glassOpacity', 0.15, 0.85, 0.05, (v) => `${Math.round(v * 100)}%`)}
            {slider('Intensidade do desfoque', 'blur', 0, 40, 2, (v) => `${v}px`)}
            {slider('Arredondamento', 'radius', 6, 36, 2, (v) => `${v}px`)}
          </div>
          <div className="glass p-5 mt-4 text-center">
            <p className="font-display text-lg">Pré-visualização</p>
            <p className="text-muted text-sm">Assim ficarão os cartões do seu app.</p>
            <span className="btn-gold mt-3 !min-h-11 pointer-events-none" aria-hidden>Botão de destaque</span>
          </div>
        </GlassCard>

        <div className="flex flex-col sm:flex-row gap-3">
          <button type="button" className="btn-gold flex-1" disabled={busy}
            onClick={() => void run(() => save(draft), 'Personalização salva na sua conta.')}>
            Salvar minha personalização
          </button>
          <button type="button" className="btn-ghost flex-1" disabled={busy}
            onClick={() => void run(async () => { await restoreDefault(); setDraft({ ...DEFAULT_THEME }); },
              'Padrão Black & Gold restaurado.')}>
            Restaurar padrão
          </button>
        </div>

        {isAdmin && (
          <GlassCard>
            <h3 className="font-bold text-lg mb-1">Identidade oficial do salão</h3>
            <p className="text-muted text-sm mb-4">
              O tema oficial é o que clientes sem personalização própria veem. A preferência de cada cliente sempre vem primeiro.
            </p>
            <div className="flex flex-col sm:flex-row gap-3">
              <button type="button" className="btn-gold flex-1" disabled={busy}
                onClick={() => void run(async () => {
                  await api('/api/admin/theme', { method: 'PUT', body: { theme: draft } });
                }, 'Tema oficial do salão atualizado.')}>
                Definir como tema oficial do salão
              </button>
              <button type="button" className="btn-ghost flex-1" disabled={busy}
                onClick={() => void run(async () => {
                  await api('/api/admin/theme/reset', { method: 'POST' });
                }, 'Identidade oficial Black & Gold restaurada.')}>
                Restaurar identidade oficial
              </button>
            </div>
          </GlassCard>
        )}
      </div>
    </div>
  );
}

/* ---------------- Módulo em implantação ---------------- */
export function PlaceholderPage({ title, description }: { title: string; description: string }) {
  return (
    <div className="anim-rise max-w-2xl">
      <PageTitle title={title} />
      <GlassCard className="text-center !p-10">
        <Construction className="mx-auto mb-4 text-gold" size={44} aria-hidden />
        <h3 className="text-xl font-bold">Módulo em implantação</h3>
        <p className="text-muted mt-2 max-w-md mx-auto">{description}</p>
        <p className="text-muted text-sm mt-4">
          Estamos preparando esta parte com o mesmo capricho do restante do app. Assim que estiver pronta, ela aparecerá aqui — sem atalhos que não funcionam.
        </p>
      </GlassCard>
    </div>
  );
}

/* ---------------- Privacidade e meus dados (LGPD) ---------------- */

/**
 * Direitos da titular sobre a PRÓPRIA conta: exportar os dados (JSON) e
 * excluir a conta (senha + confirmação textual, conforme a API).
 */
export function PrivacySection() {
  const { logout } = useAuth();
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const canDelete = password.length > 0 && confirmation === 'EXCLUIR MINHA CONTA' && !busy;

  async function exportData() {
    setBusy('export'); setMsg(null);
    try {
      await downloadMyDataExport(password);
      setMsg({ kind: 'success', text: 'Arquivo com os seus dados gerado. Confira a pasta de downloads do aparelho.' });
    } catch (e) { setMsg({ kind: 'error', text: errMsg(e) }); } finally { setBusy(''); }
  }

  async function deleteAccount() {
    if (!canDelete) return;
    setBusy('delete'); setMsg(null);
    try {
      const r = await deleteMyAccount(password, confirmation);
      setMsg({ kind: 'success', text: r.message || 'Conta excluída. Você será desconectada.' });
      window.setTimeout(() => void logout(), 1600);
    } catch (e) { setMsg({ kind: 'error', text: errMsg(e) }); setBusy(''); }
  }

  return (
    <GlassCard className="mt-6">
      <h3 className="text-lg font-bold flex items-center gap-2">
        <ShieldCheck className="text-gold" size={20} aria-hidden /> Privacidade e meus dados
      </h3>
      <p className="text-muted text-sm mt-1">
        Você pode baixar uma cópia dos seus dados ou excluir a sua conta. A exclusão anonimiza
        o seu cadastro e encerra o acesso; registros financeiros e documentos assinados são
        preservados sem o seu cadastro, conforme a política de retenção.
      </p>
      {msg && <div className="mt-4"><Notice kind={msg.kind}>{msg.text}</Notice></div>}
      <div className="mt-4 max-w-sm">
        <TextField label="Sua senha (para exportar)" type="password" autoComplete="current-password"
          value={password} onChange={setPassword} />
      </div>
      <button type="button" className="btn-ghost mt-4" disabled={Boolean(busy) || !password} onClick={() => void exportData()}>
        <Download size={17} aria-hidden /> {busy === 'export' ? 'Gerando arquivo…' : 'Baixar meus dados (JSON)'}
      </button>
      <hr className="gold-line my-5" />
      <h4 className="font-bold" style={{ color: 'var(--danger)' }}>Excluir minha conta</h4>
      <p className="text-muted text-sm mt-1">
        Para confirmar, informe a sua senha e digite <strong>EXCLUIR MINHA CONTA</strong> exatamente assim.
      </p>
      <div className="grid sm:grid-cols-2 gap-4 mt-4">
        <TextField label="Sua senha" type="password" autoComplete="current-password"
          value={password} onChange={setPassword} />
        <TextField label="Confirmação" value={confirmation} onChange={setConfirmation}
          placeholder="EXCLUIR MINHA CONTA" />
      </div>
      <button type="button" className="btn-ghost mt-4" disabled={!canDelete}
        style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }}
        onClick={() => void deleteAccount()}>
        <Trash2 size={17} aria-hidden /> {busy === 'delete' ? 'Excluindo…' : 'Excluir minha conta'}
      </button>
    </GlassCard>
  );
}

/* ---------------- Backup (somente admin) ---------------- */

/**
 * Backup completo versionado (JSON com manifesto/checksum) e restauração
 * somente em banco novo/vazio — nunca por cima dos dados atuais.
 */
export function BackupPage() {
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [backup, setBackup] = useState<unknown>(null);
  const [backupInfo, setBackupInfo] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const canRestore = Boolean(backup) && password.length > 0 && confirmation === 'RESTAURAR' && !busy;

  async function download() {
    setBusy('download'); setMsg(null);
    try {
      await downloadAdminBackup(password);
      setMsg({ kind: 'success', text: 'Backup gerado. Guarde o arquivo em local seguro, fora deste aparelho.' });
    } catch (e) { setMsg({ kind: 'error', text: errMsg(e) }); } finally { setBusy(''); }
  }

  async function onFile(file: File | undefined) {
    setBackup(null); setBackupInfo(''); setMsg(null);
    if (!file) return;
    try {
      const parsed: unknown = JSON.parse(await file.text());
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('O arquivo não parece um backup do Erides Souza Estúdio (JSON inválido).');
      }
      const rec = parsed as Record<string, unknown>;
      const manifest = (rec['manifest'] && typeof rec['manifest'] === 'object'
        ? rec['manifest'] : {}) as Record<string, unknown>;
      const totalRows = typeof manifest['totalRows'] === 'number' ? manifest['totalRows'] : null;
      const generatedAt = typeof rec['generatedAt'] === 'string' ? rec['generatedAt'] : '';
      setBackup(parsed);
      setBackupInfo([
        file.name,
        generatedAt ? `gerado em ${new Date(generatedAt).toLocaleString('pt-BR')}` : '',
        totalRows !== null ? `${totalRows} registro(s) no manifesto` : '',
      ].filter(Boolean).join(' • '));
    } catch (e) {
      setMsg({ kind: 'error', text: e instanceof Error ? e.message : 'Não foi possível ler o arquivo.' });
    }
  }

  async function restore() {
    if (!canRestore) return;
    setBusy('restore'); setMsg(null);
    try {
      const r = await restoreAdminBackup(backup, password);
      setMsg({ kind: 'success', text: r.message || 'Backup restaurado. Faça login de novo.' });
      setBackup(null); setBackupInfo(''); setPassword(''); setConfirmation('');
    } catch (e) { setMsg({ kind: 'error', text: errMsg(e) }); } finally { setBusy(''); }
  }

  return (
    <div className="anim-rise max-w-2xl">
      <PageTitle title="Backup"
        subtitle="Cópia de segurança completa dos dados do salão, com manifesto e checksum." />
      {msg && <div className="mb-4"><Notice kind={msg.kind}>{msg.text}</Notice></div>}
      <div className="flex flex-col gap-5">
        <GlassCard>
          <h3 className="text-lg font-bold">Baixar backup</h3>
          <p className="text-muted text-sm mt-1">
            Arquivo JSON versionado com os dados do salão (sem senhas, sessões ou tokens).
            Guarde fora do servidor e teste a restauração em um banco descartável.
          </p>
          <div className="mt-4 max-w-sm">
            <TextField label="Sua senha de administradora" type="password" autoComplete="current-password"
              value={password} onChange={setPassword} />
          </div>
          <button type="button" className="btn-gold mt-4" disabled={Boolean(busy) || !password} onClick={() => void download()}>
            <Download size={17} aria-hidden /> {busy === 'download' ? 'Gerando backup…' : 'Baixar backup completo'}
          </button>
        </GlassCard>

        <GlassCard>
          <h3 className="text-lg font-bold">Restaurar backup</h3>
          <p className="text-muted text-sm mt-1">
            A restauração só funciona em um banco <strong>novo e vazio</strong> — ela nunca
            sobrescreve os dados atuais e é recusada se já houver dados reais. A sua senha de
            administradora é mantida; as demais contas precisarão redefinir a senha.
          </p>
          <div className="mt-4">
            <label htmlFor="backup-file" className="btn-ghost cursor-pointer !min-h-11">
              <Upload size={17} aria-hidden /> Escolher arquivo de backup
            </label>
            <input id="backup-file" type="file" accept="application/json,.json" className="sr-only"
              onChange={(e) => void onFile(e.target.files?.[0])} />
            {backupInfo && <p className="text-muted text-sm mt-2" role="status">{backupInfo}</p>}
          </div>
          <div className="grid sm:grid-cols-2 gap-4 mt-4">
            <TextField label="Sua senha de administradora" type="password" autoComplete="current-password"
              value={password} onChange={setPassword} />
            <TextField label="Confirmação (digite RESTAURAR)" value={confirmation}
              onChange={setConfirmation} placeholder="RESTAURAR" />
          </div>
          <button type="button" className="btn-gold mt-4" disabled={!canRestore} onClick={() => void restore()}>
            {busy === 'restore' ? 'Restaurando…' : 'Restaurar neste banco'}
          </button>
        </GlassCard>
      </div>
    </div>
  );
}
