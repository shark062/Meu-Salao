import { Suspense, lazy, useCallback, useEffect, useRef, useState, type ComponentType, type FormEvent } from 'react';
import {
  BadgePercent, BarChart3, Bell, Cake, CalendarCheck, CalendarClock, CalendarPlus, ClipboardList,
  CreditCard, FileSignature, FileText, FolderOpen, Gift, HeartHandshake, HelpCircle, History, Home,
  Images, LayoutDashboard, LogOut, Menu, MessageSquare, Package, Palette, Percent, PiggyBank, Scissors, Star,
  Settings, ShieldCheck, ShoppingBag, Sparkles, Ticket, TrendingUp, User, Users, Wallet, X,
} from 'lucide-react';
import { api } from './lib/api';
import { AuthProvider, useAuth } from './lib/auth';
import { ThemeProvider } from './lib/theme';
import { firstName, greeting } from './lib/format';
import { Avatar, Loading } from './components/ui';
const PhotoPrompt = lazy(() => import('./components/PhotoPrompt').then((m) => ({ default: m.PhotoPrompt })));
/* Code-splitting por rota (performance): cada página vira um chunk próprio,
   baixado só quando a view abre — cliente não baixa o admin e vice-versa.
   O bundle inicial fica só com o shell (menu/auth/tema). */
const AuthPage = lazy(() => import('./pages/Auth'));
const AdminDashboard = lazy(() => import('./pages/Home').then((m) => ({ default: m.AdminDashboard })));
const ClientHome = lazy(() => import('./pages/Home').then((m) => ({ default: m.ClientHome })));
const ProfessionalsPage = lazy(() => import('./pages/Lists').then((m) => ({ default: m.ProfessionalsPage })));
const ServicesPage = lazy(() => import('./pages/Lists').then((m) => ({ default: m.ServicesPage })));
const PromotionsPage = lazy(() => import('./pages/Campaigns').then((m) => ({ default: m.PromotionsPage })));
const RafflesPage = lazy(() => import('./pages/Campaigns').then((m) => ({ default: m.RafflesPage })));
const AutomationsPage = lazy(() => import('./pages/Automations').then((m) => ({ default: m.AutomationsPage })));
const BirthdaysPage = lazy(() => import('./pages/Automations').then((m) => ({ default: m.BirthdaysPage })));
const NotificationsPage = lazy(() => import('./pages/Notifications').then((m) => ({ default: m.NotificationsPage })));
const BackupPage = lazy(() => import('./pages/Account').then((m) => ({ default: m.BackupPage })));
const HelpPage = lazy(() => import('./pages/Account').then((m) => ({ default: m.HelpPage })));
const PersonalizationPage = lazy(() => import('./pages/Account').then((m) => ({ default: m.PersonalizationPage })));
const SettingsPage = lazy(() => import('./pages/Account').then((m) => ({ default: m.SettingsPage })));
const BookingPage = lazy(() => import('./pages/Booking').then((m) => ({ default: m.BookingPage })));
const HistoryPage = lazy(() => import('./pages/MyAppointments').then((m) => ({ default: m.HistoryPage })));
const MyAppointmentsPage = lazy(() => import('./pages/MyAppointments').then((m) => ({ default: m.MyAppointmentsPage })));
const ClientProfilePage = lazy(() => import('./pages/Profile').then((m) => ({ default: m.ClientProfilePage })));
const AgendaPage = lazy(() => import('./pages/Agenda').then((m) => ({ default: m.AgendaPage })));
const ClientsAdminPage = lazy(() => import('./pages/Clients').then((m) => ({ default: m.ClientsAdminPage })));
const ProfessionalsAdminPage = lazy(() => import('./pages/Professionals').then((m) => ({ default: m.ProfessionalsAdminPage })));
const ServicesAdminPage = lazy(() => import('./pages/ServicesAdmin').then((m) => ({ default: m.ServicesAdminPage })));
const ProductsAdminPage = lazy(() => import('./pages/Products').then((m) => ({ default: m.ProductsAdminPage })));
const AnamnesisPage = lazy(() => import('./pages/Anamnesis').then((m) => ({ default: m.AnamnesisPage })));
const DocumentsPage = lazy(() => import('./pages/Documents').then((m) => ({ default: m.DocumentsPage })));
const AnamnesesAdminPage = lazy(() => import('./pages/AdminRecords').then((m) => ({ default: m.AnamnesesAdminPage })));
const DocumentsAdminPage = lazy(() => import('./pages/AdminRecords').then((m) => ({ default: m.DocumentsAdminPage })));
const FinancialPage = lazy(() => import('./pages/Financial').then((m) => ({ default: m.FinancialPage })));
const CashFlowPage = lazy(() => import('./pages/CashFlow').then((m) => ({ default: m.CashFlowPage })));
const CommissionsPage = lazy(() => import('./pages/Commissions').then((m) => ({ default: m.CommissionsPage })));
const ReportsPage = lazy(() => import('./pages/Reports').then((m) => ({ default: m.ReportsPage })));
const ContactImportPage = lazy(() => import('./pages/ContactImport').then((m) => ({ default: m.ContactImportPage })));
const AdminReviewsPage = lazy(() => import('./pages/Reviews').then((m) => ({ default: m.AdminReviewsPage })));
const MyReviewsPage = lazy(() => import('./pages/Reviews').then((m) => ({ default: m.MyReviewsPage })));
const GalleryPage = lazy(() => import('./pages/Gallery').then((m) => ({ default: m.GalleryPage })));
const PackagesPage = lazy(() => import('./pages/Packages').then((m) => ({ default: m.PackagesPage })));
const RevenuePage = lazy(() => import('./pages/Revenue').then((m) => ({ default: m.RevenuePage })));
const ExpensesPage = lazy(() => import('./pages/Expenses').then((m) => ({ default: m.ExpensesPage })));
const SecurityPage = lazy(() => import('./pages/Security').then((m) => ({ default: m.SecurityPage })));
const ProductsShowcasePage = lazy(() => import('./pages/Showcase').then((m) => ({ default: m.ProductsShowcasePage })));
const MyProfessionalReportPage = lazy(() => import('./pages/ProfessionalReports').then((m) => ({ default: m.MyProfessionalReportPage })));

