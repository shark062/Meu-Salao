// Screenshots Fase 6 — Financeiro com gráficos pizza (banco descartável PGlite).
// Uso: node scripts/shots-fase6.mjs   (requer builds prontos)
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const API_PORT = 18087, WEB_PORT = 14177, DB_PORT = 15439;
const BASE = `http://127.0.0.1:${API_PORT}/api`;
const SHOTS = new URL('../../meu-salao-preview/fase6/', import.meta.url).pathname;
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

const db = await PGlite.create();
const server = new PGLiteSocketServer({ db, port: DB_PORT, host: '127.0.0.1' });
await server.start();
const env = { ...process.env, DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres`, AUTH_JWT_SECRET: 'segredo-teste-fase6-0123456789abcdef', SEED_ADMIN_NAME: 'Erides', SEED_ADMIN_EMAIL: 'admin@meusalao.test', SEED_ADMIN_PASSWORD: 'senha-admin-teste-123', PORT: String(API_PORT), PG_POOL_MAX: '1', NODE_ENV: 'development' };
const api = spawn('node', ['artifacts/api-server/dist/index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; api.stdout.on('data', (d) => (log += d)); api.stderr.on('data', (d) => (log += d));
let web, browser;
try {
  if (!(await waitFor(`${BASE}/healthz`))) throw new Error('api não subiu: ' + log.slice(-500));
  const login = await req('POST', '/auth/login', { body: { email: 'admin@meusalao.test', password: 'senha-admin-teste-123' } });
  const tok = login.data.token;
  const openingHours = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [String(i), { start: '08:00', end: '20:00' }]));
  await req('PUT', '/admin/settings', { token: tok, body: { openingHours, cancelMinHours: 2, rescheduleMinHours: 2, slotStepMinutes: 30, minBookingLeadMinutes: 30, bookingAdvanceDays: 60, autoConfirm: false } });

  const mkService = async (name, priceCents, commissionPercent) => (await req('POST', '/admin/services', { token: tok, body: { name, durationMinutes: 60, priceCents, commissionPercent } })).data.id;
  const fibra = await mkService('Alongamento em fibra', 22000, 30);
  const gel = await mkService('Manutenção em gel', 14000, 30);
  const mani = await mkService('Manicure', 6000, 40);
  const pedi = await mkService('Pedicure', 7000, 40);
  const spa = await mkService('Spa dos pés', 9000, 35);
  const schedules = Array.from({ length: 7 }, (_, weekday) => ({ weekday, startTime: '08:00', endTime: '19:00', isActive: true }));
  const profA = (await req('POST', '/admin/professionals', { token: tok, body: { name: 'Mariana Souza', commissionPercent: 35, schedules, services: [{ serviceId: fibra }, { serviceId: gel }, { serviceId: mani }] } })).data.id;
  const profB = (await req('POST', '/admin/professionals', { token: tok, body: { name: 'Juliana Lima', commissionPercent: 35, schedules, services: [{ serviceId: pedi }, { serviceId: spa }, { serviceId: mani }] } })).data.id;

  const today = spDate(0), tomorrow = spDate(1);
  const names = ['Ana Beatriz', 'Camila Rocha', 'Fernanda Alves', 'Patrícia Gomes', 'Renata Dias', 'Larissa Melo'];
  const clients = [];
  for (const [i, name] of names.entries()) clients.push((await req('POST', '/admin/clients', { token: tok, body: { name, birthDate: i === 0 ? `1995-${today.slice(5)}` : undefined } })).data.id);

  const jobs = [[0, fibra, profA, '09:00'], [1, gel, profA, '11:00'], [2, mani, profB, '09:00'], [3, pedi, profB, '11:00'], [4, spa, profB, '14:00'], [5, fibra, profA, '14:00']];
  for (const [ci, svc, prof, time] of jobs) {
    const a = await req('POST', '/admin/appointments', { token: tok, body: { clientId: clients[ci], serviceId: svc, professionalId: prof, startsAt: `${tomorrow}T${time}:00-03:00`, status: 'confirmado', force: true } });
    if (ci === 0) await req('POST', '/admin/financial/deposits', { token: tok, body: { appointmentId: a.data.id, amountCents: 5000, paymentMethod: 'pix' } });
    await req('POST', `/admin/appointments/${a.data.id}/status`, { token: tok, body: { status: 'em_andamento' } });
    await req('POST', `/admin/appointments/${a.data.id}/status`, { token: tok, body: { status: 'concluido' } });
  }
  // próximo atendimento (dashboard)
  await req('POST', '/admin/appointments', { token: tok, body: { clientId: clients[1], serviceId: gel, professionalId: profA, startsAt: `${tomorrow}T16:00:00-03:00`, status: 'confirmado', force: true } });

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

  // paga parte das comissões
  const comms = await req('GET', '/admin/financial/commissions?status=pendente', { token: tok });
  const ids = (comms.data.items || []).slice(0, 3).map((c) => c.id);
  if (ids.length) await req('POST', '/admin/financial/commissions/pay', { token: tok, body: { commissionIds: ids, paymentMethod: 'pix' } });

  web = spawn('node', ['node_modules/vite/bin/vite.js', 'preview', '--port', String(WEB_PORT), '--host', '127.0.0.1'], { cwd: 'artifacts/meu-salao', env: { ...process.env, VITE_API_PROXY: `http://127.0.0.1:${API_PORT}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  if (!(await waitFor(`http://127.0.0.1:${WEB_PORT}/`))) throw new Error('web não subiu');
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/home/hatch/workspace/menu-test/chrome-linux/chrome', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage();
  const shot = async (name, w, h) => { await page.setViewport({ width: w, height: h }); await sleep(1000); await page.screenshot({ path: SHOTS + name }); console.log('SHOT', name); };
  const openMenuItem = async (label) => {
    await page.evaluate(() => document.querySelector('button[aria-label="Abrir menu"]')?.click());
    await sleep(700);
    await page.evaluate((text) => { [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === text)?.click(); }, label);
    await sleep(2000);
  };
  await page.setViewport({ width: 1440, height: 1000 });
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle2', timeout: 60000 });
  await sleep(800);
  const inputs = await page.$$('input');
  await inputs[0].type('admin@meusalao.test');
  await inputs[1].type('senha-admin-teste-123');
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /entrar|acessar|login/i.test(b.textContent || ''))?.click());
  await sleep(3000);
  await shot('01-dashboard-desktop.png', 1440, 1000);
  await openMenuItem('Financeiro');
  await shot('02-financeiro-desktop.png', 1440, 1000);
  await page.evaluate(() => window.scrollTo(0, 900)); await sleep(800);
  await shot('03-financeiro-pizzas-desktop.png', 1440, 1000);
  await openMenuItem('Relatórios');
  await shot('04-relatorios-desktop.png', 1440, 1000);
  await openMenuItem('Fluxo de caixa');
  await shot('05-fluxo-caixa-desktop.png', 1440, 1000);
  await openMenuItem('Comissões');
  await shot('06-comissoes-desktop.png', 1440, 1000);
  await openMenuItem('Financeiro');
  await shot('07-financeiro-mobile.png', 390, 844);
  await page.evaluate(() => window.scrollTo(0, 1400)); await sleep(800);
  await shot('08-financeiro-pizzas-mobile.png', 390, 844);
  const text = await page.evaluate(() => document.body.innerText);
  console.log('financeiro renderiza:', /faturamento|recebido|saldo/i.test(text));
} finally {
  if (browser) await browser.close().catch(() => {});
  if (web) web.kill();
  api.kill();
  await server.stop().catch(() => {});
}
