import { useEffect, useState, type FormEvent } from 'react';
import { Save } from 'lucide-react';
import { fetchMyProfile, patchMyProfile, type ClientRecord } from '../lib/api';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import {
  UF_LIST, errMsg, isValidCep, isValidCpf, isValidEmail, isValidPhone,
  maskCep, maskCpf, maskPhone, onlyDigits,
} from '../lib/format';
import {
  ErrorBox, GlassCard, Loading, Notice, PageTitle, PhotoInput, SelectField, TextField, Toggle,
} from '../components/ui';
import { MyAuthorizationsSection } from '../components/Consents';

export interface ClientFormState {
  name: string; birthDate: string; phone: string; whatsapp: string; email: string;
  cpf: string; rg: string; address: string; cep: string; city: string; state: string;
  occupation: string; referredBy: string; preferencesText: string; notes: string;
  avatarUrl: string | null; isActive: boolean;
}

export function clientToForm(c: ClientRecord): ClientFormState {
  return {
    name: c.name, birthDate: c.birthDate, phone: maskPhone(c.phone), whatsapp: maskPhone(c.whatsapp),
    email: c.email, cpf: maskCpf(c.cpf), rg: c.rg, address: c.address, cep: maskCep(c.cep),
    city: c.city, state: c.state.toUpperCase(), occupation: c.occupation, referredBy: c.referredBy,
    preferencesText: c.preferencesText, notes: c.notes, avatarUrl: c.avatarUrl, isActive: c.isActive,
  };
}

export const emptyClientForm: ClientFormState = {
  name: '', birthDate: '', phone: '', whatsapp: '', email: '', cpf: '', rg: '', address: '',
  cep: '', city: '', state: '', occupation: '', referredBy: '', preferencesText: '', notes: '',
  avatarUrl: null, isActive: true,
};

/** Validação amigável no cliente, espelhando o backend. Retorna erros por campo. */
export function validateClientForm(f: ClientFormState, opts: { emailRequired?: boolean } = {}): Record<string, string> {
  const errors: Record<string, string> = {};
  if (f.name.trim().length < 2) errors['name'] = 'Informe o nome completo.';
  if (f.email.trim()) {
    if (!isValidEmail(f.email)) errors['email'] = 'E-mail inválido. Confira e tente de novo.';
  } else if (opts.emailRequired) errors['email'] = 'Informe o e-mail.';
  if (f.phone.trim() && !isValidPhone(f.phone)) errors['phone'] = 'Telefone incompleto: use DDD + número.';
  if (f.whatsapp.trim() && !isValidPhone(f.whatsapp)) errors['whatsapp'] = 'WhatsApp incompleto: use DDD + número.';
  if (f.cpf.trim() && !isValidCpf(f.cpf)) errors['cpf'] = 'CPF inválido. Confira os números.';
  if (f.cep.trim() && !isValidCep(f.cep)) errors['cep'] = 'CEP incompleto: são 8 números.';
  if (f.birthDate) {
    const d = new Date(`${f.birthDate}T12:00:00`);
    if (Number.isNaN(d.getTime()) || d.getTime() > Date.now()) errors['birthDate'] = 'Data de nascimento inválida.';
  }
  if (f.state && !UF_LIST.includes(f.state)) errors['state'] = 'UF inválida.';
  return errors;
}