interface MenuItem { view: string; label: string; icon: ComponentType<{ size?: number; className?: string }>; }

/**
 * Menu da cliente: só o que é dela. Os rótulos são de cliente de
 * propósito (nada de "Configurações"/"Profissionais" iguais aos do
 * admin) — acesso total é só do admin, e a tela precisa deixar isso
 * óbvio para quem testa com conta comum.
 */
const CLIENT_MENU: MenuItem[] = [
  { view: 'inicio', label: 'Início', icon: Home },
  { view: 'perfil', label: 'Meu perfil', icon: User },
  { view: 'agendar', label: 'Agendar horário', icon: CalendarPlus },
  { view: 'meus-agendamentos', label: 'Meus agendamentos', icon: CalendarCheck },
  { view: 'historico', label: 'Meu histórico', icon: History },
  { view: 'anamnese', label: 'Minha anamnese', icon: ClipboardList },
  { view: 'documentos', label: 'Meus documentos', icon: FolderOpen },
  { view: 'profissionais', label: 'Nossas profissionais', icon: Users },
  { view: 'servicos', label: 'Serviços e preços', icon: Sparkles },
  { view: 'produtos', label: 'Produtos para você', icon: ShoppingBag },
  { view: 'promocoes', label: 'Promoções para você', icon: BadgePercent },
  { view: 'pacotes', label: 'Meus pacotes', icon: Gift },
  { view: 'galeria', label: 'Galeria de trabalhos', icon: Images },
  { view: 'sorteios', label: 'Sorteios', icon: Ticket },
  { view: 'avaliacoes', label: 'Avaliar atendimento', icon: Star },
  { view: 'notificacoes', label: 'Minhas notificações', icon: Bell },
  { view: 'personalizacao', label: 'Personalizar meu app', icon: Palette },
  { view: 'configuracoes', label: 'Minha conta e privacidade', icon: Settings },
  { view: 'ajuda', label: 'Ajuda', icon: HelpCircle },
];

