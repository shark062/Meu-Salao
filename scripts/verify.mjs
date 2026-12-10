// Verificação de runtime (banco descartável PGlite) + screenshots.
// Uso: node scripts/verify.mjs   (requer builds prontos)
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const API_PORT = 18080;
const WEB_PORT = 14173;
const DB_PORT = 15432;
const BASE = `http://127.0.0.1:${API_PORT}/api`;
const SHOTS = new URL('../../meu-salao-preview/', import.meta.url).pathname;

let pass = 0, fail = 0;
const results = [];
function check(name, cond, extra = '') {
  if (cond) { pass++; results.push(`PASS ${name}`); }
  else { fail++; results.push(`FAIL ${name} ${extra}`); }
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(url, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url); if (r.ok) return true; } catch {}
    await sleep(1000);
  }
  return false;
}

const db = await PGlite.create();
const server = new PGLiteSocketServer({ db, port: DB_PORT, host: '127.0.0.1' });
await server.start();

const env = {
  ...process.env,
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres?sslmode=disable`,
  AUTH_JWT_SECRET: 'segredo-de-teste-descartavel-com-mais-de-32-caracteres',
  SEED_ADMIN_NAME: 'Erides',
  SEED_ADMIN_EMAIL: 'admin@meusalao.test',
  SEED_ADMIN_PASSWORD: 'senha-admin-teste-123',
  PORT: String(API_PORT),
  PG_POOL_MAX: '1', // PGlite aceita uma conexão por vez; pool serializa a fila
  NODE_ENV: 'development',
};
const api = spawn('node', ['artifacts/api-server/dist/index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let apiLog = '';
api.stdout.on('data', (d) => (apiLog += d));
api.stderr.on('data', (d) => (apiLog += d));

try {
  check('api sobe (healthz)', await waitFor(`${BASE}/healthz`));

  const settings = await req('GET', '/salon/settings');
  check('settings público com nome Meu Salão', settings.status === 200 && settings.data?.salonName === 'Meu Salão', JSON.stringify(settings.data));

  const services = await req('GET', '/services');
  check('catálogo inicial de serviços (11, preço a definir)', Array.isArray(services.data) && services.data.length === 11 && services.data.every((s) => s.priceCents === null), `n=${services.data?.length}`);

  // Cadastro cliente A e B
  const regA = await req('POST', '/auth/register', { body: { name: 'Maria Clara Souza', email: 'maria@teste.com', password: 'senha-maria-123', whatsapp: '11999990000' } });
  check('cadastro cliente A 201 + token', regA.status === 201 && !!regA.data?.token && regA.data.user.role === 'client');
  const regB = await req('POST', '/auth/register', { body: { name: 'Joana Lima', email: 'joana@teste.com', password: 'senha-joana-123' } });
  check('cadastro cliente B 201', regB.status === 201);
  const dup = await req('POST', '/auth/register', { body: { name: 'Maria Clone', email: 'maria@teste.com', password: 'senha-clone-123' } });
  check('e-mail duplicado 409', dup.status === 409);
  const tokA = regA.data.token, tokB = regB.data.token;

  const loginBad = await req('POST', '/auth/login', { body: { email: 'maria@teste.com', password: 'errada-12345' } });
  check('login senha errada 401', loginBad.status === 401);
  const loginA = await req('POST', '/auth/login', { body: { email: 'maria@teste.com', password: 'senha-maria-123' } });
  check('login cliente A', loginA.status === 200 && !!loginA.data?.token);

  // Separação de permissões (explícito)
  for (const [label, path] of [['dashboard', '/admin/dashboard'], ['users', '/admin/users'], ['clients', '/admin/clients'], ['appointments admin', '/admin/appointments']]) {
    const r = await req('GET', path, { token: tokA });
    check(`cliente NÃO acessa ${label} (403)`, r.status === 403, `status=${r.status}`);
  }
  const noAuth = await req('GET', '/admin/dashboard');
  check('sem login não acessa admin (401)', noAuth.status === 401);
  const roleEscalation = await req('PATCH', `/admin/users/${regA.data.user.id}/role`, { token: tokA, body: { role: 'admin' } });
  check('cliente NÃO se promove a admin (403)', roleEscalation.status === 403);

  // Isolamento entre clientes
  const prefA = await req('PUT', '/me/preferences', { token: tokA, body: { theme: { mode: 'light', accent: '#C5A15B', marker: 'da-maria' } } });
  check('personalização A salva', prefA.status === 200);
  const prefB = await req('GET', '/me/preferences', { token: tokB });
  check('personalização de B não vaza a de A', prefB.status === 200 && prefB.data?.theme?.marker !== 'da-maria');
  const prefA2 = await req('GET', '/me/preferences', { token: tokA });
  check('personalização A persiste no servidor', prefA2.data?.theme?.marker === 'da-maria' && prefA2.data?.theme?.mode === 'light');
  const apptsA = await req('GET', '/me/appointments', { token: tokA });
  check('agendamentos próprios (lista real vazia)', apptsA.status === 200 && Array.isArray(apptsA.data) && apptsA.data.length === 0);
  const notifB = await req('POST', '/me/notifications/999999/read', { token: tokB });
  check('notificação de outra/inexistente 404', notifB.status === 404);

  // Admin
  const loginAdmin = await req('POST', '/auth/login', { body: { email: 'admin@meusalao.test', password: 'senha-admin-teste-123' } });
  check('login admin (seed via env)', loginAdmin.status === 200 && loginAdmin.data?.user?.role === 'admin');
  const tokAdmin = loginAdmin.data.token;
  const dash = await req('GET', '/admin/dashboard', { token: tokAdmin });
  check('dashboard admin reflete banco real (2 clientes, receita 0)', dash.status === 200 && dash.data?.totalClients === 2 && dash.data?.revenueMonthCents === 0, JSON.stringify(dash.data));
  const clients = await req('GET', '/admin/clients', { token: tokAdmin });
  check('admin lista clientes reais', clients.status === 200 && Array.isArray(clients.data) && clients.data.length === 2);
  const svc = await req('POST', '/admin/services', { token: tokAdmin, body: { name: 'Banho de gel', durationMinutes: 60, priceCents: 9000 } });
  check('admin cria serviço com preço', svc.status === 201 || svc.status === 200, `status=${svc.status}`);
  const theme = await req('PUT', '/admin/theme', { token: tokAdmin, body: { theme: { mode: 'dark', accent: '#D8B66B' } } });
  check('admin define tema oficial', theme.status === 200);
  const salonTheme = await req('GET', '/salon/theme');
  check('tema oficial público', salonTheme.data?.theme?.accent === '#D8B66B');

  // Recuperação de senha honesta (sem SMTP)
  const forgot = await req('POST', '/auth/forgot-password', { body: { email: 'maria@teste.com' } });
  check('forgot sem SMTP: ok + emailConfigured=false (sem simular)', forgot.status === 200 && forgot.data?.ok === true && forgot.data?.emailConfigured === false);

  // Logout revoga sessão
  const logout = await req('POST', '/auth/logout', { token: tokB });
  const meAfter = await req('GET', '/auth/me', { token: tokB });
  check('logout revoga sessão (me 401 depois)', logout.status === 200 && meAfter.status === 401);

  // Saudação por horário (lógica America/Sao_Paulo)
  const hourSP = Number(new Intl.DateTimeFormat('pt-BR', { hour: 'numeric', hour12: false, timeZone: 'America/Sao_Paulo' }).format(new Date()));
  const expected = hourSP >= 5 && hourSP < 12 ? 'Bom dia' : hourSP >= 12 && hourSP < 18 ? 'Boa tarde' : 'Boa noite';
  results.push(`INFO hora SP=${hourSP} saudação esperada="${expected}" (conferida no screenshot)`);

  // ---- Screenshots ----
  const web = spawn('node', ['node_modules/vite/bin/vite.js', 'preview', '--port', String(WEB_PORT), '--host', '127.0.0.1'], {
    cwd: 'artifacts/meu-salao',
    env: { ...process.env, VITE_API_PROXY: `http://127.0.0.1:${API_PORT}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    check('frontend preview sobe', await waitFor(`http://127.0.0.1:${WEB_PORT}/`));
    const browser = await puppeteer.launch({
      executablePath: process.env.CHROME_PATH || '/home/hatch/workspace/menu-test/chrome-linux/chrome',
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    const page = await browser.newPage();
    const shot = async (name, w, h) => {
      await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
      await sleep(1200);
      await page.screenshot({ path: `${SHOTS}${name}` });
      results.push(`SHOT ${name}`);
    };
    await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle2', timeout: 60000 });
    await shot('01-login-desktop.png', 1366, 900);
    await shot('02-login-mobile.png', 390, 844);

    // Login como cliente Maria
    await page.setViewport({ width: 390, height: 844 });
    const inputs = await page.$$('input');
    // email + senha são os dois primeiros inputs visíveis do login
    await inputs[0].type('maria@teste.com');
    await inputs[1].type('senha-maria-123');
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => /entrar|acessar|login/i.test(b.textContent || ''));
      btn?.click();
    });
    await sleep(2500);
    await shot('03-painel-cliente-mobile.png', 390, 844);
    await shot('04-painel-cliente-desktop.png', 1366, 900);
    const bodyText = await page.evaluate(() => document.body.innerText);
    check('saudação dinâmica no painel da cliente', bodyText.includes(expected) && bodyText.includes('Maria'), bodyText.slice(0, 200));

    // Logout e login admin
    await page.evaluate(() => localStorage.removeItem('meu-salao-token'));
    await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle2' });
    await sleep(800);
    const inputs2 = await page.$$('input');
    await inputs2[0].type('admin@meusalao.test');
    await inputs2[1].type('senha-admin-teste-123');
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => /entrar|acessar|login/i.test(b.textContent || ''));
      btn?.click();
    });
    await sleep(2500);
    await page.waitForFunction(
      () => !document.body.innerText.includes('Carregando indicadores'),
      { timeout: 60000 },
    ).catch(() => {});
    await shot('05-dashboard-admin-desktop.png', 1366, 900);
    await shot('06-dashboard-admin-mobile.png', 390, 844);
    const adminText = await page.evaluate(() => document.body.innerText);
    check('saudação dinâmica no dashboard admin (Erides)', adminText.includes(expected) && adminText.includes('Erides'), adminText.slice(0, 200));
    await browser.close();
  } finally {
    web.kill('SIGTERM');
  }
} catch (err) {
  fail++;
  results.push(`FAIL exceção: ${err?.stack || err}`);
  results.push('API LOG (trecho): ' + apiLog.slice(-1500));
} finally {
  api.kill('SIGTERM');
  await sleep(500);
  try { await server.stop(); } catch {}
  try { await db.close(); } catch {}
}

console.log(results.join('\n'));
console.log(`\nTOTAL: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
