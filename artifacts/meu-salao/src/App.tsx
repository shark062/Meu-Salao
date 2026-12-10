import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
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
import { PhotoPrompt } from './components/PhotoPrompt';
import AuthPage from './pages/Auth';
import { AdminDashboard, ClientHome } from './pages/Home';
import { ProfessionalsPage, ServicesPage } from './pages/Lists';
import { PromotionsPage, RafflesPage } from './pages/Campaigns';
import { AutomationsPage, BirthdaysPage } from './pages/Automations';
import { NotificationsPage } from './pages/Notifications';
import { BackupPage, HelpPage, PersonalizationPage, PlaceholderPage, SettingsPage } from './pages/Account';
import { BookingPage } from './pages/Booking';
import { HistoryPage, MyAppointmentsPage } from './pages/MyAppointments';
import { ClientProfilePage } from './pages/Profile';
import { AgendaPage } from './pages/Agenda';
import { ClientsAdminPage } from './pages/Clients';
import { ProfessionalsAdminPage } from './pages/Professionals';
import { ServicesAdminPage } from './pages/ServicesAdmin';
import { ProductsAdminPage } from './pages/Products';
import { AnamnesisPage } from './pages/Anamnesis';
import { DocumentsPage } from './pages/Documents';
import { AnamnesesAdminPage, DocumentsAdminPage } from './pages/AdminRecords';
import { FinancialPage } from './pages/Financial';
import { CashFlowPage } from './pages/CashFlow';
import { CommissionsPage } from './pages/Commissions';
import { ReportsPage } from './pages/Reports';
import { ContactImportPage } from './pages/ContactImport';
import { AdminReviewsPage, MyReviewsPage } from './pages/Reviews';
import { GalleryPage } from './pages/Gallery';
import { PackagesPage } from './pages/Packages';

interface MenuItem { view: string; label: string; icon: ComponentType<{ size?: number; className?: string }>; }

const CLIENT_MENU: MenuItem[] = [
  { view: 'inicio', label: 'Início', icon: Home },
  { view: 'perfil', label: 'Meu perfil', icon: User },
  { view: 'agendar', label: 'Agendar horário', icon: CalendarPlus },
  { view: 'meus-agendamentos', label: 'Meus agendamentos', icon: CalendarCheck },
  { view: 'historico', label: 'Histórico', icon: History },
  { view: 'anamnese', label: 'Minha anamnese', icon: ClipboardList },
  { view: 'documentos', label: 'Meus documentos', icon: FolderOpen },
  { view: 'profissionais', label: 'Profissionais', icon: Users },
  { view: 'servicos', label: 'Serviços', icon: Sparkles },
  { view: 'produtos', label: 'Produtos', icon: ShoppingBag },
  { view: 'promocoes', label: 'Promoções', icon: BadgePercent },
  { view: 'pacotes', label: 'Pacotes', icon: Gift },
  { view: 'galeria', label: 'Galeria', icon: Images },
  { view: 'sorteios', label: 'Sorteios', icon: Ticket },
  { view: 'avaliacoes', label: 'Avaliar atendimento', icon: Star },
  { view: 'notificacoes', label: 'Notificações', icon: Bell },
  { view: 'personalizacao', label: 'Personalização', icon: Palette },
  { view: 'configuracoes', label: 'Configurações', icon: Settings },
  { view: 'ajuda', label: 'Ajuda', icon: HelpCircle },
];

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

/** Módulos das próximas fases: navegação e permissão reais, conteúdo honesto. */
const PLACEHOLDERS: Record<string, [string, string]> = {
  produtos: ['Produtos', 'A vitrine de produtos do salão para você cuidar da beleza também em casa.'],
  faturamento: ['Faturamento', 'Faturamento por período, serviço e forma de pagamento.'],
  despesas: ['Despesas', 'Contas a pagar, vencimentos e categorias de gasto.'],
  seguranca: ['Segurança', 'Acessos, permissões da equipe e registro de atividades.'],
};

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
  }, [user, view, refreshUnread]);

  useEffect(() => { setView('inicio'); setMenuOpen(false); }, [user?.id]);

  if (loading) {
    return <main className="min-h-dvh flex items-center justify-center p-4"><div className="w-full max-w-sm"><Loading label="Preparando seu momento de beleza…" /></div></main>;
  }
  if (!user) return <AuthPage />;

  const isAdmin = user.role === 'admin';
  const menu = isAdmin ? ADMIN_MENU
    : user.role === 'professional'
      ? [...CLIENT_MENU, { view: 'importar-contatos', label: 'Importar contatos', icon: Users }]
      : CLIENT_MENU;
  // Cliente/profissional nunca acessa view administrativa, nem por estado.
  const allowed = new Set([...menu.map((m) => m.view), 'perfil', 'ajuda', 'notificacoes', 'importar-contatos']);
  const current = allowed.has(view) ? view : 'inicio';
  const navigate = (v: string) => { setView(v); setMenuOpen(false); window.scrollTo({ top: 0 }); };

  const content = (() => {
    switch (current) {
      case 'inicio': return isAdmin
        ? <AdminDashboard navigate={navigate} />
        : <ClientHome navigate={navigate} />;
      case 'agendar': return <BookingPage navigate={navigate} />;
      case 'meus-agendamentos': return <MyAppointmentsPage navigate={navigate} />;
      case 'historico': return <HistoryPage navigate={navigate} />;
      case 'agenda': return <AgendaPage />;
      case 'clientes': return <ClientsAdminPage navigate={navigate} />;
      case 'servicos': return isAdmin ? <ServicesAdminPage /> : <ServicesPage />;
      case 'profissionais': return isAdmin ? <ProfessionalsAdminPage /> : <ProfessionalsPage />;
      case 'produtos': return isAdmin ? <ProductsAdminPage initialTab="produtos" /> : (
        <PlaceholderPage title="Produtos" description="A vitrine de produtos do salão para você cuidar da beleza também em casa." /> );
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
      default: {
        const [title, description] = PLACEHOLDERS[current] ?? ['Em breve', 'Este módulo está a caminho.'];
        return <PlaceholderPage title={title} description={description} />;
      }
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
          <div className="flex-1 min-w-0">
            <p className="font-display font-bold truncate gold-text" style={{ letterSpacing: '.12em' }}>
              {salonName.toUpperCase()}
            </p>
            <p className="text-sm text-muted truncate">
              {greeting()}, <span className="font-script text-base" style={{ color: 'var(--accent-ink)' }}>{firstName(user.name)}!</span>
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
                {salon.logoUrl
                  ? <img src={salon.logoUrl} alt="" className="gold-ring rounded-full object-cover w-12 h-12" />
                  : <span className="gold-ring rounded-full w-12 h-12 flex items-center justify-center font-display gold-text font-bold shrink-0"
                      style={{ background: 'linear-gradient(145deg,#292929,#111111)' }} aria-hidden>MS</span>}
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

      <main className="max-w-6xl mx-auto px-3 sm:px-5 py-5 pb-16">{content}</main>
      <PhotoPrompt />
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
