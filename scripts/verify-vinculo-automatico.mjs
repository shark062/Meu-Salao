// Verificação da confirmação AUTOMÁTICA de vínculo (2026-12-12):
// cliente pré-cadastrada cria conta → código de 6 dígitos + link vão
// para o e-mail da ficha (SMTP falso local captura a mensagem) → ao
// digitar o código no app, o vínculo fecha sozinho, sem admin.
// Também: sem SMTP nada é simulado (pendente + aviso honesto),
// tentativas limitadas, reenvio rotaciona o código.
// Banco descartável PGlite. Requer build da API.
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';

const API_PORT = 18298, DB_PORT = 15648, SMTP_PORT = 18299;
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

/* ---------- SMTP falso: captura as mensagens enviadas ---------- */
const captured = [];
const smtp = createServer((socket) => {
  socket.write('220 fake.smtp ESMTP\r\n');
  let buffer = '';
  let inData = false;
  let dataBuffer = '';
  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let idx;
    while ((idx = buffer.indexOf('\r\n')) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      if (inData) {
        if (line === '.') {
          inData = false;
          captured.push(dataBuffer);
          dataBuffer = '';
          socket.write('250 OK queued\r\n');
        } else {
          dataBuffer += `${line}\n`;
        }
        continue;
      }
      const cmd = line.split(' ')[0].toUpperCase();
      if (cmd === 'EHLO' || cmd === 'HELO') socket.write('250 fake.smtp\r\n');
      else if (cmd === 'AUTH') socket.write('334 VXNlcm5hbWU6\r\n');
      else if (cmd === 'MAIL' || cmd === 'RCPT') socket.write('250 OK\r\n');
      else if (cmd === 'DATA') { inData = true; socket.write('354 End data with <CR><LF>.<CR><LF>\r\n'); }
      else if (cmd === 'QUIT') { socket.write('221 Bye\r\n'); socket.end(); }
      else if (/^[A-Za-z0-9+/=]+$/.test(line)) {
        // Linhas base64 do AUTH LOGIN (usuário, depois senha).
        socket.write(socket.__authStep ? '235 Authentication successful\r\n' : '334 UGFzc3dvcmQ6\r\n');
        socket.__authStep = true;
      } else socket.write('250 OK\r\n');
    }
  });
});
await new Promise((resolve) => smtp.listen(SMTP_PORT, '127.0.0.1', resolve));

const db = await PGlite.create();
const server = new PGLiteSocketServer({ db, port: DB_PORT, host: '127.0.0.1' });
await server.start();

const baseEnv = {
  ...process.env,
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres?sslmode=disable`,
  AUTH_JWT_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres-ok',
  SEED_ADMIN_NAME: 'Erides', SEED_ADMIN_EMAIL: 'admin@meusalao.test',
  SEED_ADMIN_PASSWORD: 'senha-admin-teste-123',
  PORT: String(API_PORT), PG_POOL_MAX: '1', NODE_ENV: 'development',
  AUTOMATION_WORKER_ENABLED: 'false', CORS_ORIGIN: 'http://localhost:5173',
  WHATSAPP_TOKEN: '', WHATSAPP_PHONE_NUMBER_ID: '',
  APP_URL: 'http://localhost:5173',
};
delete baseEnv.TRUST_PROXY;

let api = null;
let log = '';
async function startApi(extraEnv) {
  log = '';
  api = spawn('node', ['artifacts/api-server/dist/index.mjs'], {
    env: { ...baseEnv, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  api.stdout.on('data', (d) => (log += d));
  api.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${BASE}/healthz`)).ok) return true; } catch {}
    await sleep(500);
  }
  return false;
}
async function stopApi() {
  if (!api) return;
  api.kill('SIGTERM');
  await sleep(700);
  api = null;
}

