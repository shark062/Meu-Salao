// Screenshots Fase 7 — Automações (banco descartável PGlite, dados reais de teste).
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const API_PORT = 18089, WEB_PORT = 14178, DB_PORT = 15440;
const BASE = `http://127.0.0.1:${API_PORT}/api`;
const SHOTS = new URL('../../meu-salao-preview/fase7/', import.meta.url).pathname;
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
const env = {
  ...process.env,
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres?sslmode=disable`,
  AUTH_JWT_SECRET: 'segredo-teste-shots-fase7-com-mais-de-32-caracteres',
  SEED_ADMIN_NAME: 'Erides', SEED_ADMIN_EMAIL: 'admin@meusalao.test',
  SEED_ADMIN_PASSWORD: 'senha-admin-teste-123',
  PORT: String(API_PORT), PG_POOL_MAX: '1', NODE_ENV: 'development',
  AUTOMATION_WORKER_ENABLED: 'false',
};
const api = spawn('node', ['artifacts/api-server/dist/index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; api.stdout.on('data', (d) => (log += d)); api.stderr.on('data', (d) => (log += d));
let web, browser;
try {
  if (!(await waitFor(`${BASE}/healthz`))) throw new Error('api não subiu: ' + log.slice(-500));
  const tok = (await req('POST', '/auth/login', { body: { email: 'admin@meusalao.test', password: 'senha-admin-teste-123' } })).data.token;
  const openingHours = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [String(i), { start: '08:00', end: '20:00' }]));
  await req('PUT', '/admin/settings', { token: tok, body: { openingHours, autoConfirm: true } });
  await req('PUT', '/admin/automations/settings', { token: tok, body: { settings: {
    reminders: { enabled: true, before24h: true, sameDay: true, sameDayTime: '08:00', before2h: true },
    birthday: { enabled: true, time: '09:00' },
    birthdayDiscount: { enabled: true, kind: 'percentual', value: 20, serviceIds: [], windowDaysBefore: 0, windowDaysAfter: 7, maxUsesPerClient: 1 },
  } } });

  const svc = (await req('POST', '/admin/services', { token: tok, body: { name: 'Alongamento em fibra', durationMinutes: 120, priceCents: 22000 } })).data.id;
  const schedules = Array.from({ length: 7 }, (_, weekday) => ({ weekday, startTime: '08:00', endTime: '19:00', isActive: true }));
  const prof = (await req('POST', '/admin/professionals', { token: tok, body: { name: 'Erides Silva', schedules, services: [{ serviceId: svc }] } })).data.id;

  const today = spDate(0), tomorrow = spDate(1);
  const maria = await req('POST', '/auth/register', { body: { name: 'Maria Clara Souza', email: 'maria@teste.com', password: 'senha-maria-123', whatsapp: '11999990000', birthDate: `1995-${today.slice(5)}` } });
  const joana = await req('POST', '/auth/register', { body: { name: 'Joana Lima', email: 'joana@teste.com', password: 'senha-joana-123', whatsapp: '11988880000', birthDate: `1998-${spDate(3).slice(5)}` } });
  const mariaClient = (await db.query(`select c.id from clients c join users u on u.id=c.user_id where u.email='maria@teste.com'`)).rows[0];
  await db.query(`insert into consents (client_id, kind, granted, granted_at) values ($1,'marketing',true,now())`, [mariaClient.id]);

  const promo = await req('POST', '/admin/promotions', { token: tok, body: { name: 'Semana da Fibra — 15% OFF', description: 'Alongamento em fibra com 15% de desconto nesta semana.', discountKind: 'percentual', discountValue: 15, serviceIds: [svc], maxUses: 20, maxUsesPerClient: 1, isActive: true } });
  await req('POST', '/me/appointments', { token: maria.data.token, body: { serviceId: svc, professionalId: prof, startsAt: `${tomorrow}T14:00:00-03:00`, promotionId: promo.data.id } });
  await req('POST', '/me/appointments', { token: joana.data.token, body: { serviceId: svc, professionalId: prof, startsAt: `${tomorrow}T16:00:00-03:00`, promotionId: promo.data.id } });

  const raffle = await req('POST', '/admin/raffles', { token: tok, body: { name: 'Sorteio de aniversário do salão', prize: 'Manicure + spa dos pés', rules: 'Participação gratuita para clientes cadastradas.', status: 'ativa', startsAt: `${today}T00:00:00-03:00`, endsAt: `${spDate(7)}T23:59:00-03:00`, drawAt: `${spDate(7)}T20:00:00-03:00` } });
  await req('POST', `/raffles/${raffle.data.id}/enter`, { token: maria.data.token, body: {} });
  await req('POST', `/raffles/${raffle.data.id}/enter`, { token: joana.data.token, body: {} });
  await req('POST', '/admin/automations/run', { token: tok, body: { now: `${today}T09:00:00-03:00` } });

  web = spawn('node', ['node_modules/vite/bin/vite.js', 'preview', '--port', String(WEB_PORT), '--host', '127.0.0.1'], { cwd: 'artifacts/meu-salao', env: { ...process.env, VITE_API_PROXY: `http://127.0.0.1:${API_PORT}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  if (!(await waitFor(`http://127.0.0.1:${WEB_PORT}/`))) throw new Error('web não subiu');
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/home/hatch/workspace/menu-test/chrome-linux/chrome', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage();
  const shot = async (name, w, h) => { await page.setViewport({ width: w, height: h }); await sleep(1200); await page.screenshot({ path: SHOTS + name }); console.log('SHOT', name); };
  const openMenuItem = async (label) => {
    await page.evaluate(() => document.querySelector('button[aria-label="Abrir menu"]')?.click());
    await sleep(700);
    await page.evaluate((text) => { [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === text)?.click(); }, label);
    await sleep(2200);
  };
  await page.setViewport({ width: 1440, height: 1000 });
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle2', timeout: 60000 });
  await sleep(800);
  const inputs = await page.$$('input');
  await inputs[0].type('admin@meusalao.test');
  await inputs[1].type('senha-admin-teste-123');
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /entrar|acessar|login/i.test(b.textContent || ''))?.click());
  await sleep(3000);

  await openMenuItem('Mensagens automáticas');
  await shot('01-automacoes-desktop.png', 1440, 1000);
  await page.evaluate(() => window.scrollTo(0, 1000)); await sleep(800);
  await shot('02-automacoes-config-desktop.png', 1440, 1000);
  await openMenuItem('Promoções');
  await shot('03-promocoes-desktop.png', 1440, 1000);
  await openMenuItem('Sorteios');
  await shot('04-sorteios-desktop.png', 1440, 1000);
  await openMenuItem('Aniversariantes');
  await shot('05-aniversariantes-desktop.png', 1440, 1000);
  await openMenuItem('Mensagens automáticas');
  await shot('06-automacoes-mobile.png', 390, 844);
  await openMenuItem('Promoções');
  await shot('07-promocoes-mobile.png', 390, 844);
  await openMenuItem('Sorteios');
  await shot('08-sorteios-mobile.png', 390, 844);
  const text = await page.evaluate(() => document.body.innerText);
  console.log('sorteios renderiza:', /sorteio|particip/i.test(text));
} finally {
  if (browser) await browser.close().catch(() => {});
  if (web) web.kill();
  api.kill();
  await server.stop().catch(() => {});
  await db.close().catch(() => {});
}
