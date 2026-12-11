// Screenshots da importação de contatos com BOTÃO ÚNICO e detecção
// automática: sem seletor nativo (Safari/Firefox/computador) o toque abre
// o arquivo; com Contact Picker (mock, Chrome Android) abre a agenda.
// Banco descartável PGlite; requer builds (api dist + meu-salao dist).
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const API_PORT = 18131;
const WEB_PORT = 14301;
const DB_PORT = 15481;
const BASE = `http://127.0.0.1:${API_PORT}/api`;
const SHOTS = new URL('../../meu-salao-preview/importar-contatos/', import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(url) {
  for (let i = 0; i < 60; i += 1) {
    try { const r = await fetch(url); if (r.ok) return true; } catch {}
    await sleep(1000);
  }
  return false;
}
function assert(cond, msg) {
  if (!cond) throw new Error(`FALHOU: ${msg}`);
  console.log(`PASS ${msg}`);
}

const db = await PGlite.create();
const dbServer = new PGLiteSocketServer({ db, port: DB_PORT, host: '127.0.0.1' });
await dbServer.start();

const env = {
  ...process.env,
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres?sslmode=disable`,
  AUTH_JWT_SECRET: 'segredo-teste-importar-contatos-0123456789',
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
let web;
let browser;
try {
  assert(await waitFor(`${BASE}/healthz`), 'API descartável subiu');
  web = spawn(
    'node',
    ['node_modules/vite/bin/vite.js', 'preview', '--port', String(WEB_PORT), '--host', '127.0.0.1'],
    { cwd: 'artifacts/meu-salao', env: { ...process.env, VITE_API_PROXY: `http://127.0.0.1:${API_PORT}` }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  assert(await waitFor(`http://127.0.0.1:${WEB_PORT}/`), 'frontend descartável subiu');

  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || '/home/hatch/workspace/menu-test/chrome-linux/chrome',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844 });
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle2', timeout: 60000 });
  await sleep(700);
  const inputs = await page.$$('input');
  await inputs[0].type('admin@meusalao.test');
  await inputs[1].type('senha-admin-teste-123');
  await page.evaluate(() => {
    [...document.querySelectorAll('button')].find((b) => /entrar/i.test(b.textContent || ''))?.click();
  });
  await sleep(3000);
  await page.evaluate(() => {
    [...document.querySelectorAll('button')].find((b) => /pular por agora/i.test(b.textContent || ''))?.click();
  });
  await sleep(800);

  // 1) Sem seletor nativo (iPhone/Firefox/computador): um botão só,
  // frase curta, ajuda escondida; o toque abre o seletor de arquivo.
  await page.evaluate(() => { window.location.hash = '/importar-contatos'; });
  await sleep(2500);
  let text = await page.evaluate(() => document.body.innerText);
  let importButtons = await page.evaluate(() =>
    [...document.querySelectorAll('button')]
      .filter((b) => (b.textContent || '').trim() === 'Importar contatos').length);
  assert(importButtons === 1, 'sem API: exatamente um botão "Importar contatos"');
  assert(text.includes('Neste aparelho, escolha o arquivo de contatos exportado da agenda.'),
    'sem API: frase curta sob o botão');
  assert(!text.includes('Exportar a agenda') && !/Computador\n|iPhone\n/.test(text),
    'sem API: sem abas e sem passo a passo exposto');
  assert(text.includes('como exportar?'), 'ajuda só no link discreto');
  await page.screenshot({ path: `${SHOTS}01-botao-unico-arquivo.png`, fullPage: true });
  console.log('SHOT 01-botao-unico-arquivo.png');

  // Toque no botão único abre o seletor de arquivo do aparelho.
  const vcfPath = `${SHOTS}agenda-teste.vcf`;
  writeFileSync(vcfPath, [
    'BEGIN:VCARD', 'VERSION:3.0', 'FN:Ana Souza', 'TEL;TYPE=CELL:+55 11 99999-0001',
    'EMAIL:ana@exemplo.com', 'PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQ', ' aGVsbG8=', 'END:VCARD',
    'BEGIN:VCARD', 'VERSION:2.1', 'FN:Bia Lima', 'TEL;CELL:0 21 11 98888-0002', 'END:VCARD',
  ].join('\r\n'));
  const [fileChooser] = await Promise.all([
    page.waitForFileChooser({ timeout: 10000 }),
    page.evaluate(() => {
      [...document.querySelectorAll('button')]
        .find((b) => (b.textContent || '').trim() === 'Importar contatos')?.click();
    }),
  ]);
  await fileChooser.accept([vcfPath]);
  await sleep(3000);
  text = await page.evaluate(() => document.body.innerText);
  assert(text.includes('Confira quem entra') && text.includes('Ana Souza') && text.includes('Bia Lima'),
    'toque no botão único abre arquivo e gera pré-visualização');
  await page.screenshot({ path: `${SHOTS}02-preview-arquivo-vcf.png`, fullPage: true });
  console.log('SHOT 02-preview-arquivo-vcf.png');

  // 2) Com Contact Picker (Chrome Android simulado): mesmo botão único,
  // sem frase de arquivo nem link de ajuda; o toque abre a agenda.
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(navigator, 'contacts', {
      configurable: true,
      value: {
        getProperties: async () => ['name', 'tel'],
        select: async () => [
          { name: ['Cida Melo'], tel: ['+55 11 97777-0003'] },
          { name: ['Dora Lima'], tel: ['11 96666-0004'] },
        ],
      },
    });
  });
  await page.reload({ waitUntil: 'networkidle2', timeout: 60000 });
  await sleep(2500);
  text = await page.evaluate(() => document.body.innerText);
  importButtons = await page.evaluate(() =>
    [...document.querySelectorAll('button')]
      .filter((b) => (b.textContent || '').trim() === 'Importar contatos').length);
  assert(importButtons === 1, 'com API: exatamente um botão "Importar contatos"');
  assert(!text.includes('como exportar?') && !text.includes('Neste aparelho'),
    'com API: sem frase de arquivo e sem link de ajuda');
  await page.screenshot({ path: `${SHOTS}03-botao-unico-agenda.png`, fullPage: true });
  console.log('SHOT 03-botao-unico-agenda.png');
  await page.evaluate(() => {
    [...document.querySelectorAll('button')]
      .find((b) => (b.textContent || '').trim() === 'Importar contatos')?.click();
  });
  await sleep(3000);
  text = await page.evaluate(() => document.body.innerText);
  assert(text.includes('Cida Melo') && text.includes('Confira quem entra'),
    'toque no botão único abre a agenda e gera pré-visualização');
  await page.screenshot({ path: `${SHOTS}04-preview-seletor-nativo.png`, fullPage: true });
  console.log('SHOT 04-preview-seletor-nativo.png');
  console.log('\nScreenshots OK');
} finally {
  await browser?.close().catch(() => {});
  web?.kill();
  api.kill();
  await dbServer.stop().catch(() => {});
}
