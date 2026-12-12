// Backup criptografado (auditoria 2026-12-12, M4): export v2 sem dado
// em texto puro, restore com a senha do admin em banco vazio, arquivo
// adulterado recusado e backup antigo v1 (texto puro) ainda restaura.
// Bancos descartáveis PGlite. Requer build da API.
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';
import { createDecipheriv, scryptSync } from 'node:crypto';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startInstance(apiPort, dbPort) {
  const db = await PGlite.create();
  const server = new PGLiteSocketServer({ db, port: dbPort, host: '127.0.0.1' });
  await server.start();
  const env = {
    ...process.env,
    DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres?sslmode=disable`,
    AUTH_JWT_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres-ok',
    SEED_ADMIN_NAME: 'Erides', SEED_ADMIN_EMAIL: 'admin@meusalao.test',
    SEED_ADMIN_PASSWORD: 'senha-admin-teste-123',
    PORT: String(apiPort), PG_POOL_MAX: '1', NODE_ENV: 'development',
    AUTOMATION_WORKER_ENABLED: 'false', CORS_ORIGIN: 'http://localhost:5173',
    WHATSAPP_TOKEN: '', WHATSAPP_PHONE_NUMBER_ID: '', SMTP_HOST: '', EMAIL_FROM: '',
  };
  delete env.TRUST_PROXY;
  const api = spawn('node', ['artifacts/api-server/dist/index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; api.stdout.on('data', (d) => (log += d)); api.stderr.on('data', (d) => (log += d));
  const base = `http://127.0.0.1:${apiPort}/api`;
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { up = (await fetch(`${base}/healthz`)).ok; } catch {} if (!up) await sleep(500); }
  if (!up) throw new Error(`api ${apiPort} não subiu: ${log.slice(-300)}`);
  const req = async (method, path, { token, body } = {}) => {
    const r = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let data = null; try { data = JSON.parse(text); } catch {}
    return { status: r.status, data, text };
  };
  const tok = (await req('POST', '/auth/login', {
    body: { email: 'admin@meusalao.test', password: 'senha-admin-teste-123' },
  })).data?.token;
  return { db, server, api, req, tok };
}

const instances = [];
try {
  const a = await startInstance(18397, 15747); instances.push(a);
  await a.req('POST', '/admin/clients', {
    token: a.tok, body: { name: 'Cliente Backup', email: 'backup@teste.com', whatsapp: '11999990000' },
  });
  const backup = await a.req('POST', '/admin/backup', {
    token: a.tok, body: { password: 'senha-admin-teste-123' },
  });
  const envelope = backup.data;
  check('export v2 criptografado, sem dado em texto puro',
    backup.status === 200 && envelope.version === 2 && envelope.encrypted === true &&
    !backup.text.includes('Cliente Backup') && !backup.text.includes('backup@teste.com'),
    `${backup.status}`);

  const b = await startInstance(18398, 15748); instances.push(b);
  const tampered = JSON.parse(JSON.stringify(envelope));
  tampered.cipher.data = (tampered.cipher.data[0] === 'A' ? 'B' : 'A') + tampered.cipher.data.slice(1);
  const restoreTampered = await b.req('POST', '/admin/backup/restore', {
    token: b.tok, body: { backup: tampered, confirmation: 'RESTAURAR', password: 'senha-admin-teste-123' },
  });
  const restore = await b.req('POST', '/admin/backup/restore', {
    token: b.tok, body: { backup: envelope, confirmation: 'RESTAURAR', password: 'senha-admin-teste-123' },
  });
  const clientsB = await b.db.query(`select name from clients where email='backup@teste.com'`);
  check('restore v2 em banco vazio; adulterado recusado',
    restoreTampered.status === 400 && restore.status === 200 &&
    clientsB.rows.some((c) => c.name === 'Cliente Backup'),
    `${restoreTampered.status}/${restore.status}`);

  // Legado v1: descriptografa aqui e envia em texto puro p/ outra instância.
  const key = scryptSync('senha-admin-teste-123', Buffer.from(envelope.kdf.salt, 'base64'), 32,
    { N: envelope.kdf.N, r: envelope.kdf.r, p: envelope.kdf.p, maxmem: 128 * 1024 * 1024 });
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.cipher.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(envelope.cipher.tag, 'base64'));
  const plainV1 = JSON.parse(Buffer.concat([
    decipher.update(Buffer.from(envelope.cipher.data, 'base64')), decipher.final(),
  ]).toString('utf8'));
  const c = await startInstance(18399, 15749); instances.push(c);
  const restoreV1 = await c.req('POST', '/admin/backup/restore', {
    token: c.tok, body: { backup: plainV1, confirmation: 'RESTAURAR', password: 'senha-admin-teste-123' },
  });
  check('backup antigo v1 (texto puro) ainda restaura', restoreV1.status === 200, String(restoreV1.status));
} finally {
  for (const i of instances) {
    i.api.kill('SIGTERM');
    await i.server.stop().catch(() => {});
    await i.db.close().catch(() => {});
  }
}
console.log(`\n${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
