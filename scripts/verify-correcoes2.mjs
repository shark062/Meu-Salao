// Verificação correções frente B — módulos (faturamento/despesas/
// segurança/vitrine) + sorteio automático sem repetir ganhadora.
// Banco descartável PGlite; sem credenciais de canal (fila honesta).
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';

const API_PORT = 18113;
const DB_PORT = 15463;
const BASE = `http://127.0.0.1:${API_PORT}/api`;
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
};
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
async function waitFor(url) {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(url); if (r.ok) return true; } catch {}
    await sleep(1000);
  }
  return false;
}
const spDate = (off) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' })
  .format(new Date(Date.now() + off * 86400000));
const at = (day, time) => `${day}T${time}:00-03:00`;

const db = await PGlite.create();
const server = new PGLiteSocketServer({ db, port: DB_PORT, host: '127.0.0.1' });
await server.start();

const env = {
  ...process.env,
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres?sslmode=disable`,
  AUTH_JWT_SECRET: 'segredo-teste-correcoes2-1234567890abcdef',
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
api.stdout.on('data', (d) => (apiLog += d));
api.stderr.on('data', (d) => (apiLog += d));

try {
  check('api sobe (healthz)', await waitFor(`${BASE}/healthz`), apiLog.slice(-400));
  const tokAdmin = (await req('POST', '/auth/login', { body: { email: 'admin@meusalao.test', password: 'senha-admin-teste-123' } })).data?.token;
  check('login admin', !!tokAdmin);

  const today = spDate(0);
  const yesterday = spDate(-1);

  // Clientes A-D com consentimento de marketing.
  const people = [
    ['Ana', 'ana@teste.com', '11999990001'],
    ['Bia', 'bia@teste.com', '11999990002'],
    ['Cida', 'cida@teste.com', '11999990003'],
    ['Dora', 'dora@teste.com', '11999990004'],
  ];
  const clients = [];
  for (const [name, email, whatsapp] of people) {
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
  check('4 clientes cadastradas', clients.every((c) => c.token && c.clientId));
  const tokClient = clients[0].token;

  /* ---------------- Faturamento / Despesas ---------------- */
  const cats = await req('GET', '/admin/financial/categories', { token: tokAdmin });
  check('categorias financeiras existem', cats.status === 200 && cats.data.receita.length > 0,
    JSON.stringify(cats.data).slice(0, 200));
  const receitaCat = cats.data.receita.find((c) => c.name === 'Serviços')?.name ?? cats.data.receita[0].name;
  const despesaCat = cats.data.despesa[0].name;

  const rev0 = await req('GET', '/admin/financial/revenue?period=mes', { token: tokAdmin });
  check('faturamento zeros honestos sem dados',
    rev0.status === 200 && rev0.data.indicators.faturamentoBrutoCents === 0
    && rev0.data.charts.faturamentoPorCategoria.length === 0,
    JSON.stringify(rev0.data).slice(0, 300));

  await req('POST', '/admin/financial/transactions', { token: tokAdmin, body: {
    kind: 'receita', category: receitaCat, description: 'Atendimentos do mês',
    amountCents: 150000, paymentMethod: 'pix', status: 'recebido',
  } });
  await req('POST', '/admin/financial/transactions', { token: tokAdmin, body: {
    kind: 'despesa', category: despesaCat, description: 'Conta vencida teste',
    amountCents: 40000, paymentMethod: 'pix', status: 'pendente', dueDate: yesterday,
  } });
  const despesaPaga = await req('POST', '/admin/financial/transactions', { token: tokAdmin, body: {
    kind: 'despesa', category: despesaCat, description: 'Despesa paga teste',
    amountCents: 25000, paymentMethod: 'dinheiro', status: 'pago',
  } });
  check('lançamentos criados', despesaPaga.status === 201, JSON.stringify(despesaPaga.data).slice(0, 200));

  const rev = await req('GET', '/admin/financial/revenue?period=mes', { token: tokAdmin });
  check('faturamento com dados reais + comparativo + pizzas',
    rev.status === 200
    && rev.data.indicators.faturamentoBrutoCents === 150000
    && rev.data.indicators.receitasRecebidasCents === 150000
    && rev.data.comparison.faturamentoBruto.previousCents === 0
    && rev.data.charts.faturamentoPorCategoria.length === 1
    && rev.data.charts.formasPagamento.some((s) => s.label === 'Pix' && s.valueCents === 150000),
    JSON.stringify(rev.data).slice(0, 400));

  const exp = await req('GET', '/admin/financial/expenses-overview?period=mes', { token: tokAdmin });
  check('despesas: pagas, a pagar e vencidas reais',
    exp.status === 200
    && exp.data.indicators.despesasPagasCents === 25000
    && exp.data.indicators.contasAPagarCents === 40000
    && exp.data.indicators.vencidasCents === 40000
    && exp.data.indicators.vencidasCount === 1
    && exp.data.proximasContas.length === 1
    && exp.data.despesasPorCategoria.length === 1,
    JSON.stringify(exp.data).slice(0, 400));

  const clientRev = await req('GET', '/admin/financial/revenue?period=mes', { token: tokClient });
  const clientExp = await req('GET', '/admin/financial/expenses-overview?period=mes', { token: tokClient });
  check('cliente 403 em faturamento/despesas', clientRev.status === 403 && clientExp.status === 403);

  /* ---------------- Vitrine de produtos ---------------- */
  const prod = await req('POST', '/admin/products', { token: tokAdmin, body: {
    name: 'Óleo de cutícula', category: 'Cuidados', description: 'Hidrata as cutículas',
    costCents: 800, priceCents: 2500, initialStock: 5, supplier: 'Fornecedor Secreto',
    internalCode: 'INT-1',
  } });
  const prodOff = await req('POST', '/admin/products', { token: tokAdmin, body: {
    name: 'Produto inativo', priceCents: 1000, initialStock: 3, isActive: false,
  } });
  const showcase = await req('GET', '/products', { token: tokClient });
  const shown = Array.isArray(showcase.data) ? showcase.data.find((p) => p.id === prod.data.id) : null;
  check('vitrine cliente: preço/disponibilidade sem custo/fornecedor/código',
    showcase.status === 200 && shown?.priceCents === 2500 && shown?.available === true
    && shown?.stockQuantity === 5 && !('costCents' in shown) && !('supplier' in shown)
    && !('internalCode' in shown)
    && !showcase.data.some((p) => p.id === prodOff.data.id),
    JSON.stringify(showcase.data).slice(0, 300));
  const showcaseAnon = await req('GET', '/products');
  check('vitrine exige login (401)', showcaseAnon.status === 401);

  /* ---------------- Segurança ---------------- */
  const failed = await req('POST', '/auth/login', { body: { email: 'ana@teste.com', password: 'senha-errada-123' } });
  check('login errado recusado', failed.status === 401);
  const sec = await req('GET', '/admin/security/overview', { token: tokAdmin });
  check('segurança overview real (sessões, falhas, contas, canais)',
    sec.status === 200 && sec.data.activeSessions >= 5
    && sec.data.failedLogins24h >= 1 && sec.data.usersByRole.admin === 1
    && sec.data.usersByRole.client === 4
    && sec.data.channels.whatsapp.configured === false,
    JSON.stringify(sec.data).slice(0, 400));
  const attempts = await req('GET', '/admin/security/login-attempts?limit=50', { token: tokAdmin });
  check('tentativa falha registrada na auditoria',
    attempts.status === 200
    && attempts.data.items.some((i) => i.action === 'auth.login_failed'
      && i.metadata?.email === 'ana@teste.com'),
    JSON.stringify(attempts.data).slice(0, 300));
  const sessions = await req('GET', '/admin/security/sessions?active=true', { token: tokAdmin });
  const biaSession = sessions.data.find((s) => s.userEmail === 'bia@teste.com');
  check('sessões ativas listadas com dona e aparelho',
    sessions.status === 200 && !!biaSession && biaSession.active === true,
    JSON.stringify(sessions.data).slice(0, 300));
  const revoke = await req('POST', `/admin/security/sessions/${biaSession.id}/revoke`, { token: tokAdmin, body: {} });
  const biaAfter = await req('GET', '/auth/me', { token: clients[1].token });
  check('revogar sessão desconecta de verdade', revoke.status === 200 && biaAfter.status === 401);
  const clientSec = await req('GET', '/admin/security/overview', { token: tokClient });
  const clientSessions = await req('GET', '/admin/security/sessions', { token: tokClient });
  const clientAudit = await req('GET', '/admin/security/audit', { token: tokClient });
  check('cliente 403 em segurança', clientSec.status === 403 && clientSessions.status === 403 && clientAudit.status === 403);
  const wrongChange = await req('POST', '/auth/change-password', { token: tokAdmin, body: {
    currentPassword: 'errada', newPassword: 'nova-senha-123',
  } });
  const attempts2 = await req('GET', '/admin/security/login-attempts?limit=50', { token: tokAdmin });
  check('troca de senha com atual errada recusada e auditada',
    wrongChange.status === 400
    && attempts2.data.items.some((i) => i.action === 'auth.change_password_failed'));

  /* ---------------- Sorteio: não-repetição ---------------- */
  async function makeRaffle(name, extra = {}) {
    const r = await req('POST', '/admin/raffles', { token: tokAdmin, body: {
      name, prize: 'Manicure grátis', status: 'ativa',
      startsAt: at(spDate(-1), '00:00'), endsAt: at(spDate(30), '23:59'),
      ...extra,
    } });
    if (r.status !== 201) throw new Error(`criar sorteio ${name}: ${JSON.stringify(r.data)}`);
    return r.data;
  }
  async function enterAll(raffleId, who = clients) {
    for (const c of who) {
      // Bia foi desconectada no teste de segurança: reloga se preciso.
      let r = await req('POST', `/raffles/${raffleId}/enter`, { token: c.token, body: {} });
      if (r.status === 401) {
        const login = await req('POST', '/auth/login', { body: { email: c.email, password: 'senha-cliente-123' } });
        c.token = login.data.token;
        r = await req('POST', `/raffles/${raffleId}/enter`, { token: c.token, body: {} });
      }
      if (![200, 201].includes(r.status)) throw new Error(`enter ${c.name}: ${JSON.stringify(r.data)}`);
    }
  }

  const r1 = await makeRaffle('Sorteio 1');
  check('sorteio nasce automático por padrão + regra no payload',
    r1.autoDraw === true && /não-repetição|já ganhou/.test(r1.noRepeatRule ?? ''),
    JSON.stringify(r1).slice(0, 250));
  await enterAll(r1.id);
  const d1 = await req('POST', `/admin/raffles/${r1.id}/draw`, { token: tokAdmin, body: { seed: 'seed-1' } });
  const w1 = d1.data.winnerClientId;
  check('sorteio 1 manual: 4 elegíveis, ninguém excluída',
    d1.status === 200 && d1.data.draw.eligibleCount === 4
    && d1.data.draw.excludedPreviousWinners === 0 && d1.data.draw.cycleReset === false
    && d1.data.draw.drawMode === 'manual',
    JSON.stringify(d1.data.draw).slice(0, 300));
  // Auditabilidade reproduzível sobre o snapshot de elegíveis.
  const snap1 = d1.data.draw.participantsSnapshot;
  const canonical = JSON.stringify(snap1.map((x) => ({
    entryId: x.entryId, clientId: x.clientId, clientName: x.clientName, enteredAt: x.enteredAt,
  })));
  const expectedHash = createHash('sha256').update(`seed-1.${canonical}`).digest('hex');
  const idx = Number(BigInt(`0x${createHmac('sha256', 'seed-1').update(expectedHash).digest('hex')}`) % BigInt(snap1.length));
  check('resultado reproduzível (seed+hash+HMAC)',
    d1.data.draw.participantsHash === expectedHash && snap1[idx].clientId === w1);

  const r2 = await makeRaffle('Sorteio 2');
  await enterAll(r2.id);
  const entries2 = await req('GET', `/admin/raffles/${r2.id}/entries`, { token: tokAdmin });
  const w1Entry = entries2.data.find((e) => e.clientId === w1);
  check('participantes: ganhadora anterior marcada fora',
    w1Entry?.hasWonBefore === true && w1Entry?.eligible === false
    && entries2.data.filter((e) => e.eligible).length === 3,
    JSON.stringify(entries2.data).slice(0, 300));
  const d2 = await req('POST', `/admin/raffles/${r2.id}/draw`, { token: tokAdmin, body: { seed: 'seed-2' } });
  const w2 = d2.data.winnerClientId;
  check('sorteio 2: ganhadora NÃO repete (3 elegíveis, 1 excluída)',
    d2.status === 200 && w2 !== w1 && d2.data.draw.eligibleCount === 3
    && d2.data.draw.excludedPreviousWinners === 1 && d2.data.draw.cycleReset === false
    && !d2.data.draw.participantsSnapshot.some((p) => p.clientId === w1),
    JSON.stringify(d2.data.draw).slice(0, 300));

  // Pool pequeno esgotado: só as duas ganhadoras anteriores inscritas.
  const r3 = await makeRaffle('Sorteio 3');
  await enterAll(r3.id, clients.filter((c) => [w1, w2].includes(c.clientId)));
  const d3 = await req('POST', `/admin/raffles/${r3.id}/draw`, { token: tokAdmin, body: { seed: 'seed-3' } });
  const w3 = d3.data.winnerClientId;
  check('pool esgotado: ciclo reinicia e todas voltam a concorrer',
    d3.status === 200 && d3.data.draw.cycleReset === true
    && d3.data.draw.eligibleCount === 2 && d3.data.draw.excludedPreviousWinners === 0
    && [w1, w2].includes(w3),
    JSON.stringify(d3.data.draw).slice(0, 300));

  /* ---------------- Sorteio automático ---------------- */
  const drawDay = spDate(2);
  const r4 = await makeRaffle('Sorteio automático', { drawAt: at(drawDay, '20:00'), autoDraw: true });
  await enterAll(r4.id);
  const neverWon = clients.filter((c) => ![w1, w2].includes(c.clientId));
  check('restam 2 que nunca ganharam p/ o automático', neverWon.length === 2);

  const early = await req('POST', '/admin/automations/run', { token: tokAdmin, body: { now: at(drawDay, '19:59') } });
  const r4Early = await req('GET', `/raffles/${r4.id}`, { token: tokAdmin });
  check('automático NÃO dispara antes do horário',
    early.status === 200 && early.data.raffles.drawn.length === 0
    && r4Early.data.status === 'ativa',
    JSON.stringify(early.data.raffles).slice(0, 250));

  const onTime = await req('POST', '/admin/automations/run', { token: tokAdmin, body: { now: at(drawDay, '20:00') } });
  const r4Done = await req('GET', `/raffles/${r4.id}`, { token: tokAdmin });
  const w4 = r4Done.data.winnerClientId;
  check('automático dispara no horário, ganhadora nunca tinha ganhado',
    onTime.status === 200 && onTime.data.raffles.drawn.some((d) => d.raffleId === r4.id)
    && r4Done.data.status === 'sorteada' && r4Done.data.drawMode === 'automatico'
    && neverWon.some((c) => c.clientId === w4)
    && r4Done.data.eligibleCount === 2 && r4Done.data.excludedPreviousWinners === 2,
    JSON.stringify({ run: onTime.data.raffles, raffle: r4Done.data }).slice(0, 400));

  const again = await req('POST', '/admin/automations/run', { token: tokAdmin, body: { now: at(drawDay, '21:00') } });
  const r4Again = await req('GET', `/raffles/${r4.id}`, { token: tokAdmin });
  const wonNotifs = (await db.query(
    `select count(*)::int as n from notifications where kind='raffle.won' and data->>'raffleId'=$1`,
    [String(r4.id)],
  )).rows[0].n;
  const winnerMsgs = (await db.query(
    `select status, channel from message_queue where dedupe_key=$1`,
    [`sorteio:ganhadora:${r4.id}`],
  )).rows;
  check('automático idempotente: não re-sorteia nem duplica aviso',
    again.data.raffles.drawn.length === 0 && r4Again.data.winnerClientId === w4
    && wonNotifs === 1,
    JSON.stringify({ again: again.data.raffles, wonNotifs }));
  check('ganhadora: WhatsApp enfileirado c/ consentimento, sem simular envio',
    winnerMsgs.length === 1 && winnerMsgs[0].channel === 'whatsapp'
    && winnerMsgs[0].status === 'aguardando_configuracao',
    JSON.stringify(winnerMsgs));

  // Automático desligado: vencido não apura; manual continua funcionando.
  const r5 = await makeRaffle('Sorteio manual', { drawAt: at(spDate(-1), '20:00'), autoDraw: false });
  await enterAll(r5.id);
  const runManual = await req('POST', '/admin/automations/run', { token: tokAdmin, body: { now: at(today, '12:00') } });
  const r5After = await req('GET', `/raffles/${r5.id}`, { token: tokAdmin });
  check('automático desligado não apura sozinho',
    !runManual.data.raffles.drawn.some((d) => d.raffleId === r5.id)
    && r5After.data.status === 'ativa');
  const d5 = await req('POST', `/admin/raffles/${r5.id}/draw`, { token: tokAdmin, body: {} });
  check('manual continua funcionando (última que nunca ganhou vence)',
    d5.status === 200 && d5.data.draw.eligibleCount === 1
    && neverWon.some((c) => c.clientId === d5.data.winnerClientId && c.clientId !== w4),
    JSON.stringify(d5.data.draw).slice(0, 300));

  // Vencido sem participantes: não apura, não cancela, motivo registrado.
  const r6 = await makeRaffle('Sorteio vazio', { drawAt: at(spDate(-1), '20:00'), autoDraw: true });
  const runEmpty = await req('POST', '/admin/automations/run', { token: tokAdmin, body: { now: at(today, '13:00') } });
  const r6After = await req('GET', `/raffles/${r6.id}`, { token: tokAdmin });
  check('automático sem participantes aguarda (não cancela)',
    runEmpty.data.raffles.skipped.some((s) => s.raffleId === r6.id)
    && r6After.data.status === 'ativa',
    JSON.stringify(runEmpty.data.raffles).slice(0, 300));

  const history = await req('GET', '/admin/raffles/winners', { token: tokAdmin });
  const winnersSeq = history.data.items.map((i) => i.winnerClientId);
  check('histórico de ganhadoras completo (5 apurações)',
    history.status === 200 && history.data.items.length === 5
    && new Set([w1, w2, w4, d5.data.winnerClientId]).size === 4,
    JSON.stringify(history.data).slice(0, 400));
  const clientHistory = await req('GET', '/admin/raffles/winners', { token: tokClient });
  check('cliente 403 no histórico', clientHistory.status === 403);
  void winnersSeq;

  console.log(`\nCORRECOES2: ${pass}/${pass + fail} PASS`);
  if (fail) process.exitCode = 1;
} finally {
  api.kill('SIGTERM');
  await server.stop().catch(() => {});
  await db.close().catch(() => {});
}
