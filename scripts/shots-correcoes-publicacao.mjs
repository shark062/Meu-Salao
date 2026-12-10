// Verificação visual das correções pós-publicação (banco descartável PGlite).
// Requer builds da API e do frontend. Captura dashboard + diálogo desktop e
// falha se "[object Object]" ou o DeprecationWarning do pg reaparecerem.
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const API_PORT = 18192;
const WEB_PORT = 14281;
const DB_PORT = 15543;
const BASE = `http://127.0.0.1:${API_PORT}/api`;
const SHOTS = new URL('../../meu-salao-preview/correcoes-publicacao/', import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(url) {
  for (let i = 0; i < 60; i += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return true;
    } catch {}
    await sleep(1000);
  }
  return false;
}

async function req(method, path, { token, body } = {}) {
  const response = await fetch(BASE + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await response.json(); } catch {}
  return { status: response.status, data };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
  console.log(`PASS ${message}`);
}

const db = await PGlite.create();
const dbServer = new PGLiteSocketServer({ db, port: DB_PORT, host: '127.0.0.1' });
await dbServer.start();

const env = {
  ...process.env,
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres?sslmode=disable`,
  AUTH_JWT_SECRET: 'segredo-teste-correcoes-0123456789abcdef',
  SEED_ADMIN_NAME: 'Erides',
  SEED_ADMIN_EMAIL: 'admin@meusalao.test',
  SEED_ADMIN_PASSWORD: 'senha-admin-teste-123',
  PORT: String(API_PORT),
  // Uma conexão expõe qualquer query concorrente no mesmo client do pg.
  PG_POOL_MAX: '1',
  NODE_ENV: 'development',
  AUTOMATION_WORKER_ENABLED: 'false',
};
const api = spawn('node', ['artifacts/api-server/dist/index.mjs'], {
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let apiLog = '';
api.stdout.on('data', (chunk) => { apiLog += chunk; });
api.stderr.on('data', (chunk) => { apiLog += chunk; });

let web;
let browser;
try {
  assert(await waitFor(`${BASE}/healthz`), 'API descartável subiu');
  const login = await req('POST', '/auth/login', {
    body: { email: 'admin@meusalao.test', password: 'senha-admin-teste-123' },
  });
  assert(login.status === 200 && login.data?.token, 'login admin de teste');
  const token = login.data.token;

  const openingHours = Object.fromEntries(
    Array.from({ length: 7 }, (_, i) => [String(i), { start: '08:00', end: '20:00' }]),
  );
  await req('PUT', '/admin/settings', { token, body: { openingHours, autoConfirm: true } });

  const service = await req('POST', '/admin/services', {
    token,
    body: { name: 'Manicure clássica', durationMinutes: 60, priceCents: 6000, commissionPercent: 40 },
  });
  assert(service.status < 300 && service.data?.id, 'serviço de teste criado');
  const schedules = Array.from({ length: 7 }, (_, weekday) => ({
    weekday, startTime: '08:00', endTime: '19:00', isActive: true,
  }));
  const professional = await req('POST', '/admin/professionals', {
    token,
    body: {
      name: 'Mariana Souza',
      specialties: 'Alongamento, Nail art, Spa dos pés',
      commissionPercent: 35,
      schedules,
      services: [{ serviceId: service.data.id }],
    },
  });
  assert(professional.status < 300 && professional.data?.id, 'profissional de teste criada');
  const client = await req('POST', '/admin/clients', {
    token,
    body: { name: 'Ana Beatriz', whatsapp: '11999990000' },
  });
  assert(client.status < 300 && client.data?.id, 'cliente de teste criada');

  // Exercita transação de agendamento/conclusão (availability, lembretes,
  // comissão e contexto de aviso usam executor transacional).
  const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' })
    .format(new Date(Date.now() + 86_400_000));
  const appointment = await req('POST', '/admin/appointments', {
    token,
    body: {
      clientId: client.data.id,
      serviceId: service.data.id,
      professionalId: professional.data.id,
      startsAt: `${tomorrow}T10:00:00-03:00`,
      status: 'confirmado',
      force: true,
    },
  });
  assert(appointment.status < 300 && appointment.data?.id, 'agendamento de teste criado');
  await req('POST', `/admin/appointments/${appointment.data.id}/status`, {
    token, body: { status: 'em_andamento' },
  });
  const completed = await req('POST', `/admin/appointments/${appointment.data.id}/status`, {
    token, body: { status: 'concluido' },
  });
  assert(completed.status < 300, 'atendimento de teste concluído');

  // Posição pendente conhecida: R$ 200,00 a receber + R$ 289,00 a pagar,
  // além da receita pendente do atendimento concluído (R$ 60,00).
  await req('POST', '/admin/financial/transactions', {
    token,
    body: {
      kind: 'receita', category: 'Outras receitas', description: 'Pacote mensal — fiado',
      amountCents: 20000, status: 'pendente',
    },
  });
  await req('POST', '/admin/financial/transactions', {
    token,
    body: {
      kind: 'despesa', category: 'Produtos', description: 'Reposição de esmaltes',
      amountCents: 28900, paymentMethod: 'dinheiro', status: 'pendente',
    },
  });

  const dashboard = await req('GET', '/admin/dashboard', { token });
  const pending = dashboard.data?.contasPendentes;
  assert(
    pending?.count === 3 && pending?.totalCents === 54900 &&
      pending?.receberCents === 26000 && pending?.pagarCents === 28900,
    `dashboard contasPendentes count/total (${JSON.stringify(pending)})`,
  );

  web = spawn(
    'node',
    ['node_modules/vite/bin/vite.js', 'preview', '--port', String(WEB_PORT), '--host', '127.0.0.1'],
    {
      cwd: 'artifacts/meu-salao',
      env: { ...process.env, VITE_API_PROXY: `http://127.0.0.1:${API_PORT}` },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  assert(await waitFor(`http://127.0.0.1:${WEB_PORT}/`), 'frontend descartável subiu');

  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/home/hatch/workspace/menu-test/chrome-linux/chrome',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1000 });
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle2', timeout: 60000 });
  await sleep(700);
  const inputs = await page.$$('input');
  await inputs[0].type('admin@meusalao.test');
  await inputs[1].type('senha-admin-teste-123');
  await page.evaluate(() => {
    [...document.querySelectorAll('button')]
      .find((button) => /entrar/i.test(button.textContent || ''))?.click();
  });
  await sleep(3000);
  await page.evaluate(() => {
    [...document.querySelectorAll('button')]
      .find((button) => /pular por agora/i.test(button.textContent || ''))?.click();
  });
  await sleep(800);

  const dashboardText = await page.evaluate(() => document.body.innerText);
  assert(!dashboardText.includes('[object Object]'), 'dashboard sem "[object Object]"');
  assert(
    dashboardText.includes('549,00') && dashboardText.includes('3 contas em aberto'),
    'dashboard exibe R$ 549,00 e 3 contas em aberto',
  );
  await page.screenshot({ path: `${SHOTS}01-dashboard-admin-desktop.png` });

  // Abre a ficha alta da profissional a partir da página animada: o portal
  // precisa deixar título e abas visíveis acima do cabeçalho sticky.
  await page.evaluate(() => document.querySelector('button[aria-label="Abrir menu"]')?.click());
  await sleep(600);
  const menuClicked = await page.evaluate(() => {
    const button = [...document.querySelectorAll('nav button')]
      .find((item) => (item.textContent || '').trim().startsWith('Profissionais'));
    button?.click();
    return Boolean(button);
  });
  assert(menuClicked, 'menu Profissionais encontrado');
  await sleep(2000);
  const manageClicked = await page.evaluate(() => {
    const button = [...document.querySelectorAll('button')]
      .find((item) => /gerenciar/i.test(item.textContent || ''));
    button?.click();
    return Boolean(button);
  });
  assert(manageClicked, 'botão Gerenciar encontrado');
  await sleep(1800);

  const modalCheck = await page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"][aria-label="Mariana Souza"]');
    const tabs = [...document.querySelectorAll('[role="tab"], button')]
      .find((item) => (item.textContent || '').trim() === 'Dados');
    const header = document.querySelector('header');
    const dialogRect = dialog?.querySelector(':scope > div:last-child')?.getBoundingClientRect();
    const tabsRect = tabs?.getBoundingClientRect();
    const headerRect = header?.getBoundingClientRect();
    const tabCenter = tabsRect
      ? document.elementFromPoint(tabsRect.left + tabsRect.width / 2, tabsRect.top + tabsRect.height / 2)
      : null;
    return {
      dialogParentIsBody: dialog?.parentElement === document.body,
      dialogTop: dialogRect?.top ?? null,
      dialogBottom: dialogRect?.bottom ?? null,
      tabsTop: tabsRect?.top ?? null,
      headerBottom: headerRect?.bottom ?? null,
      tabHit: Boolean(tabCenter && tabs?.contains(tabCenter)),
      text: dialog?.textContent || '',
    };
  });
  assert(modalCheck.dialogParentIsBody, 'diálogo renderizado via portal no body');
  assert(
    modalCheck.dialogTop >= 24 && modalCheck.dialogBottom <= 976 &&
      modalCheck.tabsTop >= 0 && modalCheck.tabHit,
    `diálogo e abas visíveis (${JSON.stringify(modalCheck)})`,
  );
  assert(
    modalCheck.text.includes('Grade semanal') && modalCheck.text.includes('Desempenho'),
    'abas da ficha da profissional presentes',
  );
  await page.screenshot({ path: `${SHOTS}02-dialogo-profissional-desktop.png` });

  assert(
    !apiLog.includes('Calling client.query() when the client is already executing a query'),
    'sem DeprecationWarning de query concorrente no mesmo client',
  );
  console.log(`Screenshots em ${SHOTS}`);
} finally {
  if (browser) await browser.close().catch(() => undefined);
  if (web) web.kill('SIGTERM');
  api.kill('SIGTERM');
  await sleep(300);
  await dbServer.stop().catch(() => undefined);
  await db.close().catch(() => undefined);
}