/**
 * Views exclusivas do admin. Cliente/profissional nunca renderiza
 * nenhuma delas — nem por estado, nem por URL direta (#/financeiro):
 * a guarda em Shell cai para 'inicio'. O backend também barra
 * (403 em /api/admin/*); isto aqui é a camada de tela.
 */
const ADMIN_ONLY_VIEWS = new Set([
  'agenda', 'clientes', 'anamneses', 'documentos-admin', 'estoque',
  'financeiro', 'fluxo-caixa', 'faturamento', 'despesas', 'comissoes',
  'relatorios', 'satisfacao', 'aniversariantes', 'mensagens',
  'central-notificacoes', 'seguranca', 'backup',
]);

const ADMIN_MENU: MenuItem[] = [
  { view: 'inicio', label: 'Dashboard', icon: LayoutDashboard },
  { view: 'perfil', label: 'Meu perfil', icon: User },
  { view: 'agenda', label: 'Agenda geral', icon: CalendarClock },
  { view: 'clientes', label: 'Clientes', icon: Users },
  { view: 'anamneses', label: 'Anamneses', icon: ClipboardList },
  { view: 'documentos-admin', label: 'Documentos e assinaturas', icon: FileSignature },
  { view: 'profissionais', label: 'Profissionais', icon: Scissors },
  { view: 'servicos', label: 'Serviços', icon: Sparkles },
  { view: 'produtos', label: 'Produtos', icon: ShoppingBag },
  { view: 'estoque', label: 'Estoque', icon: Package },
  { view: 'promocoes', label: 'Promoções', icon: BadgePercent },
  { view: 'sorteios', label: 'Sorteios', icon: Ticket },
  { view: 'financeiro', label: 'Financeiro', icon: Wallet },
  { view: 'fluxo-caixa', label: 'Fluxo de caixa', icon: TrendingUp },
  { view: 'faturamento', label: 'Faturamento', icon: CreditCard },
  { view: 'despesas', label: 'Despesas', icon: PiggyBank },
  { view: 'comissoes', label: 'Comissões', icon: Percent },
  { view: 'relatorios', label: 'Relatórios', icon: BarChart3 },
  { view: 'satisfacao', label: 'Satisfação', icon: Star },
  { view: 'galeria', label: 'Galeria', icon: Images },
  { view: 'aniversariantes', label: 'Aniversariantes', icon: Cake },
  { view: 'mensagens', label: 'Mensagens automáticas', icon: MessageSquare },
  { view: 'central-notificacoes', label: 'Central de notificações', icon: Bell },
  { view: 'personalizacao', label: 'Personalização', icon: Palette },
  { view: 'configuracoes', label: 'Configurações', icon: Settings },
  { view: 'seguranca', label: 'Segurança', icon: ShieldCheck },
  { view: 'backup', label: 'Backup', icon: FileText },
];

/**
 * Menu da profissional (conta criada/vinculada pelo admin): só o
 * escopo dela — agenda dela (com agendamento manual p/ as clientes
 * dela), relatório dela, importar contatos e galeria. Nada de
 * financeiro geral, outras profissionais ou configurações do salão.
 */
