// Verificação Fase 6 — Financeiro (banco descartável PGlite, sem screenshots).
// Uso: node scripts/verify-fase6.mjs   (requer builds prontos: lib/db + api)
//
// CENÁRIO CONFERIDO À MÃO (centavos). Tudo "hoje" salvo indicação contrária:
// - Serviço A R$200, comissão serviço 30%; P1 comissão 40%, vínculo P1×A 25%
//   => específico vence: comissão 25% de 20000 = 5000. Sinal 5000 recebido
//   => conclusão lança receita Serviços só do restante: 15000 pendente.
// - Serviço B R$110,05, desconto 1000 => base 10005; comissão serviço 10%
//   vence P2 (5%): 10005×10% = 1000,5 => half-up 1001. Receita 10005 pendente.
// - Serviço C R$80 sem comissão; P1 40% (fallback profissional) => 3200.
//   Receita 8000 pendente.
// - Serviço D R$120, comissão serviço 50%; vínculo P2×D fixo 1500
//   => fixo específico vence: 1500, percent null. Receita 12000 pendente.
// - Produto preço 5000 custo 2000, venda 2 un. dinheiro => receita Produtos
//   10000 recebida; custo dos vendidos 4000.
// - Manual: Outras receitas recebida 4000 pix (fora do faturamento);
//   conta a receber Outras receitas 6000 pendente, baixa 2500 ontem (pix) +
//   3500 hoje (pix) => quitada; Aluguel pago 30000 pix; Materiais pago 2500
//   dinheiro e depois ESTORNADO; Energia pendente 7000 vencida ontem;
//   Internet pendente 9000 vence em 5 dias.
// - Comissões pagas: A+C (P1: 5000+3200=8200, 1 despesa) + D (P2: 1500),
//   total 9700; repetir a chamada não duplica. B (1001) fica pendente.
//
// SUMMARY hoje esperado:
//   faturamento = sinal 5000 + A 15000 + B 10005 + C 8000 + D 12000
//               + produto 10000 = 60005 (Outras receitas fora)
//   descontos = 1000
//   receitasRecebidas = sinal 5000 + produto 10000 + outras 4000 + baixa 3500
//                     = 22500 (baixa de ontem e pendentes fora do caixa)
//   despesas pagas = aluguel 30000 + materiais 2500 − estorno 2500
//                  + comissões 9700 = 39700
//   contasAReceber = 15000+10005+8000+12000 = 45005 (posição)
//   contasAPagar = 7000+9000 = 16000 (posição)
//   custoProdutos = 4000; comissões geradas 10701, pagas 9700, pendentes 1001
//   lucroBruto = 60005 − 4000 − 10701 = 45304
//   resultadoOperacional = 22500 − 39700 = −17200
//   saldoCaixa = (22500+2500) − 39700 = −14700
// SUMMARY ontem: recebidas 2500, despesas 0, faturamento 0, resultado 2500.
// CHARTS hoje: receitas/categoria Produtos 10000, Outras 7500, Sinais 5000
//   (44,5/33,3/22,2 = 100,0); despesas Aluguel 30000 + Comissões 9700
//   (Materiais líquido 0 fora); formas Pix 12500, Dinheiro 10000;
//   por serviço A 20000 B 10005 C 8000 D 12000; por profissional
//   P1 28000, P2 22005; evolução hoje 22500/39700, ontem 2500/0.
// TRANSACTIONS hoje (totais lançados): receitas 72505 (inclui compensatória
//   do estorno 2500), despesas 58200 (inclui Materiais estornado 2500),
//   saldo 14305.
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';

const API_PORT = 18086;
const DB_PORT = 15438;
const BASE = `http://127.0.0.1:${API_PORT}/api`;

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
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
async function reqRaw(path, { token } = {}) {
  const r = await fetch(BASE + path, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  const buf = Buffer.from(await r.arrayBuffer());
  return { status: r.status, headers: r.headers, buf, text: buf.toString('utf8') };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(url, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url); if (r.ok) return true; } catch {}
    await sleep(1000);
  }
  return false;
}
function spDate(offsetDays) {
  const now = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(now);
}
const sliceSum = (slices) => Math.round(slices.reduce((s, x) => s + x.percent, 0) * 10) / 10;
const sliceOf = (slices, label) => slices.find((x) => x.label === label);

const db = await PGlite.create();
const server = new PGLiteSocketServer({ db, port: DB_PORT, host: '127.0.0.1' });
await server.start();

