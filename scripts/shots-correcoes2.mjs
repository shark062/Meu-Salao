// Screenshots correções frente B: faturamento, despesas, segurança,
// sorteio com histórico de ganhadoras e vitrine da cliente.
// Banco descartável PGlite; requer builds (api dist + meu-salao dist).
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const API_PORT = 18123;
const WEB_PORT = 14293;
const DB_PORT = 15473;
const BASE = `http://127.0.0.1:${API_PORT}/api`;
const SHOTS = new URL('../../meu-salao-preview/correcoes2/', import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const spDate = (off) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' })
  .format(new Date(Date.now() + off * 86400000));
const at = (day, time) => `${day}T${time}:00-03:00`;

async function waitFor(url) {
  for (let i = 0; i < 60; i += 1) {
    try { const r = await fetch(url); if (r.ok) return true; } catch {}
    await sleep(1000);
  }
  return false;
}
async function req(method, path, { token, body } = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await r.json(); } catch {}
  return { status: r.status, data };
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
  console.log(`PASS ${msg}`);
}

const db = await PGlite.create();
const dbServer = new PGLiteSocketServer({ db, port: DB_PORT, host: '127.0.0.1' });
await dbServer.start();

const env = {
  ...process.env,
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres?sslmode=disable`,
  AUTH_JWT_SECRET: 'segredo-teste-shots-correcoes2-1234567890',
  SEED_ADMIN_NAME: 'Erides',
  SEED_ADMIN_EMAIL: 'admin@meusalao.test',
  SEED_ADMIN_PASSWORD: 'senha-admin-teste-123',
  PORT: String(API_PORT),
  PG_POOL_MAX: '1',
  NODE_ENV: 'development',
  AUTOMATION_WORKER_ENABLED: 'false',
  WHATSAPP_TOKEN: '', WHATSAPP_PHONE_NUMBER_ID: '',
  SMTP_HOST: '', SMTP_USER: '', SMTP_PASSWORD: '', EMAIL_FROM: '',
  VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '', VAPID_SUBJECT: '',
};
const api = spawn('node', ['artifacts/api-server/dist/index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let apiLog = '';
api.stdout.on('data', (c) => (apiLog += c));
api.stderr.on('data', (c) => (apiLog += c));

let web;
let browser;
try {
  assert(await waitFor(`${BASE}/healthz`), 'API descartável subiu');
  const token = (await req('POST', '/auth/login', {
    body: { email: 'admin@meusalao.test', password: 'senha-admin-teste-123' },
  })).data.token;
  assert(!!token, 'login admin');

  const openingHours = Object.fromEntries(
    Array.from({ length: 7 }, (_, i) => [String(i), { start: '08:00', end: '20:00' }]),
  );
  await req('PUT', '/admin/settings', { token, body: { openingHours, autoConfirm: true } });

  const services = [];
  for (const [name, priceCents] of [['Manicure clássica', 6000], ['Alongamento em gel', 18000], ['Pedicure spa', 9000]]) {
    const s = await req('POST', '/admin/services', { token, body: { name, durationMinutes: 60, priceCents } });
    services.push(s.data);
  }
  const schedules = Array.from({ length: 7 }, (_, weekday) => ({
    weekday, startTime: '08:00', endTime: '19:00', isActive: true,
  }));
  const profs = [];
  for (const name of ['Mariana Souza', 'Juliana Prado']) {
    const p = await req('POST', '/admin/professionals', {
      token,
      body: { name, schedules, services: services.map((s) => ({ serviceId: s.id })) },
    });
    profs.push(p.data);
  }

  const clients = [];
  for (const [name, email, whatsapp] of [
    ['Ana Beatriz', 'ana@teste.com', '11999990001'],
    ['Bia Santos', 'bia@teste.com', '11999990002'],
    ['Cida Melo', 'cida@teste.com', '11999990003'],
    ['Dora Lima', 'dora@teste.com', '11999990004'],
  ]) {
    const reg = await req('POST', '/auth/register', {
      body: { name, email, password: 'senha-cliente-123', whatsapp },
    });
    const row = (await db.query(
      `select c.id from clients c join users u on u.id=c.user_id where u.email=$1`, [email],
    )).rows[0];
    await db.query(
      `insert into consents (client_id, kind, granted, granted_at) values ($1,'marketing',true,now())`,
      [row.id],
    );
    clients.push({ name, email, token: reg.data.token, clientId: row.id });
  }

  // Atendimentos concluídos (faturamento/rankings reais).
  const tomorrow = spDate(1);
  let hour = 8;
  for (let i = 0; i < 8; i += 1) {
    const appt = await req('POST', '/admin/appointments', {
      token,
      body: {
        clientId: clients[i % 4].clientId,
        serviceId: services[i % 3].id,
        professionalId: profs[i % 2].id,
        startsAt: at(tomorrow, `${String(hour).padStart(2, '0')}:00`),
        status: 'confirmado',
        force: true,
      },
    });
    hour += 1;
    if (appt.data?.id) {
      await req('POST', `/admin/appointments/${appt.data.id}/status`, { token, body: { status: 'em_andamento' } });
      await req('POST', `/admin/appointments/${appt.data.id}/status`, { token, body: { status: 'concluido' } });
    }
  }

  // Despesas variadas.
  const cats = (await req('GET', '/admin/financial/categories', { token })).data;
  const despesaCats = cats.despesa.map((c) => c.name);
  const despesas = [
    ['Aluguel do espaço', 180000, 'pago', null],
    ['Reposição de esmaltes e gel', 46200, 'pago', null],
    ['Conta de energia', 31800, 'pendente', spDate(-2)],
    ['Internet e telefone', 14900, 'pendente', spDate(3)],
    ['Produtos de limpeza', 8750, 'pendente', spDate(12)],
  ];
  for (let i = 0; i < despesas.length; i += 1) {
    const [description, amountCents, status, dueDate] = despesas[i];
    await req('POST', '/admin/financial/transactions', {
      token,
      body: {
        kind: 'despesa',
        category: despesaCats[i % despesaCats.length],
        description, amountCents, status,
        paymentMethod: i % 2 ? 'pix' : 'dinheiro',
        ...(dueDate ? { dueDate } : {}),
      },
    });
  }
  await req('POST', '/admin/financial/transactions', {
    token,
    body: {
      kind: 'receita', category: 'Produtos', description: 'Venda de óleos e bases',
      amountCents: 37500, status: 'recebido', paymentMethod: 'credito',
    },
  });

  // Produtos da vitrine.
  for (const [name, category, priceCents, initialStock] of [
    ['Óleo de cutícula 10ml', 'Cuidados', 2500, 12],
    ['Base fortalecedora', 'Tratamento', 4200, 7],
    ['Esmalte nude rosé', 'Esmaltes', 1890, 0],
  ]) {
    await req('POST', '/admin/products', {
      token, body: { name, category, priceCents, initialStock, costCents: 900 },
    });
  }

  // Sorteios: dois apurados (ganhadoras diferentes) + um automático futuro.
  async function raffle(name, extra = {}) {
    const r = await req('POST', '/admin/raffles', {
      token,
      body: {
        name, prize: 'Manicure + pedicure', status: 'ativa',
        startsAt: at(spDate(-7), '00:00'), endsAt: at(spDate(20), '23:59'), ...extra,
      },
    });
    for (const c of clients) {
      await req('POST', `/raffles/${r.data.id}/enter`, { token: c.token, body: {} });
    }
    return r.data;
  }
  const r1 = await raffle('Sorteio de aniversário do salão');
  await req('POST', `/admin/raffles/${r1.id}/draw`, { token, body: { seed: 'shots-1' } });
  const r2 = await raffle('Sorteio semana da beleza');
  await req('POST', `/admin/raffles/${r2.id}/draw`, { token, body: { seed: 'shots-2' } });
  await raffle('Sorteio automático de fim de mês', { drawAt: at(spDate(5), '20:00'), autoDraw: true });

  // Tentativa de login falha p/ a tela de segurança.
  await req('POST', '/auth/login', { body: { email: 'ana@teste.com', password: 'errada-123' } });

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
      .find((b) => /entrar/i.test(b.textContent || ''))?.click();
  });
  await sleep(3000);
  await page.evaluate(() => {
    [...document.querySelectorAll('button')]
      .find((b) => /pular por agora/i.test(b.textContent || ''))?.click();
  });
  await sleep(800);

  async function shot(view, file, { scrollTo = null, mobile = false } = {}) {
    await page.setViewport(mobile
      ? { width: 390, height: 844 }
      : { width: 1440, height: 1000 });
    await page.evaluate((v) => { window.location.hash = `/${v}`; }, view);
    await sleep(2500);
    if (scrollTo) {
      await page.evaluate((text) => {
        const el = [...document.querySelectorAll('h2,h3')]
          .find((h) => (h.textContent || '').includes(text));
        el?.scrollIntoView({ block: 'start' });
        window.scrollBy(0, -90);
      }, scrollTo);
      await sleep(700);
    }
    const text = await page.evaluate(() => document.body.innerText);
    assert(!text.includes('Módulo em implantação'), `${view} sem placeholder`);
    assert(!text.includes('[object Object]'), `${view} sem [object Object]`);
    await page.screenshot({ path: `${SHOTS}${file}` });
    console.log(`SHOT ${file}`);
    return text;
  }

  const fatText = await shot('faturamento', '01-faturamento-desktop.png');
  assert(fatText.includes('Faturamento bruto') && fatText.includes('Comparativo'),
    'faturamento com indicadores e comparativo');
  await shot('faturamento', '02-faturamento-mobile.png', { mobile: true });
  const despText = await shot('despesas', '03-despesas-desktop.png');
  assert(despText.includes('Despesas pagas') && despText.includes('Próximas contas'),
    'despesas com indicadores e contas');
  const secText = await shot('seguranca', '04-seguranca-desktop.png');
  assert(secText.includes('Sessões ativas') && secText.includes('Logins recusados'),
    'segurança com sessões e tentativas');
  const sortText = await shot('sorteios', '05-sorteios-desktop.png');
  assert(sortText.includes('Regra de não-repetição'), 'sorteio documenta não-repetição');
  const histText = await shot('sorteios', '06-sorteio-historico-ganhadoras.png',
    { scrollTo: 'Histórico de ganhadoras' });
  assert(histText.includes('Histórico de ganhadoras'), 'histórico de ganhadoras visível');

  // Vitrine como cliente.
  await page.evaluate((t) => localStorage.setItem('meu-salao-token', t), clients[0].token);
  await page.goto(`http://127.0.0.1:${WEB_PORT}/#/produtos`, { waitUntil: 'networkidle2', timeout: 60000 });
  await page.reload({ waitUntil: 'networkidle2', timeout: 60000 });
  await sleep(3000);
  const vitrineText = await page.evaluate(() => document.body.innerText);
  assert(vitrineText.includes('Óleo de cutícula') && vitrineText.includes('Disponível'),
    'vitrine da cliente com produtos reais');
  assert(!vitrineText.includes('Módulo em implantação'), 'vitrine sem placeholder');
  await page.screenshot({ path: `${SHOTS}07-produtos-cliente.png` });
  console.log('SHOT 07-produtos-cliente.png');

  console.log(`Screenshots em ${SHOTS}`);
} finally {
  if (browser) await browser.close().catch(() => undefined);
  if (web) web.kill('SIGTERM');
  api.kill('SIGTERM');
  await sleep(300);
  await dbServer.stop().catch(() => undefined);
  await db.close().catch(() => undefined);
}