const PROFESSIONAL_MENU: MenuItem[] = [
  { view: 'inicio', label: 'Início', icon: Home },
  { view: 'minha-agenda', label: 'Minha agenda', icon: CalendarClock },
  { view: 'meu-relatorio', label: 'Meu relatório', icon: BarChart3 },
  { view: 'importar-contatos', label: 'Importar contatos', icon: Users },
  { view: 'galeria', label: 'Galeria de trabalhos', icon: Images },
  { view: 'agendar', label: 'Agendar como cliente', icon: CalendarPlus },
  { view: 'meus-agendamentos', label: 'Meus agendamentos', icon: CalendarCheck },
  { view: 'perfil', label: 'Meu perfil', icon: User },
  { view: 'notificacoes', label: 'Minhas notificações', icon: Bell },
  { view: 'personalizacao', label: 'Personalizar meu app', icon: Palette },
  { view: 'ajuda', label: 'Ajuda', icon: HelpCircle },
];

/** Primeiro login com senha temporária: só troca a senha e entra. */
function MustChangePasswordGate() {
  const { user, setUser, logout } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (next.length < 10) { setError('A nova senha precisa de pelo menos 10 caracteres.'); return; }
    if (next !== confirm) { setError('A confirmação não bate com a nova senha.'); return; }
    if (next === current) { setError('A nova senha precisa ser diferente da temporária.'); return; }
    setBusy(true);
    try {
      await api('/api/auth/change-password', {
        method: 'POST', body: { currentPassword: current, newPassword: next },
      });
      if (user) setUser({ ...user, mustChangePassword: false });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível trocar a senha.');
    } finally { setBusy(false); }
  }
  return (
    <main className="min-h-dvh flex items-center justify-center p-4">
      <form onSubmit={(e) => void submit(e)} className="glass-strong w-full max-w-md p-6 flex flex-col gap-4">
        <div>
          <h1 className="font-display font-bold text-xl">Troque sua senha temporária</h1>
          <p className="text-muted text-sm mt-1">
            Sua conta foi criada pela administração do salão. Crie sua senha
            definitiva para entrar — a temporária deixa de valer agora.
          </p>
        </div>
        {error && <p role="alert" className="text-sm font-semibold" style={{ color: 'var(--danger)' }}>{error}</p>}
        <label className="flex flex-col gap-1.5">
          <span className="field-label">Senha temporária</span>
          <input type="password" required autoComplete="current-password" className="input-glass"
            value={current} onChange={(e) => setCurrent(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="field-label">Nova senha (mín. 10 caracteres)</span>
          <input type="password" required autoComplete="new-password" className="input-glass"
            value={next} onChange={(e) => setNext(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="field-label">Confirmar nova senha</span>
          <input type="password" required autoComplete="new-password" className="input-glass"
            value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </label>
        <button type="submit" className="btn-gold" disabled={busy}>
          {busy ? 'Trocando…' : 'Salvar nova senha e entrar'}
        </button>
        <button type="button" className="btn-ghost" onClick={() => void logout()}>Sair</button>
      </form>
    </main>
  );
}

/**
 * Vínculo conta ↔ cadastro prévio do salão aguardando confirmação.
 * Caminho principal automático: código de 6 dígitos enviado ao e-mail
 * da ficha; ao confirmar, o histórico aparece sem aprovação manual.
 * Sem e-mail configurado no salão, avisa com clareza (nada simulado).
 */
function ClientLinkBanner() {
  const { user } = useAuth();
  const [status, setStatus] = useState<{ pending: boolean; emailConfigured: boolean } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!user || user.role !== 'client') { setStatus(null); return; }
    let alive = true;
    api<{ pending: boolean; emailConfigured: boolean }>('/api/auth/client-link/status')
      .then((r) => { if (alive) setStatus(r); })
      .catch(() => { if (alive) setStatus(null); });
    return () => { alive = false; };
  }, [user]);

  if (!status?.pending) return null;

  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(''); setMessage('');
    try {
      await api('/api/auth/client-link/confirm', { method: 'POST', body: { code: code.trim() } });
      window.sessionStorage.removeItem('pendingClientLink');
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível confirmar. Tente de novo.');
    } finally { setBusy(false); }
  };
  const resend = async () => {
    setBusy(true); setError(''); setMessage('');
    try {
      const r = await api<{ sent: boolean; emailConfigured: boolean }>(
        '/api/auth/client-link/resend', { method: 'POST' });
      setMessage(r.sent
        ? 'Enviamos um novo código para o seu e-mail. Confira também a caixa de spam.'
        : 'O envio automático de e-mail ainda não está configurado neste salão.');
      if (!r.emailConfigured) setStatus({ pending: true, emailConfigured: false });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível reenviar agora.');
    } finally { setBusy(false); }
  };

  return (
    <div className="glass !p-4 mb-5" role="status">
      <p className="font-semibold">Confirme seu cadastro no salão</p>
      {status.emailConfigured ? (
        <>
          <p className="text-muted text-sm mt-1">
            Você já tinha um cadastro no salão com este e-mail. Enviamos um código de
            6 dígitos para ele — digite abaixo e seu histórico aparece aqui na hora,
            sem precisar esperar aprovação.
          </p>
          <form onSubmit={confirm} className="flex flex-wrap items-end gap-2 mt-3">
            <label className="flex flex-col gap-1 text-sm">
              Código do e-mail
              <input className="input-glass !w-40 text-center tracking-[.3em]" inputMode="numeric"
                autoComplete="one-time-code" maxLength={6} required value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                placeholder="000000" aria-label="Código de confirmação de 6 dígitos" />
            </label>
            <button type="submit" className="btn-gold !min-h-11" disabled={busy || code.length !== 6}>
              {busy ? 'Confirmando…' : 'Confirmar e vincular'}
            </button>
            <button type="button" className="btn-ghost !min-h-11" disabled={busy} onClick={() => void resend()}>
              Reenviar código
            </button>
          </form>
        </>
      ) : (
        <p className="text-muted text-sm mt-1">
          Você já tinha um cadastro no salão com este e-mail, mas o envio automático
          de confirmação ainda não está configurado aqui — por isso nenhum código foi
          enviado. Fale com a gente pelo WhatsApp ou na próxima visita para vincular
          seu histórico. Sua conta já funciona normalmente enquanto isso.
        </p>
      )}
      {message && <p className="text-sm mt-2">{message}</p>}
      {error && <p className="text-sm mt-2" role="alert">{error}</p>}
    </div>
  );
}