const env = {
  ...process.env,
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres?sslmode=disable`,
  AUTH_JWT_SECRET: 'segredo-de-teste-fase6-com-mais-de-32-caracteres',
  SEED_ADMIN_NAME: 'Erides',
  SEED_ADMIN_EMAIL: 'admin@meusalao.test',
  SEED_ADMIN_PASSWORD: 'senha-admin-teste-123',
  PORT: String(API_PORT),
  PG_POOL_MAX: '1',
  NODE_ENV: 'development',
};
const api = spawn('node', ['artifacts/api-server/dist/index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let apiLog = '';
api.stdout.on('data', (d) => (apiLog += d));
api.stderr.on('data', (d) => (apiLog += d));

try {
  check('api sobe (healthz)', await waitFor(`${BASE}/healthz`), apiLog.slice(-400));
  const loginAdmin = await req('POST', '/auth/login', { body: { email: 'admin@meusalao.test', password: 'senha-admin-teste-123' } });
  const tokAdmin = loginAdmin.data?.token;
  check('login admin', loginAdmin.status === 200 && !!tokAdmin);
  const reg = await req('POST', '/auth/register', { body: { name: 'Cliente Teste', email: 'cliente@teste.com', password: 'senha-cliente-123', whatsapp: '11999990000' } });
  const tokClient = reg.data?.token;
  check('cliente cadastrada (p/ 403)', reg.status === 201 && !!tokClient, `status=${reg.status}`);

  const openingHours = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [String(i), { start: '08:00', end: '20:00' }]));
  await req('PUT', '/admin/settings', { token: tokAdmin, body: { openingHours, cancelMinHours: 2, rescheduleMinHours: 2, slotStepMinutes: 30, minBookingLeadMinutes: 30, bookingAdvanceDays: 60, autoConfirm: false } });

  // Categorias de sistema semeadas
  const cats = await req('GET', '/admin/financial/categories', { token: tokAdmin });
  check('categorias seed receita', cats.status === 200 &&
    ['Serviços', 'Produtos', 'Sinais', 'Outras receitas'].every((n) => cats.data.receita.some((c) => c.name === n && c.isSystem)),
    JSON.stringify(cats.data).slice(0, 200));
  check('categorias seed despesa (11)', cats.data.despesa.length === 11 &&
    ['Aluguel', 'Água', 'Energia', 'Internet', 'Materiais', 'Produtos', 'Salários', 'Comissões', 'Manutenção', 'Impostos', 'Outras despesas']
      .every((n) => cats.data.despesa.some((c) => c.name === n)));

  // Serviços A–D e profissionais P1/P2 com vínculos de comissão
  const mkService = async (name, priceCents, commissionPercent) => {
    const r = await req('POST', '/admin/services', { token: tokAdmin, body: { name, durationMinutes: 60, priceCents, commissionPercent } });
    return r.data.id;
  };
  const svcA = await mkService('Alongamento A', 20000, 30);
  const svcB = await mkService('Gel B', 11005, 10);
  const svcC = await mkService('Manicure C', 8000, null);
  const svcD = await mkService('Fibra D', 12000, 50);
  const schedules = Array.from({ length: 7 }, (_, weekday) => ({ weekday, startTime: '08:00', endTime: '19:00', isActive: true }));
  const prof1 = await req('POST', '/admin/professionals', { token: tokAdmin, body: {
    name: 'Profissional Um', commissionPercent: 40, schedules,
    services: [{ serviceId: svcA, commissionPercent: 25 }, { serviceId: svcC }],
  } });
  const prof2 = await req('POST', '/admin/professionals', { token: tokAdmin, body: {
    name: 'Profissional Dois', commissionPercent: 5, schedules,
    services: [{ serviceId: svcB }, { serviceId: svcD, commissionFixedCents: 1500 }],
  } });
  check('profissionais c/ vínculos (percentual específico + fixo)', prof1.status === 201 && prof2.status === 201,
    `${prof1.status}/${prof2.status} ${JSON.stringify(prof2.data).slice(0, 160)}`);
  const p1 = prof1.data.id, p2 = prof2.data.id;

  // Clientes (uma aniversariante hoje, outra em 3 dias)
  const today = spDate(0), tomorrow = spDate(1), yesterday = spDate(-1);
  const birthToday = `1990-${today.slice(5)}`;
  const birthSoon = `1992-${spDate(3).slice(5)}`;
  const mkClient = async (name, birthDate) => {
    const r = await req('POST', '/admin/clients', { token: tokAdmin, body: { name, birthDate } });
    return r.data.id;
  };
  const cliA = await mkClient('Ana Atendimento', birthToday);
  const cliB = await mkClient('Bia Atendimento', birthSoon);
  const cliC = await mkClient('Cris Atendimento');
  const cliD = await mkClient('Duda Atendimento');

  // Agendamentos amanhã (conclusão hoje carimba completed_at hoje)
  const mkAppt = async (clientId, serviceId, professionalId, time) => {
    const r = await req('POST', '/admin/appointments', { token: tokAdmin, body: {
      clientId, serviceId, professionalId, startsAt: `${tomorrow}T${time}:00-03:00`,
      status: 'confirmado', force: true,
    } });
    return r;
  };
  const apptA = await mkAppt(cliA, svcA, p1, '09:00');
  const apptB = await mkAppt(cliB, svcB, p2, '09:00');
  const apptC = await mkAppt(cliC, svcC, p1, '11:00');
  const apptD = await mkAppt(cliD, svcD, p2, '11:00');
  check('4 agendamentos criados', [apptA, apptB, apptC, apptD].every((r) => r.status === 201),
    [apptA, apptB, apptC, apptD].map((r) => r.status).join(','));
  // Agendamento futuro p/ proximosAtendimentos do dashboard (sem financeiro).
  const apptFuture = await mkAppt(cliD, svcC, p1, '16:00');
  const patchB = await req('PATCH', `/admin/appointments/${apptB.data.id}`, { token: tokAdmin, body: { discountCents: 1000 } });
  check('desconto de 1000 no atendimento B', patchB.status === 200 && patchB.data.discountCents === 1000, `status=${patchB.status}`);

  // Sinal do A + conclusões
  const deposit = await req('POST', '/admin/financial/deposits', { token: tokAdmin, body: { appointmentId: apptA.data.id, amountCents: 5000, paymentMethod: 'pix' } });
  check('sinal registrado (Sinais, recebido)', deposit.status === 201 && deposit.data.category === 'Sinais' &&
    deposit.data.status === 'recebido' && deposit.data.paidAmountCents === 5000 && deposit.data.appointmentId === apptA.data.id,
    JSON.stringify(deposit.data).slice(0, 200));

  const complete = async (id) => {
    await req('POST', `/admin/appointments/${id}/status`, { token: tokAdmin, body: { status: 'em_andamento' } });
    return req('POST', `/admin/appointments/${id}/status`, { token: tokAdmin, body: { status: 'concluido' } });
  };
  const compA = await complete(apptA.data.id);
  const compB = await complete(apptB.data.id);
  const compC = await complete(apptC.data.id);
  const compD = await complete(apptD.data.id);
  check('conclusões lançam receita+comissão', [compA, compB, compC, compD].every((r) => r.status === 200 && r.data.financialTransactionId && r.data.commissionId),
    [compA, compB, compC, compD].map((r) => `${r.status}:${r.data.financialTransactionId}/${r.data.commissionId}`).join(' '));
  const compA2 = await req('POST', `/admin/appointments/${apptA.data.id}/status`, { token: tokAdmin, body: { status: 'concluido' } });
  check('concluir de novo idempotente (mesmos ids)', compA2.status === 200 &&
    compA2.data.financialTransactionId === compA.data.financialTransactionId &&
    compA2.data.commissionId === compA.data.commissionId);
  const depositLate = await req('POST', '/admin/financial/deposits', { token: tokAdmin, body: { appointmentId: apptA.data.id, amountCents: 1000, paymentMethod: 'pix' } });
  check('sinal após conclusão recusado (409)', depositLate.status === 409, `status=${depositLate.status}`);

  // Receita do A = restante após sinal; comissões por precedência
  const txA = await req('GET', `/admin/financial/transactions?kind=receita&category=${encodeURIComponent('Serviços')}&period=hoje&pageSize=50`, { token: tokAdmin });
  const receitaA = txA.data.items.find((i) => i.appointmentId === apptA.data.id);
  check('receita A abate sinal (15000, não 20000)', receitaA?.amountCents === 15000 && receitaA.status === 'pendente',
    JSON.stringify(receitaA).slice(0, 200));
  const commissions = await req('GET', '/admin/financial/commissions?period=hoje', { token: tokAdmin });
  const commOf = (apptId) => commissions.data.items.find((i) => i.appointmentId === apptId);
  const cA = commOf(apptA.data.id), cB = commOf(apptB.data.id), cC = commOf(apptC.data.id), cD = commOf(apptD.data.id);
  check('comissão A: vínculo 25% vence serviço 30%/prof 40% = 5000', cA?.amountCents === 5000 && cA.percent === 25 && cA.ruleKind === 'percentual', JSON.stringify(cA));
  check('comissão B: serviço 10% vence prof 5%, half-up 1000,5→1001', cB?.amountCents === 1001 && cB.percent === 10 && cB.baseCents === 10005, JSON.stringify(cB));
  check('comissão C: fallback profissional 40% = 3200', cC?.amountCents === 3200 && cC.percent === 40, JSON.stringify(cC));
  check('comissão D: fixo específico 1500 vence serviço 50%, percent null', cD?.amountCents === 1500 && cD.percent === null && cD.ruleKind === 'fixo' && cD.fixedCents === 1500, JSON.stringify(cD));
  check('comissões totals/porProfissional', commissions.data.totals.geradoCents === 10701 &&
    commissions.data.totals.pendenteCents === 1001 + 5000 + 3200 + 1500 &&
    commissions.data.porProfissional.find((p) => p.professionalId === p1)?.geradoCents === 8200 &&
    commissions.data.porProfissional.find((p) => p.professionalId === p2)?.geradoCents === 2501,
    JSON.stringify(commissions.data.totals));

  // Venda de produto
  const prod = await req('POST', '/admin/products', { token: tokAdmin, body: { name: 'Óleo Fase6', priceCents: 5000, costCents: 2000, minStock: 1, initialStock: 10 } });
  const sell = await req('POST', `/admin/products/${prod.data.id}/sell`, { token: tokAdmin, body: { quantity: 2, paymentMethod: 'dinheiro', clientId: cliA } });
  check('venda produto: receita Produtos 10000 recebida + estoque 8', sell.status === 201 &&
    sell.data.financialTransaction.category === 'Produtos' && sell.data.financialTransaction.amountCents === 10000 &&
    sell.data.product.stockQuantity === 8, JSON.stringify(sell.data).slice(0, 200));

  // Lançamentos manuais
  const mkTx = (body) => req('POST', '/admin/financial/transactions', { token: tokAdmin, body });
  const outras = await mkTx({ kind: 'receita', category: 'Outras receitas', description: 'Venda avulsa', amountCents: 4000, paymentMethod: 'pix', status: 'recebido' });
  const contaReceber = await mkTx({ kind: 'receita', category: 'Outras receitas', description: 'Fiado da cliente', amountCents: 6000, status: 'pendente', dueDate: tomorrow, clientId: cliB });
  const aluguel = await mkTx({ kind: 'despesa', category: 'Aluguel', description: 'Aluguel do salão', amountCents: 30000, paymentMethod: 'pix', status: 'pago' });
  const materiais = await mkTx({ kind: 'despesa', category: 'Materiais', description: 'Materiais descartáveis', amountCents: 2500, paymentMethod: 'dinheiro', status: 'pago' });
  const energia = await mkTx({ kind: 'despesa', category: 'Energia', description: 'Conta de luz', amountCents: 7000, status: 'pendente', dueDate: yesterday });
  const internet = await mkTx({ kind: 'despesa', category: 'Internet', description: 'Internet fibra', amountCents: 9000, status: 'pendente', dueDate: spDate(5) });
  check('lançamentos manuais criados (201)', [outras, contaReceber, aluguel, materiais, energia, internet].every((r) => r.status === 201),
    [outras, contaReceber, aluguel, materiais, energia, internet].map((r) => r.status).join(','));
  check('conta a pagar vencida sinalizada (overdue)', energia.data.overdue === true && internet.data.overdue === false);
  const badCategory = await mkTx({ kind: 'receita', category: 'Categoria Inexistente', description: 'x', amountCents: 100, status: 'pendente' });
  check('categoria não cadastrada recusada (400)', badCategory.status === 400, `status=${badCategory.status}`);
  const badStatus = await mkTx({ kind: 'receita', category: 'Serviços', description: 'x', amountCents: 100, status: 'pago' });
  check('receita "pago" recusada (422)', badStatus.status === 422, `status=${badStatus.status}`);
  const badAmount = await mkTx({ kind: 'despesa', category: 'Aluguel', description: 'x', amountCents: -5, status: 'pago' });
  check('valor negativo recusado (400)', badAmount.status === 400, `status=${badAmount.status}`);

  // Baixas parciais da conta a receber (ontem + hoje)
  const settleOver = await req('POST', `/admin/financial/transactions/${contaReceber.data.id}/settle`, { token: tokAdmin, body: { amountCents: 6001, paymentMethod: 'pix' } });
  check('baixa maior que restante recusada (422)', settleOver.status === 422, `status=${settleOver.status}`);
  const settle1 = await req('POST', `/admin/financial/transactions/${contaReceber.data.id}/settle`, { token: tokAdmin, body: { amountCents: 2500, paymentMethod: 'pix', paidAt: `${yesterday}T12:00:00-03:00` } });
  check('baixa parcial 2500 (ontem): paid 2500, restante 3500, pendente', settle1.status === 200 &&
    settle1.data.paidAmountCents === 2500 && settle1.data.remainingCents === 3500 && settle1.data.status === 'pendente',
    JSON.stringify(settle1.data).slice(0, 200));
  const settle2 = await req('POST', `/admin/financial/transactions/${contaReceber.data.id}/settle`, { token: tokAdmin, body: { amountCents: 3500, paymentMethod: 'pix' } });
  check('baixa final quita (recebido, restante 0)', settle2.status === 200 && settle2.data.status === 'recebido' && settle2.data.remainingCents === 0);
  const settleAgain = await req('POST', `/admin/financial/transactions/${contaReceber.data.id}/settle`, { token: tokAdmin, body: { amountCents: 100, paymentMethod: 'pix' } });
  check('baixa em quitado recusada (409)', settleAgain.status === 409, `status=${settleAgain.status}`);

  // Estorno rastreável dos Materiais
  const reverse = await req('POST', `/admin/financial/transactions/${materiais.data.id}/reverse`, { token: tokAdmin, body: { reason: 'Lançamento duplicado' } });
  check('estorno: original estornado + compensatória ligada', reverse.status === 200 &&
    reverse.data.status === 'estornado' && reverse.data.reversedById === reverse.data.reversal?.id &&
    reverse.data.reversal?.isReversal === true && reverse.data.reversal?.kind === 'receita' &&
    reverse.data.reversal?.amountCents === 2500 && reverse.data.reversal?.reversedById === materiais.data.id,
    JSON.stringify(reverse.data).slice(0, 260));
  const reverseAgain = await req('POST', `/admin/financial/transactions/${materiais.data.id}/reverse`, { token: tokAdmin, body: { reason: 'de novo' } });
  check('estornar já estornado recusado (409)', reverseAgain.status === 409);
  const reverseReversal = await req('POST', `/admin/financial/transactions/${reverse.data.reversal.id}/reverse`, { token: tokAdmin, body: { reason: 'estornar estorno' } });
  check('estornar compensatória recusado (409)', reverseReversal.status === 409);
  const deleteTx = await req('DELETE', `/admin/financial/transactions/${aluguel.data.id}`, { token: tokAdmin });
  check('DELETE de transação não existe (404)', deleteTx.status === 404, `status=${deleteTx.status}`);

  // Pagamento de comissões idempotente (1 despesa por profissional)
  const payIds = [cA.id, cC.id, cD.id];
  const pay1 = await req('POST', '/admin/financial/commissions/pay', { token: tokAdmin, body: { commissionIds: payIds, paymentMethod: 'pix' } });
  check('pagar comissões: 3 pagas, total 9700, 2 despesas (1/profissional)', pay1.status === 200 &&
    pay1.data.paidIds.length === 3 && pay1.data.ignoredIds.length === 0 &&
    pay1.data.totalCents === 9700 && pay1.data.transactionIds.length === 2,
    JSON.stringify(pay1.data));
  const pay2 = await req('POST', '/admin/financial/commissions/pay', { token: tokAdmin, body: { commissionIds: payIds, paymentMethod: 'pix' } });
  check('repetir pagamento idempotente (0 pagas, 3 ignoradas, total 0)', pay2.status === 200 &&
    pay2.data.paidIds.length === 0 && pay2.data.ignoredIds.length === 3 && pay2.data.totalCents === 0 &&
    pay2.data.transactionIds.length === 0, JSON.stringify(pay2.data));
  const comissoesTx = await req('GET', `/admin/financial/transactions?kind=despesa&category=${encodeURIComponent('Comissões')}&period=hoje`, { token: tokAdmin });
  check('despesas Comissões: 8200 (P1) + 1500 (P2), sem duplicar', comissoesTx.data.total === 2 &&
    comissoesTx.data.items.map((i) => i.amountCents).sort((a, b) => a - b).join(',') === '1500,8200',
    JSON.stringify(comissoesTx.data.items.map((i) => i.amountCents)));

  // SUMMARY hoje/ontem conferidos à mão
  const summary = await req('GET', '/admin/financial/summary?period=hoje', { token: tokAdmin });
  const s = summary.data;
  check('summary hoje: faturamento 60005 ≠ recebido 22500 ≠ lucro 45304', s.faturamentoBrutoCents === 60005 &&
    s.receitasRecebidasCents === 22500 && s.lucroBrutoCents === 45304, JSON.stringify(s));
  check('summary hoje: descontos/despesas/contas/custo', s.descontosCents === 1000 && s.despesasCents === 39700 &&
    s.contasAReceberCents === 45005 && s.contasAPagarCents === 16000 && s.custoProdutosVendidosCents === 4000,
    JSON.stringify(s));
  check('summary hoje: comissões 10701/9700/1001, resultado −17200, saldo −14700',
    s.comissoesGeradasCents === 10701 && s.comissoesPagasCents === 9700 && s.comissoesPendentesCents === 1001 &&
    s.resultadoOperacionalCents === -17200 && s.saldoCaixaCents === -14700, JSON.stringify(s));
  check('summary period label/from/to', s.period.from === today && s.period.to === today && !!s.period.label);
  const summaryOntem = await req('GET', '/admin/financial/summary?period=ontem', { token: tokAdmin });
  check('summary ontem: baixa de ontem no caixa (2500), faturamento 0', summaryOntem.data.receitasRecebidasCents === 2500 &&
    summaryOntem.data.despesasCents === 0 && summaryOntem.data.faturamentoBrutoCents === 0 &&
    summaryOntem.data.resultadoOperacionalCents === 2500, JSON.stringify(summaryOntem.data));
  const summaryCustom = await req('GET', `/admin/financial/summary?period=custom&from=${yesterday}&to=${today}`, { token: tokAdmin });
  check('summary custom ontem+hoje: recebidas 25000', summaryCustom.data.receitasRecebidasCents === 25000,
    JSON.stringify(summaryCustom.data.receitasRecebidasCents));
  const summaryBad = await req('GET', '/admin/financial/summary?period=banana', { token: tokAdmin });
  check('período inválido recusado (400)', summaryBad.status === 400);

  // CHARTS
  const charts = await req('GET', '/admin/financial/charts?period=hoje', { token: tokAdmin });
  const ch = charts.data;
  check('charts receitas/categoria somam 100 (Produtos 10000, Outras 7500, Sinais 5000)',
    sliceSum(ch.receitasPorCategoria) === 100 &&
    sliceOf(ch.receitasPorCategoria, 'Produtos')?.valueCents === 10000 &&
    sliceOf(ch.receitasPorCategoria, 'Outras receitas')?.valueCents === 7500 &&
    sliceOf(ch.receitasPorCategoria, 'Sinais')?.valueCents === 5000,
    JSON.stringify(ch.receitasPorCategoria));
  check('charts despesas/categoria: Aluguel+Comissões, Materiais líquido fora',
    sliceSum(ch.despesasPorCategoria) === 100 &&
    sliceOf(ch.despesasPorCategoria, 'Aluguel')?.valueCents === 30000 &&
    sliceOf(ch.despesasPorCategoria, 'Comissões')?.valueCents === 9700 &&
    !sliceOf(ch.despesasPorCategoria, 'Materiais'),
    JSON.stringify(ch.despesasPorCategoria));
  check('charts formas: Pix 12500, Dinheiro 10000',
    sliceOf(ch.formasPagamento, 'Pix')?.valueCents === 12500 &&
    sliceOf(ch.formasPagamento, 'Dinheiro')?.valueCents === 10000 &&
    sliceSum(ch.formasPagamento) === 100, JSON.stringify(ch.formasPagamento));
  check('charts receita/serviço e profissional (concluídos)',
    sliceOf(ch.receitaPorServico, 'Alongamento A')?.valueCents === 20000 &&
    sliceOf(ch.receitaPorServico, 'Gel B')?.valueCents === 10005 &&
    sliceSum(ch.receitaPorServico) === 100 &&
    sliceOf(ch.receitaPorProfissional, 'Profissional Um')?.valueCents === 28000 &&
    sliceOf(ch.receitaPorProfissional, 'Profissional Dois')?.valueCents === 22005,
    JSON.stringify(ch.receitaPorProfissional));
  const charts7 = await req('GET', '/admin/financial/charts?period=7d', { token: tokAdmin });
  const evoHoje = charts7.data.evolucao.find((e) => e.date === today);
  const evoOntem = charts7.data.evolucao.find((e) => e.date === yesterday);
  check('evolução 7d: hoje 22500/39700, ontem 2500/0',
    charts7.data.evolucao.length === 7 && evoHoje?.receitasCents === 22500 && evoHoje?.despesasCents === 39700 &&
    evoOntem?.receitasCents === 2500 && evoOntem?.despesasCents === 0,
    JSON.stringify(charts7.data.evolucao));
  const chartsEmpty = await req('GET', '/admin/financial/charts?period=custom&from=2020-01-01&to=2020-01-07', { token: tokAdmin });
  check('charts período vazio: fatias vazias honestas, evolução zerada',
    chartsEmpty.data.receitasPorCategoria.length === 0 && chartsEmpty.data.despesasPorCategoria.length === 0 &&
    chartsEmpty.data.formasPagamento.length === 0 && chartsEmpty.data.receitaPorServico.length === 0 &&
    chartsEmpty.data.evolucao.length === 7 && chartsEmpty.data.evolucao.every((e) => e.receitasCents === 0 && e.despesasCents === 0),
    JSON.stringify(chartsEmpty.data).slice(0, 200));

  // TRANSACTIONS lista/filtros/totais/busca/paginação
  const allTx = await req('GET', '/admin/financial/transactions?period=hoje&pageSize=50', { token: tokAdmin });
  check('transactions totais hoje: receitas 72505, despesas 58200, saldo 14305',
    allTx.data.totals.receitasCents === 72505 && allTx.data.totals.despesasCents === 58200 &&
    allTx.data.totals.saldoCents === 14305, JSON.stringify(allTx.data.totals));
  const searchTx = await req('GET', '/admin/financial/transactions?search=fiado', { token: tokAdmin });
  check('busca por descrição encontra conta quitada c/ nomes', searchTx.data.total === 1 &&
    searchTx.data.items[0].clientName === 'Bia Atendimento' && searchTx.data.items[0].status === 'recebido' &&
    !!searchTx.data.items[0].createdByName, JSON.stringify(searchTx.data.items[0]).slice(0, 200));
  const overdueTx = await req('GET', '/admin/financial/transactions?kind=despesa&status=pendente', { token: tokAdmin });
  check('filtro despesa pendente: Energia vencida + Internet', overdueTx.data.total === 2 &&
    overdueTx.data.items.some((i) => i.category === 'Energia' && i.overdue) &&
    overdueTx.data.items.some((i) => i.category === 'Internet' && !i.overdue));
  const pageTx = await req('GET', '/admin/financial/transactions?period=hoje&page=2&pageSize=5', { token: tokAdmin });
  check('paginação page2/pageSize5', pageTx.data.items.length === 5 && pageTx.data.total === allTx.data.total);

  // Categorias CRUD
  const newCat = await req('POST', '/admin/financial/categories', { token: tokAdmin, body: { kind: 'receita', name: 'Vale-presente' } });
  check('cria categoria custom', newCat.status === 201 && newCat.data.isSystem === false);
  const dupCat = await req('POST', '/admin/financial/categories', { token: tokAdmin, body: { kind: 'receita', name: 'vale-presente' } });
  check('categoria duplicada (case-insensitive) 409', dupCat.status === 409);
  const renameCat = await req('PATCH', `/admin/financial/categories/${newCat.data.id}`, { token: tokAdmin, body: { name: 'Vale Presente' } });
  check('renomeia categoria custom', renameCat.status === 200 && renameCat.data.name === 'Vale Presente');
  const deactivateCat = await req('PATCH', `/admin/financial/categories/${newCat.data.id}`, { token: tokAdmin, body: { isActive: false } });
  const txInactiveCat = await mkTx({ kind: 'receita', category: 'Vale Presente', description: 'x', amountCents: 100, status: 'pendente' });
  check('categoria inativa não aceita lançamento (400)', deactivateCat.status === 200 && txInactiveCat.status === 400);
  const systemCat = cats.data.receita.find((c) => c.name === 'Serviços');
  const renameSystem = await req('PATCH', `/admin/financial/categories/${systemCat.id}`, { token: tokAdmin, body: { name: 'Serviços X' } });
  check('categoria de sistema não renomeia (409)', renameSystem.status === 409);

  // Export CSV/PDF fluxo e relatório
  const csvFluxo = await reqRaw('/admin/financial/export?format=csv&kind=fluxo&period=hoje', { token: tokAdmin });
  check('export CSV fluxo: 200, text/csv, BOM, ; e valores pt-BR',
    csvFluxo.status === 200 && (csvFluxo.headers.get('content-type') ?? '').includes('text/csv') &&
    (csvFluxo.headers.get('content-disposition') ?? '').includes('attachment') &&
    csvFluxo.buf[0] === 0xef && csvFluxo.buf[1] === 0xbb && csvFluxo.buf[2] === 0xbf &&
    csvFluxo.text.includes('Data;Tipo;Categoria') && csvFluxo.text.includes('300,00') &&
    csvFluxo.text.includes('-300,00'), `status=${csvFluxo.status} len=${csvFluxo.buf.length}`);
  const csvRel = await reqRaw('/admin/financial/export?format=csv&kind=relatorio&period=hoje', { token: tokAdmin });
  check('export CSV relatório: resumo + lançamentos',
    csvRel.status === 200 && csvRel.text.includes('Faturamento bruto') && csvRel.text.includes('600,05') &&
    csvRel.text.includes('Data do lançamento'), `status=${csvRel.status} len=${csvRel.buf.length}`);
  const pdfFluxo = await reqRaw('/admin/financial/export?format=pdf&kind=fluxo&period=hoje', { token: tokAdmin });
  check('export PDF fluxo: 200, application/pdf, %PDF, tamanho real',
    pdfFluxo.status === 200 && (pdfFluxo.headers.get('content-type') ?? '').includes('application/pdf') &&
    pdfFluxo.text.startsWith('%PDF') && pdfFluxo.buf.length > 2000,
    `status=${pdfFluxo.status} len=${pdfFluxo.buf.length}`);
  const pdfRel = await reqRaw('/admin/financial/export?format=pdf&kind=relatorio&period=mes', { token: tokAdmin });
  check('export PDF relatório (mês)', pdfRel.status === 200 && pdfRel.text.startsWith('%PDF') && pdfRel.buf.length > 2000,
    `status=${pdfRel.status} len=${pdfRel.buf.length}`);

  // Dashboard estendido (antes do cenário extra do sinal integral)
  const dash = await req('GET', '/admin/dashboard', { token: tokAdmin });
  const d = dash.data;
  check('dashboard compat: chaves antigas presentes', ['revenueTodayCents', 'revenueMonthCents', 'expensesMonthCents',
    'profitMonthCents', 'appointmentsToday', 'appointmentsUpcoming', 'cancellationsMonth', 'newClientsMonth',
    'totalClients', 'lowStockProducts', 'birthdaysToday', 'pendingMessages', 'failedMessages', 'topServices']
    .every((k) => k in d), Object.keys(d).join(','));
  check('dashboard caixa hoje/mês pelas baixas', d.revenueTodayCents === 22500 && d.expensesMonthCents === 39700,
    `${d.revenueTodayCents}/${d.expensesMonthCents}`);
  check('dashboard Fase 6: faturamento/despesas/lucro do mês e hoje',
    d.faturamentoHojeCents === 60005 && d.faturamentoMesCents === 60005 &&
    d.despesasMesCents === 39700 && d.lucroMesCents === 45304,
    `${d.faturamentoHojeCents}/${d.faturamentoMesCents}/${d.despesasMesCents}/${d.lucroMesCents}`);
  check('dashboard contasPendentes posição + vencidas=1', d.contasPendentes.receberCents === 45005 &&
    d.contasPendentes.pagarCents === 16000 && d.contasPendentes.totalCents === 61005 &&
    Number.isInteger(d.contasPendentes.count) && d.contasPendentes.count > 0 &&
    d.contasPendentes.vencidas === 1,
    JSON.stringify(d.contasPendentes));
  check('dashboard próximos/serviços/profissionais/aniversariantes',
    Array.isArray(d.proximosAtendimentos) && d.proximosAtendimentos.length === 1 && d.proximosAtendimentos[0].id === apptFuture.data.id &&
    d.servicosMaisRealizados.length === 4 &&
    d.profissionaisDestaque[0]?.professionalId === p1 && d.profissionaisDestaque[0]?.receitaCents === 28000 &&
    d.aniversariantesHoje.some((c) => c.name === 'Ana Atendimento') &&
    d.aniversariantesProximos7Dias.some((c) => c.name === 'Bia Atendimento' && c.daysUntil === 3) &&
    Array.isArray(d.estoqueBaixo) && typeof d.mensagensComFalha === 'number' &&
    d.clientesNovasMes >= 4 && d.clientesRecorrentesMes === 0,
    JSON.stringify({ prox: d.proximosAtendimentos?.length, svc: d.servicosMaisRealizados, prof: d.profissionaisDestaque }).slice(0, 240));

  // Sinal >= preço: conclusão não lança receita duplicada, comissão integral
  const apptE = await mkAppt(cliC, svcC, p1, '14:00');
  await req('PATCH', `/admin/appointments/${apptE.data.id}`, { token: tokAdmin, body: { priceCents: 3000 } });
  const depositE = await req('POST', '/admin/financial/deposits', { token: tokAdmin, body: { appointmentId: apptE.data.id, amountCents: 3500, paymentMethod: 'pix' } });
  const compE = await complete(apptE.data.id);
  check('sinal 3500 >= preço 3000: sem receita Serviços, comissão 40% de 3000',
    depositE.status === 201 && compE.status === 200 && compE.data.financialTransactionId === null && !!compE.data.commissionId,
    JSON.stringify(compE.data).slice(0, 200));
  const txE = await req('GET', `/admin/financial/transactions?search=${encodeURIComponent('Manicure C')}&period=hoje&pageSize=50`, { token: tokAdmin });
  check('atendimento E só tem o sinal (sem duplicar receita)',
    txE.data.items.filter((i) => i.appointmentId === apptE.data.id).length === 1 &&
    txE.data.items.find((i) => i.appointmentId === apptE.data.id)?.category === 'Sinais',
    JSON.stringify(txE.data.items.map((i) => [i.appointmentId, i.category])));

  // Autorização: cliente 403 e sem login 401 em TODAS as rotas financeiras
  const financialRoutes = [
    ['GET', '/admin/financial/summary?period=hoje'],
    ['GET', '/admin/financial/charts?period=hoje'],
    ['GET', '/admin/financial/transactions'],
    ['POST', '/admin/financial/transactions'],
    ['POST', `/admin/financial/transactions/${aluguel.data.id}/settle`],
    ['POST', `/admin/financial/transactions/${aluguel.data.id}/reverse`],
    ['GET', '/admin/financial/categories'],
    ['POST', '/admin/financial/categories'],
    ['PATCH', `/admin/financial/categories/${systemCat.id}`],
    ['POST', '/admin/financial/deposits'],
    ['GET', '/admin/financial/commissions'],
    ['POST', '/admin/financial/commissions/pay'],
    ['GET', '/admin/financial/export?format=csv&kind=fluxo&period=hoje'],
  ];
  let all403 = true, all401 = true;
  for (const [method, path] of financialRoutes) {
    const asClient = await req(method, path, { token: tokClient, body: method === 'GET' ? undefined : {} });
    if (asClient.status !== 403) { all403 = false; console.log(`  cliente ${method} ${path} -> ${asClient.status}`); }
    const anon = await req(method, path, { body: method === 'GET' ? undefined : {} });
    if (anon.status !== 401) { all401 = false; console.log(`  anon ${method} ${path} -> ${anon.status}`); }
  }
  check('cliente 403 em todas as rotas financeiras', all403);
  check('sem login 401 em todas as rotas financeiras', all401);
} catch (err) {
  fail++;
  console.log('FAIL exceção', err);
  console.log(apiLog.slice(-2000));
} finally {
  api.kill('SIGTERM');
  await sleep(300);
  await server.stop().catch(() => {});
  await db.close().catch(() => {});
}

console.log(`\nverify-fase6: ${pass} pass, ${fail} fail`);
process.exit(fail > 0 ? 1 : 0);
