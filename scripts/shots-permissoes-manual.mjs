// Screenshots frente A: permissões + agendamento manual + profissional.
// Banco descartável PGlite; saída ~/workspace/meu-salao-preview/correcoes2/A-*.png
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const API_PORT = 18253, WEB_PORT = 14197, DB_PORT = 15603;
const BASE = `http://127.0.0.1:${API_PORT}/api`;
const SHOTS = new URL('../../meu-salao-preview/correcoes2/', import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(url) {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(url)).ok) return true; } catch {} await sleep(500); }
  return false;
}
async function req(method, path, { token, body } = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null; try { data = await r.json(); } catch {}
  return { status: r.status, data };
}

const db = await PGlite.create();
const server = new PGLiteSocketServer({ db, port: DB_PORT, host: '127.0.0.1' });
await server.start();
const env = {
  ...process.env,
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres?sslmode=disable`,
  AUTH_JWT_SECRET: 'shots-permissoes-secret-shots-123456',
  SEED_ADMIN_NAME: 'Erides', SEED_ADMIN_EMAIL: 'admin@meusalao.test',
  SEED_ADMIN_PASSWORD: 'senha-admin-teste-123',
  PORT: String(API_PORT), PG_POOL_MAX: '1', NODE_ENV: 'development',
  AUTOMATION_WORKER_ENABLED: 'false',
};
delete env.TRUST_PROXY;
const api = spawn('node', ['artifacts/api-server/dist/index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let web, browser;
try {
  if (!(await waitFor(`${BASE}/healthz`))) throw new Error('api não subiu');
  const tok = (await req('POST', '/auth/login', {
    body: { email: 'admin@meusalao.test', password: 'senha-admin-teste-123' },
  })).data.token;
  const openingHours = Object.fromEntries(
    Array.from({ length: 7 }, (_, i) => [String(i), { start: '08:00', end: '20:00' }]));
  await req('PUT', '/admin/settings', { token: tok, body: { openingHours, autoConfirm: true } });
  const svc = (await req('POST', '/admin/services', {
    token: tok, body: { name: 'Alongamento em fibra', durationMinutes: 120, priceCents: 22000 },
  })).data;
  await req('POST', '/admin/services', {
    token: tok, body: { name: 'Manicure clássica', durationMinutes: 60, priceCents: 6000 },
  });
  const schedules = Array.from({ length: 7 }, (_, weekday) => (
    { weekday, startTime: '08:00', endTime: '19:00', isActive: true }));
  const paula = (await req('POST', '/admin/professionals', {
    token: tok, body: { name: 'Paula Souza', schedules, services: [{ serviceId: svc.id }] },
  })).data;
  const account = await req('POST', `/admin/professionals/${paula.id}/account`, {
    token: tok, body: { email: 'paula@teste.com' },
  });
  const temp = account.data.temporaryPassword;
  await req('POST', '/admin/clients', { token: tok, body: { name: 'Ana Beatriz', whatsapp: '11987654321' } });
  await req('POST', '/auth/register', {
    body: { name: 'Maria Cliente', email: 'maria@teste.com', password: 'senha-maria-123', whatsapp: '11912345678' },
  });

  web = spawn('node', ['node_modules/vite/bin/vite.js', 'preview', '--port', String(WEB_PORT), '--host', '127.0.0.1'],
    { cwd: 'artifacts/meu-salao', env: { ...process.env, VITE_API_PROXY: `http://127.0.0.1:${API_PORT}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  if (!(await waitFor(`http://127.0.0.1:${WEB_PORT}/`))) throw new Error('web não subiu');
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/home/hatch/workspace/menu-test/chrome-linux/chrome',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', String(e).slice(0, 160)));
  const shot = async (file) => { await sleep(600); await page.screenshot({ path: SHOTS + file }); console.log('shot', file); };
  const loginUI = async (email, password) => {
    await page.setViewport({ width: 390, height: 844 });
    await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle2', timeout: 60000 });
    await sleep(700);
    await page.evaluate(() => localStorage.clear());
    await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle2', timeout: 60000 });
    await sleep(800);
    const inputs = await page.$$('input');
    await inputs[0].type(email);
    await inputs[1].type(password);
    await page.evaluate(() => [...document.querySelectorAll('button')]
      .find((b) => /entrar/i.test(b.textContent || ''))?.click());
    await sleep(2800);
    await page.evaluate(() => [...document.querySelectorAll('button')]
      .find((b) => /pular por agora/i.test(b.textContent || ''))?.click());
    await sleep(700);
  };
  const openMenu = async () => {
    await page.evaluate(() => document.querySelector('button[aria-label="Abrir menu"]')?.click());
    await sleep(700);
  };
  const clickMenu = async (label) => {
    await openMenu();
    const ok = await page.evaluate((text) => {
      const b = [...document.querySelectorAll('nav button')]
        .find((x) => (x.textContent || '').trim().startsWith(text));
      b?.click(); return Boolean(b);
    }, label);
    console.log('menu', label, ok);
    await sleep(2200);
  };
  const clickText = async (text) => {
    const ok = await page.evaluate((t) => {
      const b = [...document.querySelectorAll('button')]
        .find((x) => (x.textContent || '').trim().startsWith(t));
      b?.click(); return Boolean(b);
    }, text);
    console.log('click', text, ok);
    await sleep(1500);
  };

  await loginUI('maria@teste.com', 'senha-maria-123');
  await openMenu();
  await shot('A-01-cliente-menu-sem-admin.png');
  console.log('menu cliente tem item admin?', await page.evaluate(
    () => /Financeiro|Agenda geral/.test(document.querySelector('nav')?.textContent || '')));
  await page.evaluate(() => document.querySelector('button[aria-label="Fechar menu"]')?.click());
  await sleep(500);
  await page.evaluate(() => { window.location.hash = '/financeiro'; });
  await sleep(1500);
  await shot('A-02-cliente-url-admin-bloqueada.png');
  console.log('hash #/financeiro abriu financeiro?', await page.evaluate(
    () => /Fluxo de caixa|Faturamento/.test(document.body.textContent || '')));

  await loginUI('admin@meusalao.test', 'senha-admin-teste-123');
  await clickMenu('Agenda geral');
  await shot('A-03-admin-agenda-botao-manual.png');
  await clickText('Novo agendamento manual');
  await shot('A-04-admin-manual-cliente-existente.png');
  await clickText('Cliente nova');
  await page.evaluate(() => {
    const set = (label, value) => {
      const input = [...document.querySelectorAll('input')]
        .find((i) => i.closest('div')?.querySelector('label')?.textContent?.includes(label));
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    };
    set('Nome da cliente', 'Cliente Sem Celular');
    set('WhatsApp', '11977776666');
    set('E-mail', 'sem.celular@teste.com');
  });
  await sleep(600);
  await shot('A-05-admin-manual-cliente-nova.png');

  await loginUI('paula@teste.com', temp);
  await shot('A-06-profissional-trocar-senha-temporaria.png');
  const inputs = await page.$$('input[type="password"]');
  if (inputs.length >= 3) {
    await inputs[0].type(temp);
    await inputs[1].type('senha-definitiva-paula-123');
    await inputs[2].type('senha-definitiva-paula-123');
    await clickText('Salvar nova senha e entrar');
    await sleep(1500);
  }
  await openMenu();
  await shot('A-07-profissional-menu-escopo-dela.png');
  await clickMenu('Minha agenda');
  await shot('A-08-profissional-minha-agenda-manual.png');
  await clickText('Novo agendamento manual');
  await shot('A-09-profissional-manual-agenda-dela.png');
} finally {
  await browser?.close().catch(() => {});
  web?.kill('SIGTERM');
  api.kill('SIGTERM');
  await server.stop().catch(() => {});
  await db.close().catch(() => {});
}
console.log('shots em', SHOTS);
