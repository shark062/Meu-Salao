// Tour visual completo do Meu Salão (banco descartável PGlite, dados de teste).
// Uso: node scripts/tour-completo.mjs (requer builds: api dist + meu-salao dist)
// Captura TODAS as telas cliente/admin em mobile + desktop nas principais,
// em ~/workspace/meu-salao-preview/tour-completo/ com nomes numerados.
// Gera docs/TOUR-VISUAL.md com índice. Não substitui a varredura fase8.
// ou navegação por teclado quebrada em login/menu/modal.
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const API_PORT = 18092, WEB_PORT = 14181, DB_PORT = 15443;
const BASE = `http://127.0.0.1:${API_PORT}/api`;
const SHOTS = new URL('../../meu-salao-preview/tour-completo/', import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(url, tries = 60) {
  for (let i = 0; i < tries; i++) { try { const r = await fetch(url); if (r.ok) return true; } catch {} await sleep(1000); }
  return false;
}
async function req(method, path, { token, body } = {}) {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await r.json(); } catch {}
  return { status: r.status, data };
}
const spDate = (off) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(Date.now() + off * 86400000));

const VIEWPORTS = [
  { id: 'mobile', width: 390, height: 844 },
  { id: 'tablet', width: 834, height: 1112 },
  { id: 'desktop', width: 1440, height: 1000 },
];
/* ---------------- seed + varredura ---------------- */
const db = await PGlite.create();
const server = new PGLiteSocketServer({ db, port: DB_PORT, host: '127.0.0.1' });
await server.start();
const env = {
  ...process.env,
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres?sslmode=disable`,
  AUTH_JWT_SECRET: 'segredo-teste-shots-fase8-com-mais-de-32-caracteres',
  SEED_ADMIN_NAME: 'Erides', SEED_ADMIN_EMAIL: 'admin@meusalao.test',
  SEED_ADMIN_PASSWORD: 'senha-admin-teste-123',
  PORT: String(API_PORT), PG_POOL_MAX: '1', NODE_ENV: 'development',
  AUTOMATION_WORKER_ENABLED: 'false',
};
const api = spawn('node', ['artifacts/api-server/dist/index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; api.stdout.on('data', (d) => (log += d)); api.stderr.on('data', (d) => (log += d));
let web, browser;
const results = []; // {screen, viewport, theme, fails[]}
const shots = [];
try {
  if (!(await waitFor(`${BASE}/healthz`))) throw new Error('api não subiu: ' + log.slice(-800));
  const tok = (await req('POST', '/auth/login', { body: { email: 'admin@meusalao.test', password: 'senha-admin-teste-123' } })).data.token;
  const openingHours = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [String(i), { start: '08:00', end: '20:00' }]));
  await req('PUT', '/admin/settings', { token: tok, body: { openingHours, autoConfirm: true } });
  await req('PUT', '/admin/automations/settings', { token: tok, body: { settings: {
    reminders: { enabled: true, before24h: true, sameDay: true, sameDayTime: '08:00', before2h: true },
    birthday: { enabled: true, time: '09:00' },
    birthdayDiscount: { enabled: true, kind: 'percentual', value: 20, serviceIds: [], windowDaysBefore: 0, windowDaysAfter: 7, maxUsesPerClient: 1 },
  } } });

  const mkService = async (name, priceCents, commissionPercent, durationMinutes = 60) =>
    (await req('POST', '/admin/services', { token: tok, body: { name, durationMinutes, priceCents, commissionPercent } })).data.id;
  const fibra = await mkService('Alongamento em fibra', 22000, 30, 120);
  const gel = await mkService('Manutenção em gel', 14000, 30);
  const mani = await mkService('Manicure clássica', 6000, 40);
  const pedi = await mkService('Pedicure', 7000, 40);
  const spa = await mkService('Spa dos pés', 9000, 35);
  const schedules = Array.from({ length: 7 }, (_, weekday) => ({ weekday, startTime: '08:00', endTime: '19:00', isActive: true }));
  const profA = (await req('POST', '/admin/professionals', { token: tok, body: { name: 'Mariana Souza', commissionPercent: 35, schedules, services: [{ serviceId: fibra }, { serviceId: gel }, { serviceId: mani }] } })).data.id;
  const profB = (await req('POST', '/admin/professionals', { token: tok, body: { name: 'Juliana Lima', commissionPercent: 35, schedules, services: [{ serviceId: pedi }, { serviceId: spa }, { serviceId: mani }] } })).data.id;

  const today = spDate(0), tomorrow = spDate(1);
  const names = ['Ana Beatriz', 'Camila Rocha', 'Fernanda Alves', 'Patrícia Gomes', 'Renata Dias', 'Larissa Melo'];
  const clients = [];
  for (const name of names) clients.push((await req('POST', '/admin/clients', { token: tok, body: { name } })).data.id);
  // concluídos de amanhã (criar no passado é recusado; período do mês inclui)
  const jobsDay = tomorrow.slice(0, 7) === today.slice(0, 7) ? tomorrow : today;
  const jobs = [[0, fibra, profA, '09:00'], [1, gel, profA, '11:00'], [2, mani, profB, '09:00'], [3, pedi, profB, '11:00'], [4, spa, profB, '14:00'], [5, fibra, profA, '14:00']];
  for (const [ci, svc, prof, time] of jobs) {
    const a = await req('POST', '/admin/appointments', { token: tok, body: { clientId: clients[ci], serviceId: svc, professionalId: prof, startsAt: `${jobsDay}T${time}:00-03:00`, status: 'confirmado', force: true } });
    if (!a.data?.id) console.log('seed job falhou', a.status, JSON.stringify(a.data).slice(0, 200));
    if (ci === 0) await req('POST', '/admin/financial/deposits', { token: tok, body: { appointmentId: a.data.id, amountCents: 5000, paymentMethod: 'pix' } });
    await req('POST', `/admin/appointments/${a.data.id}/status`, { token: tok, body: { status: 'em_andamento' } });
    await req('POST', `/admin/appointments/${a.data.id}/status`, { token: tok, body: { status: 'concluido' } });
  }
  // atendimento de HOJE em andamento -> agenda admin + modal finalizar/assinar
  const hojeAppt = await req('POST', '/admin/appointments', { token: tok, body: { clientId: clients[1], serviceId: gel, professionalId: profA, startsAt: `${today}T18:00:00-03:00`, status: 'confirmado', force: true } });
  // cancelado + falta no período (relatório por profissional honesto)
  const canc = await req('POST', '/admin/appointments', { token: tok, body: { clientId: clients[3], serviceId: mani, professionalId: profA, startsAt: `${today}T16:00:00-03:00`, status: 'confirmado', force: true } });
  await req('POST', `/admin/appointments/${canc.data.id}/status`, { token: tok, body: { status: 'cancelado', reason: 'Cliente remarcou' } });
  const falta = await req('POST', '/admin/appointments', { token: tok, body: { clientId: clients[4], serviceId: pedi, professionalId: profB, startsAt: `${today}T17:00:00-03:00`, status: 'confirmado', force: true } });
  await req('POST', `/admin/appointments/${falta.data.id}/status`, { token: tok, body: { status: 'nao_compareceu' } });
  await req('POST', `/admin/appointments/${hojeAppt.data.id}/status`, { token: tok, body: { status: 'em_andamento' } });
  await req('POST', '/admin/appointments', { token: tok, body: { clientId: clients[2], serviceId: mani, professionalId: profB, startsAt: `${today}T15:00:00-03:00`, status: 'confirmado', force: true } });

  const prod = await req('POST', '/admin/products', { token: tok, body: { name: 'Óleo de cutícula', priceCents: 3500, costCents: 1500, minStock: 2, initialStock: 12 } });
  await req('POST', `/admin/products/${prod.data.id}/sell`, { token: tok, body: { quantity: 3, paymentMethod: 'pix', clientId: clients[0] } });
  const mkTx = (body) => req('POST', '/admin/financial/transactions', { token: tok, body });
  await mkTx({ kind: 'despesa', category: 'Aluguel', description: 'Aluguel do salão', amountCents: 180000, paymentMethod: 'pix', status: 'pago' });
  await mkTx({ kind: 'despesa', category: 'Energia', description: 'Conta de energia', amountCents: 32000, paymentMethod: 'debito', status: 'pago' });
  await mkTx({ kind: 'despesa', category: 'Internet', description: 'Internet fibra', amountCents: 12990, paymentMethod: 'credito', status: 'pago' });
  await mkTx({ kind: 'despesa', category: 'Materiais', description: 'Géis e fibras', amountCents: 45600, paymentMethod: 'pix', status: 'pago' });
  await mkTx({ kind: 'despesa', category: 'Produtos', description: 'Reposição de esmaltes', amountCents: 28900, paymentMethod: 'dinheiro', status: 'pendente', dueDate: spDate(5) });
  await mkTx({ kind: 'receita', category: 'Outras receitas', description: 'Venda de kit presente', amountCents: 15000, paymentMethod: 'credito', status: 'recebido' });
  await mkTx({ kind: 'receita', category: 'Serviços', description: 'Pacote mensal — fiado', amountCents: 20000, status: 'pendente', dueDate: spDate(-2) });
  const comms = await req('GET', '/admin/financial/commissions?status=pendente', { token: tok });
  const commIds = (comms.data.items || []).slice(0, 3).map((c) => c.id);
  if (commIds.length) await req('POST', '/admin/financial/commissions/pay', { token: tok, body: { commissionIds: commIds, paymentMethod: 'pix' } });

  // cliente real registrada (painel/agendar/anamnese) + promoção + fila de automações
  const maria = await req('POST', '/auth/register', { body: { name: 'Maria Clara Souza', email: 'maria@teste.com', password: 'senha-maria-123', whatsapp: '11999990000', birthDate: `1995-${today.slice(5)}` } });
  const mariaTok = maria.data.token;
  const mariaClient = (await db.query(`select c.id from clients c join users u on u.id=c.user_id where u.email='maria@teste.com'`)).rows[0];
  await db.query(`insert into consents (client_id, kind, granted, granted_at) values ($1,'marketing',true,now())`, [mariaClient.id]);
  const promo = await req('POST', '/admin/promotions', { token: tok, body: { name: 'Semana da Fibra — 15% OFF', description: 'Alongamento em fibra com 15% de desconto nesta semana.', discountKind: 'percentual', discountValue: 15, serviceIds: [fibra], maxUses: 20, maxUsesPerClient: 1, isActive: true } });
  await req('POST', '/me/appointments', { token: mariaTok, body: { serviceId: fibra, professionalId: profA, startsAt: `${tomorrow}T16:00:00-03:00`, promotionId: promo.data.id } });
  await req('POST', '/admin/automations/run', { token: tok, body: { now: `${today}T09:00:00-03:00` } });
  const fotoMaria = 'data:image/jpeg;base64,' + readFileSync('docs/referencias-visuais/06-script-circulo-pincelado.jpg').toString('base64');
  const fotoAdmin = 'data:image/jpeg;base64,' + readFileSync('docs/referencias-visuais/04-monograma-dourado-preto-puro.jpg').toString('base64');
  // satisfação: Maria com atendimento concluído aguardando avaliação;
  // Camila avalia 5 estrelas autorizando publicação (painel admin).
  const mariaDone = await req('POST', '/admin/appointments', { token: tok, body: { clientId: mariaClient.id, serviceId: mani, professionalId: profB, startsAt: `${jobsDay}T10:00:00-03:00`, status: 'confirmado', force: true } });
  if (mariaDone.data?.id) {
    await req('POST', `/admin/appointments/${mariaDone.data.id}/status`, { token: tok, body: { status: 'em_andamento' } });
    await req('POST', `/admin/appointments/${mariaDone.data.id}/status`, { token: tok, body: { status: 'concluido' } });
  }
  const camila = await req('POST', '/auth/register', { body: { name: 'Camila Rocha', email: 'camila@teste.com', password: 'senha-camila-123', whatsapp: '11977770000' } });
  const camilaClient = (await db.query(`select c.id from clients c join users u on u.id=c.user_id where u.email='camila@teste.com'`)).rows[0];
  const camilaDone = await req('POST', '/admin/appointments', { token: tok, body: { clientId: camilaClient?.id, serviceId: fibra, professionalId: profA, startsAt: `${jobsDay}T12:00:00-03:00`, status: 'confirmado', force: true } });
  if (camilaDone.data?.id) {
    await req('POST', `/admin/appointments/${camilaDone.data.id}/status`, { token: tok, body: { status: 'em_andamento' } });
    await req('POST', `/admin/appointments/${camilaDone.data.id}/status`, { token: tok, body: { status: 'concluido' } });
    await req('PUT', '/me/consents', { token: camila.data.token, body: { consents: { divulgacao_foto: true, divulgacao_comentario: { granted: true, identity: 'name_photo' } } } });
    const review = await req('PUT', `/me/reviews/${camilaDone.data.id}`, { token: camila.data.token, body: { rating: 5, comment: 'Alongamento perfeito, durou o mês inteiro!', publishConsent: true, publishIdentity: 'name_photo' } });
    console.log('review seed:', review.status);
    const adminReviews = await req('GET', '/admin/reviews?period=mes', { token: tok });
    const firstReview = adminReviews.data?.items?.[0];
    if (firstReview?.id) await req('PATCH', `/admin/reviews/${firstReview.id}/publication`, { token: tok, body: { published: true } });
  }
  // galeria: trabalho publicado + aprovado (foto de referência do projeto)
  const galleryImg = 'data:image/jpeg;base64,' + readFileSync('docs/referencias-visuais/03-telas-app-preto-dourado-luminoso.jpg').toString('base64');
  const galleryItem = await req('POST', '/gallery', { token: tok, body: { serviceId: fibra, professionalId: profA, appointmentId: camilaDone.data?.id, clientId: camilaClient?.id, imageUrl: galleryImg, caption: 'Fibra almond com francesinha delicada', shape: 'Almond', color: 'Nude rosado', technique: 'Alongamento em fibra' } });
  console.log('gallery seed:', galleryItem.status, JSON.stringify(galleryItem.data).slice(0, 160));
  const galleryId = galleryItem.data?.id ?? galleryItem.data?.item?.id;
  if (galleryId) await req('PATCH', `/admin/gallery/${galleryId}/moderation`, { token: tok, body: { status: 'approved' } });
  const pkgMaoPe = await req('POST', '/admin/packages', { token: tok, body: { name: 'Mão + Pé do mês', description: 'Manicure toda semana e pedicure quinzenal.', priceCents: 22000, validityKind: 'mes_civil', items: [{ serviceId: mani, sessionsPerPeriod: 4 }, { serviceId: pedi, sessionsPerPeriod: 2 }], isActive: true, noShowConsumesSession: true } });
  await req('POST', '/admin/packages', { token: tok, body: { name: 'Só mão do mês', priceCents: 14000, validityKind: 'mes_civil', items: [{ serviceId: mani, sessionsPerPeriod: 4 }], isActive: true } });
  const pkgId = pkgMaoPe.data?.id ?? pkgMaoPe.data?.item?.id;
  let pkgContract = null;
  if (pkgId) {
    pkgContract = await req('POST', '/me/packages', { token: mariaTok, body: { packageId: pkgId } });
    const tx = (await db.query(`select financial_transaction_id as tx from client_packages order by id desc limit 1`)).rows[0];
    if (tx?.tx) {
      const settle = await req('POST', `/admin/financial/transactions/${tx.tx}/settle`, { token: tok, body: { amountCents: 22000, paymentMethod: 'pix' } });
      console.log('package settle:', settle.status);
    }
  }
  console.log('package seed:', pkgMaoPe.status, pkgContract?.status);
  const feePolicy = await req('PUT', '/admin/settings', { token: tok, body: { noShowFee: { enabled: true, kind: 'fixed', fixedCents: 3000, percent: 0, minNoticeHours: 12, appliesTo: ['no_show', 'late_cancel'] } } });
  console.log('cancellation fee policy seed:', feePolicy.status);
  console.log('debug professionals:', JSON.stringify((await req('GET', '/professionals')).data).slice(0, 300));
  const avatarMaria = await req('PATCH', '/me/profile', { token: mariaTok, body: { avatarUrl: fotoMaria } });
  const avatarAdmin = await req('PATCH', '/me/profile', { token: tok, body: { avatarUrl: fotoAdmin } });
  console.log('avatar seed:', avatarMaria.status, avatarAdmin.status);

  // sorteio + produto extra p/ vitrines
  await req('POST', '/admin/raffles', { token: tok, body: { title: 'Sorteio do mês — kit de unhas', description: 'Participe e concorra a um kit completo.', prize: 'Kit de unhas', drawAt: `${spDate(10)}T20:00:00-03:00`, isActive: true } });

  web = spawn('node', ['node_modules/vite/bin/vite.js', 'preview', '--port', String(WEB_PORT), '--host', '127.0.0.1'],
    { cwd: 'artifacts/meu-salao', env: { ...process.env, VITE_API_PROXY: `http://127.0.0.1:${API_PORT}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  if (!(await waitFor(`http://127.0.0.1:${WEB_PORT}/`))) throw new Error('web não subiu');
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/home/hatch/workspace/menu-test/chrome-linux/chrome', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', String(e).slice(0, 160)));

  const index = [];
  let n = 0;
  const slug = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  async function shot(role, screen, desc, { desktop = false, scroll = false } = {}) {
    n += 1;
    const num = String(n).padStart(2, '0');
    for (const vp of [{ id: 'mobile', width: 390, height: 844 },
      ...(desktop ? [{ id: 'desktop', width: 1440, height: 1000 }] : [])]) {
      await page.setViewport({ width: vp.width, height: vp.height });
      await sleep(700);
      await page.evaluate((toBottom) => window.scrollTo(0, toBottom ? document.body.scrollHeight : 0), scroll);
      await sleep(450);
      const file = `${num}-${role}-${slug(screen)}-${vp.id}.png`;
      await page.screenshot({ path: SHOTS + file });
      index.push({ screen, role, viewport: vp.id, file, desc });
      console.log('shot', file);
    }
    await page.evaluate(() => window.scrollTo(0, 0));
  }
  const openMenuItem = async (label) => {
    await page.setViewport({ width: 1440, height: 1000 });
    await page.evaluate(() => document.querySelector('button[aria-label="Abrir menu"]')?.click());
    await sleep(600);
    const clicked = await page.evaluate((text) => {
      const b = [...document.querySelectorAll('nav button')].find((x) => (x.textContent || '').trim().startsWith(text));
      b?.click(); return Boolean(b);
    }, label);
    if (!clicked) { console.log('MENU NÃO ENCONTRADO:', label); return false; }
    await sleep(1900);
    return true;
  };
  const loginUI = async (email, password) => {
    await page.setViewport({ width: 1440, height: 1000 });
    await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle2', timeout: 60000 });
    await sleep(700);
    const inputs = await page.$$('input');
    await inputs[0].type(email);
    await inputs[1].type(password);
    await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /entrar/i.test(b.textContent || ''))?.click());
    await sleep(2800);
  };
  const logoutUI = async () => {
    await page.evaluate(() => localStorage.clear());
    await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle2', timeout: 60000 });
    await sleep(900);
  };
  const clickText = async (re) => {
    await page.evaluate((src) => {
      const rx = new RegExp(src, 'i');
      [...document.querySelectorAll('button')].find((b) => rx.test(b.textContent || ''))?.click();
    }, re.source);
    await sleep(1400);
  };

  /* ===== acesso ===== */
  await page.setViewport({ width: 390, height: 844 });
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle2', timeout: 60000 });
  await sleep(900);
  await shot('acesso', 'Login', 'Entrada com e-mail/senha, Black & Gold.', { desktop: true });
  await clickText(/criar conta|cadastre-se|cadastrar/);
  await shot('acesso', 'Cadastro', 'Criação de conta da cliente.');
  // cadastro real -> passo foto pós-cadastro
  await page.evaluate(() => {
    const setVal = (el, v) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const inputs = [...document.querySelectorAll('input')];
    const byType = (t) => inputs.find((i) => i.type === t);
    const name = inputs.find((i) => /nome/i.test(i.placeholder || '') || /nome/i.test(i.getAttribute('aria-label') || ''));
    if (name) setVal(name, 'Beatriz Tour');
    if (byType('email')) setVal(byType('email'), 'beatriz.tour@teste.com');
    const pw = inputs.filter((i) => i.type === 'password');
    pw.forEach((i) => setVal(i, 'senha-beatriz-123'));
    const tel = inputs.find((i) => i.type === 'tel');
    if (tel) setVal(tel, '11988880000');
  });
  await sleep(400);
  await clickText(/criar minha conta|cadastrar|concluir/);
  await sleep(1600);
  await shot('acesso', 'Foto pós-cadastro', 'Passo opcional de foto (câmera/galeria) com Pular por agora.');
  await clickText(/pular por agora/);
  await logoutUI();

  /* ===== cliente (Maria) ===== */
  await loginUI('maria@teste.com', 'senha-maria-123');
  await shot('cliente', 'Painel', 'Início da cliente: próximo horário, promoções, atalhos.', { desktop: true });
  const clientScreens = [
    ['Meu perfil', 'Perfil', 'Dados pessoais, foto e Minhas autorizações.', {}],
    ['Agendar horário', 'Agendar — serviço', 'Escolha do serviço com preços.', {}],
    ['Meus agendamentos', 'Meus agendamentos', 'Próximos horários, remarcar/cancelar.', {}],
    ['Histórico', 'Histórico', 'Atendimentos passados.', {}],
    ['Minha anamnese', 'Anamnese', 'Ficha de saúde guiada com consentimentos.', {}],
    ['Meus documentos', 'Documentos', 'Documentos e assinaturas da cliente.', {}],
    ['Profissionais', 'Profissionais', 'Equipe com fotos e especialidades.', {}],
    ['Serviços', 'Serviços', 'Catálogo de serviços e preços.', {}],
    ['Produtos', 'Produtos', 'Vitrine de produtos.', {}],
    ['Promoções', 'Promoções', 'Promoções ativas do salão.', {}],
    ['Pacotes', 'Pacotes — meu pacote', 'Saldo de sessões e vitrine (pagamento presencial).', { desktop: true }],
    ['Galeria', 'Galeria de trabalhos', 'Fotos aprovadas, profissional, média e comentário autorizado.', { desktop: true }],
    ['Sorteios', 'Sorteios', 'Sorteios ativos.', {}],
    ['Avaliar atendimento', 'Pesquisa de satisfação', 'Estrelas e comentário; autorização vigente sem reperguntar.', {}],
    ['Notificações', 'Notificações', 'Central com marcar lidas/limpar.', {}],
    ['Personalização', 'Personalização', 'Tema, papel de parede, fonte e vidro.', {}],
    ['Configurações', 'Configurações e LGPD', 'Preferências, exportar dados e excluir conta.', {}],
    ['Ajuda', 'Ajuda', 'Contato com o salão.', {}],
  ];
  for (const [menu, screen, desc, opts] of clientScreens) {
    if (await openMenuItem(menu)) await shot('cliente', screen, desc, opts);
  }
  // agendar até a revisão (autorizações + pacote + taxa)
  if (await openMenuItem('Agendar horário')) {
    await page.setViewport({ width: 390, height: 844 });
    await page.evaluate(() => [...document.querySelectorAll('button')]
      .find((b) => /^Manicure clássica/.test((b.textContent || '').trim()))?.click());
    await sleep(900);
    await shot('cliente', 'Agendar — profissional', 'Escolha da profissional.');
    await page.evaluate(() => [...document.querySelectorAll('button')]
      .find((b) => /Mariana Souza/.test(b.textContent || ''))?.click());
    await sleep(1800);
    await page.evaluate(() => {
      const days = [...document.querySelectorAll('button')]
        .filter((b) => /^\d{1,2}$/.test((b.textContent || '').trim()) && !b.disabled);
      const todayNum = new Date().getDate();
      (days.find((b) => Number(b.textContent.trim()) === todayNum + 1) || days[days.length - 1])?.click();
    });
    await sleep(1800);
    await shot('cliente', 'Agendar — dia e horário', 'Disponibilidade real da agenda.');
    await page.evaluate(() => [...document.querySelectorAll('button')]
      .find((b) => /^\d{2}:\d{2}$/.test((b.textContent || '').trim()) && !b.disabled)?.click());
    await sleep(600);
    await clickText(/revisar e confirmar/);
    await sleep(1200);
    await shot('cliente', 'Agendar — revisão', 'Resumo, promoção, pacote vinculado, taxa e autorizações.', { scroll: true });
  }

  /* ===== admin (Erides) ===== */
  await logoutUI();
  await loginUI('admin@meusalao.test', 'senha-admin-teste-123');
  await shot('admin', 'Dashboard', 'Visão do dia, faturamento e atalhos.', { desktop: true });
  const adminScreens = [
    ['Agenda geral', 'Agenda', 'Agenda do dia com atendimentos e ações.', { desktop: true }],
    ['Clientes', 'Clientes', 'Cadastro e busca de clientes.', {}],
    ['Anamneses', 'Anamneses', 'Fichas das clientes.', {}],
    ['Documentos e assinaturas', 'Documentos e assinaturas', 'Prontuários e documentos assinados.', {}],
    ['Profissionais', 'Profissionais', 'Equipe, horários e desempenho.', {}],
    ['Serviços', 'Serviços', 'Cadastro de serviços.', {}],
    ['Produtos', 'Produtos', 'Produtos à venda.', {}],
    ['Estoque', 'Estoque', 'Saldo e alertas de estoque.', {}],
    ['Promoções', 'Promoções', 'Criar/ativar com aviso imediato às clientes.', {}],
    ['Sorteios', 'Sorteios', 'Gestão de sorteios.', {}],
    ['Financeiro', 'Financeiro', 'Receitas/despesas com gráficos pizza.', { desktop: true }],
    ['Fluxo de caixa', 'Fluxo de caixa', 'Entradas, saídas e baixas.', {}],
    ['Faturamento', 'Faturamento', 'Receitas do período.', {}],
    ['Despesas', 'Despesas', 'Contas a pagar.', {}],
    ['Comissões', 'Comissões', 'Comissões geradas/pagas/pendentes.', {}],
    ['Relatórios', 'Relatórios e ranking', 'Comparativo por profissional e pizzas.', { desktop: true }],
    ['Satisfação', 'Satisfação', 'Média, distribuição e comentários autorizados.', { desktop: true }],
    ['Galeria', 'Galeria e moderação', 'Publicar e moderar trabalhos.', {}],
    ['Aniversariantes', 'Aniversariantes', 'Clientes aniversariantes e desconto.', {}],
    ['Mensagens automáticas', 'Automações e mensagens', 'Lembretes, templates e retenção.', {}],
    ['Central de notificações', 'Central de notificações', 'Notificações do admin com limpar.', {}],
    ['Personalização', 'Personalização', 'Tema oficial do salão.', {}],
    ['Configurações', 'Configurações e políticas', 'Dados do salão, horários e taxa de falta.', {}],
    ['Segurança', 'Segurança', 'Tela de segurança (placeholder conhecido).', {}],
    ['Backup', 'Backup', 'Download/restauração com manifesto SHA-256.', {}],
  ];
  for (const [menu, screen, desc, opts] of adminScreens) {
    if (await openMenuItem(menu)) await shot('admin', screen, desc, opts);
  }
  // pacotes admin (seção em Serviços, rolada)
  if (await openMenuItem('Serviços')) {
    await shot('admin', 'Pacotes', 'Modelos mão/pé, sessões, vendidos e receita.', { desktop: true, scroll: true });
  }
  // importar contatos com multisseleção (.vcf)
  if (await openMenuItem('Clientes')) {
    await clickText(/importar contatos/);
    await page.evaluate(() => {
      const vcf = [
        'BEGIN:VCARD', 'VERSION:3.0', 'FN:Maria Clara Souza', 'TEL;TYPE=CELL:+55 11 99999-0000', 'END:VCARD',
        'BEGIN:VCARD', 'VERSION:3.0', 'FN:Cliente Nova Tour', 'TEL;TYPE=CELL:+55 11 97777-1111', 'END:VCARD',
        'BEGIN:VCARD', 'VERSION:3.0', 'FN:Sem Telefone', 'END:VCARD',
      ].join('\r\n');
      const input = document.querySelector('input[type="file"]');
      if (input) {
        const dt = new DataTransfer();
        dt.items.add(new File([vcf], 'contatos.vcf', { type: 'text/vcard' }));
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    await sleep(2200);
    await shot('admin', 'Importar contatos', 'Pré-visualização .vcf com multisseleção e contador.', { desktop: true });
  }
  // ficha da profissional (desempenho)
  if (await openMenuItem('Profissionais')) {
    await clickText(/desempenho/);
    await sleep(1600);
    await shot('admin', 'Ficha da profissional', 'Relatório individual com pizzas de serviços/pagamentos.', { desktop: true });
  }

  const md = [
    '# Tour visual completo — Meu Salão',
    '',
    `Gerado por \`scripts/tour-completo.mjs\` com dados reais de teste em banco descartável (PGlite).`,
    `Total: **${index.length} screenshots** em \`~/workspace/meu-salao-preview/tour-completo/\`.`,
    '',
    '| # | Tela | Papel | Viewport | Arquivo | O que faz |',
    '|---|---|---|---|---|---|',
    ...index.map((r, i) => `| ${i + 1} | ${r.screen} | ${r.role} | ${r.viewport} | [${r.file}](../../meu-salao-preview/tour-completo/${r.file}) | ${r.desc} |`),
    '',
    'Observações honestas: Segurança ainda é placeholder; telas sem dado semeado mostram estado vazio real.',
    '',
  ].join('\n');
  writeFileSync(new URL('../docs/TOUR-VISUAL.md', import.meta.url).pathname, md);
  console.log(`=== Tour: ${index.length} screenshots, índice em docs/TOUR-VISUAL.md ===`);
} finally {
  await browser?.close().catch(() => {});
  web?.kill(); api.kill(); await server.stop().catch(() => {});
}
