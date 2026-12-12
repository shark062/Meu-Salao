// Verificação das correções da auditoria de segurança 2026-12-12:
// A1 vínculo de ficha só com verificação/admin, A2 escopo da importação
// da profissional, force só admin, limite forgot por conta, backup
// criptografado, EXIF PNG/WebP, URL externa recusada, rate limit /health.
// Banco descartável PGlite. Requer build da API.
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';

const API_PORT = 18297, DB_PORT = 15647;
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

const db = await PGlite.create();
const server = new PGLiteSocketServer({ db, port: DB_PORT, host: '127.0.0.1' });
await server.start();
const env = {
  ...process.env,
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres?sslmode=disable`,
  AUTH_JWT_SECRET: 'segredo-de-teste-com-mais-de-32-caracteres-ok',
  SEED_ADMIN_NAME: 'Erides', SEED_ADMIN_EMAIL: 'admin@meusalao.test',
  SEED_ADMIN_PASSWORD: 'senha-admin-teste-123',
  PORT: String(API_PORT), PG_POOL_MAX: '1', NODE_ENV: 'development',
  AUTOMATION_WORKER_ENABLED: 'false', CORS_ORIGIN: 'http://localhost:5173',
  WHATSAPP_TOKEN: '', WHATSAPP_PHONE_NUMBER_ID: '',
  SMTP_HOST: '', EMAIL_FROM: '',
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

  const openingHours = Object.fromEntries(
    Array.from({ length: 7 }, (_, i) => [String(i), { start: '08:00', end: '20:00' }]));
  await req('PUT', '/admin/settings', { token: tokAdmin, body: { openingHours, autoConfirm: true } });
  const svc = (await req('POST', '/admin/services', {
    token: tokAdmin, body: { name: 'Gel', durationMinutes: 60, priceCents: 6000 },
  })).data;
  const schedules = Array.from({ length: 7 }, (_, weekday) => (
    { weekday, startTime: '08:00', endTime: '19:00', isActive: true }));
  const mkPro = async (name) => (await req('POST', '/admin/professionals', {
    token: tokAdmin, body: { name, schedules, services: [{ serviceId: svc.id }] },
  })).data;
  const paula = await mkPro('Paula Profissional');
  const julia = await mkPro('Julia Outra');

  const account = await req('POST', `/admin/professionals/${paula.id}/account`, {
    token: tokAdmin, body: { email: 'paula@teste.com' },
  });
  const temp = account.data.temporaryPassword;
  const loginTemp = await req('POST', '/auth/login', { body: { email: 'paula@teste.com', password: temp } });
  await req('POST', '/auth/change-password', {
    token: loginTemp.data.token,
    body: { currentPassword: temp, newPassword: 'senha-definitiva-paula-123' },
  });
  const tokPaula = (await req('POST', '/auth/login', {
    body: { email: 'paula@teste.com', password: 'senha-definitiva-paula-123' },
  })).data?.token;
  check('conta da profissional pronta', !!tokPaula);

  /* ---------- A1: ficha pré-cadastrada não é herdada sem verificação ---------- */
  const ficha = (await req('POST', '/admin/clients', {
    token: tokAdmin,
    body: { name: 'Vitima Ficha', email: 'vitima@teste.com', whatsapp: '11911112222' },
  })).data;
  const apptFicha = await req('POST', '/admin/appointments', {
    token: tokAdmin,
    body: { clientId: ficha.id, serviceId: svc.id, professionalId: paula.id, startsAt: at(7, '09:00') },
  });
  const invasora = await req('POST', '/auth/register', {
    body: { name: 'Invasora Silva', email: 'vitima@teste.com', password: 'senha-invasora-123' },
  });
  const invAppts = await req('GET', '/me/appointments?scope=todos', { token: invasora.data?.token });
  const invRows = Array.isArray(invAppts.data) ? invAppts.data
    : [...(invAppts.data?.upcoming ?? []), ...(invAppts.data?.history ?? [])];
  check('A1: cadastro com e-mail da ficha nasce sem histórico (vínculo pendente)',
    invasora.status === 201 && invasora.data.pendingClientLink === true &&
    !invRows.some((a) => Number(a.id) === Number(apptFicha.data.id)),
    `${invasora.status} pending=${invasora.data?.pendingClientLink} appts=${invRows.length}`);

  const wrongToken = await req('POST', '/auth/verify-client-link', {
    body: { token: 'token-errado', email: 'vitima@teste.com', password: 'senha-invasora-123' },
  });
  check('A1: token de verificação errado recusado', wrongToken.status === 400, String(wrongToken.status));

  // Admin recusa: conta continua sem a ficha.
  const reqs1 = await req('GET', '/admin/client-link-requests', { token: tokAdmin });
  const req1 = (reqs1.data ?? []).find((r) => Number(r.clientId) === Number(ficha.id));
  const reject = await req('POST', `/admin/client-link-requests/${req1.id}/reject`, { token: tokAdmin, body: {} });
  const invAppts2 = await req('GET', '/me/appointments?scope=todos', { token: invasora.data?.token });
  const invRows2 = Array.isArray(invAppts2.data) ? invAppts2.data
    : [...(invAppts2.data?.upcoming ?? []), ...(invAppts2.data?.history ?? [])];
  check('A1: admin recusa vínculo e histórico continua inacessível',
    reject.status === 200 && !invRows2.some((a) => Number(a.id) === Number(apptFicha.data.id)));

  // Caminho do e-mail: token conhecido gravado como hash (como o e-mail levaria).
  const ficha2 = (await req('POST', '/admin/clients', {
    token: tokAdmin,
    body: { name: 'Dona Legitima', email: 'dona@teste.com', whatsapp: '11933334444' },
  })).data;
  const appt2 = await req('POST', '/admin/appointments', {
    token: tokAdmin,
    body: { clientId: ficha2.id, serviceId: svc.id, professionalId: julia.id, startsAt: at(7, '10:00') },
  });
  const dona = await req('POST', '/auth/register', {
    body: { name: 'Dona Legitima', email: 'dona@teste.com', password: 'senha-dona-12345' },
  });
  const knownToken = 'token-de-teste-conhecido-1234567890';
  await db.query(
    `update client_link_requests set token_hash=$1 where client_id=$2 and status='pending'`,
    [createHash('sha256').update(knownToken).digest('hex'), ficha2.id]);
  const wrongPass = await req('POST', '/auth/verify-client-link', {
    body: { token: knownToken, email: 'dona@teste.com', password: 'senha-errada-123' },
  });
  const verify = await req('POST', '/auth/verify-client-link', {
    body: { token: knownToken, email: 'dona@teste.com', password: 'senha-dona-12345' },
  });
  const donaAppts = await req('GET', '/me/appointments?scope=todos', { token: dona.data?.token });
  const donaRows = Array.isArray(donaAppts.data) ? donaAppts.data
    : [...(donaAppts.data?.upcoming ?? []), ...(donaAppts.data?.history ?? [])];
  check('A1: verificação de posse do e-mail vincula e libera o histórico',
    wrongPass.status !== 200 && verify.status === 200 &&
    donaRows.some((a) => Number(a.id) === Number(appt2.data.id)),
    `${wrongPass.status}/${verify.status} appts=${donaRows.length}`);

  // Duas fichas com o mesmo e-mail: ambíguo, nenhum vínculo pendente.
  await req('POST', '/admin/clients', {
    token: tokAdmin, body: { name: 'Gemea Um', email: 'gemea@teste.com', whatsapp: '11955550001' },
  });
  // Segunda ficha com o mesmo e-mail só existe como dado legado (a API
  // bloqueia duplicidade): insere direto no banco descartável.
  await db.query(
    `insert into clients (name, email, whatsapp) values ('Gemea Dois','gemea@teste.com','11955550002')`);
  const gemea = await req('POST', '/auth/register', {
    body: { name: 'Gemea Conta', email: 'gemea@teste.com', password: 'senha-gemea-12345' },
  });
  check('A1: e-mail ambíguo (2 fichas) não gera vínculo pendente',
    gemea.status === 201 && gemea.data.pendingClientLink === false,
    `${gemea.status} pending=${gemea.data?.pendingClientLink}`);

  /* ---------- A2: importação da profissional com escopo ---------- */
  // Atendida pela Paula (ficha da vítima tem agendamento com ela) sem whatsapp novo;
  // estranha atendida só pela Julia.
  const estranha = (await req('POST', '/admin/clients', {
    token: tokAdmin, body: { name: 'Estranha Secreta', whatsapp: '11977778888' },
  })).data;
  await req('POST', '/admin/appointments', {
    token: tokAdmin,
    body: { clientId: estranha.id, serviceId: svc.id, professionalId: julia.id, startsAt: at(8, '09:00') },
  });
  const preview = await req('POST', '/admin/clients/import/preview', {
    token: tokPaula,
    body: { source: 'contacts', contacts: [{ name: 'Estranha Secreta', phones: ['11977778888'], emails: ['envenenado@teste.com'] }] },
  });
  const previewText = JSON.stringify(preview.data);
  check('A2: preview da profissional não vaza nome/id de cliente fora do escopo',
    preview.status === 200 &&
    (preview.data?.items ?? []).every((i) => !i.existingClientName && i.existingClientId !== estranha.id),
    `${preview.status} ${previewText.slice(0, 200)}`);

  const poison = await req('POST', '/admin/clients/import', {
    token: tokPaula,
    body: {
      items: [{
        action: 'update_missing', name: 'Estranha',
        whatsapp: '11977778888', email: 'envenenado@teste.com',
      }],
    },
  });
  const estranhaAfter = await req('GET', `/admin/clients/${estranha.id}`, { token: tokAdmin });
  check('A2: profissional não envenena ficha fora do escopo (e-mail intacto, sem vazamento)',
    poison.status === 200 && !estranhaAfter.data.client.email &&
    !JSON.stringify(poison.data).includes('Estranha Secreta') &&
    !(poison.data?.results ?? []).some((r) => r.clientId === estranha.id),
    `${poison.status} email=${estranhaAfter.data?.client?.email} ${JSON.stringify(poison.data).slice(0, 200)}`);

  const dupCreate = await req('POST', '/admin/clients/import', {
    token: tokPaula,
    body: {
      items: [{ action: 'create', name: 'Clone', whatsapp: '11977778888' }],
    },
  });
  check('A2: create duplicado fora do escopo = conflito genérico sem nome/id',
    dupCreate.status === 200 &&
    (dupCreate.data?.results ?? []).every((r) => r.status !== 'created' && r.clientId !== estranha.id) &&
    !JSON.stringify(dupCreate.data).includes('Estranha Secreta'),
    JSON.stringify(dupCreate.data).slice(0, 200));

  // Atendida: preenche whatsapp faltante, nunca e-mail.
  const atendida = (await req('POST', '/admin/clients', {
    token: tokAdmin, body: { name: 'Atendida Paula', phone: '1132221000' },
  })).data;
  await req('POST', '/admin/appointments', {
    token: tokAdmin,
    body: { clientId: atendida.id, serviceId: svc.id, professionalId: paula.id, startsAt: at(8, '11:00') },
  });
  const fillAttended = await req('POST', '/admin/clients/import', {
    token: tokPaula,
    body: {
      items: [{
        action: 'update_missing', existingClientId: atendida.id,
        name: 'Atendida Paula', phone: '1132221000', whatsapp: '11988887777',
        email: 'atendida@teste.com',
      }],
    },
  });
  const atendidaAfter = await req('GET', `/admin/clients/${atendida.id}`, { token: tokAdmin });
  check('A2: atendida preenche whatsapp, mas e-mail nunca pela importação dela',
    fillAttended.status === 200 && !!atendidaAfter.data.client.whatsapp && !atendidaAfter.data.client.email,
    `${fillAttended.status} whats=${atendidaAfter.data?.client?.whatsapp} email=${atendidaAfter.data?.client?.email}`);

  const fillAdmin = await req('POST', '/admin/clients/import', {
    token: tokAdmin,
    body: {
      items: [{
        action: 'update_missing', existingClientId: atendida.id,
        name: 'Atendida Paula', whatsapp: '11988887777', email: 'atendida@teste.com',
      }],
    },
  });
  const atendidaAdmin = await req('GET', `/admin/clients/${atendida.id}`, { token: tokAdmin });
  check('A2: admin continua podendo preencher e-mail na importação',
    fillAdmin.status === 200 && atendidaAdmin.data.client.email === 'atendida@teste.com',
    `${fillAdmin.status} email=${atendidaAdmin.data?.client?.email}`);

  /* ---------- Médios ---------- */
  const forcePro = await req('POST', '/admin/appointments', {
    token: tokPaula,
    body: {
      newClient: { name: 'Encaixe Paula', whatsapp: '11966660000' },
      serviceId: svc.id, professionalId: paula.id, startsAt: at(9, '07:00'), force: true,
    },
  });
  const forceAdmin = await req('POST', '/admin/appointments', {
    token: tokAdmin,
    body: { clientId: atendida.id, serviceId: svc.id, professionalId: paula.id, startsAt: at(9, '07:00'), force: true },
  });
  check('M1: force=true só admin (profissional 403, admin encaixa)',
    forcePro.status === 403 && forceAdmin.status === 201,
    `${forcePro.status}/${forceAdmin.status}`);

  const forgotStatuses = [];
  for (let i = 0; i < 4; i++) {
    forgotStatuses.push((await req('POST', '/auth/forgot-password', {
      body: { email: 'dona@teste.com' },
    })).status);
  }
  check('M2: forgot-password limitado por conta (4ª na hora = 429)',
    forgotStatuses[3] === 429, forgotStatuses.join(','));

  const backup = await req('POST', '/admin/backup', {
    token: tokAdmin, body: { password: 'senha-admin-teste-123' },
  });
  check('M4: backup sai criptografado, sem dado pessoal em texto puro',
    backup.status === 200 && backup.data.version === 2 && backup.data.encrypted === true &&
    !backup.text.includes('Vitima Ficha') && !backup.text.includes('dona@teste.com') &&
    !backup.text.includes('password_hash'),
    `${backup.status} v=${backup.data?.version}`);

  // PNG 1x1 com chunk tEXt (metadado) e WebP com chunk EXIF.
  const png1x1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
    'base64');
  const textChunk = (() => {
    const data = Buffer.from('GPS\0-23.5505,-46.6333', 'latin1');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from('tEXt'), data, Buffer.alloc(4)]);
  })();
  const pngWithMeta = Buffer.concat([png1x1.subarray(0, 33), textChunk, png1x1.subarray(33)]);
  const avatarPng = await req('PATCH', '/me/profile', {
    token: dona.data.token,
    body: { avatarUrl: `data:image/png;base64,${pngWithMeta.toString('base64')}` },
  });
  const meAfterPng = await req('GET', '/auth/me', { token: dona.data.token });
  check('M5: PNG gravado sem chunk de metadado/GPS',
    avatarPng.status === 200 &&
    !(meAfterPng.data?.user?.avatarUrl ?? '').includes('R1BT') &&
    !Buffer.from((meAfterPng.data?.user?.avatarUrl ?? '').split(',')[1] ?? '', 'base64').includes('tEXt'),
    `${avatarPng.status}`);

  const external = await req('PATCH', '/me/profile', {
    token: dona.data.token,
    body: { avatarUrl: 'https://evil.example/pixel.png' },
  });
  check('M6: imagem por URL externa recusada', external.status === 400, String(external.status));

  let health429 = false;
  for (let i = 0; i < 70 && !health429; i++) {
    const r = await fetch(`${BASE}/health`);
    health429 = r.status === 429;
  }
  const healthz = await fetch(`${BASE}/healthz`);
  check('M7: /health com rate limit; /healthz continua respondendo',
    health429 && healthz.ok, `health429=${health429} healthz=${healthz.status}`);
} finally {
  api.kill('SIGTERM');
  await server.stop().catch(() => {});
  await db.close().catch(() => {});
}
console.log(`\n${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
