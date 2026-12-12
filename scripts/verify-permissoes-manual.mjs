// Verificação: permissões por papel + agendamento manual + conta de
// profissional criada pelo admin + vínculo de cliente manual.
// Banco descartável PGlite. Uso: node scripts/verify-permissoes-manual.mjs
// (requer build da API: artifacts/api-server/dist/index.mjs)
//
// Prova:
// 1. Cadastro público nasce cliente (mesmo pedindo role=admin no corpo)
//    e cliente recebe 403 em TODAS as rotas /api/admin enumeradas do
//    código-fonte dos routers.
// 2. Profissional sem conta criada pelo admin não acessa nada admin;
//    após o admin criar (senha temporária + troca obrigatória), acessa
//    só o escopo dela (agenda/manual/relatório dela) — financeiro,
//    outras profissionais e configurações = 403.
// 3. Agendamento manual: admin p/ cliente existente e nova; conflito
//    recusado (inclusive no encaixe); profissional só na agenda dela e
//    só p/ clientes que já atendeu ou nova; cliente nunca.
// 4. Cliente manual que se cadastra depois com o mesmo e-mail NÃO herda
//    a ficha sem verificação (auditoria 2026-12-12, A1): vínculo fica
//    pendente e só após confirmação do admin o histórico aparece.
// 5. Front: menu da cliente sem itens admin, guarda de view/hash,
//    menu da profissional sem financeiro/configurações.
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

const API_PORT = 18247, DB_PORT = 15597;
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
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let data = null; try { data = JSON.parse(text); } catch {}
  return { status: r.status, data, text };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const spDate = (off) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' })
  .format(new Date(Date.now() + off * 86400000));
const at = (off, hhmm) => `${spDate(off)}T${hhmm}:00-03:00`;

/* ---------- front: verificação de código ---------- */
const appTsx = readFileSync('artifacts/meu-salao/src/App.tsx', 'utf8');
const agendaTsx = readFileSync('artifacts/meu-salao/src/pages/Agenda.tsx', 'utf8');
const menuBlock = (name) => {
  const start = appTsx.indexOf(`const ${name}`);
  return appTsx.slice(start, appTsx.indexOf('];', start));
};
const clientMenu = menuBlock('CLIENT_MENU');
const proMenu = menuBlock('PROFESSIONAL_MENU');
const adminViews = ['agenda', 'clientes', 'financeiro', 'fluxo-caixa', 'comissoes',
  'relatorios', 'estoque', 'backup', 'seguranca', 'mensagens', 'anamneses'];
check('front: menu da cliente sem views admin',
  adminViews.every((v) => !clientMenu.includes(`view: '${v}'`)) &&
  !clientMenu.includes('minha-agenda') && !clientMenu.includes('importar-contatos'));
check('front: menu da profissional só escopo dela (sem financeiro/configurações/clientes)',
  proMenu.includes('minha-agenda') && proMenu.includes('meu-relatorio') &&
  ['financeiro', 'configuracoes', 'clientes', 'profissionais', 'relatorios', 'backup']
    .every((v) => !proMenu.includes(`view: '${v}'`)));
check('front: guarda ADMIN_ONLY_VIEWS + deep-link hash + selo de papel',
  appTsx.includes('ADMIN_ONLY_VIEWS') && appTsx.includes('hashchange') &&
  appTsx.includes("'Administração'") && appTsx.includes('mustChangePassword'));
check('front: botão/fluxo "Novo agendamento manual" só na agenda da equipe',
  agendaTsx.includes('Novo agendamento manual') &&
  agendaTsx.includes('newClient') && agendaTsx.includes('fetchAvailability'));

/* ---------- enumera rotas admin do código-fonte ---------- */
const routeFiles = readdirSync('artifacts/api-server/src/routes').filter((f) => f.endsWith('.ts'));
const adminRoutes = new Map();
for (const file of routeFiles) {
  const src = readFileSync(`artifacts/api-server/src/routes/${file}`, 'utf8');
  for (const m of src.matchAll(/\w+Router\.(get|post|put|patch|delete)\(\s*'(\/admin[^']*)'/g)) {
    adminRoutes.set(`${m[1].toUpperCase()} ${m[2]}`, [m[1].toUpperCase(), m[2]]);
  }
  // rotas registradas em loop (patch/put de documentos)
  for (const m of src.matchAll(/\w+Router\[method\]\(\s*'(\/admin[^']*)'/g)) {
    adminRoutes.set(`PATCH ${m[1]}`, ['PATCH', m[1]]);
    adminRoutes.set(`PUT ${m[1]}`, ['PUT', m[1]]);
  }
}
console.log(`rotas /admin enumeradas: ${adminRoutes.size}`);