/** Payload da ficha; preserva o formato de `preferences` que o backend usa. */
export function clientFormToPayload(
  f: ClientFormState,
  opts: { includeAvatar?: boolean; includeActive?: boolean; originalPreferences?: unknown } = {},
): Record<string, unknown> {
  const orNull = (v: string) => (v.trim() ? v.trim() : null);
  const prefsText = f.preferencesText.trim();
  const preferences = typeof opts.originalPreferences === 'string'
    ? (prefsText || null)
    : { ...(opts.originalPreferences && typeof opts.originalPreferences === 'object'
        ? (opts.originalPreferences as Record<string, unknown>) : {}),
        ...(prefsText ? { notes: prefsText } : {}) };
  const payload: Record<string, unknown> = {
    name: f.name.trim(),
    birthDate: f.birthDate || null,
    phone: orNull(f.phone),
    whatsapp: orNull(f.whatsapp),
    email: orNull(f.email),
    cpf: f.cpf.trim() ? onlyDigits(f.cpf) : null,
    rg: orNull(f.rg),
    address: orNull(f.address),
    cep: f.cep.trim() ? onlyDigits(f.cep) : null,
    city: orNull(f.city),
    state: orNull(f.state),
    occupation: orNull(f.occupation),
    referredBy: orNull(f.referredBy),
    preferences,
    notes: orNull(f.notes),
  };
  if (opts.includeAvatar) payload['avatarUrl'] = f.avatarUrl;
  if (opts.includeActive) payload['isActive'] = f.isActive;
  return payload;
}

/** Campos da ficha completa — reusados no perfil da cliente e no admin. */
export function ClientFormFields({ form, setForm, errors, showPhoto = false, showActive = false, showNotes = true, emailHint }: {
  form: ClientFormState;
  setForm: (f: ClientFormState) => void;
  errors: Record<string, string>;
  showPhoto?: boolean;
  showActive?: boolean;
  showNotes?: boolean;
  emailHint?: string;
}) {
  const set = (patch: Partial<ClientFormState>) => setForm({ ...form, ...patch });
  return (
    <div className="flex flex-col gap-4">
      {showPhoto && (
        <PhotoInput name={form.name} src={form.avatarUrl} label="Foto de perfil"
          onChange={(avatarUrl) => set({ avatarUrl })} />
      )}
      <TextField label="Nome completo" required autoComplete="name" value={form.name}
        error={errors['name']} onChange={(name) => set({ name })} placeholder="Seu nome" />
      <div className="grid sm:grid-cols-2 gap-4">
        <TextField label="Data de nascimento" type="date" autoComplete="bday" value={form.birthDate}
          error={errors['birthDate']} onChange={(birthDate) => set({ birthDate })} />
        <TextField label="E-mail" type="email" inputMode="email" autoComplete="email" value={form.email}
          error={errors['email']} hint={emailHint} onChange={(email) => set({ email })}
          placeholder="voce@exemplo.com" />
      </div>
      <div className="grid sm:grid-cols-2 gap-4">
        <TextField label="Telefone" type="tel" inputMode="tel" autoComplete="tel" value={form.phone}
          error={errors['phone']} onChange={(v) => set({ phone: maskPhone(v) })} placeholder="(00) 00000-0000" />
        <TextField label="WhatsApp" type="tel" inputMode="tel" autoComplete="tel" value={form.whatsapp}
          error={errors['whatsapp']} onChange={(v) => set({ whatsapp: maskPhone(v) })} placeholder="(00) 00000-0000" />
      </div>
      <div className="grid sm:grid-cols-2 gap-4">
        <TextField label="CPF" inputMode="numeric" value={form.cpf} error={errors['cpf']}
          onChange={(v) => set({ cpf: maskCpf(v) })} placeholder="000.000.000-00" />
        <TextField label="RG" value={form.rg} onChange={(rg) => set({ rg })} placeholder="Opcional" />
      </div>
      <TextField label="Endereço" autoComplete="street-address" value={form.address}
        onChange={(address) => set({ address })} placeholder="Rua, número, bairro, complemento" />
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
        <TextField label="CEP" inputMode="numeric" autoComplete="postal-code" value={form.cep}
          error={errors['cep']} onChange={(v) => set({ cep: maskCep(v) })} placeholder="00000-000" />
        <TextField label="Cidade" autoComplete="address-level2" value={form.city}
          onChange={(city) => set({ city })} />
        <SelectField label="UF" value={form.state} error={errors['state']}
          onChange={(state) => set({ state })}
          options={[{ value: '', label: '—' }, ...UF_LIST.map((uf) => ({ value: uf, label: uf }))]} />
      </div>
      <div className="grid sm:grid-cols-2 gap-4">
        <TextField label="Profissão" value={form.occupation} onChange={(occupation) => set({ occupation })} />
        <TextField label="Quem indicou você?" value={form.referredBy} onChange={(referredBy) => set({ referredBy })} />
      </div>
      <TextField label="Suas preferências" rows={3} value={form.preferencesText}
        onChange={(preferencesText) => set({ preferencesText })}
        placeholder="Ex.: prefiro horários pela manhã, gosto de esmalte nude, café sem açúcar…" />
      {showNotes && (
        <TextField label="Observações" rows={2} value={form.notes}
          onChange={(notes) => set({ notes })} placeholder="Algo que o salão deve saber?" />
      )}
      {showActive && (
        <Toggle label={form.isActive ? 'Cliente ativa' : 'Cliente desativada'}
          checked={form.isActive} onChange={(isActive) => set({ isActive })} />
      )}
    </div>
  );
}