try {
  /* ---------- Fase 1: SEM SMTP — pendente, nada simulado ---------- */
  check('api sobe (sem SMTP)', await startApi({ SMTP_HOST: '', SMTP_USER: '', SMTP_PASSWORD: '', EMAIL_FROM: '' }), log.slice(-300));
  const tokAdmin = (await req('POST', '/auth/login', {
    body: { email: 'admin@meusalao.test', password: 'senha-admin-teste-123' },
  })).data?.token;
  const openingHours = Object.fromEntries(
    Array.from({ length: 7 }, (_, i) => [String(i), { start: '08:00', end: '20:00' }]));
  await req('PUT', '/admin/settings', { token: tokAdmin, body: { openingHours, autoConfirm: true } });
  const svc = (await req('POST', '/admin/services', {
    token: tokAdmin, body: { name: 'Gel', durationMinutes: 60, priceCents: 6000 },
  })).data;
  const pro = (await req('POST', '/admin/professionals', {
    token: tokAdmin,
    body: {
      name: 'Paula Profissional',
      schedules: Array.from({ length: 7 }, (_, weekday) => (
        { weekday, startTime: '08:00', endTime: '19:00', isActive: true })),
      services: [{ serviceId: svc.id }],
    },
  })).data;
  const ficha = (await req('POST', '/admin/clients', {
    token: tokAdmin,
    body: { name: 'Cliente Automatica', email: 'automatica@teste.com', whatsapp: '11911113333' },
  })).data;
  const appt = await req('POST', '/admin/appointments', {
    token: tokAdmin,
    body: { clientId: ficha.id, serviceId: svc.id, professionalId: pro.id, startsAt: at(7, '09:00') },
  });

  const reg = await req('POST', '/auth/register', {
    body: { name: 'Cliente Automatica', email: 'automatica@teste.com', password: 'senha-cliente-123' },
  });
  const tokCliente = reg.data?.token;
  check('sem SMTP: cadastro pendente e envio NÃO simulado',
    reg.status === 201 && reg.data.pendingClientLink === true &&
    reg.data.linkVerificationSent === false && reg.data.linkEmailConfigured === false,
    JSON.stringify(reg.data).slice(0, 200));
  const status1 = await req('GET', '/auth/client-link/status', { token: tokCliente });
  check('sem SMTP: status avisa pendente + e-mail não configurado',
    status1.data?.pending === true && status1.data?.emailConfigured === false,
    JSON.stringify(status1.data));
  const resend1 = await req('POST', '/auth/client-link/resend', { token: tokCliente, body: {} });
  check('sem SMTP: reenvio honesto (sent=false), pedido continua pendente',
    resend1.status === 200 && resend1.data.sent === false && resend1.data.emailConfigured === false,
    JSON.stringify(resend1.data));
  const apptsBefore = await req('GET', '/me/appointments?scope=todos', { token: tokCliente });
  const rowsBefore = Array.isArray(apptsBefore.data) ? apptsBefore.data
    : [...(apptsBefore.data?.upcoming ?? []), ...(apptsBefore.data?.history ?? [])];
  check('antes de confirmar: histórico da ficha inacessível',
    !rowsBefore.some((a) => Number(a.id) === Number(appt.data.id)));

  /* ---------- Fase 2: COM SMTP falso — código chega e vincula ---------- */
  await stopApi();
  check('api sobe (com SMTP falso)', await startApi({
    SMTP_HOST: '127.0.0.1', SMTP_PORT: String(SMTP_PORT),
    SMTP_USER: 'salao@teste.com', SMTP_PASSWORD: 'senha-de-app-teste',
    EMAIL_FROM: 'salao@teste.com',
  }), log.slice(-300));

  const resend2 = await req('POST', '/auth/client-link/resend', { token: tokCliente, body: {} });
  check('com SMTP: reenvio envia de verdade (sent=true)',
    resend2.status === 200 && resend2.data.sent === true && resend2.data.emailConfigured === true,
    JSON.stringify(resend2.data));
  const mail1 = captured[captured.length - 1] ?? '';
  const code1 = mail1.match(/código de confirmação: (\d{6})/)?.[1];
  check('e-mail capturado contém código de 6 dígitos e link',
    !!code1 && mail1.includes('vincular='), mail1.slice(0, 200));

  const resendFast = await req('POST', '/auth/client-link/resend', { token: tokCliente, body: {} });
  check('reenvio imediato barrado pelo intervalo mínimo (429)',
    resendFast.status === 429, String(resendFast.status));

  const wrong = code1 === '000000' ? '111111' : '000000';
  const wrongTry = await req('POST', '/auth/client-link/confirm', {
    token: tokCliente, body: { code: wrong },
  });
  check('código errado recusado', wrongTry.status === 400, String(wrongTry.status));

  const confirm = await req('POST', '/auth/client-link/confirm', {
    token: tokCliente, body: { code: code1 },
  });
  const apptsAfter = await req('GET', '/me/appointments?scope=todos', { token: tokCliente });
  const rowsAfter = Array.isArray(apptsAfter.data) ? apptsAfter.data
    : [...(apptsAfter.data?.upcoming ?? []), ...(apptsAfter.data?.history ?? [])];
  check('código certo vincula AUTOMATICAMENTE e libera o histórico',
    confirm.status === 200 && rowsAfter.some((a) => Number(a.id) === Number(appt.data.id)),
    `${confirm.status} appts=${rowsAfter.length}`);
  const status2 = await req('GET', '/auth/client-link/status', { token: tokCliente });
  check('após vincular: nenhum pedido pendente', status2.data?.pending === false);

  /* ---------- Fase 3: cadastro novo já recebe código no ato ---------- */
  const ficha2 = (await req('POST', '/admin/clients', {
    token: tokAdmin,
    body: { name: 'Segunda Cliente', email: 'segunda@teste.com', whatsapp: '11922224444' },
  })).data;
  void ficha2;
  const before = captured.length;
  const reg2 = await req('POST', '/auth/register', {
    body: { name: 'Segunda Cliente', email: 'segunda@teste.com', password: 'senha-segunda-123' },
  });
  check('cadastro com SMTP: código enviado no ato (sent=true)',
    reg2.status === 201 && reg2.data.pendingClientLink === true &&
    reg2.data.linkVerificationSent === true && captured.length === before + 1,
    JSON.stringify(reg2.data).slice(0, 200));
  const mail2 = captured[captured.length - 1] ?? '';
  const code2 = mail2.match(/código de confirmação: (\d{6})/)?.[1];

  // 5 tentativas erradas invalidam o código; nem o certo entra depois.
  const wrong2 = code2 === '000000' ? '111111' : '000000';
  let lastWrong = null;
  for (let i = 0; i < 5; i++) {
    lastWrong = await req('POST', '/auth/client-link/confirm', {
      token: reg2.data.token, body: { code: wrong2 },
    });
  }
  const afterLock = await req('POST', '/auth/client-link/confirm', {
    token: reg2.data.token, body: { code: code2 },
  });
  check('5 tentativas erradas invalidam o código (nem o certo entra)',
    lastWrong.status === 400 && afterLock.status === 400,
    `${lastWrong.status}/${afterLock.status}`);

  // Reenvio (após o intervalo) gera código novo que funciona; o velho não.
  await db.query(
    `update client_link_requests set code_sent_at = now() - interval '2 minutes'
     where status='pending'`);
  const resend3 = await req('POST', '/auth/client-link/resend', {
    token: reg2.data.token, body: {},
  });
  const mail3 = captured[captured.length - 1] ?? '';
  const code3 = mail3.match(/código de confirmação: (\d{6})/)?.[1];
  const oldCodeTry = code3 !== code2
    ? await req('POST', '/auth/client-link/confirm', { token: reg2.data.token, body: { code: code2 } })
    : { status: 400 };
  const confirm3 = await req('POST', '/auth/client-link/confirm', {
    token: reg2.data.token, body: { code: code3 },
  });
  check('reenvio gera código novo válido e invalida o anterior',
    resend3.data?.sent === true && !!code3 && oldCodeTry.status === 400 && confirm3.status === 200,
    `resend=${resend3.status} old=${oldCodeTry.status} new=${confirm3.status}`);

  /* ---------- Fase 4: admin continua como alternativa ---------- */
  await req('POST', '/admin/clients', {
    token: tokAdmin,
    body: { name: 'Terceira Cliente', email: 'terceira@teste.com', whatsapp: '11933335555' },
  });
  const reg3 = await req('POST', '/auth/register', {
    body: { name: 'Terceira Cliente', email: 'terceira@teste.com', password: 'senha-terceira-123' },
  });
  const reqs = await req('GET', '/admin/client-link-requests', { token: tokAdmin });
  const pending3 = (reqs.data ?? []).find((r) => r.email === 'terceira@teste.com')
    ?? (reqs.data ?? [])[0];
  const approve = pending3
    ? await req('POST', `/admin/client-link-requests/${pending3.id}/approve`, { token: tokAdmin, body: {} })
    : { status: 0 };
  const status3 = await req('GET', '/auth/client-link/status', { token: reg3.data.token });
  check('confirmação manual do admin continua funcionando (alternativa)',
    approve.status === 200 && status3.data?.pending === false,
    `approve=${approve.status} pending=${status3.data?.pending}`);
} finally {
  await stopApi();
  smtp.close();
  await server.stop().catch(() => {});
  await db.close().catch(() => {});
}
console.log(`\n${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