/* ---------- sobe API com banco descartável ---------- */
const db = await PGlite.create();
const server = new PGLiteSocketServer({ db, port: DB_PORT, host: '127.0.0.1' });
await server.start();
const env = {
  ...process.env,
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres?sslmode=disable`,
  AUTH_JWT_SECRET: 'verify-permissoes-secret-verify-123456',
  SEED_ADMIN_NAME: 'Erides', SEED_ADMIN_EMAIL: 'admin@meusalao.test',
  SEED_ADMIN_PASSWORD: 'senha-admin-teste-123',
  PORT: String(API_PORT), PG_POOL_MAX: '1', NODE_ENV: 'development',
  AUTOMATION_WORKER_ENABLED: 'false', CORS_ORIGIN: 'http://localhost:5173',
  WHATSAPP_TOKEN: '', VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '', VAPID_SUBJECT: '',
};
delete env.TRUST_PROXY;
const api = spawn('node', ['artifacts/api-server/dist/index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; api.stdout.on('data', (d) => (log += d)); api.stderr.on('data', (d) => (log += d));
try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { up = (await fetch(`${BASE}/healthz`)).ok; } catch {} if (!up) await sleep(500); }
  check('api sobe', up, log.slice(-400));

  const tokAdmin = (await req('POST', '/auth/login', {
    body: { email: 'admin@meusalao.test', password: 'senha-admin-teste-123' },
  })).data?.token;
  check('login admin', !!tokAdmin);

  // Salão aberto todo dia + serviço + 2 profissionais com grade.
  const openingHours = Object.fromEntries(
    Array.from({ length: 7 }, (_, i) => [String(i), { start: '08:00', end: '20:00' }]));
  await req('PUT', '/admin/settings', { token: tokAdmin, body: { openingHours, autoConfirm: true } });
  const svc = (await req('POST', '/admin/services', {
    token: tokAdmin, body: { name: 'Manicure', durationMinutes: 60, priceCents: 6000 },
  })).data;
  const schedules = Array.from({ length: 7 }, (_, weekday) => (
    { weekday, startTime: '08:00', endTime: '19:00', isActive: true }));
  const mkPro = async (name) => (await req('POST', '/admin/professionals', {
    token: tokAdmin,
    body: { name, schedules, services: [{ serviceId: svc.id }] },
  })).data;
  const paula = await mkPro('Paula Profissional');
  const julia = await mkPro('Julia Outra');

  /* 1) cliente comum: nasce cliente e 403 em tudo que é admin */
  const maria = await req('POST', '/auth/register', {
    body: {
      name: 'Maria Cliente', email: 'maria@teste.com',
      password: 'senha-maria-123', whatsapp: '11987654321', role: 'admin',
    },
  });
  check('cadastro novo nasce cliente (role=admin no corpo é ignorado)',
    maria.status === 201 && maria.data.user.role === 'client',
    `${maria.status} ${maria.text.slice(0, 160)}`);
  const tokMaria = maria.data.token;

  const notForbidden = [];
  for (const [method, path] of adminRoutes.values()) {
    const concrete = path.replace(/:[A-Za-z]+/g, '1');
    const r = await req(method, concrete, {
      token: tokMaria,
      body: method === 'GET' || method === 'DELETE' ? undefined : {},
    });
    if (r.status !== 403) notForbidden.push(`${method} ${path} -> ${r.status}`);
  }
  check(`cliente: 403 em todas as ${adminRoutes.size} rotas /admin`,
    notForbidden.length === 0, notForbidden.join('; '));
  const manualByClient = await req('POST', '/admin/appointments', {
    token: tokMaria,
    body: {
      newClient: { name: 'Xis Silva', whatsapp: '11987650000' },
      serviceId: svc.id, professionalId: paula.id, startsAt: at(7, '09:00'),
    },
  });
  check('cliente nunca usa agendamento manual (403)', manualByClient.status === 403);

  /* 2) profissional sem conta do admin: nada administrativo */
  const semConta = await req('POST', '/auth/register', {
    body: { name: 'Paula Sem Conta', email: 'paula.semconta@teste.com', password: 'senha-paula-123' },
  });
  const tokSemConta = semConta.data.token;
  const meProSemConta = await req('GET', '/me/professional', { token: tokSemConta });
  const agendaSemConta = await req('GET', '/admin/agenda', { token: tokSemConta });
  check('profissional sem conta criada pelo admin: sem área administrativa',
    semConta.data.user.role === 'client' && meProSemConta.status === 403 &&
    agendaSemConta.status === 403,
    `${meProSemConta.status}/${agendaSemConta.status}`);

  /* 3) admin cria conta da Paula: senha temporária + troca obrigatória */
  const account = await req('POST', `/admin/professionals/${paula.id}/account`, {
    token: tokAdmin, body: { email: 'paula@teste.com' },
  });
  check('admin cria conta da profissional com senha temporária (1x)',
    account.status === 201 && !!account.data.temporaryPassword &&
    account.data.account.mustChangePassword === true,
    `${account.status} ${account.text.slice(0, 200)}`);
  const temp = account.data.temporaryPassword;
  const loginTemp = await req('POST', '/auth/login', {
    body: { email: 'paula@teste.com', password: temp },
  });
  const tokTemp = loginTemp.data?.token;
  check('login com temporária: papel professional + troca obrigatória',
    loginTemp.status === 200 && loginTemp.data.user.role === 'professional' &&
    loginTemp.data.user.mustChangePassword === true);
  const blockedBeforeChange = await req('GET', '/admin/agenda', { token: tokTemp });
  check('antes de trocar a senha, sessão não acessa a agenda (403)',
    blockedBeforeChange.status === 403, String(blockedBeforeChange.status));
  const changed = await req('POST', '/auth/change-password', {
    token: tokTemp,
    body: { currentPassword: temp, newPassword: 'senha-definitiva-paula-123' },
  });
  const loginPaula = await req('POST', '/auth/login', {
    body: { email: 'paula@teste.com', password: 'senha-definitiva-paula-123' },
  });
  const tokPaula = loginPaula.data?.token;
  check('troca de senha libera o acesso de profissional',
    changed.status === 200 && loginPaula.status === 200 &&
    loginPaula.data.user.mustChangePassword === false);

  /* 4) agendamento manual do admin: existente, nova, conflito, encaixe */
  const existingClient = (await req('POST', '/admin/clients', {
    token: tokAdmin, body: { name: 'Cliente Existente', whatsapp: '11911112222' },
  })).data;
  const manualExisting = await req('POST', '/admin/appointments', {
    token: tokAdmin,
    body: {
      clientId: existingClient.id, serviceId: svc.id,
      professionalId: paula.id, startsAt: at(7, '09:00'), notes: 'manual admin',
    },
  });
  check('admin agenda manual p/ cliente existente (preço snapshot)',
    manualExisting.status === 201 && manualExisting.data.priceCents === 6000 &&
    manualExisting.data.source === 'admin',
    `${manualExisting.status} ${manualExisting.text.slice(0, 200)}`);

  const manualNew = await req('POST', '/admin/appointments', {
    token: tokAdmin,
    body: {
      newClient: { name: 'Nova Manual', whatsapp: '(11) 97777-6666', email: 'nova.manual@teste.com' },
      serviceId: svc.id, professionalId: julia.id, startsAt: at(7, '09:00'),
    },
  });
  check('admin agenda manual p/ cliente nova criada no fluxo (sem conta)',
    manualNew.status === 201 && !!manualNew.data.clientId,
    `${manualNew.status} ${manualNew.text.slice(0, 200)}`);

  const conflict = await req('POST', '/admin/appointments', {
    token: tokAdmin,
    body: {
      clientId: existingClient.id, serviceId: svc.id,
      professionalId: paula.id, startsAt: at(7, '09:30'),
    },
  });
  const forceConflict = await req('POST', '/admin/appointments', {
    token: tokAdmin,
    body: {
      clientId: existingClient.id, serviceId: svc.id,
      professionalId: paula.id, startsAt: at(7, '09:30'), force: true,
    },
  });
  check('conflito recusado (inclusive encaixe sobre outro atendimento)',
    conflict.status === 409 && forceConflict.status === 409,
    `${conflict.status}/${forceConflict.status}`);
  const encaixe = await req('POST', '/admin/appointments', {
    token: tokAdmin,
    body: {
      clientId: existingClient.id, serviceId: svc.id,
      professionalId: paula.id, startsAt: at(7, '07:00'), force: true,
    },
  });
  check('encaixe fora da grade continua funcionando', encaixe.status === 201,
    `${encaixe.status} ${encaixe.text.slice(0, 160)}`);

  /* 5) escopo da profissional */
  const agendaPaula = await req('GET',
    `/admin/agenda?from=${spDate(7)}&to=${spDate(7)}&professionalId=${julia.id}`,
    { token: tokPaula });
  const agendaRows = Array.isArray(agendaPaula.data) ? agendaPaula.data : [];
  check('profissional vê só a agenda dela (mesmo pedindo a da outra)',
    agendaPaula.status === 200 && agendaRows.length > 0 &&
    agendaRows.every((a) => Number(a.professionalId) === Number(paula.id)),
    `${agendaPaula.status} rows=${agendaRows.length}`);

  const manualPaulaNew = await req('POST', '/admin/appointments', {
    token: tokPaula,
    body: {
      newClient: { name: 'Cliente Da Paula', whatsapp: '11966665555' },
      serviceId: svc.id, professionalId: paula.id, startsAt: at(7, '11:00'),
    },
  });
  check('profissional agenda manual p/ cliente nova na agenda dela',
    manualPaulaNew.status === 201 && manualPaulaNew.data.source === 'profissional',
    `${manualPaulaNew.status} ${manualPaulaNew.text.slice(0, 200)}`);

  const manualPaulaExisting = await req('POST', '/admin/appointments', {
    token: tokPaula,
    body: {
      clientId: existingClient.id, serviceId: svc.id,
      professionalId: paula.id, startsAt: at(7, '13:00'),
    },
  });
  check('profissional agenda manual p/ cliente que já atendeu',
    manualPaulaExisting.status === 201, String(manualPaulaExisting.status));

  const manualPaulaOtherAgenda = await req('POST', '/admin/appointments', {
    token: tokPaula,
    body: {
      newClient: { name: 'Invasora Silva', whatsapp: '11955554444' },
      serviceId: svc.id, professionalId: julia.id, startsAt: at(7, '15:00'),
    },
  });
  const manualPaulaStranger = await req('POST', '/admin/appointments', {
    token: tokPaula,
    body: {
      clientId: manualNew.data.clientId, serviceId: svc.id,
      professionalId: paula.id, startsAt: at(7, '15:00'),
    },
  });
  check('profissional não agenda na agenda da outra nem p/ cliente que nunca atendeu',
    manualPaulaOtherAgenda.status === 403 && manualPaulaStranger.status === 403,
    `${manualPaulaOtherAgenda.status}/${manualPaulaStranger.status}`);

  const clientsPaula = await req('GET', '/admin/clients', { token: tokPaula });
  const clientRows = Array.isArray(clientsPaula.data) ? clientsPaula.data : [];
  check('busca de clientes da profissional: só as que ela atendeu, sem CPF/endereço',
    clientsPaula.status === 200 &&
    clientRows.some((c) => Number(c.id) === Number(existingClient.id)) &&
    !clientRows.some((c) => Number(c.id) === Number(manualNew.data.clientId)) &&
    clientRows.every((c) => !('cpf' in c) && !('address' in c)),
    `${clientsPaula.status} rows=${clientRows.length}`);

  const reportOwn = await req('GET', `/admin/reports/professionals/${paula.id}`, { token: tokPaula });
  const reportOther = await req('GET', `/admin/reports/professionals/${julia.id}`, { token: tokPaula });
  const financial = await req('GET', '/admin/financial/summary', { token: tokPaula });
  const settings = await req('PUT', '/admin/settings', { token: tokPaula, body: { salonName: 'Hackeado' } });
  const managePros = await req('POST', '/admin/professionals', { token: tokPaula, body: { name: 'Nova Pro' } });
  const allReports = await req('GET', '/admin/reports/professionals', { token: tokPaula });
  check('profissional: relatório dela 200; financeiro/config/outras profissionais 403',
    reportOwn.status === 200 && reportOther.status === 403 &&
    financial.status === 403 && settings.status === 403 &&
    managePros.status === 403 && allReports.status === 403,
    [reportOwn, reportOther, financial, settings, managePros, allReports]
      .map((r) => r.status).join(','));

  /* 6) vínculo: cliente manual se cadastra com o mesmo e-mail */
  const novaConta = await req('POST', '/auth/register', {
    body: {
      name: 'Nova Manual', email: 'nova.manual@teste.com',
      password: 'senha-nova-manual-123', whatsapp: '11977776666',
    },
  });
  const myAppts = await req('GET', '/me/appointments?scope=todos', { token: novaConta.data?.token });
  const myRows = Array.isArray(myAppts.data) ? myAppts.data
    : [...(myAppts.data?.upcoming ?? []), ...(myAppts.data?.history ?? [])];
  const searchNova = await req('GET', '/admin/clients?q=nova.manual@teste.com', { token: tokAdmin });
  const novaRows = Array.isArray(searchNova.data) ? searchNova.data : [];
  check('A1: cadastro com mesmo e-mail não herda ficha sem verificação',
    novaConta.status === 201 && novaConta.data.user.role === 'client' &&
    novaConta.data.pendingClientLink === true &&
    !myRows.some((a) => Number(a.id) === Number(manualNew.data.id)),
    `reg=${novaConta.status} appts=${myRows.length} pending=${novaConta.data.pendingClientLink}`);
  const linkReqs = await req('GET', '/admin/client-link-requests', { token: tokAdmin });
  const linkReq = (linkReqs.data ?? []).find(
    (r) => Number(r.clientId) === Number(manualNew.data.clientId));
  const approve = linkReq
    ? await req('POST', `/admin/client-link-requests/${linkReq.id}/approve`, { token: tokAdmin, body: {} })
    : { status: 0 };
  const myApptsAfter = await req('GET', '/me/appointments?scope=todos', { token: novaConta.data?.token });
  const myRowsAfter = Array.isArray(myApptsAfter.data) ? myApptsAfter.data
    : [...(myApptsAfter.data?.upcoming ?? []), ...(myApptsAfter.data?.history ?? [])];
  const searchNovaAfter = await req('GET', '/admin/clients?q=nova.manual@teste.com', { token: tokAdmin });
  const novaRowsAfter = Array.isArray(searchNovaAfter.data) ? searchNovaAfter.data : [];
  check('A1: após confirmação do admin, histórico aparece sem duplicar cliente',
    approve.status === 200 &&
    myRowsAfter.some((a) => Number(a.id) === Number(manualNew.data.id)) &&
    novaRowsAfter.length === 1 &&
    Number(novaRowsAfter[0].id) === Number(manualNew.data.clientId) &&
    novaRowsAfter[0].userId != null,
    `approve=${approve.status} appts=${myRowsAfter.length} clients=${novaRowsAfter.length}`);

  /* 7) admin mantém acesso total + desativar acesso da profissional */
  const adminSamples = [];
  for (const path of ['/admin/dashboard', '/admin/users', '/admin/financial/summary',
    '/admin/reports/professionals', '/admin/settings'.replace('settings', 'clients')]) {
    adminSamples.push((await req('GET', path, { token: tokAdmin })).status);
  }
  check('admin mantém acesso total', adminSamples.every((s) => s === 200),
    adminSamples.join(','));

  const deactivate = await req('DELETE', `/admin/professionals/${paula.id}/account`, { token: tokAdmin });
  const agendaAfter = await req('GET', '/admin/agenda', { token: tokPaula });
  const loginAfter = await req('POST', '/auth/login', {
    body: { email: 'paula@teste.com', password: 'senha-definitiva-paula-123' },
  });
  check('admin desativa acesso: sessão cai e papel volta a cliente',
    deactivate.status === 200 && agendaAfter.status !== 200 &&
    loginAfter.data?.user?.role === 'client',
    `${deactivate.status}/${agendaAfter.status}/${loginAfter.data?.user?.role}`);
} finally {
  api.kill('SIGTERM');
  await server.stop().catch(() => {});
  await db.close().catch(() => {});
}
console.log(`\n${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