/** View cliente `perfil` — cadastro completo + foto + senha. */
export function ClientProfilePage() {
  const { user } = useAuth();
  if (user && user.role !== 'client') return <StaffProfilePage />;
  return <ClientRecordProfilePage />;
}

function ClientRecordProfilePage() {
  const { user, setUser } = useAuth();
  const [profile, setProfile] = useState<ClientRecord | null>(null);
  const [form, setForm] = useState<ClientFormState>(emptyClientForm);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [pass, setPass] = useState({ current: '', next: '', confirm: '' });
  const [passMsg, setPassMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  const load = async () => {
    setLoading(true); setLoadError('');
    try {
      const p = await fetchMyProfile();
      setProfile(p);
      setForm(clientToForm(p));
    } catch (e) {
      // Sem a ficha ainda: pré-preenche com a conta e deixa o erro visível ao salvar.
      setLoadError(errMsg(e));
      if (user) {
        setForm({
          ...emptyClientForm, name: user.name ?? '', email: user.email ?? '',
          phone: maskPhone(user.phone ?? ''), whatsapp: maskPhone(user.whatsapp ?? ''),
          birthDate: (user.birthDate ?? '').slice(0, 10), avatarUrl: user.avatarUrl ?? null,
        });
      }
    } finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function submit(e: FormEvent) {
    e.preventDefault();
    const errs = validateClientForm(form);
    setErrors(errs);
    if (Object.keys(errs).length) {
      setMsg({ kind: 'error', text: 'Confira os campos destacados e tente de novo.' });
      return;
    }
    setBusy(true); setMsg(null);
    try {
      const saved = await patchMyProfile(clientFormToPayload(form, {
        includeAvatar: true, originalPreferences: profile?.preferences,
      }));
      setProfile(saved);
      setForm(clientToForm(saved));
      if (user) {
        setUser({
          ...user, name: saved.name || form.name, phone: saved.phone || form.phone,
          whatsapp: saved.whatsapp || form.whatsapp, birthDate: saved.birthDate || form.birthDate,
          avatarUrl: saved.avatarUrl ?? form.avatarUrl,
        });
      }
      setLoadError('');
      setMsg({ kind: 'success', text: 'Perfil atualizado com sucesso.' });
    } catch (err) {
      setMsg({ kind: 'error', text: errMsg(err) });
    } finally { setBusy(false); }
  }

  async function changePassword(e: FormEvent) {
    e.preventDefault(); setPassMsg(null);
    if (pass.next.length < 6) { setPassMsg({ kind: 'error', text: 'A nova senha precisa ter pelo menos 6 caracteres.' }); return; }
    if (pass.next !== pass.confirm) { setPassMsg({ kind: 'error', text: 'As senhas não conferem.' }); return; }
    try {
      await api('/api/auth/change-password', {
        method: 'POST', body: { currentPassword: pass.current, newPassword: pass.next },
      });
      setPass({ current: '', next: '', confirm: '' });
      setPassMsg({ kind: 'success', text: 'Senha alterada com sucesso.' });
    } catch (err) { setPassMsg({ kind: 'error', text: errMsg(err) }); }
  }

  if (loading) return <Loading label="Carregando seu perfil…" />;

  return (
    <div className="anim-rise max-w-2xl">
      <PageTitle title="Meu perfil" subtitle="Seu cadastro completo, do seu jeito." />
      {loadError && (
        <div className="mb-4">
          <ErrorBox message={`Não foi possível carregar sua ficha: ${loadError}`} onRetry={() => void load()} />
        </div>
      )}
      <form onSubmit={submit} className="glass p-5 sm:p-6 flex flex-col gap-4" noValidate>
        {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
        <ClientFormFields form={form} setForm={setForm} errors={errors} showPhoto
          emailHint={user ? `E-mail da conta: ${user.email}` : undefined} />
        <button type="submit" className="btn-gold text-base" disabled={busy}>
          <Save size={19} aria-hidden /> {busy ? 'Salvando…' : 'Salvar alterações'}
        </button>
      </form>

      <form onSubmit={changePassword} className="glass p-5 sm:p-6 flex flex-col gap-4 mt-6" aria-label="Alterar senha">
        <h3 className="text-xl font-bold">Alterar senha</h3>
        {passMsg && <Notice kind={passMsg.kind}>{passMsg.text}</Notice>}
        <TextField label="Senha atual" type="password" required autoComplete="current-password"
          value={pass.current} onChange={(current) => setPass({ ...pass, current })} />
        <div className="grid sm:grid-cols-2 gap-4">
          <TextField label="Nova senha" type="password" required autoComplete="new-password"
            value={pass.next} onChange={(next) => setPass({ ...pass, next })} />
          <TextField label="Confirmar nova senha" type="password" required autoComplete="new-password"
            value={pass.confirm} onChange={(confirm) => setPass({ ...pass, confirm })} />
        </div>
        <button type="submit" className="btn-ghost self-start">Alterar senha</button>
      </form>

      <MyAuthorizationsSection />
      <GlassCard className="mt-6">
        <p className="text-muted text-sm">
          Seus dados são usados só para o seu atendimento no salão. Para corrigir algo que não
          consiga editar aqui, fale com a gente na tela de Ajuda.
        </p>
      </GlassCard>
    </div>
  );
}

/** Perfil de admin/profissional com conta: foto, dados básicos e senha.
 * Sem campos só-de-cliente (a API recusa); a foto sincroniza com o cadastro
 * da profissional vinculada no servidor. */
function StaffProfilePage() {
  const { user, setUser } = useAuth();
  const [form, setForm] = useState({ name: '', phone: '', whatsapp: '', birthDate: '' });
  const [photo, setPhoto] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const [pass, setPass] = useState({ current: '', next: '', confirm: '' });
  const [passMsg, setPassMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  useEffect(() => {
    if (!user) return;
    setForm({
      name: user.name ?? '', phone: maskPhone(user.phone ?? ''),
      whatsapp: maskPhone(user.whatsapp ?? ''), birthDate: (user.birthDate ?? '').slice(0, 10),
    });
    setPhoto(user.avatarUrl ?? null);
  }, [user]);

  if (!user) return null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (form.name.trim().length < 2) { setMsg({ kind: 'error', text: 'Informe o seu nome.' }); return; }
    setBusy(true); setMsg(null);
    try {
      await api('/api/me/profile', {
        method: 'PATCH',
        body: {
          name: form.name.trim(),
          phone: form.phone.trim() || null,
          whatsapp: form.whatsapp.trim() || null,
          birthDate: form.birthDate || null,
          avatarUrl: photo,
        },
      });
      setUser({
        ...user!, name: form.name.trim(), phone: form.phone.trim() || null,
        whatsapp: form.whatsapp.trim() || null, birthDate: form.birthDate || null,
        avatarUrl: photo,
      });
      setMsg({ kind: 'success', text: 'Perfil atualizado com sucesso.' });
    } catch (err) { setMsg({ kind: 'error', text: errMsg(err) }); } finally { setBusy(false); }
  }

  async function changePassword(e: FormEvent) {
    e.preventDefault(); setPassMsg(null);
    if (pass.next.length < 6) { setPassMsg({ kind: 'error', text: 'A nova senha precisa ter pelo menos 6 caracteres.' }); return; }
    if (pass.next !== pass.confirm) { setPassMsg({ kind: 'error', text: 'As senhas não conferem.' }); return; }
    try {
      await api('/api/auth/change-password', {
        method: 'POST', body: { currentPassword: pass.current, newPassword: pass.next },
      });
      setPass({ current: '', next: '', confirm: '' });
      setPassMsg({ kind: 'success', text: 'Senha alterada com sucesso.' });
    } catch (err) { setPassMsg({ kind: 'error', text: errMsg(err) }); }
  }

  return (
    <div className="anim-rise max-w-2xl">
      <PageTitle title="Meu perfil"
        subtitle={user.role === 'admin' ? 'Sua conta de administradora.' : 'Sua conta de profissional.'} />
      <form onSubmit={submit} className="glass p-5 sm:p-6 flex flex-col gap-4" noValidate>
        {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
        <PhotoInput name={form.name || user.name} src={photo} onChange={setPhoto} />
        <TextField label="Nome" required value={form.name}
          onChange={(name) => setForm({ ...form, name })} />
        <div className="grid sm:grid-cols-2 gap-4">
          <TextField label="Telefone" type="tel" inputMode="tel" value={form.phone}
            onChange={(v) => setForm({ ...form, phone: maskPhone(v) })} placeholder="(00) 00000-0000" />
          <TextField label="WhatsApp" type="tel" inputMode="tel" value={form.whatsapp}
            onChange={(v) => setForm({ ...form, whatsapp: maskPhone(v) })} placeholder="(00) 00000-0000" />
          <TextField label="Data de nascimento" type="date" value={form.birthDate}
            onChange={(birthDate) => setForm({ ...form, birthDate })} />
          <div>
            <span className="field-label">E-mail da conta</span>
            <p className="input-glass flex items-center text-muted" aria-label={`E-mail da conta: ${user.email}`}>
              {user.email}
            </p>
            <p className="text-muted text-xs mt-1">O e-mail de login não é editável aqui.</p>
          </div>
        </div>
        <button type="submit" className="btn-gold text-base" disabled={busy}>
          <Save size={19} aria-hidden /> {busy ? 'Salvando…' : 'Salvar alterações'}
        </button>
      </form>

      <form onSubmit={changePassword} className="glass p-5 sm:p-6 flex flex-col gap-4 mt-6" aria-label="Alterar senha">
        <h3 className="text-xl font-bold">Alterar senha</h3>
        {passMsg && <Notice kind={passMsg.kind}>{passMsg.text}</Notice>}
        <TextField label="Senha atual" type="password" required autoComplete="current-password"
          value={pass.current} onChange={(current) => setPass({ ...pass, current })} />
        <div className="grid sm:grid-cols-2 gap-4">
          <TextField label="Nova senha" type="password" required autoComplete="new-password"
            value={pass.next} onChange={(next) => setPass({ ...pass, next })} />
          <TextField label="Confirmar nova senha" type="password" required autoComplete="new-password"
            value={pass.confirm} onChange={(confirm) => setPass({ ...pass, confirm })} />
        </div>
        <button type="submit" className="btn-ghost self-start">Alterar senha</button>
      </form>
    </div>
  );
}