function Shell() {
  const { user, loading, logout, salon, salonName } = useAuth();
  const [view, setView] = useState('inicio');
  const [menuOpen, setMenuOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const burgerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLElement>(null);

  const closeMenu = useCallback(() => {
    setMenuOpen(false);
    burgerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const nav = menuRef.current;
    nav?.querySelector<HTMLElement>('button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); return; }
      if (e.key !== 'Tab' || !nav) return;
      const items = [...nav.querySelectorAll<HTMLElement>('button:not([disabled])')];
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
    };
  }, [menuOpen, closeMenu]);

  const refreshUnread = useCallback(async () => {
    try {
      const r = await api<{ count?: number; unread?: number }>('/api/me/notifications/unread-count');
      setUnread(r.count ?? r.unread ?? 0);
    } catch { /* mantém o último valor conhecido */ }
  }, []);

  useEffect(() => {
    if (!user) return;
    void refreshUnread();
    // Tempo real sustentável: polling de 12s (só o contador), pausado com a
    // aba oculta e com refresh imediato ao voltar/focar a janela.
    const id = window.setInterval(() => {
      if (!document.hidden) void refreshUnread();
    }, 12_000);
    const onVisible = () => { if (!document.hidden) void refreshUnread(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
    // Sem `view` nas deps: navegar não refaz a chamada — o polling de 12s,
    // o foco/visibilidade e o onChanged da tela de notificações cobrem.
  }, [user, refreshUnread]);

  useEffect(() => { setView('inicio'); setMenuOpen(false); }, [user?.id]);

  // Deep-link por hash (#/financeiro): a URL pode pedir qualquer view,
  // mas quem decide é a guarda de papel abaixo — cliente pedindo tela
  // admin cai no início, sem renderizar nada do admin.
  useEffect(() => {
    const fromHash = () => {
      const asked = window.location.hash.replace(/^#\/?/, '').trim();
      if (asked) setView(asked);
    };
    fromHash();
    window.addEventListener('hashchange', fromHash);
    return () => window.removeEventListener('hashchange', fromHash);
  }, [user?.id]);

  if (loading) {
    return <main className="min-h-dvh flex items-center justify-center p-4"><div className="w-full max-w-sm"><Loading label="Preparando seu momento de beleza…" /></div></main>;
  }
  if (!user) {
    return (
      <Suspense fallback={<main className="min-h-dvh flex items-center justify-center p-4"><div className="w-full max-w-sm"><Loading label="Preparando seu momento de beleza…" /></div></main>}>
        <AuthPage />
      </Suspense>
    );
  }

  const isAdmin = user.role === 'admin';
  const menu = isAdmin ? ADMIN_MENU
    : user.role === 'professional' ? PROFESSIONAL_MENU
      : CLIENT_MENU;
  // Guarda de papel da tela: view admin só p/ admin; importar contatos
  // só p/ equipe (admin/profissional); o resto, só o que está no menu
  // do papel. Qualquer outro pedido (estado ou URL) cai no início.
  const allowed = new Set([
    ...menu.map((m) => m.view),
    'perfil', 'ajuda', 'notificacoes',
    ...(user.role !== 'client' ? ['importar-contatos'] : []),
  ]);
  const current = allowed.has(view) && (isAdmin || !ADMIN_ONLY_VIEWS.has(view))
    ? view
    : 'inicio';
  const navigate = (v: string) => {
    setView(v); setMenuOpen(false); window.scrollTo({ top: 0 });
    if (window.location.hash !== `#/${v}`) window.location.hash = `/${v}`;
  };

  const content = (() => {
    switch (current) {
      case 'inicio': return isAdmin
        ? <AdminDashboard navigate={navigate} />
        : <ClientHome navigate={navigate} />;
      case 'agendar': return <BookingPage navigate={navigate} />;
      case 'meus-agendamentos': return <MyAppointmentsPage navigate={navigate} />;
      case 'historico': return <HistoryPage navigate={navigate} />;
      case 'agenda': return <AgendaPage />;
      case 'minha-agenda': return user.role === 'professional'
        ? <AgendaPage scope="professional" /> : <ClientHome navigate={navigate} />;
      case 'meu-relatorio': return user.role === 'professional'
        ? <MyProfessionalReportPage /> : <ClientHome navigate={navigate} />;
      case 'clientes': return <ClientsAdminPage navigate={navigate} />;
      case 'servicos': return isAdmin ? <ServicesAdminPage /> : <ServicesPage />;
      case 'profissionais': return isAdmin ? <ProfessionalsAdminPage /> : <ProfessionalsPage />;
      case 'produtos': return isAdmin ? <ProductsAdminPage initialTab="produtos" /> : <ProductsShowcasePage />;
      case 'estoque': return <ProductsAdminPage initialTab="estoque" />;
      case 'promocoes': return <PromotionsPage isAdmin={isAdmin} navigate={navigate} />;
      case 'sorteios': return <RafflesPage isAdmin={isAdmin} />;
      // Fase 7 — Automações/campanhas: só admin (menu já é admin; guarda explícita).
      case 'mensagens':
      case 'central-notificacoes': return isAdmin ? <AutomationsPage /> : <ClientHome navigate={navigate} />;
      case 'aniversariantes': return isAdmin ? <BirthdaysPage navigate={navigate} /> : <ClientHome navigate={navigate} />;
      case 'anamnese': return <AnamnesisPage navigate={navigate} />;
      case 'documentos': return <DocumentsPage navigate={navigate} />;
      case 'anamneses': return <AnamnesesAdminPage />;
      case 'documentos-admin': return <DocumentsAdminPage />;
      // Fase 6 — Financeiro: só admin (menu já é admin; guarda explícita aqui).
      case 'financeiro': return isAdmin ? <FinancialPage /> : <ClientHome navigate={navigate} />;
      case 'fluxo-caixa': return isAdmin ? <CashFlowPage /> : <ClientHome navigate={navigate} />;
      case 'comissoes': return isAdmin ? <CommissionsPage /> : <ClientHome navigate={navigate} />;
      case 'relatorios': return isAdmin ? <ReportsPage /> : <ClientHome navigate={navigate} />;
      case 'faturamento': return isAdmin ? <RevenuePage /> : <ClientHome navigate={navigate} />;
      case 'despesas': return isAdmin ? <ExpensesPage /> : <ClientHome navigate={navigate} />;
      case 'seguranca': return isAdmin ? <SecurityPage /> : <ClientHome navigate={navigate} />;
      case 'perfil': return <ClientProfilePage />;
      case 'notificacoes': return <NotificationsPage navigate={navigate} onChanged={() => void refreshUnread()} />;
      case 'configuracoes': return <SettingsPage />;
      case 'ajuda': return <HelpPage />;
      case 'personalizacao': return <PersonalizationPage />;
      case 'backup': return isAdmin ? <BackupPage /> : <ClientHome navigate={navigate} />;
      case 'importar-contatos': return user.role !== 'client'
        ? <ContactImportPage /> : <ClientHome navigate={navigate} />;
      case 'avaliacoes': return <MyReviewsPage />;
      case 'satisfacao': return isAdmin ? <AdminReviewsPage salonName={salonName} /> : <ClientHome navigate={navigate} />;
      case 'galeria': return <GalleryPage navigate={navigate} />;
      case 'pacotes': return <PackagesPage navigate={navigate} />;
      default: return isAdmin
        ? <AdminDashboard navigate={navigate} />
        : <ClientHome navigate={navigate} />;
    }
  })();

  return (
    <div className="min-h-dvh">
      {/* Cabeçalho: hambúrguer no canto superior esquerdo */}
      <header className="sticky top-0 z-30 px-3 pt-3 sm:px-5">
        <div className="glass-strong flex items-center gap-3 px-4 py-3 max-w-6xl mx-auto">
          <button ref={burgerRef} type="button" aria-label="Abrir menu" aria-expanded={menuOpen}
            aria-controls="menu-principal" aria-haspopup="dialog"
            className="btn-ghost !min-h-11 !min-w-11 !px-3 shrink-0" onClick={() => setMenuOpen(true)}>
            <Menu size={22} aria-hidden />
          </button>
          <img src={salon.logoUrl || '/logo-small.webp'} alt="" className="w-11 h-11 object-contain shrink-0" aria-hidden />
          <div className="flex-1 min-w-0">
            <p className="font-display font-bold truncate gold-text" style={{ letterSpacing: '.12em' }}>
              {salonName.toUpperCase()}
            </p>
            <p className="text-sm text-muted truncate">
              {greeting()}, <span className="font-script text-base" style={{ color: 'var(--accent-ink)' }}>{firstName(user.name)}!</span>
              {' '}
              <span className="inline-block align-middle text-[11px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-full border"
                style={{ borderColor: 'var(--accent)', color: 'var(--accent-ink)' }}>
                {isAdmin ? 'Administração' : user.role === 'professional' ? 'Profissional' : 'Cliente'}
              </span>
            </p>
          </div>
          <button type="button" aria-label={unread ? `Notificações, ${unread} não lidas` : 'Notificações'}
            className="btn-ghost !min-h-11 !min-w-11 !px-3 relative shrink-0" onClick={() => navigate('notificacoes')}>
            <Bell size={21} aria-hidden />
            {unread > 0 && (
              <span className="absolute -top-1.5 -right-1.5 min-w-5 h-5 px-1 rounded-full text-[11px] font-bold flex items-center justify-center"
                style={{ background: 'linear-gradient(135deg,#d8b66b,#c5a15b)', color: '#1c1608' }}>
                {unread > 99 ? '99+' : unread}
              </span>
            )}
          </button>
          <button type="button" aria-label="Meu perfil" className="shrink-0 rounded-full cursor-pointer min-w-11 min-h-11 flex items-center justify-center"
            onClick={() => navigate('perfil')}>
            <Avatar name={user.name} src={user.avatarUrl} size={44} />
          </button>
        </div>
      </header>

      {/* Menu lateral animado */}
      {menuOpen && (
        <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label="Menu principal">
          <div aria-hidden className="absolute inset-0 anim-fade-in"
            style={{ background: 'rgba(10,10,10,.55)', backdropFilter: 'blur(3px)' }}
            onClick={closeMenu} />
          <nav ref={menuRef} id="menu-principal" aria-label="Menu principal"
            className="glass-strong anim-slide-in absolute left-0 top-0 h-full w-[85vw] max-w-xs !rounded-none !rounded-r-[var(--radius)] p-5 overflow-y-auto flex flex-col">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <img src={salon.logoUrl || '/logo-small.webp'} alt="" className="w-14 h-14 object-contain shrink-0" />
                <div className="min-w-0">
                  <p className="font-display font-bold truncate" style={{ letterSpacing: '.1em' }}>{salonName.toUpperCase()}</p>
                  <p className="text-muted text-xs truncate">{user.name} • {isAdmin ? 'Administração' : user.role === 'professional' ? 'Profissional' : 'Cliente'}</p>
                </div>
              </div>
              <button type="button" aria-label="Fechar menu" className="btn-ghost !min-h-11 !min-w-11 !px-2.5 shrink-0"
                onClick={closeMenu}>
                <X size={20} aria-hidden />
              </button>
            </div>
            <div className="flex items-center gap-3 mt-4">
              <Avatar name={user.name} src={user.avatarUrl} size={44} />
              <div className="min-w-0">
                <p className="font-semibold truncate">{user.name}</p>
                <p className="text-muted text-xs truncate">{user.email}</p>
              </div>
            </div>
            <hr className="gold-line my-4" />
            <ul className="flex flex-col gap-1">
              {menu.map((item) => (
                <li key={item.view}>
                  <button type="button" className={`menu-item ${current === item.view ? 'active' : ''}`}
                    aria-current={current === item.view ? 'page' : undefined}
                    onClick={() => navigate(item.view)}>
                    <item.icon size={20} className="text-gold shrink-0" />
                    <span className="flex-1">{item.label}</span>
                    {item.view === 'notificacoes' && unread > 0 && (
                      <span className="min-w-5 h-5 px-1 rounded-full text-[11px] font-bold flex items-center justify-center"
                        style={{ background: 'linear-gradient(135deg,#d8b66b,#c5a15b)', color: '#1c1608' }}>{unread}</span>
                    )}
                  </button>
                </li>
              ))}
              <li>
                <button type="button" className="menu-item" onClick={() => void logout()}>
                  <LogOut size={20} className="text-gold shrink-0" /> <span>Sair</span>
                </button>
              </li>
            </ul>
            <p className="text-muted text-xs mt-auto pt-6 flex items-center gap-1.5">
              <HeartHandshake size={14} className="text-gold" aria-hidden /> Feito para realçar sua beleza.
              <Gift size={14} className="text-gold hidden" aria-hidden />
            </p>
          </nav>
        </div>
      )}

      <main className="max-w-6xl mx-auto px-3 sm:px-5 py-5 pb-16">
        <ClientLinkBanner />
        <Suspense fallback={<Loading />}>{content}</Suspense>
      </main>
      <Suspense fallback={null}><PhotoPrompt /></Suspense>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <ThemeProvider>
        <Shell />
      </ThemeProvider>
    </AuthProvider>
  );
}
