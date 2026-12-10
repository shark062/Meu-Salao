// Verificação Fase 4 — Operação (banco descartável PGlite) + screenshots.
// Uso: node scripts/verify-fase4.mjs   (requer builds prontos)
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const API_PORT = 18084;
const WEB_PORT = 14175;
const DB_PORT = 15436;
const BASE = `http://127.0.0.1:${API_PORT}/api`;
const SHOTS = new URL('../../meu-salao-preview/fase4/', import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

let pass = 0, fail = 0;
const results = [];
function check(name, cond, extra = '') {
  if (cond) { pass++; results.push(`PASS ${name}`); console.log(`PASS ${name}`); }
  else { fail++; results.push(`FAIL ${name} ${extra}`); console.log(`FAIL ${name} ${extra}`); }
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
// Amanhã no fuso do salão (YYYY-MM-DD)
function spDate(offsetDays) {
  const now = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(now);
}

const db = await PGlite.create();
const server = new PGLiteSocketServer({ db, port: DB_PORT, host: '127.0.0.1' });
await server.start();

const env = {
  ...process.env,
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres?sslmode=disable`,
  AUTH_JWT_SECRET: 'segredo-teste-fase4-com-mais-de-32-caracteres-ok',
  SEED_ADMIN_NAME: 'Erides',
  SEED_ADMIN_EMAIL: 'admin@meusalao.test',
  SEED_ADMIN_PASSWORD: 'senha-admin-teste-123',
  PORT: String(API_PORT),
  PG_POOL_MAX: '1', // PGlite: 1 conexao; fila serializa
  NODE_ENV: 'development',
};
const api = spawn('node', ['artifacts/api-server/dist/index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let apiLog = '';
api.stdout.on('data', (d) => (apiLog += d));
api.stderr.on('data', (d) => (apiLog += d));

try {
  check('api sobe (healthz)', await waitFor(`${BASE}/healthz`));
  const loginAdmin = await req('POST', '/auth/login', { body: { email: 'admin@meusalao.test', password: 'senha-admin-teste-123' } });
  const tokAdmin = loginAdmin.data.token;
  check('login admin', loginAdmin.status === 200 && !!tokAdmin);

  // Funcionamento todos os dias 08–20 + políticas (teste independente do dia da semana)
  const openingHours = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [String(i), { start: '08:00', end: '20:00' }]));
  const setRes = await req('PUT', '/admin/settings', { token: tokAdmin, body: { openingHours, cancelMinHours: 2, rescheduleMinHours: 2, slotStepMinutes: 30, minBookingLeadMinutes: 30, bookingAdvanceDays: 60, autoConfirm: false } });
  check('admin configura funcionamento + políticas', setRes.status === 200 && setRes.data?.cancelMinHours === 2, JSON.stringify(setRes.data).slice(0, 200));

  // Serviço + profissional + grade + vínculo com override de preço
  const svc = await req('POST', '/admin/services', { token: tokAdmin, body: { name: 'Alongamento em gel', durationMinutes: 90, bufferMinutes: 15, priceCents: 15000, commissionPercent: 30 } });
  check('cria serviço c/ duração+buffer+preço', svc.status === 201, `status=${svc.status}`);
  const serviceId = svc.data.id;
  const schedules = Array.from({ length: 7 }, (_, weekday) => ({ weekday, startTime: '08:00', endTime: '19:00', isActive: true }));
  const prof = await req('POST', '/admin/professionals', { token: tokAdmin, body: { name: 'Erides Silva', specialties: 'Alongamento, fibra', commissionPercent: 40, schedules, services: [{ serviceId, priceCents: 14000 }] } });
  check('cria profissional c/ grade e serviço (override R$140)', prof.status === 201, `status=${prof.status} ${JSON.stringify(prof.data).slice(0, 200)}`);
  const professionalId = prof.data.id;

  const regA = await req('POST', '/auth/register', { body: { name: 'Maria Clara Souza', email: 'maria@teste.com', password: 'senha-maria-123', whatsapp: '11999990000' } });
  const regB = await req('POST', '/auth/register', { body: { name: 'Joana Lima', email: 'joana@teste.com', password: 'senha-joana-123', whatsapp: '11988880000' } });
  const tokA = regA.data.token, tokB = regB.data.token;
  check('clientes A e B cadastradas', regA.status === 201 && regB.status === 201);

  // Disponibilidade amanhã
  const tomorrow = spDate(1);
  const avail = await req('GET', `/availability?serviceId=${serviceId}&professionalId=${professionalId}&date=${tomorrow}`, { token: tokA });
  check('disponibilidade real amanhã (slots + preço override)', avail.status === 200 && avail.data.slots.length > 5 && avail.data.priceCents === 14000,
    `status=${avail.status} slots=${avail.data?.slots?.length} price=${avail.data?.priceCents}`);
  const days = await req('GET', `/availability/days?serviceId=${serviceId}&professionalId=${professionalId}&from=${tomorrow}&to=${spDate(7)}`, { token: tokA });
  check('dias disponíveis p/ calendário', days.status === 200 && days.data.days.some((d) => d.available || d.hasSlots));

  // CONCORRÊNCIA: A e B disputam o mesmo horário ao mesmo tempo
  const slot = avail.data.slots[2].startsAt;
  const [rA, rB] = await Promise.all([
    req('POST', '/me/appointments', { token: tokA, body: { serviceId, professionalId, startsAt: slot } }),
    req('POST', '/me/appointments', { token: tokB, body: { serviceId, professionalId, startsAt: slot } }),
  ]);
  const statuses = [rA.status, rB.status].sort();
  check('CONCORRÊNCIA mesmo horário: exatamente 1 sucesso (201) + 1 conflito (409)',
    statuses[0] === 201 && statuses[1] === 409, `statuses=${statuses}`);
  const winner = rA.status === 201 ? { tok: tokA, appt: rA.data, name: 'Maria' } : { tok: tokB, appt: rB.data, name: 'Joana' };
  const loserTok = rA.status === 201 ? tokB : tokA;
  check('snapshot de preço/duração no agendamento', winner.appt.priceCents === 14000 && winner.appt.durationMinutes === 90 && winner.appt.bufferMinutes === 15,
    JSON.stringify(winner.appt).slice(0, 200));

  // Isolamento: outra cliente não cancela nem vê
  const isoCancel = await req('POST', `/me/appointments/${winner.appt.id}/cancel`, { token: loserTok, body: {} });
  check('isolamento: outra cliente não cancela (404)', isoCancel.status === 404, `status=${isoCancel.status}`);
  const loserList = await req('GET', '/me/appointments?filter=proximos', { token: loserTok });
  check('isolamento: lista da outra não contém o agendamento', Array.isArray(loserList.data) && !loserList.data.some((a) => a.id === winner.appt.id));

  // Snapshot não muda quando o preço do serviço muda
  await req('PATCH', `/admin/services/${serviceId}`, { token: tokAdmin, body: { priceCents: 20000 } });
  const winnerList = await req('GET', '/me/appointments?filter=proximos', { token: winner.tok });
  check('preço do serviço mudou, snapshot do agendamento intacto', winnerList.data.find((a) => a.id === winner.appt.id)?.priceCents === 14000);

  // Remarcação pela cliente (dentro da política)
  const slot2 = avail.data.slots[6].startsAt;
  const resched = await req('POST', `/me/appointments/${winner.appt.id}/reschedule`, { token: winner.tok, body: { startsAt: slot2 } });
  check('remarcação pela cliente', resched.status === 200 && new Date(resched.data.startsAt).getTime() === new Date(slot2).getTime(), `status=${resched.status}`);

  // Política de cancelamento: agendamento daqui a 1h (encaixe admin), cliente tenta cancelar → 422
  const clients = await req('GET', '/admin/clients?q=Maria', { token: tokAdmin });
  check('admin busca cliente por nome', clients.status === 200 && clients.data.length === 1);
  const mariaId = clients.data[0].id;
  const soonDate = new Date(Date.now() + 60 * 60000); soonDate.setSeconds(0, 0);
  const soon = soonDate.toISOString();
  const manual = await req('POST', '/admin/appointments', { token: tokAdmin, body: { clientId: mariaId, serviceId, professionalId, startsAt: soon, force: true } });
  check('admin cria agendamento manual (encaixe)', manual.status === 201, `status=${manual.status} ${JSON.stringify(manual.data).slice(0, 160)}`);
  const cancelLate = await req('POST', `/me/appointments/${manual.data.id}/cancel`, { token: tokA, body: {} });
  check('política: cancelar com <2h é recusado (422)', cancelLate.status === 422, `status=${cancelLate.status}`);

  // Máquina de estados + financeiro/comissão ao concluir
  const apptId = winner.appt.id;
  const badTransition = await req('POST', `/admin/appointments/${apptId}/status`, { token: tokAdmin, body: { status: 'concluido' } });
  check('transição inválida aguardando→concluído recusada (422)', badTransition.status === 422, `status=${badTransition.status}`);
  const confirm = await req('POST', `/admin/appointments/${apptId}/status`, { token: tokAdmin, body: { status: 'confirmado' } });
  check('admin confirma', confirm.status === 200 && confirm.data.status === 'confirmado');
  await req('POST', `/admin/appointments/${apptId}/status`, { token: tokAdmin, body: { status: 'em_andamento' } });
  const complete = await req('POST', `/admin/appointments/${apptId}/status`, { token: tokAdmin, body: { status: 'concluido' } });
  check('concluir lança receita + comissão', complete.status === 200 && complete.data.financialTransactionId && complete.data.commissionId,
    JSON.stringify(complete.data).slice(0, 200));
  const completeAgain = await req('POST', `/admin/appointments/${apptId}/status`, { token: tokAdmin, body: { status: 'concluido' } });
  check('concluir de novo não duplica (idempotente)', completeAgain.status === 200 &&
    (!completeAgain.data.financialTransactionId || completeAgain.data.financialTransactionId === complete.data.financialTransactionId),
    JSON.stringify(completeAgain.data).slice(0, 200));
  const perf = await req('GET', `/admin/professionals/${professionalId}/performance`, { token: tokAdmin });
  check('desempenho: receita contada uma vez (R$140)', perf.status === 200 && perf.data.revenueCents === 14000 && perf.data.completedAppointments === 1,
    JSON.stringify(perf.data).slice(0, 200));
  const cancelFinal = await req('POST', `/admin/appointments/${apptId}/status`, { token: tokAdmin, body: { status: 'cancelado' } });
  check('status final não muda (422)', cancelFinal.status === 422);

  // Bloqueio/folga reduz disponibilidade
  const dayAfter = spDate(2);
  const before = await req('GET', `/availability?serviceId=${serviceId}&professionalId=${professionalId}&date=${dayAfter}`, { token: tokA });
  const block = await req('POST', '/admin/schedule-blocks', { token: tokAdmin, body: { professionalId, startsAt: `${dayAfter}T08:00:00-03:00`, endsAt: `${dayAfter}T19:00:00-03:00`, kind: 'folga', reason: 'Folga teste' } });
  check('admin cria folga', block.status === 201, `status=${block.status}`);
  const after = await req('GET', `/availability?serviceId=${serviceId}&professionalId=${professionalId}&date=${dayAfter}`, { token: tokA });
  check('folga zera disponibilidade do dia', before.data.slots.length > 0 && after.data.slots.length === 0,
    `antes=${before.data.slots.length} depois=${after.data.slots.length}`);

  // Agenda admin
  const agenda = await req('GET', `/admin/agenda?from=${spDate(0)}&to=${spDate(2)}`, { token: tokAdmin });
  check('agenda admin lista atendimentos c/ nomes', agenda.status === 200 && agenda.data.length >= 2 && agenda.data.every((a) => a.clientName && a.serviceName));

  // Notificações internas reais
  const adminUnread = await req('GET', '/me/notifications/unread-count', { token: tokAdmin });
  check('admin notificado dos agendamentos', (adminUnread.data.count ?? adminUnread.data.unread ?? 0) > 0, JSON.stringify(adminUnread.data));
  const winnerNotifs = await req('GET', '/me/notifications', { token: winner.tok });
  check('cliente notificada (confirmação/conclusão)', Array.isArray(winnerNotifs.data) && winnerNotifs.data.length > 0);

  // Clientes: validações, correção + histórico
  const badCpf = await req('POST', '/admin/clients', { token: tokAdmin, body: { name: 'Teste CPF', cpf: '11111111111' } });
  check('CPF inválido recusado (400)', badCpf.status === 400, `status=${badCpf.status}`);
  const dupClient = await req('POST', '/admin/clients', { token: tokAdmin, body: { name: 'Maria Clone', email: 'maria@teste.com' } });
  check('cliente duplicada por e-mail (409)', dupClient.status === 409);
  const patch = await req('PATCH', `/admin/clients/${mariaId}`, { token: tokAdmin, body: { city: 'São Paulo', state: 'sp', cep: '01310-100' } });
  check('admin corrige cadastro (UF/CEP normalizados)', patch.status === 200 && patch.data.state === 'SP' && patch.data.cep === '01310100');
  const history = await req('GET', `/admin/clients/${mariaId}/history`, { token: tokAdmin });
  check('histórico de alterações registrado', Array.isArray(history.data) && history.data.some((h) => h.action === 'client.update'));
  const profile = await req('PATCH', '/me/profile', { token: tokA, body: { occupation: 'Designer', whatsapp: '(11) 99999-0000' } });
  check('cliente atualiza próprio perfil (WhatsApp normalizado)', profile.status === 200 && profile.data.profile.whatsapp === '11999990000');

  // Produtos/estoque livro-razão + venda → financeiro
  const prod = await req('POST', '/admin/products', { token: tokAdmin, body: { name: 'Óleo de cutícula', priceCents: 5000, costCents: 2000, minStock: 5, initialStock: 10, category: 'Cuidados' } });
  check('cria produto c/ estoque inicial', prod.status === 201 && prod.data.stockQuantity === 10, `status=${prod.status}`);
  const productId = prod.data.id;
  const sell = await req('POST', `/admin/products/${productId}/sell`, { token: tokAdmin, body: { quantity: 3, paymentMethod: 'pix', clientId: mariaId } });
  check('venda baixa estoque + lança receita', sell.status === 201 && sell.data.product.stockQuantity === 7 && sell.data.totalCents === 15000 && sell.data.financialTransaction?.amountCents === 15000,
    JSON.stringify(sell.data).slice(0, 200));
  const out = await req('POST', `/admin/products/${productId}/movements`, { token: tokAdmin, body: { kind: 'saida', quantity: 5, reason: 'Uso interno' } });
  check('saída de estoque', out.status === 201 && out.data.product.stockQuantity === 2);
  const low = await req('GET', '/admin/products/low-stock', { token: tokAdmin });
  check('alerta de estoque baixo', Array.isArray(low.data) && low.data.some((p) => p.id === productId));
  const sellNoStock = await req('POST', `/admin/products/${productId}/sell`, { token: tokAdmin, body: { quantity: 3, paymentMethod: 'pix' } });
  check('vender sem estoque recusado (409)', sellNoStock.status === 409);
  const inv = await req('POST', `/admin/products/${productId}/movements`, { token: tokAdmin, body: { kind: 'inventario', quantity: 20, reason: 'Contagem' } });
  check('inventário ajusta p/ contagem final', inv.status === 201 && inv.data.product.stockQuantity === 20);
  const movements = await req('GET', `/admin/products/${productId}/movements?pageSize=50`, { token: tokAdmin });
  const ledgerSum = movements.data.reduce((acc, m) => acc + m.quantity, 0);
  check('livro-razão: Σ movimentações = estoque atual', ledgerSum === 20, `soma=${ledgerSum}`);

  // Permissões nas rotas novas
  for (const path of ['/admin/agenda', '/admin/products', '/admin/professionals', '/admin/services', '/admin/clients', '/admin/schedule-blocks']) {
    const r = await req('GET', path, { token: tokA });
    check(`cliente NÃO acessa ${path} (403)`, r.status === 403, `status=${r.status}`);
  }
  const noAuth = await req('GET', `/availability?serviceId=${serviceId}&professionalId=${professionalId}&date=${tomorrow}`);
  check('disponibilidade exige login (401)', noAuth.status === 401);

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
      await sleep(900);
      await page.screenshot({ path: `${SHOTS}${name}` });
      results.push(`SHOT fase4/${name}`);
    };
    const loginAs = async (email, password) => {
      await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle2', timeout: 60000 });
      await page.evaluate(() => localStorage.removeItem('meu-salao-token'));
      await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle2', timeout: 60000 });
      await sleep(800);
      const inputs = await page.$$('input');
      await inputs[0].type(email);
      await inputs[1].type(password);
      await page.evaluate(() => {
        const btn = [...document.querySelectorAll('button')].find((b) => /entrar|acessar|login/i.test(b.textContent || ''));
        btn?.click();
      });
      await sleep(2500);
    };
    const openMenuItem = async (label) => {
      await page.evaluate(() => {
        const btn = document.querySelector('button[aria-label="Abrir menu"]');
        btn?.click();
      });
      await sleep(700);
      await page.evaluate((text) => {
        const item = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === text);
        item?.click();
      }, label);
      await sleep(1800);
    };

    // Cliente: fluxo de agendamento
    await page.setViewport({ width: 390, height: 844 });
    await loginAs('maria@teste.com', 'senha-maria-123');
    await openMenuItem('Agendar horário');
    await shot('01-agendar-mobile.png', 390, 844);
    const bookingText = await page.evaluate(() => document.body.innerText);
    check('tela Agendar mostra serviços reais', bookingText.includes('Alongamento em gel'), bookingText.slice(0, 160));
    await openMenuItem('Meus agendamentos');
    await shot('02-meus-agendamentos-mobile.png', 390, 844);

    // Admin: agenda, profissionais, produtos/estoque
    await loginAs('admin@meusalao.test', 'senha-admin-teste-123');
    await openMenuItem('Agenda geral');
    await shot('03-agenda-admin-desktop.png', 1366, 900);
    await shot('04-agenda-admin-mobile.png', 390, 844);
    const agendaText = await page.evaluate(() => document.body.innerText);
    check('agenda admin renderiza atendimentos', /Maria|Joana/.test(agendaText), agendaText.slice(0, 160));
    await openMenuItem('Profissionais');
    await shot('05-profissionais-desktop.png', 1366, 900);
    await openMenuItem('Estoque');
    await shot('06-estoque-desktop.png', 1366, 900);
    await shot('07-estoque-mobile.png', 390, 844);
    const stockText = await page.evaluate(() => document.body.innerText);
    check('estoque baixo vazio honesto (filtro ligado)', stockText.includes('Nenhum produto com estoque baixo'), stockText.slice(0, 160));
    await page.evaluate(() => {
      const tab = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'Produtos');
      tab?.click();
    });
    await sleep(1500);
    await shot('08-produtos-desktop.png', 1366, 900);
    const prodText = await page.evaluate(() => document.body.innerText);
    check('produtos renderiza produto real', prodText.includes('Óleo de cutícula'), prodText.slice(0, 160));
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
console.log(`\nTOTAL FASE 4: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
