// Verificação de segurança (auditoria 2026-12-10) — banco descartável PGlite.
// Prova as correções: SSRF push, step-up exportações, CSV injection,
// desativação corta acesso, IDOR entre clientes, headers/CORS.
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';

const API_PORT = 18197, DB_PORT = 15547;
const BASE = `http://127.0.0.1:${API_PORT}/api`;
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
};
async function req(method, path, { token, body, headers = {} } = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null; const text = await r.text();
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data, text, headers: r.headers };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const db = await PGlite.create();
const server = new PGLiteSocketServer({ db, port: DB_PORT, host: '127.0.0.1' });
await server.start();
const env = {
  ...process.env,
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres?sslmode=disable`,
  AUTH_JWT_SECRET: 'segredo-teste-seguranca-0123456789abcdef',
  SEED_ADMIN_NAME: 'Erides', SEED_ADMIN_EMAIL: 'admin@meusalao.test',
  SEED_ADMIN_PASSWORD: 'senha-admin-teste-123',
  PORT: String(API_PORT), PG_POOL_MAX: '1', NODE_ENV: 'development',
  AUTOMATION_WORKER_ENABLED: 'false', CORS_ORIGIN: 'http://localhost:5173',
  WHATSAPP_TOKEN: '', SMTP_HOST: '', SMTP_USER: '', SMTP_PASSWORD: '', EMAIL_FROM: '',
  VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '', VAPID_SUBJECT: '',
};
delete env.TRUST_PROXY;
const api = spawn('node', ['artifacts/api-server/dist/index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; api.stdout.on('data', (d) => (log += d)); api.stderr.on('data', (d) => (log += d));
try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { up = (await fetch(`${BASE}/healthz`)).ok; } catch {} if (!up) await sleep(1000); }
  check('api sobe', up, log.slice(-300));

  const tokAdmin = (await req('POST', '/auth/login', { body: { email: 'admin@meusalao.test', password: 'senha-admin-teste-123' } })).data?.token;
  check('login admin', !!tokAdmin);

  const reg = async (name, email) =>
    req('POST', '/auth/register', { body: { name, email, password: `senha-${email.split('@')[0]}-123` } });
  const maria = await reg('Maria Clara', 'maria@teste.com');
  const joana = await reg('=HYPERLINK("https://evil.example","x")', 'joana@teste.com');
  const tokMaria = maria.data.token, tokJoana = joana.data.token;
  check('cadastro clientes', maria.status === 201 && joana.status === 201);

  // SSRF push: hosts arbitrários recusados, provedor conhecido aceito
  const keys = { p256dh: 'B'.repeat(40), auth: 'a'.repeat(20) };
  const ssrf1 = await req('POST', '/me/push-subscriptions', { token: tokMaria, body: { endpoint: 'https://169.254.169.254/latest/meta-data/', keys } });
  const ssrf2 = await req('POST', '/me/push-subscriptions', { token: tokMaria, body: { endpoint: 'https://evil.example/push', keys } });
  const pushOk = await req('POST', '/me/push-subscriptions', { token: tokMaria, body: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc123', keys } });
  const steal = await req('POST', '/me/push-subscriptions', { token: tokJoana, body: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc123', keys } });
  check('push SSRF recusado + provedor aceito + sem roubo de endpoint',
    ssrf1.status === 400 && ssrf2.status === 400 && pushOk.status === 201 && steal.status === 400,
    [ssrf1, ssrf2, pushOk, steal].map((r) => r.status).join(','));

  // Step-up: exportações exigem senha
  const expNoPass = await req('POST', '/me/data-export', { token: tokMaria, body: {} });
  const expWrong = await req('POST', '/me/data-export', { token: tokMaria, body: { password: 'errada-12345' } });
  const expOk = await req('POST', '/me/data-export', { token: tokMaria, body: { password: 'senha-maria-123' } });
  const bakNoPass = await req('POST', '/admin/backup', { token: tokAdmin, body: {} });
  const bakOk = await req('POST', '/admin/backup', { token: tokAdmin, body: { password: 'senha-admin-teste-123' } });
  const bakClient = await req('POST', '/admin/backup', { token: tokMaria, body: { password: 'senha-maria-123' } });
  check('step-up exportação/backup (sem senha 400, errada 400, certa 200, cliente 403)',
    expNoPass.status === 400 && expWrong.status === 400 && expOk.status === 200 &&
    bakNoPass.status === 400 && bakOk.status === 200 && bakClient.status === 403,
    [expNoPass, expWrong, expOk, bakNoPass, bakOk, bakClient].map((r) => r.status).join(','));
  check('exportação isolada (sem dados da outra)',
    !JSON.stringify(expOk.data).includes('joana@teste.com'));

  // CSV injection: nome com fórmula neutralizado na exportação
  const svc = await req('POST', '/admin/services', { token: tokAdmin, body: { name: 'Gel', durationMinutes: 60, priceCents: 10000 } });
  const tx = await req('POST', '/admin/financial/transactions', {
    token: tokAdmin,
    body: { kind: 'receita', category: 'Serviços', description: '=2+5+cmd', amountCents: 10000, status: 'recebido' },
  });
  const csv = await req('GET', '/admin/financial/export?format=csv&kind=fluxo', { token: tokAdmin });
  check('CSV injection neutralizada', csv.status === 200 && !/(^|;)=2\+5/m.test(csv.text) && csv.text.includes("'=2+5"),
    `svc=${svc.status} tx=${tx.status} csv=${csv.status} ${csv.text.slice(0, 200)}`);

  // Desativar conta corta acesso + revoga sessões
  const users = await req('GET', '/admin/users', { token: tokAdmin });
  const joanaUser = (users.data ?? []).find((u) => u.email === 'joana@teste.com');
  const deact = await req('PATCH', `/admin/users/${joanaUser.id}/active`, { token: tokAdmin, body: { isActive: false } });
  const joanaAfter = await req('GET', '/auth/me', { token: tokJoana });
  const joanaLogin = await req('POST', '/auth/login', { body: { email: 'joana@teste.com', password: 'senha-joana-123' } });
  check('admin desativa conta: sessão revogada e login barrado',
    deact.status === 200 && joanaAfter.status !== 200 && joanaLogin.status !== 200,
    [deact, joanaAfter, joanaLogin].map((r) => r.status).join(','));

  // IDOR: Maria não lê dados de outra cliente
  const clients = await req('GET', '/admin/clients', { token: tokMaria });
  check('cliente não acessa admin', clients.status === 403);

  // Headers/CORS
  const evil = await fetch(`${BASE}/salon/settings`, { headers: { origin: 'https://evil.example' } });
  check('CORS fechado + CSP + no-store',
    !evil.headers.get('access-control-allow-origin') &&
    (evil.headers.get('content-security-policy') ?? '').includes("default-src 'none'") &&
    evil.headers.get('cache-control') === 'no-store');

  // Injeção: login com SQLi não autentica; IDOR documento alheio 404/403
  const sqli = await req('POST', '/auth/login', { body: { email: "' OR 1=1 --", password: 'qualquer-12345' } });
  const docIdor = await req('GET', '/me/documents/999999/pdf', { token: tokMaria });
  const adminNoAuth = await req('GET', '/admin/users');
  check('SQLi login recusado + documento inexistente/alheio sem vazamento + admin sem auth 401',
    sqli.status !== 200 && [403, 404].includes(docIdor.status) && adminNoAuth.status === 401,
    [sqli, docIdor, adminNoAuth].map((r) => r.status).join(','));

  // Senha fraca/curta recusada
  const weak = await req('POST', '/auth/register', { body: { name: 'Fraca Silva', email: 'fraca@teste.com', password: '12345678' } });
  check('senha curta recusada', weak.status === 400);
} finally {
  api.kill('SIGTERM');
  await server.stop().catch(() => {});
  await db.close().catch(() => {});
}
console.log(`\n${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
