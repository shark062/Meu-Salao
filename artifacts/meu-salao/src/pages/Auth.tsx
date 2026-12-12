import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, Lock, Mail, Phone, User as UserIcon } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Notice } from '../components/ui';

type Mode = 'login' | 'register' | 'forgot' | 'reset' | 'verify-link';

export default function AuthPage() {
  const { login, register, salon, salonName } = useAuth();
  const resetToken = new URLSearchParams(window.location.search).get('token') ?? '';
  const linkToken = new URLSearchParams(window.location.search).get('vincular') ?? '';
  const [mode, setMode] = useState<Mode>(linkToken ? 'verify-link' : resetToken ? 'reset' : 'login');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', password: '', confirm: '', phone: '', whatsapp: '', birthDate: '' });

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const switchMode = (m: Mode) => { setMode(m); setError(''); setInfo(''); };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(''); setInfo(''); setBusy(true);
    try {
      if (mode === 'login') {
        await login(form.email.trim(), form.password);
      } else if (mode === 'register') {
        if (form.password.length < 6) throw new Error('A senha precisa ter pelo menos 6 caracteres.');
        if (form.password !== form.confirm) throw new Error('As senhas não conferem. Confira e tente de novo.');
        const created = await register({
          name: form.name.trim(), email: form.email.trim(), password: form.password,
          ...(form.phone.trim() ? { phone: form.phone.trim() } : {}),
          ...(form.whatsapp.trim() ? { whatsapp: form.whatsapp.trim() } : {}),
          ...(form.birthDate ? { birthDate: form.birthDate } : {}),
        });
        if (created.pendingClientLink) {
          window.sessionStorage.setItem('pendingClientLink', created.linkVerificationSent ? 'email' : 'pendente');
        }
      } else if (mode === 'forgot') {
        const r = await api<{ ok: boolean; emailConfigured: boolean }>('/api/auth/forgot-password', {
          method: 'POST', body: { email: form.email.trim() },
        });
        setInfo(r.emailConfigured
          ? 'Se este e-mail estiver cadastrado, você receberá um link para redefinir a senha. Confira também a caixa de spam.'
          : 'O envio de e-mail ainda não está configurado neste salão, então não conseguimos mandar o link automaticamente. Procure o salão pelo telefone ou WhatsApp para recuperar seu acesso — sentimos pelo inconveniente.');
      } else if (mode === 'verify-link') {
        if (!linkToken) throw new Error('Link de verificação inválido ou expirado. Fale com o salão.');
        await api('/api/auth/verify-client-link', {
          method: 'POST', body: { token: linkToken, email: form.email.trim(), password: form.password },
        });
        window.history.replaceState({}, '', window.location.pathname);
        switchMode('login');
        setInfo('Cadastro vinculado com sucesso. Entre para ver seu histórico no salão.');
      } else {
        if (!resetToken) throw new Error('Link de redefinição inválido ou expirado. Solicite um novo em "Esqueci minha senha".');
        if (form.password.length < 6) throw new Error('A nova senha precisa ter pelo menos 6 caracteres.');
        if (form.password !== form.confirm) throw new Error('As senhas não conferem. Confira e tente de novo.');
        await api('/api/auth/reset-password', { method: 'POST', body: { token: resetToken, newPassword: form.password } });
        window.history.replaceState({}, '', window.location.pathname);
        switchMode('login');
        setInfo('Senha redefinida com sucesso. Entre com a nova senha.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Algo não saiu como esperado. Tente novamente.');
    } finally { setBusy(false); }
  }

  const titles: Record<Mode, [string, string]> = {
    login: ['Bem-vindo(a) de volta', 'Entre para agendar e cuidar da sua beleza.'],
    register: ['Crie sua conta', 'Leva menos de um minuto — e seu momento de beleza começa aqui.'],
    forgot: ['Esqueci minha senha', 'Informe seu e-mail para receber o link de redefinição.'],
    reset: ['Nova senha', 'Escolha uma nova senha para sua conta.'],
    'verify-link': ['Confirmar cadastro', 'Confirme sua senha para vincular sua conta ao seu histórico no salão.'],
  };

  const passField = (label: string, key: 'password' | 'confirm', autoComplete: string) => (
    <div>
      <label className="field-label" htmlFor={`auth-${key}`}>{label}</label>
      <div className="relative">
        <Lock size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-gold" aria-hidden />
        <input id={`auth-${key}`} className="input-glass !pl-10 !pr-12" type={showPass ? 'text' : 'password'}
          autoComplete={autoComplete} required value={form[key]} onChange={set(key)} placeholder="••••••••" />
        <button type="button" aria-label={showPass ? 'Ocultar senha' : 'Mostrar senha'}
          className="absolute right-1 top-1/2 -translate-y-1/2 w-11 h-11 flex items-center justify-center cursor-pointer rounded-full" onClick={() => setShowPass((s) => !s)}>
          {showPass ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
        </button>
      </div>
    </div>
  );

  return (
    <main className="relative min-h-dvh flex items-center justify-center p-4 py-10 overflow-hidden">
      <div className="login-orbs" aria-hidden><span /><span /><span /><span /><span /></div>
      <div className="relative w-full max-w-md anim-rise">
        <header className="text-center mb-6">
          <img src={salon.logoUrl || '/logo-small.webp'} alt={`Logo de ${salonName}`}
            className="mx-auto w-36 h-36 object-contain" style={{ filter: 'drop-shadow(0 6px 24px rgba(197,161,91,.35))' }} />
          <h1 className="mt-4 text-4xl font-bold gold-text" style={{ letterSpacing: '.14em' }}>{salonName.toUpperCase()}</h1>
          <p className="font-script text-2xl mt-1" style={{ color: 'var(--accent-ink)' }}>beleza &amp; elegância</p>
          <hr className="gold-line mt-5 w-40 mx-auto" />
        </header>

        <form onSubmit={submit} className="glass-strong p-6 sm:p-8 flex flex-col gap-4" aria-label={titles[mode][0]}>
          <div>
            <h2 className="text-2xl font-bold">{titles[mode][0]}</h2>
            <p className="text-muted text-sm mt-1">{titles[mode][1]}</p>
          </div>
          {error && <Notice kind="error">{error}</Notice>}
          {info && <Notice kind="info">{info}</Notice>}

          {mode === 'register' && (
            <div>
              <label className="field-label" htmlFor="auth-name">Seu nome</label>
              <div className="relative">
                <UserIcon size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-gold" aria-hidden />
                <input id="auth-name" className="input-glass !pl-10" autoComplete="name" required
                  value={form.name} onChange={set('name')} placeholder="Como podemos te chamar?" />
              </div>
            </div>
          )}

          {mode !== 'reset' && (
            <div>
              <label className="field-label" htmlFor="auth-email">E-mail</label>
              <div className="relative">
                <Mail size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-gold" aria-hidden />
                <input id="auth-email" className="input-glass !pl-10" type="email" autoComplete="email" required
                  value={form.email} onChange={set('email')} placeholder="voce@exemplo.com" />
              </div>
            </div>
          )}

          {mode !== 'forgot' && passField(mode === 'reset' ? 'Nova senha' : 'Senha', 'password',
            mode === 'login' ? 'current-password' : 'new-password')}
          {(mode === 'register' || mode === 'reset') && passField('Confirmar senha', 'confirm', 'new-password')}

          {mode === 'register' && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="field-label" htmlFor="auth-phone">Telefone (opcional)</label>
                  <div className="relative">
                    <Phone size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-gold" aria-hidden />
                    <input id="auth-phone" className="input-glass !pl-10" type="tel" autoComplete="tel"
                      value={form.phone} onChange={set('phone')} placeholder="(00) 00000-0000" />
                  </div>
                </div>
                <div>
                  <label className="field-label" htmlFor="auth-whatsapp">WhatsApp (opcional)</label>
                  <input id="auth-whatsapp" className="input-glass" type="tel" autoComplete="tel"
                    value={form.whatsapp} onChange={set('whatsapp')} placeholder="(00) 00000-0000" />
                </div>
              </div>
              <div>
                <label className="field-label" htmlFor="auth-birth">Data de nascimento (opcional)</label>
                <input id="auth-birth" className="input-glass" type="date" autoComplete="bday"
                  value={form.birthDate} onChange={set('birthDate')} />
              </div>
            </>
          )}

          <button type="submit" className="btn-gold w-full text-base" disabled={busy}>
            {busy ? 'Aguarde…' : mode === 'login' ? 'Entrar' : mode === 'register' ? 'Criar minha conta'
              : mode === 'forgot' ? 'Enviar link de redefinição'
              : mode === 'verify-link' ? 'Vincular meu cadastro' : 'Redefinir senha'}
          </button>

          <nav className="text-center text-sm flex flex-col gap-2" aria-label="Outras opções de acesso">
            {mode === 'login' && (
              <>
                <button type="button" className="text-gold underline underline-offset-4 cursor-pointer min-h-11 inline-flex items-center justify-center px-3"
                  onClick={() => switchMode('forgot')}>Esqueci minha senha</button>
                <span className="text-muted">Ainda não tem conta?{' '}
                  <button type="button" className="text-gold underline underline-offset-4 cursor-pointer font-semibold min-h-11 inline-flex items-center justify-center px-2"
                    onClick={() => switchMode('register')}>Cadastre-se</button></span>
              </>
            )}
            {mode !== 'login' && (
              <span className="text-muted">Já tem conta?{' '}
                <button type="button" className="text-gold underline underline-offset-4 cursor-pointer font-semibold min-h-11 inline-flex items-center justify-center px-2"
                  onClick={() => switchMode('login')}>Entrar</button></span>
            )}
          </nav>
        </form>

        {(salon.address || salon.phone || salon.whatsapp) && (
          <p className="text-center text-muted text-sm mt-5">
            {[salon.address, salon.phone || salon.whatsapp].filter(Boolean).join(' • ')}
          </p>
        )}
      </div>
    </main>
  );
}
