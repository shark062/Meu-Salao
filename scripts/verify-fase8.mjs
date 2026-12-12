// Verificação Fase 8 — Validação: segurança, LGPD, backup/restore,
// relatório por profissional, aviso de promoção, limpar notificações,
// foto de perfil, reset de senha e upload (bancos descartáveis PGlite).
// Complementar: importação de contatos (um a um/todos), consentimento
// persistente no agendamento, satisfação, galeria, pacotes (débito só
// na conclusão, pagamento presencial) e taxa de falta/cancelamento.
// Sem WhatsApp/e-mail reais: canais sem credencial ficam
// aguardando_configuracao, nunca "enviada".
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';
import { createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';

const API_PORT = 18097;
const DB_PORT = 15447;
const API2_PORT = 18098;
const DB2_PORT = 15448;
const BASE = `http://127.0.0.1:${API_PORT}/api`;
const BASE2 = `http://127.0.0.1:${API2_PORT}/api`;
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
};
async function req(method, path, { token, body, headers = {}, base = BASE } = {}) {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await r.json(); } catch {}
  return { status: r.status, data, headers: r.headers };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(url) {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(url); if (r.ok) return true; } catch {}
    await sleep(1000);
  }
  return false;
}
function spDate(offsetDays) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' })
    .format(new Date(Date.now() + offsetDays * 86400000));
}
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDpKKKK+aPXP//Z';
const WEBP = 'data:image/webp;base64,UklGRjYAAABXRUJQVlA4ICoAAACQAQCdASoCAAIAAUAmJaACdLoAA5gA/u7p3/5sD8g/f72s/w5U+nbYAAA=';

async function startInstance(apiPort, dbPort) {
  const db = await PGlite.create();
  const server = new PGLiteSocketServer({ db, port: dbPort, host: '127.0.0.1' });
  await server.start();
  const env = {
    ...process.env,
    DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres?sslmode=disable`,
    AUTH_JWT_SECRET: 'segredo-de-teste-fase8-com-mais-de-32-caracteres',
    SEED_ADMIN_NAME: 'Erides',
    SEED_ADMIN_EMAIL: 'admin@meusalao.test',
    SEED_ADMIN_PASSWORD: 'senha-admin-teste-123',
    PORT: String(apiPort),
    PG_POOL_MAX: '1',
    NODE_ENV: 'development',
    AUTOMATION_WORKER_ENABLED: 'false',
    CORS_ORIGIN: 'http://localhost:5173',
    WHATSAPP_TOKEN: '', WHATSAPP_PHONE_NUMBER_ID: '',
    SMTP_HOST: '', SMTP_USER: '', SMTP_PASSWORD: '', EMAIL_FROM: '',
    VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '', VAPID_SUBJECT: '',
  };
  delete env.TRUST_PROXY;
  const api = spawn('node', ['artifacts/api-server/dist/index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  api.stdout.on('data', (d) => (log += d));
  api.stderr.on('data', (d) => (log += d));
  return { db, server, api, log: () => log };
}

const inst = await startInstance(API_PORT, DB_PORT);
const db = inst.db;
let inst2 = null;
try {
  check('api sobe (healthz)', await waitFor(`${BASE}/healthz`), inst.log().slice(-300));

  // ---- Headers / CSP / CORS / erro sem stack ----
  const evil = await fetch(`${BASE}/salon/settings`, { headers: { origin: 'https://evil.example' } });
  const good = await fetch(`${BASE}/salon/settings`, { headers: { origin: 'http://localhost:5173' } });
  check('CORS: origem não autorizada sem ACAO, autorizada com ACAO',
    !evil.headers.get('access-control-allow-origin') &&
    good.headers.get('access-control-allow-origin') === 'http://localhost:5173');
  check('headers: CSP restritiva, frame deny, referrer, no-store, sem x-powered-by',
    (good.headers.get('content-security-policy') ?? '').includes("frame-ancestors 'none'") &&
    good.headers.get('x-frame-options') === 'DENY' &&
    !!good.headers.get('referrer-policy') &&
    good.headers.get('cache-control') === 'no-store' &&
    !good.headers.get('x-powered-by'),
    JSON.stringify([...good.headers.entries()]).slice(0, 300));
  const notFound = await req('GET', '/rota-que-nao-existe');
  const malformed = await fetch(`${BASE}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{quebrado' });
  const malformedData = await malformed.json().catch(() => null);
  check('erro 404/JSON inválido sem stack nem internos',
    notFound.status === 404 && !JSON.stringify(notFound.data).match(/at .*\(|node_modules|stack/i) &&
    malformed.status === 400 && !JSON.stringify(malformedData).match(/at .*\(|node_modules|stack/i));

  const tokAdmin = (await req('POST', '/auth/login', { body: { email: 'admin@meusalao.test', password: 'senha-admin-teste-123' } })).data?.token;
  check('login admin', !!tokAdmin);

  // ---- Cenário base ----
  const openingHours = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [String(i), { start: '08:00', end: '20:00' }]));
  await req('PUT', '/admin/settings', { token: tokAdmin, body: { salonName: 'Meu Salão Teste', openingHours, cancelMinHours: 2, rescheduleMinHours: 2, slotStepMinutes: 30, minBookingLeadMinutes: 30, bookingAdvanceDays: 60, autoConfirm: true } });
  const svc1 = await req('POST', '/admin/services', { token: tokAdmin, body: { name: 'Gel', durationMinutes: 60, bufferMinutes: 0, priceCents: 10000 } });
  const svc2 = await req('POST', '/admin/services', { token: tokAdmin, body: { name: 'Manicure', durationMinutes: 60, bufferMinutes: 0, priceCents: 5000 } });
  const schedules = Array.from({ length: 7 }, (_, weekday) => ({ weekday, startTime: '08:00', endTime: '20:00', isActive: true }));
  const prof1 = await req('POST', '/admin/professionals', { token: tokAdmin, body: { name: 'Erides Silva', commissionPercent: 40, schedules, services: [{ serviceId: svc1.data.id }, { serviceId: svc2.data.id }] } });
  const prof2 = await req('POST', '/admin/professionals', { token: tokAdmin, body: { name: 'Bia Costa', commissionPercent: 30, schedules, services: [{ serviceId: svc1.data.id }, { serviceId: svc2.data.id }] } });
  const prof3 = await req('POST', '/admin/professionals', { token: tokAdmin, body: { name: 'Zelia Inativa', schedules, services: [{ serviceId: svc1.data.id }] } });
  await req('POST', `/admin/professionals/${prof3.data.id}/deactivate`, { token: tokAdmin, body: {} });
  const P1 = prof1.data.id, P2 = prof2.data.id, P3 = prof3.data.id;
  check('serviços + 3 profissionais (1 inativa)', svc1.status === 201 && prof1.status === 201 && prof2.status === 201 && prof3.status === 201);

  const today = spDate(0), tomorrow = spDate(1), day2 = spDate(2);
  const birthToday = `1990-${today.slice(5)}`;
  const reg = async (name, email, extra = {}) =>
    req('POST', '/auth/register', { body: { name, email, password: `senha-${email.split('@')[0]}-123`, ...extra } });
  const regMaria = await reg('Maria Clara', 'maria@teste.com', { whatsapp: '11999990000', birthDate: birthToday });
  const regJoana = await reg('Joana Lima', 'joana@teste.com', { whatsapp: '11988880000' });
  const regCarla = await reg('Carla Email', 'carla@teste.com', {});
  const regDuda = await reg('Duda Pref', 'duda@teste.com', { whatsapp: '11977770000' });
  const tokMaria = regMaria.data.token, tokJoana = regJoana.data.token, tokCarla = regCarla.data.token, tokDuda = regDuda.data.token;
  const semConta = await req('POST', '/admin/clients', { token: tokAdmin, body: { name: 'Sem Conta', whatsapp: '11966660000' } });
  const inativa = await req('POST', '/admin/clients', { token: tokAdmin, body: { name: 'Cliente Inativa', whatsapp: '11955550000' } });
  await req('POST', `/admin/clients/${inativa.data.id}/deactivate`, { token: tokAdmin, body: {} });
  check('clientes: 4 com conta + sem conta + inativa',
    [regMaria, regJoana, regCarla, regDuda].every((r) => r.status === 201) && semConta.status === 201 && inativa.status === 201,
    JSON.stringify(semConta.data).slice(0, 200));

  const clientIdOf = async (email) =>
    (await db.query(`select c.id, c.user_id from clients c join users u on u.id=c.user_id where u.email=$1`, [email])).rows[0];
  const mariaClient = await clientIdOf('maria@teste.com');
  const joanaClient = await clientIdOf('joana@teste.com');
  const carlaClient = await clientIdOf('carla@teste.com');
  const dudaClient = await clientIdOf('duda@teste.com');

  // Consentimentos de marketing (Maria via anamnese real, demais setup no banco descartável)
  for (const cid of [joanaClient.id, carlaClient.id, dudaClient.id, semConta.data.id]) {
    await db.query(`insert into consents (client_id, kind, granted, granted_at) values ($1,'marketing',true,now())`, [cid]);
  }
  await req('PUT', '/me/notification-preferences', { token: tokDuda, body: { preferences: { promotional: { enabled: false, whatsapp: false, email: false, push: false } } } });

  const answers = { gestacao: 'nao', diabetes: 'sim', roeUnhas: 'nao', unhaEncravada: 'sim', alergia: 'sim', alergiaDetalhe: 'Esmalte com tolueno', retiraCuticula: 'sim', micose: 'nao_sei', medicamento: 'nao', atividadeFisica: 'sim', piscinaPraia: 'nao' };
  const submit = await req('POST', '/me/anamnesis/submit', { token: tokMaria, body: { answers, nailConditions: { condicoes: ['descamacao'] }, consents: { procedimento: true, foto_interna: true, divulgacao_foto: true, marketing: true }, signatureImage: PNG } });
  const mariaDocId = submit.data.document?.id;
  check('Maria assina anamnese com 4 consentimentos', submit.status === 201 && !!mariaDocId, JSON.stringify(submit.data).slice(0, 200));

  // ---- Aviso imediato de promoção ----
  const promoBody = { name: 'Promo Fase 8', description: '20% em gel', discountKind: 'percentual', discountValue: 20, serviceIds: [svc1.data.id], endsAt: spDate(10), isActive: true };
  const promo1 = await req('POST', '/admin/promotions', { token: tokAdmin, body: promoBody });
  const ann1 = promo1.data.announcement ?? {};
  check('promoção ativa: app p/ 4 com conta, WhatsApp só 3 elegíveis, contadores exatos',
    promo1.status === 201 && ann1.triggered === true && ann1.eligibleClients === 5 &&
    ann1.internalNotificationsCreated === 4 && ann1.whatsappEligibleClients === 3 &&
    ann1.whatsappMessagesQueued === 3 && ann1.whatsappAwaitingConfiguration === 3 &&
    ann1.skippedNoAccount === 1 && ann1.skippedWithoutConsentOrPreferenceOrWhatsapp === 2,
    JSON.stringify(ann1));
  const promoMsgs = (await db.query(`select * from message_queue where template_key='promocao_nova' order by id`)).rows;
  check('WhatsApp enfileirado promocional c/ dedupe, variáveis renderizadas, nunca enviada sem credencial',
    promoMsgs.length === 3 && promoMsgs.every((m) => m.category === 'promocional' && m.status !== 'enviada' &&
      m.dedupe_key === `promocao:${promo1.data.id}:client:${m.client_id}:whatsapp` &&
      /Promo Fase 8/.test(m.body) && /Válida até \d{2}\/\d{2}\/\d{4}/.test(m.body) && !m.body.includes('{')) &&
    promoMsgs.some((m) => m.payload.promotionId === promo1.data.id),
    JSON.stringify(promoMsgs.map((m) => [m.client_id, m.status, m.body])).slice(0, 300));
  const mariaNotifs1 = await req('GET', '/me/notifications', { token: tokMaria });
  check('sino da Maria tem promotion.published', mariaNotifs1.data.some((n) => n.kind === 'promotion.published' && n.data.promotionId === promo1.data.id));
  const promoEdit = await req('PUT', `/admin/promotions/${promo1.data.id}`, { token: tokAdmin, body: { name: 'Promo Fase 8 editada' } });
  check('reeditar promoção ativa NÃO reenvia', promoEdit.data.announcement?.triggered === false &&
    promoEdit.data.announcement?.internalNotificationsCreated === 0 && promoEdit.data.announcement?.whatsappMessagesQueued === 0);
  await req('DELETE', `/admin/promotions/${promo1.data.id}`, { token: tokAdmin });
  const promoReact = await req('PATCH', `/admin/promotions/${promo1.data.id}`, { token: tokAdmin, body: { isActive: true } });
  check('desativar/reativar: 0 duplicadas p/ quem já recebeu',
    promoReact.data.announcement?.triggered === true && promoReact.data.announcement?.internalNotificationsCreated === 0 &&
    promoReact.data.announcement?.whatsappMessagesQueued === 0, JSON.stringify(promoReact.data.announcement));
  const promo2 = await req('POST', '/admin/promotions', { token: tokAdmin, body: { ...promoBody, name: 'Promo Nova 2' } });
  check('promoção nova avisa novamente (4 app + 3 WhatsApp)',
    promo2.data.announcement?.internalNotificationsCreated === 4 && promo2.data.announcement?.whatsappMessagesQueued === 3,
    JSON.stringify(promo2.data.announcement));
  const promoDraft = await req('POST', '/admin/promotions', { token: tokAdmin, body: { ...promoBody, name: 'Promo Rascunho', isActive: false } });
  check('promoção inativa/rascunho não dispara', promoDraft.data.announcement?.triggered === false);

  // ---- Consentimento revogado: automação respeita, procedimento não quebra ----
  const runBirthday = await req('POST', '/admin/automations/run', { token: tokAdmin, body: { now: `${today}T09:00:00-03:00` } });
  const birthdayMsg = (await db.query(`select * from message_queue where template_key='aniversario' and client_id=$1`, [mariaClient.id])).rows[0];
  check('aniversário enfileirado com consentimento (sem credencial, não enviada)',
    !!birthdayMsg && birthdayMsg.status !== 'enviada', JSON.stringify({ run: runBirthday.data.birthday, birthdayMsg }).slice(0, 250));
  const revokeMkt = await req('POST', '/me/consents/marketing/revoke', { token: tokMaria, body: {} });
  const revokeFoto = await req('POST', '/me/consents/divulgacao_foto/revoke', { token: tokMaria, body: {} });
  const mariaPromoAfter = (await db.query(`select status from message_queue where client_id=$1 and category='promocional'`, [mariaClient.id])).rows;
  check('revogar marketing cancela promocional enfileirada (aniversário + promoções)',
    revokeMkt.status === 200 && revokeFoto.status === 200 && mariaPromoAfter.length >= 3 &&
    mariaPromoAfter.every((m) => m.status === 'cancelada'), JSON.stringify(mariaPromoAfter));
  const mariaBooking = await req('POST', '/me/appointments', { token: tokMaria, body: { serviceId: svc1.data.id, professionalId: P1, startsAt: `${day2}T09:00:00-03:00` } });
  const mariaAnam = await req('GET', '/me/anamnesis', { token: tokMaria });
  check('revogar marketing/foto não quebra procedimento (agenda + ficha válida)',
    mariaBooking.status === 201 && mariaAnam.data.status?.hasValid === true &&
    mariaAnam.data.consents.find((c) => c.kind === 'procedimento')?.revokedAt == null,
    `booking=${mariaBooking.status} ${JSON.stringify(mariaBooking.data).slice(0, 200)}`);

  // ---- Foto de perfil (cliente/admin/profissional) ----
  const photoOk = await req('PATCH', '/me/profile', { token: tokMaria, body: { avatarUrl: PNG } });
  const photoWebp = await req('PATCH', '/me/profile', { token: tokJoana, body: { avatarUrl: WEBP } });
  const photoGif = await req('PATCH', '/me/profile', { token: tokMaria, body: { avatarUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAADs=' } });
  const photoFake = await req('PATCH', '/me/profile', { token: tokMaria, body: { avatarUrl: `data:image/png;base64,${Buffer.from('<html><script>alert(1)</script>').toString('base64')}` } });
  const bigPng = `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(310 * 1024)]).toString('base64')}`;
  const photoBig = await req('PATCH', '/me/profile', { token: tokMaria, body: { avatarUrl: bigPng } });
  const photoBadB64 = await req('PATCH', '/me/profile', { token: tokMaria, body: { avatarUrl: 'data:image/png;base64,!!!invalido!!!' } });
  check('foto válida png/webp aceita; gif/disfarçada/>300KB/base64 inválido recusados',
    photoOk.status === 200 && photoOk.data.profile.avatarUrl === PNG && photoWebp.status === 200 &&
    [photoGif, photoFake, photoBig, photoBadB64].every((r) => r.status === 400),
    [photoGif, photoFake, photoBig, photoBadB64].map((r) => r.status).join(','));
  const adminPhoto = await req('PATCH', '/me/profile', { token: tokAdmin, body: { avatarUrl: JPEG } });
  const adminMe = await req('GET', '/auth/me', { token: tokAdmin });
  check('admin troca própria foto (sem campo de cliente bloqueando) e /auth/me reflete',
    adminPhoto.status === 200 && adminMe.data.user.avatarUrl === JPEG);
  const regBia = await reg('Bia Costa', 'bia@teste.com', { whatsapp: '11944440000' });
  const biaUserId = regBia.data.user.id;
  await req('PATCH', `/admin/users/${biaUserId}/role`, { token: tokAdmin, body: { role: 'professional' } });
  const linkBia = await req('PATCH', `/admin/professionals/${P2}`, { token: tokAdmin, body: { userId: biaUserId } });
  const biaPhoto = await req('PATCH', '/me/profile', { token: regBia.data.token, body: { avatarUrl: PNG } });
  const showcaseP2 = await req('GET', `/professionals/${P2}`);
  check('profissional vinculada: avatar da conta sincroniza professionals.photo_url (vitrine)',
    linkBia.status === 200 && biaPhoto.status === 200 && showcaseP2.data.photoUrl === PNG,
    JSON.stringify({ link: linkBia.status, showcase: showcaseP2.data?.photoUrl?.slice(0, 40) }));
  const adminSetsBiaPhoto = await req('PATCH', `/admin/professionals/${P2}`, { token: tokAdmin, body: { photoUrl: JPEG } });
  const biaMe = await req('GET', '/auth/me', { token: regBia.data.token });
  check('admin troca foto no cadastro -> users.avatar_url sincroniza',
    adminSetsBiaPhoto.status === 200 && biaMe.data.user.avatarUrl === JPEG);
  const clientSetsProfPhoto = await req('PATCH', `/admin/professionals/${P2}`, { token: tokMaria, body: { photoUrl: PNG } });
  const noAuthPhoto = await req('PATCH', '/me/profile', { body: { avatarUrl: PNG } });
  check('cliente não troca foto de profissional (403); sem login 401',
    clientSetsProfPhoto.status === 403 && noAuthPhoto.status === 401);
  await req('PUT', '/me/preferences', { token: tokMaria, body: { theme: { mode: 'dark' } } });
  const dismiss = await req('POST', '/me/avatar-prompt/dismiss', { token: tokMaria, body: {} });
  const prefsAfter = await req('GET', '/me/preferences', { token: tokMaria });
  check('convite de foto dispensado persistente, tema preservado',
    dismiss.status === 200 && !!dismiss.data.avatarPromptDismissedAt &&
    prefsAfter.data.avatarPromptDismissedAt === dismiss.data.avatarPromptDismissedAt &&
    prefsAfter.data.theme?.mode === 'dark', JSON.stringify(prefsAfter.data));
  const removePhoto = await req('PATCH', '/me/profile', { token: tokJoana, body: { avatarUrl: null } });
  check('remover foto volta a null (iniciais)', removePhoto.status === 200 && removePhoto.data.profile.avatarUrl === null);

  // ---- Relatório por profissional ----
  const at = (time) => `${tomorrow}T${time}:00-03:00`;
  const mkAppt = async (clientId, serviceId, professionalId, time) =>
    (await req('POST', '/admin/appointments', { token: tokAdmin, body: { clientId, serviceId, professionalId, startsAt: at(time), force: true } })).data;
  const setStatus = async (id, status) => req('POST', `/admin/appointments/${id}/status`, { token: tokAdmin, body: { status } });
  const complete = async (id) => {
    await setStatus(id, 'confirmado');
    await setStatus(id, 'em_andamento');
    return setStatus(id, 'concluido');
  };
  const a1 = await mkAppt(mariaClient.id, svc1.data.id, P1, '09:00');
  const a2 = await mkAppt(joanaClient.id, svc1.data.id, P1, '10:00');
  const a3 = await mkAppt(mariaClient.id, svc2.data.id, P1, '11:00');
  const a4 = await mkAppt(joanaClient.id, svc2.data.id, P1, '12:00');
  const a5 = await mkAppt(mariaClient.id, svc1.data.id, P2, '09:00');
  const a6 = await mkAppt(carlaClient.id, svc2.data.id, P2, '10:00');
  const comp1 = await complete(a1.id), comp2 = await complete(a2.id);
  await complete(a5.id); await complete(a6.id);
  await setStatus(a3.id, 'confirmado'); await setStatus(a3.id, 'cancelado');
  await setStatus(a4.id, 'confirmado'); await setStatus(a4.id, 'nao_compareceu');
  // Baixas reais P1: Maria pix 10000; Joana dinheiro 6000 + crédito 4000.
  await req('POST', `/admin/financial/transactions/${comp1.data.financialTransactionId}/settle`, { token: tokAdmin, body: { amountCents: 10000, paymentMethod: 'pix' } });
  await req('POST', `/admin/financial/transactions/${comp2.data.financialTransactionId}/settle`, { token: tokAdmin, body: { amountCents: 6000, paymentMethod: 'dinheiro' } });
  await req('POST', `/admin/financial/transactions/${comp2.data.financialTransactionId}/settle`, { token: tokAdmin, body: { amountCents: 4000, paymentMethod: 'credito' } });
  const commissions = await req('GET', '/admin/financial/commissions?period=30d', { token: tokAdmin });
  const p1CommIds = commissions.data.items.filter((i) => i.professionalId === P1).map((i) => i.id);
  await req('POST', '/admin/financial/commissions/pay', { token: tokAdmin, body: { commissionIds: p1CommIds, paymentMethod: 'pix' } });

  const report = await req('GET', `/admin/reports/professionals?period=custom&from=${today}&to=${day2}`, { token: tokAdmin });
  const rp1 = report.data.professionals?.find((p) => p.professionalId === P1);
  const rp2 = report.data.professionals?.find((p) => p.professionalId === P2);
  const rp3 = report.data.professionals?.find((p) => p.professionalId === P3);
  const comp = report.data.company ?? {};
  check('relatório P1 exato (2 concl, 2 únicas, 1 canc, 1 no-show, R$200, ticket R$100, comissão paga R$80)',
    rp1?.completedAppointments === 2 && rp1.uniqueClients === 2 && rp1.cancelledAppointments === 1 &&
    rp1.noShowAppointments === 1 && rp1.revenueCents === 20000 && rp1.averageTicketCents === 10000 &&
    rp1.commissions.generatedCents === 8000 && rp1.commissions.paidCents === 8000 && rp1.commissions.pendingCents === 0,
    JSON.stringify(rp1));
  check('relatório P2 exato (2 concl, R$150, ticket R$75, comissão pendente R$45) e P3 inativa com zeros',
    rp2?.completedAppointments === 2 && rp2.revenueCents === 15000 && rp2.averageTicketCents === 7500 &&
    rp2.commissions.generatedCents === 4500 && rp2.commissions.pendingCents === 4500 && rp2.commissions.paidCents === 0 &&
    rp3?.isActive === false && rp3.completedAppointments === 0 && rp3.revenueCents === 0 && rp3.commissions.generatedCents === 0,
    JSON.stringify({ rp2, rp3 }));
  check('empresa: soma das profissionais; únicas globais=3 (Maria conta 1, não 2)',
    comp.completedAppointments === 4 && comp.uniqueClients === 3 && comp.revenueCents === 35000 &&
    comp.averageTicketCents === 8750 && comp.cancelledAppointments === 1 && comp.noShowAppointments === 1 &&
    comp.commissions.generatedCents === 12500 && comp.commissions.paidCents === 8000 && comp.commissions.pendingCents === 4500,
    JSON.stringify(comp));
  check('rankings desc com desempate por nome',
    JSON.stringify(report.data.rankings.byRevenueCents) === JSON.stringify([P1, P2, P3]) &&
    JSON.stringify(report.data.rankings.byCommissionsGeneratedCents) === JSON.stringify([P1, P2, P3]) &&
    report.data.rankings.byCompletedAppointments[0] === P2, // Bia < Erides no empate 2x2
    JSON.stringify(report.data.rankings));
  const detailP1 = await req('GET', `/admin/reports/professionals/${P1}?period=custom&from=${today}&to=${day2}`, { token: tokAdmin });
  const paySlices = Object.fromEntries((detailP1.data.charts?.paymentMethods ?? []).map((s) => [s.method, s]));
  check('detalhe P1: topServices + pizzas serviço/pagamento das baixas reais (pix/dinheiro/crédito)',
    detailP1.data.topServices?.[0]?.serviceId === svc1.data.id && detailP1.data.topServices[0].count === 2 &&
    detailP1.data.charts.services[0].valueCents === 20000 && detailP1.data.charts.services[0].percent === 100 &&
    paySlices.pix?.valueCents === 10000 && paySlices.dinheiro?.valueCents === 6000 && paySlices.credito?.valueCents === 4000 &&
    Math.abs(detailP1.data.charts.paymentMethods.reduce((a, s) => a + s.percent, 0) - 100) < 0.01,
    JSON.stringify(detailP1.data.charts));
  const customReport = await req('GET', `/admin/reports/professionals?period=custom&from=${tomorrow}&to=${tomorrow}`, { token: tokAdmin });
  const yesterdayReport = await req('GET', '/admin/reports/professionals?period=ontem', { token: tokAdmin });
  check('filtro custom (amanhã: 4 concluídos) e ontem zerado honesto',
    customReport.data.company.completedAppointments === 4 && customReport.data.period.key === 'custom' &&
    yesterdayReport.data.company.completedAppointments === 0 && yesterdayReport.data.company.revenueCents === 0);
  const report403 = await req('GET', '/admin/reports/professionals?period=30d', { token: tokMaria });
  const reportDetail403 = await req('GET', `/admin/reports/professionals/${P1}?period=30d`, { token: regBia.data.token });
  const report401 = await req('GET', '/admin/reports/professionals?period=30d');
  check('relatório admin-only: cliente/profissional 403, sem login 401',
    report403.status === 403 && reportDetail403.status === 403 && report401.status === 401);

  // ---- IDOR / isolamento ----
  const joanaCancelMaria = await req('POST', `/me/appointments/${mariaBooking.data.id}/cancel`, { token: tokJoana, body: {} });
  const joanaDoc = await req('GET', `/me/documents/${mariaDocId}`, { token: tokJoana });
  const clientBackup = await req('POST', '/admin/backup', { token: tokMaria, body: { password: 'senha-maria-123' } });
  check('IDOR: outra cliente não cancela agendamento nem vê documento (404); backup cliente 403',
    joanaCancelMaria.status === 404 && joanaDoc.status === 404 && clientBackup.status === 403);

  // ---- Limpar notificações + retenção ----
  const countNotifs = async (userId) =>
    (await db.query(`select count(*)::int as n from notifications where user_id=$1`, [userId])).rows[0].n;
  const adminUserId = (await db.query(`select id from users where email='admin@meusalao.test'`)).rows[0].id;
  await req('POST', '/me/notifications/read-all', { token: tokMaria, body: {} });
  const mariaBefore = await countNotifs(mariaClient.user_id);
  const joanaBefore = await countNotifs(joanaClient.user_id);
  const clearRead = await req('POST', '/me/notifications/clear', { token: tokMaria, body: { scope: 'read' } });
  check('limpar lidas: só as da Maria somem, Joana intacta, unread=0',
    clearRead.status === 200 && clearRead.data.deleted === mariaBefore && clearRead.data.unreadCount === 0 &&
    (await countNotifs(mariaClient.user_id)) === 0 && (await countNotifs(joanaClient.user_id)) === joanaBefore,
    JSON.stringify(clearRead.data));
  // Dedupe de promoção sobrevive à limpeza.
  await req('DELETE', `/admin/promotions/${promo1.data.id}`, { token: tokAdmin });
  const promoReact2 = await req('PATCH', `/admin/promotions/${promo1.data.id}`, { token: tokAdmin, body: { isActive: true } });
  check('limpar sino NÃO faz republicar reenviar (dedupe sobrevive)',
    promoReact2.data.announcement?.internalNotificationsCreated === 0);
  await db.query(`insert into notifications (user_id, kind, title) values ($1,'teste','Nova 1'),($1,'teste','Nova 2')`, [mariaClient.user_id]);
  const clearAll = await req('POST', '/me/notifications/clear', { token: tokMaria, body: { scope: 'all' } });
  const mariaUnread = await req('GET', '/me/notifications/unread-count', { token: tokMaria });
  check('limpar todas com não lidas: contador zera, Joana intacta',
    clearAll.data.deleted === 2 && clearAll.data.unreadCount === 0 && mariaUnread.data.unreadCount === 0 &&
    (await countNotifs(joanaClient.user_id)) === joanaBefore);
  const clearBad = await req('POST', '/me/notifications/clear', { token: tokMaria, body: { scope: 'tudo' } });
  const clear401 = await req('POST', '/me/notifications/clear', { body: { scope: 'all' } });
  check('clear scope inválido 400, sem login 401', clearBad.status === 400 && clear401.status === 401);
  const adminBefore = await countNotifs(adminUserId);
  const adminClear = await req('POST', '/me/notifications/clear', { token: tokAdmin, body: { scope: 'all' } });
  check('admin limpa as próprias sem tocar clientes',
    adminClear.data.deleted === adminBefore && (await countNotifs(adminUserId)) === 0 &&
    (await countNotifs(joanaClient.user_id)) === joanaBefore);
  // Retenção: lida antiga some, lida recente e não lida antiga ficam.
  await db.query(`insert into notifications (user_id, kind, title, read_at, created_at) values
    ($1,'teste','lida antiga', now() - interval '100 days', now() - interval '100 days'),
    ($1,'teste','lida recente', now() - interval '1 day', now() - interval '1 day'),
    ($1,'teste','nao lida antiga', null, now() - interval '100 days')`, [joanaClient.user_id]);
  const automations = await req('GET', '/admin/automations', { token: tokAdmin });
  check('settings expõe notificationRetentionDays padrão 90',
    automations.data.settings.notificationRetentionDays === 90, JSON.stringify(automations.data.settings));
  const runRetention = await req('POST', '/admin/automations/run', { token: tokAdmin, body: {} });
  const joanaTitles = (await db.query(`select title from notifications where user_id=$1`, [joanaClient.user_id])).rows.map((r) => r.title);
  check('retenção remove só lida antiga (preserva recente e não lida antiga)',
    runRetention.data.notificationRetention?.deleted >= 1 &&
    !joanaTitles.includes('lida antiga') && joanaTitles.includes('lida recente') && joanaTitles.includes('nao lida antiga'),
    JSON.stringify({ retention: runRetention.data.notificationRetention, joanaTitles }));

  // =====================================================================
  // Fase 8 complementar: importação, consentimento persistente,
  // satisfação, galeria, pacotes e taxa de falta/cancelamento.
  // =====================================================================
  const day3 = spDate(3), day4 = spDate(4), day5 = spDate(5), day6 = spDate(6), day7 = spDate(7);
  const q = async (sql, params = []) => (await db.query(sql, params)).rows;

  // ---- Importação de contatos: preview vCard 2.1/3.0/4.0 ----
  const vcf = [
    'BEGIN:VCARD', 'VERSION:2.1',
    'FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Ana=20Paula=20Souza',
    'TEL;CELL:+55 11 91111-0001', 'TEL;HOME:11 3333-0001',
    'EMAIL:Ana.Paula@Exemplo.com',
    'PHOTO;ENCODING=BASE64;TYPE=JPEG:/9j/4AAQSkZJRg==',
    'END:VCARD',
    'BEGIN:VCARD', 'VERSION:3.0', 'FN:Maria Clara',
    'TEL;TYPE=CELL:11999990000', 'END:VCARD',
    'BEGIN:VCARD', 'VERSION:4.0', 'FN:Joana Lima',
    'TEL;TYPE=cell:tel:+55-11-98888-0000', 'EMAIL:carla@teste.com',
    'END:VCARD',
    'BEGIN:VCARD', 'VERSION:3.0', 'FN:Sem Canal', 'END:VCARD',
    'BEGIN:VCARD', 'VERSION:3.0', 'N:Um;Novo;;;',
    'TEL;TYPE=CELL:11911110011', 'END:VCARD',
    'BEGIN:VCARD', 'VERSION:3.0', 'FN:Novo Dois',
    'TEL;TYPE=CELL:11911110012', 'EMAIL:novo.dois@exemplo.com', 'END:VCARD',
    'BEGIN:VCARD', 'VERSION:3.0', 'FN:Novo Tres',
    'TEL;TYPE=CELL:11911110013', 'END:VCARD',
  ].join('\r\n');
  const preview = await req('POST', '/admin/clients/import/preview', { token: tokAdmin, body: { source: 'vcard', vcfText: vcf } });
  const pv = preview.data.items ?? [];
  check('import preview vCard 2.1 QP/3.0/4.0: new/duplicate/conflict/invalid + foto ignorada',
    preview.status === 200 && preview.data.summary.total === 7 && preview.data.summary.new === 4 &&
    preview.data.summary.duplicates === 1 && preview.data.summary.conflicts === 1 &&
    preview.data.summary.invalid === 1 && preview.data.summary.ignoredPhotos === 1 &&
    pv[0].name === 'Ana Paula Souza' && pv[0].status === 'new' &&
    pv[0].whatsapp === '11911110001' && pv[0].phone === '1133330001' &&
    pv[0].email === 'ana.paula@exemplo.com' &&
    pv[1].status === 'duplicate' && pv[1].existingClientId === mariaClient.id &&
    pv[2].status === 'conflict' && pv[3].status === 'invalid' &&
    pv[4].name === 'Novo Um' && pv[4].status === 'new',
    JSON.stringify(preview.data).slice(0, 400));
  const preview403 = await req('POST', '/admin/clients/import/preview', { token: tokMaria, body: { source: 'contacts', contacts: [] } });
  const import403 = await req('POST', '/admin/clients/import', { token: tokMaria, body: { items: [] } });
  const preview401 = await req('POST', '/admin/clients/import/preview', { body: { source: 'contacts', contacts: [] } });
  const previewBia = await req('POST', '/admin/clients/import/preview', { token: regBia.data.token, body: { source: 'contacts', contacts: [{ name: 'Contato Bia', phones: ['11922220001'] }] } });
  check('import: cliente 403, sem login 401, profissional vinculada pode preview',
    preview403.status === 403 && import403.status === 403 && preview401.status === 401 &&
    previewBia.status === 200 && previewBia.data.items[0].status === 'new');
  // Um a um: só o selecionado entra.
  const importOne = await req('POST', '/admin/clients/import', { token: tokAdmin, body: { items: [
    { name: 'Novo Um', phone: null, whatsapp: '5511911110011', email: null, action: 'create' },
  ] } });
  const novosDepoisUm = await q(`select name from clients where name in ('Novo Um','Novo Dois','Novo Tres')`);
  check('import um a um: só o selecionado entra, demais do preview não',
    importOne.data.created === 1 && novosDepoisUm.length === 1 && novosDepoisUm[0].name === 'Novo Um',
    JSON.stringify(importOne.data));
  // Todos os selecionados de uma vez: create/update_missing/skip/conflict/error.
  const importAll = await req('POST', '/admin/clients/import', { token: tokAdmin, body: { items: [
    { name: 'Novo Dois', whatsapp: '5511911110012', email: 'novo.dois@exemplo.com', action: 'create' },
    { name: 'Novo Tres', whatsapp: '5511911110013', action: 'create' },
    { name: 'Sem Conta', whatsapp: '5511900000000', email: 'sem.conta@exemplo.com', action: 'update_missing', existingClientId: semConta.data.id },
    { name: 'Ignorado Silva', whatsapp: '5511911110099', action: 'skip' },
    { name: 'Maria Clara', whatsapp: '5511999990000', action: 'create' },
    { name: 'Erro Fixo', whatsapp: '551133330099', action: 'create' },
  ] } });
  const semContaAfter = (await q(`select whatsapp, email from clients where id=$1`, [semConta.data.id]))[0];
  const mariaCount = (await q(`select count(*)::int as n from clients where whatsapp='11999990000'`))[0].n;
  check('import todos de uma vez: created/updated/skipped/conflict/error sem duplicar nem sobrescrever',
    importAll.data.created === 2 && importAll.data.updated === 1 && importAll.data.skipped === 1 &&
    importAll.data.conflicts === 1 && importAll.data.errors === 1 &&
    semContaAfter.email === 'sem.conta@exemplo.com' && semContaAfter.whatsapp === '11966660000' &&
    mariaCount === 1, JSON.stringify(importAll.data).slice(0, 400));
  const lote50 = Array.from({ length: 50 }, (_, i) => ({
    name: `Lote Cinquenta ${i + 1}`,
    whatsapp: `1193333${String(1000 + i)}`,
    action: 'create',
  }));
  const import50 = await req('POST', '/admin/clients/import', { token: tokAdmin, body: { items: lote50 } });
  const auditImport = await q(`select metadata::text as m from audit_logs where action like 'clients.import%'`);
  check('import lote grande (50) + auditoria só contadores, sem agenda no log',
    import50.data.created === 50 && auditImport.length >= 3 &&
    auditImport.every((r) => !r.m.includes('Novo Um') && !r.m.includes('911110011')),
    JSON.stringify(import50.data).slice(0, 200));

  // ---- Consentimento persistente no agendamento ----
  const regLuna = await reg('Luna Prado', 'luna@teste.com', { whatsapp: '11966661111' });
  const regNina = await reg('Nina Reis', 'nina@teste.com', { whatsapp: '11966662222' });
  const tokLuna = regLuna.data.token, tokNina = regNina.data.token;
  const lunaClient = await clientIdOf('luna@teste.com');
  const ninaClient = await clientIdOf('nina@teste.com');
  const lunaConsents0 = await req('GET', '/me/consents', { token: tokLuna });
  check('consentimento: cliente nova needsConsentPrompt=true, opcionais nunca respondidos',
    lunaConsents0.data.needsConsentPrompt === true &&
    lunaConsents0.data.consents.filter((c) => c.kind !== 'procedimento').every((c) => c.status === 'never_answered'),
    JSON.stringify(lunaConsents0.data).slice(0, 300));
  const lunaBook1 = await req('POST', '/me/appointments', { token: tokLuna, body: {
    serviceId: svc2.data.id, professionalId: P1, startsAt: `${day3}T09:00:00-03:00`,
    consents: { foto_interna: true, divulgacao_foto: true, divulgacao_comentario: { granted: true, identity: 'name_photo' }, marketing: false },
  } });
  const lunaConsents1 = await req('GET', '/me/consents', { token: tokLuna });
  const lunaCommentConsent = lunaConsents1.data.consents.find((c) => c.kind === 'divulgacao_comentario');
  check('agendar informando divulgações registra com versão/data/origem e não repergunta',
    lunaBook1.status === 201 && lunaBook1.data.needsConsentPrompt === false &&
    lunaConsents1.data.needsConsentPrompt === false &&
    lunaCommentConsent.status === 'granted' && lunaCommentConsent.identity === 'name_photo' &&
    lunaCommentConsent.source === 'agendamento' && !!lunaCommentConsent.termVersion && !!lunaCommentConsent.grantedAt,
    JSON.stringify(lunaConsents1.data).slice(0, 350));
  const lunaConsentRows = (await q(`select count(*)::int as n from consents where client_id=$1`, [lunaClient.id]))[0].n;
  const lunaBook2 = await req('POST', '/me/appointments', { token: tokLuna, body: {
    serviceId: svc2.data.id, professionalId: P1, startsAt: `${day3}T10:00:00-03:00`,
  } });
  const lunaConsentRows2 = (await q(`select count(*)::int as n from consents where client_id=$1`, [lunaClient.id]))[0].n;
  check('próximo agendamento sem consents: sucede, needsConsentPrompt=false, sem registros novos',
    lunaBook2.status === 201 && lunaBook2.data.needsConsentPrompt === false && lunaConsentRows2 === lunaConsentRows);
  const ninaBook = await req('POST', '/me/appointments', { token: tokNina, body: {
    serviceId: svc2.data.id, professionalId: P1, startsAt: `${day3}T11:00:00-03:00`,
    consents: { foto_interna: false, divulgacao_foto: false, divulgacao_comentario: false, marketing: false },
  } });
  const ninaConsents = await req('GET', '/me/consents', { token: tokNina });
  check('recusar divulgações agenda normalmente e responde (não repergunta)',
    ninaBook.status === 201 && ninaConsents.data.needsConsentPrompt === false &&
    ninaConsents.data.consents.find((c) => c.kind === 'divulgacao_foto').status === 'declined');
  const novoUmId = (await q(`select id from clients where name='Novo Um'`))[0].id;
  const manualBook = await req('POST', '/admin/appointments', { token: tokAdmin, body: {
    clientId: novoUmId, serviceId: svc2.data.id, professionalId: P1, startsAt: `${day3}T12:00:00-03:00`,
    consents: { divulgacao_foto: true, divulgacao_comentario: true, marketing: true },
  } });
  const novoUmConsents = (await q(`select count(*)::int as n from consents where client_id=$1`, [novoUmId]))[0].n;
  check('admin manual NÃO fabrica consentimento da cliente',
    manualBook.status === 201 && novoUmConsents === 0);
  await req('POST', '/me/consents/divulgacao_foto/revoke', { token: tokNina, body: {} });
  const lunaConsents2 = await req('GET', '/me/consents', { token: tokLuna });
  check('outra cliente revogar só afeta a si (Luna intacta)',
    lunaConsents2.data.consents.find((c) => c.kind === 'divulgacao_foto').status === 'granted');

  // ---- Satisfação pós-atendimento ----
  const joanaInvites = await q(`select * from message_queue where template_key='avaliacao_atendimento' and client_id=$1 order by channel`, [joanaClient.id]);
  const carlaInvites = await q(`select * from message_queue where template_key='avaliacao_atendimento' and client_id=$1`, [carlaClient.id]);
  const mariaInvites = await q(`select * from message_queue where template_key='avaliacao_atendimento' and client_id=$1`, [mariaClient.id]);
  check('convite de avaliação: Joana WhatsApp+e-mail, Carla só e-mail, Maria sem marketing nenhum; nunca enviada sem credencial',
    joanaInvites.length === 2 && carlaInvites.length === 1 && carlaInvites[0].channel === 'email' &&
    mariaInvites.length === 0 && [...joanaInvites, ...carlaInvites].every((m) => m.status !== 'enviada'),
    JSON.stringify([...joanaInvites, ...carlaInvites].map((m) => [m.client_id, m.channel, m.status])));
  const lunaComplete = await complete(lunaBook1.data.id);
  const lunaRecomplete = await setStatus(lunaBook1.data.id, 'concluido');
  const lunaInviteRows = await q(`select * from appointment_review_invites where appointment_id=$1`, [lunaBook1.data.id]);
  const lunaReviewNotifs = await q(`select * from notifications where user_id=$1 and kind='review.requested'`, [lunaClient.user_id]);
  const lunaExternal = await q(`select * from message_queue where template_key='avaliacao_atendimento' and client_id=$1`, [lunaClient.id]);
  check('concluir dispara convite 1x (re-concluir não duplica); sem marketing, sem externo',
    lunaComplete.status === 200 && lunaRecomplete.status === 200 && lunaInviteRows.length === 1 &&
    lunaReviewNotifs.length === 1 && lunaExternal.length === 0);
  const mariaPending = await req('GET', '/me/reviews/pending', { token: tokMaria });
  const joanaPending = await req('GET', '/me/reviews/pending', { token: tokJoana });
  check('pending: só concluídos próprios sem avaliação/editáveis',
    mariaPending.data.items.some((i) => i.appointmentId === a1.id) &&
    mariaPending.data.items.some((i) => i.appointmentId === a5.id) &&
    !mariaPending.data.items.some((i) => i.appointmentId === a2.id) &&
    joanaPending.data.items.some((i) => i.appointmentId === a2.id) &&
    mariaPending.data.editWindowDays === 7, JSON.stringify(mariaPending.data).slice(0, 300));
  const mariaReview = await req('PUT', `/me/reviews/${a1.id}`, { token: tokMaria, body: { rating: 5, comment: 'Amei o gel da Maria', publishConsent: false } });
  const mariaPublishTry = await req('PATCH', `/admin/reviews/${mariaReview.data.id}/publication`, { token: tokAdmin, body: { published: true } });
  const mariaExportTry = await req('GET', `/admin/reviews/${mariaReview.data.id}/export`, { token: tokAdmin });
  check('publicar/exportar sem autorização: 422 e comentário não vaza',
    mariaReview.status === 201 && mariaPublishTry.status === 422 && mariaExportTry.status === 422 &&
    !JSON.stringify(mariaExportTry.data).includes('Amei o gel'));
  await req('PUT', '/me/consents', { token: tokJoana, body: { consents: { divulgacao_comentario: { granted: true, identity: 'anonymous' } } } });
  const joanaReview = await req('PUT', `/me/reviews/${a2.id}`, { token: tokJoana, body: { rating: 4, comment: 'Trabalho lindo da Joana' } });
  const joanaReviewEdit = await req('PUT', `/me/reviews/${a2.id}`, { token: tokJoana, body: { rating: 5, comment: 'Trabalho lindo da Joana' } });
  const joanaReviewRows = await q(`select * from appointment_reviews where appointment_id=$1`, [a2.id]);
  await req('PATCH', `/admin/reviews/${joanaReview.data.id}/publication`, { token: tokAdmin, body: { published: true } });
  await req('PUT', '/me/consents', { token: tokCarla, body: { consents: { divulgacao_comentario: { granted: true, identity: 'name_photo' } } } });
  const carlaReview = await req('PUT', `/me/reviews/${a6.id}`, { token: tokCarla, body: { rating: 2, comment: 'Demorou um pouco' } });
  await req('PATCH', `/admin/reviews/${carlaReview.data.id}/publication`, { token: tokAdmin, body: { published: true } });
  const lunaReview = await req('PUT', `/me/reviews/${lunaBook1.data.id}`, { token: tokLuna, body: { rating: 3, comment: 'Ok, voltarei' } });
  await req('PATCH', `/admin/reviews/${lunaReview.data.id}/publication`, { token: tokAdmin, body: { published: true } });
  const showcase1 = await req('GET', '/reviews/showcase', { token: tokNina });
  const scJoana = showcase1.data.items.find((i) => i.id === joanaReview.data.id);
  const scCarla = showcase1.data.items.find((i) => i.id === carlaReview.data.id);
  check('avaliação única/editável na janela; vitrine anônimo sem nome/foto, nome/foto com nome',
    joanaReview.status === 201 && joanaReviewEdit.status === 200 && joanaReviewRows.length === 1 &&
    scJoana?.clientDisplayName === 'Cliente' && scJoana.clientPhotoUrl === null && scJoana.rating === 5 &&
    scCarla?.clientDisplayName === 'Carla Email' && showcase1.data.summary.count === 3,
    JSON.stringify(showcase1.data).slice(0, 350));
  const badRating = await req('PUT', `/me/reviews/${a5.id}`, { token: tokMaria, body: { rating: 6 } });
  const otherReview = await req('PUT', `/me/reviews/${a2.id}`, { token: tokMaria, body: { rating: 5 } });
  const notCompletedReview = await req('PUT', `/me/reviews/${lunaBook2.data.id}`, { token: tokLuna, body: { rating: 5 } });
  check('rating inválido 400; outra cliente/não concluído 404 sem vazar',
    badRating.status === 400 && otherReview.status === 404 && notCompletedReview.status === 404);
  const adminReviewsP1 = await req('GET', `/admin/reviews?professionalId=${P1}`, { token: tokAdmin });
  const adminReviewsLow = await req('GET', '/admin/reviews?stars=2', { token: tokAdmin });
  const adminReviews403 = await req('GET', '/admin/reviews', { token: tokMaria });
  const adminReviews401 = await req('GET', '/admin/reviews');
  check('admin reviews: média/distribuição conferidas (P1 4.33, 5:2 3:1), lowRating, cliente 403',
    adminReviewsP1.data.summary.count === 3 && adminReviewsP1.data.summary.average === 4.33 &&
    adminReviewsP1.data.summary.distribution['5'] === 2 && adminReviewsP1.data.summary.distribution['3'] === 1 &&
    adminReviewsLow.data.summary.count === 1 && adminReviewsLow.data.items[0].lowRating === true &&
    adminReviews403.status === 403 && adminReviews401.status === 401,
    JSON.stringify(adminReviewsP1.data.summary));
  await db.query(`update appointment_reviews set created_at = now() - interval '8 days' where id=$1`, [lunaReview.data.id]);
  const lunaEditLate = await req('PUT', `/me/reviews/${lunaBook1.data.id}`, { token: tokLuna, body: { rating: 4 } });
  const lunaPendingAfter = await req('GET', '/me/reviews/pending', { token: tokLuna });
  check('fora da janela de edição (7d): 422 e pending não lista como editável',
    lunaEditLate.status === 422 &&
    !lunaPendingAfter.data.items.some((i) => i.appointmentId === lunaBook1.data.id));
  // Revogar comentário despublica; reautorizar não republica sozinho.
  await req('POST', '/me/consents/divulgacao_comentario/revoke', { token: tokJoana, body: {} });
  const showcaseAfterRevoke = await req('GET', '/reviews/showcase', { token: tokNina });
  const joanaExportAfterRevoke = await req('GET', `/admin/reviews/${joanaReview.data.id}/export`, { token: tokAdmin });
  await req('PUT', '/me/consents', { token: tokJoana, body: { consents: { divulgacao_comentario: { granted: true, identity: 'anonymous' } } } });
  const showcaseAfterRegrant = await req('GET', '/reviews/showcase', { token: tokNina });
  await req('PATCH', `/admin/reviews/${joanaReview.data.id}/publication`, { token: tokAdmin, body: { published: true } });
  const showcaseAfterRepublish = await req('GET', '/reviews/showcase', { token: tokNina });
  check('revogar comentário sai da vitrine/exportação; reautorizar não republica; admin republica',
    !showcaseAfterRevoke.data.items.some((i) => i.id === joanaReview.data.id) &&
    joanaExportAfterRevoke.status === 422 &&
    !showcaseAfterRegrant.data.items.some((i) => i.id === joanaReview.data.id) &&
    showcaseAfterRepublish.data.items.some((i) => i.id === joanaReview.data.id));
  // Legado publishConsent sem resposta persistente; recusa atual vence.
  await req('PUT', `/me/reviews/${a1.id}`, { token: tokMaria, body: { rating: 5, comment: 'Amei o gel da Maria', publishConsent: true, publishIdentity: 'anonymous' } });
  const mariaPublishLegacy = await req('PATCH', `/admin/reviews/${mariaReview.data.id}/publication`, { token: tokAdmin, body: { published: true } });
  await req('PUT', '/me/consents', { token: tokMaria, body: { consents: { divulgacao_comentario: false } } });
  const showcaseMariaAfter = await req('GET', '/reviews/showcase', { token: tokNina });
  const mariaRepublishTry = await req('PATCH', `/admin/reviews/${mariaReview.data.id}/publication`, { token: tokAdmin, body: { published: true } });
  check('legado publishConsent publica sem resposta; recusa atual vence e bloqueia republicar',
    mariaPublishLegacy.status === 200 &&
    !showcaseMariaAfter.data.items.some((i) => i.id === mariaReview.data.id) &&
    mariaRepublishTry.status === 422);

  // ---- Galeria de trabalhos ----
  const galleryNoConsent = await req('POST', '/gallery', { token: tokAdmin, body: {
    serviceId: svc1.data.id, professionalId: P1, appointmentId: a1.id, imageUrl: PNG, caption: 'Gel da Maria',
  } });
  const galleryNoDecl = await req('POST', '/gallery', { token: tokAdmin, body: {
    serviceId: svc1.data.id, professionalId: P1, imageUrl: PNG,
  } });
  const galleryNoClient = await req('POST', '/gallery', { token: tokAdmin, body: {
    serviceId: svc2.data.id, professionalId: P1, imageUrl: PNG, caption: 'Mão modelo',
    shape: 'amendoada', color: 'nude', technique: 'esmaltação', noIdentifiableClient: true, publishApproved: true,
  } });
  check('galeria sem consentimento/sem declaração: 422 e nada publicado; sem cliente com declaração admin aprova',
    galleryNoConsent.status === 422 && galleryNoDecl.status === 422 &&
    galleryNoClient.status === 201 && galleryNoClient.data.status === 'approved',
    JSON.stringify([galleryNoConsent.status, galleryNoDecl.status, galleryNoClient.data?.status]));
  await req('PUT', '/me/consents', { token: tokJoana, body: { consents: { divulgacao_foto: true } } });
  await req('PUT', '/me/consents', { token: tokCarla, body: { consents: { divulgacao_foto: true } } });
  const galleryJoana = await req('POST', '/gallery', { token: tokAdmin, body: {
    serviceId: svc1.data.id, professionalId: P1, appointmentId: a2.id, imageUrl: PNG,
    caption: 'Gel vermelho', shape: 'quadrada', color: 'vermelho', technique: 'gel',
  } });
  const feedBeforeApprove = await req('GET', '/gallery', { token: tokLuna });
  await req('PATCH', `/admin/gallery/${galleryJoana.data.id}/moderation`, { token: tokAdmin, body: { status: 'approved' } });
  const feed1 = await req('GET', '/gallery', { token: tokLuna });
  const feedJoana = feed1.data.find((i) => i.id === galleryJoana.data.id);
  check('galeria pending fora do feed; approved entra com profissional, média real e review autorizado anônimo',
    galleryJoana.data.status === 'pending' &&
    !feedBeforeApprove.data.some((i) => i.id === galleryJoana.data.id) &&
    feedJoana?.professionalName === 'Erides Silva' &&
    feedJoana.professionalRating.average === 4.33 && feedJoana.professionalRating.count === 3 &&
    feedJoana.review?.rating === 5 && feedJoana.review.comment === 'Trabalho lindo da Joana' &&
    feedJoana.review.clientDisplayName === 'Cliente' && feedJoana.review.clientPhotoUrl === null &&
    feedJoana.serviceId === svc1.data.id, JSON.stringify(feedJoana).slice(0, 400));
  const galleryBiaWrong = await req('POST', '/gallery', { token: regBia.data.token, body: {
    serviceId: svc2.data.id, professionalId: P1, imageUrl: PNG, noIdentifiableClient: true,
  } });
  const galleryBia = await req('POST', '/gallery', { token: regBia.data.token, body: {
    serviceId: svc2.data.id, professionalId: P2, appointmentId: a6.id, imageUrl: PNG,
    caption: 'Manicure da Carla', publishApproved: true,
  } });
  const galleryClient403 = await req('POST', '/gallery', { token: tokMaria, body: {
    serviceId: svc1.data.id, professionalId: P1, imageUrl: PNG, noIdentifiableClient: true,
  } });
  const moderation403 = await req('PATCH', `/admin/gallery/${galleryBia.data.id}/moderation`, { token: tokMaria, body: { status: 'approved' } });
  const gallery401 = await req('POST', '/gallery', { body: { serviceId: svc1.data.id, professionalId: P1, imageUrl: PNG, noIdentifiableClient: true } });
  check('profissional só como si mesma e não aprova a própria; cliente 403 publicação/moderação; sem login 401',
    galleryBiaWrong.status === 403 && galleryBia.status === 201 && galleryBia.data.status === 'pending' &&
    galleryClient403.status === 403 && moderation403.status === 403 && gallery401.status === 401);
  await req('PATCH', `/admin/gallery/${galleryBia.data.id}/moderation`, { token: tokAdmin, body: { status: 'approved' } });
  const feed2 = await req('GET', `/gallery?professionalId=${P2}`, { token: tokLuna });
  const feedBia = feed2.data.find((i) => i.id === galleryBia.data.id);
  check('feed P2: foto da profissional, média 2.0/1, review nome/foto',
    feedBia?.professionalName === 'Bia Costa' && feedBia.professionalPhotoUrl === JPEG &&
    feedBia.professionalRating.average === 2 && feedBia.professionalRating.count === 1 &&
    feedBia.review?.clientDisplayName === 'Carla Email' && feedBia.review.rating === 2,
    JSON.stringify(feedBia).slice(0, 350));
  const like1 = await req('POST', `/gallery/${galleryJoana.data.id}/like`, { token: tokLuna, body: {} });
  const like2 = await req('POST', `/gallery/${galleryJoana.data.id}/like`, { token: tokLuna, body: {} });
  const likeNina = await req('POST', `/gallery/${galleryJoana.data.id}/like`, { token: tokNina, body: {} });
  const unlike1 = await req('DELETE', `/gallery/${galleryJoana.data.id}/like`, { token: tokLuna });
  const unlike2 = await req('DELETE', `/gallery/${galleryJoana.data.id}/like`, { token: tokLuna });
  const galleryPending = await req('POST', '/gallery', { token: tokAdmin, body: {
    serviceId: svc1.data.id, professionalId: P1, imageUrl: PNG, noIdentifiableClient: true, caption: 'Pendente',
  } });
  const likePending = await req('POST', `/gallery/${galleryPending.data.id}/like`, { token: tokLuna, body: {} });
  const feedLikes = await req('GET', '/gallery?sort=likes', { token: tokNina });
  const feedEmpty = await req('GET', `/gallery?professionalId=${P3}`, { token: tokLuna });
  check('curtida única/idempotente, pending 404, sort likes e feed vazio []',
    like1.data.likesCount === 1 && like2.data.likesCount === 1 && likeNina.data.likesCount === 2 &&
    unlike1.data.likesCount === 1 && unlike2.data.likesCount === 1 && likePending.status === 404 &&
    feedLikes.data[0].id === galleryJoana.data.id && feedLikes.data[0].likedByMe === true &&
    Array.isArray(feedEmpty.data) && feedEmpty.data.length === 0);
  // Revogar comentário: review some do feed sem vazar; foto continua.
  await req('POST', '/me/consents/divulgacao_comentario/revoke', { token: tokJoana, body: {} });
  const feedNoReview = await req('GET', '/gallery', { token: tokLuna });
  const feedJoanaNoReview = feedNoReview.data.find((i) => i.id === galleryJoana.data.id);
  check('sem autorização de comentário: review=null e comentário não vaza no feed',
    !!feedJoanaNoReview && feedJoanaNoReview.review === null &&
    !JSON.stringify(feedNoReview.data).includes('Trabalho lindo da Joana'));
  await req('PUT', '/me/consents', { token: tokJoana, body: { consents: { divulgacao_comentario: { granted: true, identity: 'anonymous' } } } });
  await req('PATCH', `/admin/reviews/${joanaReview.data.id}/publication`, { token: tokAdmin, body: { published: true } });
  // Revogar foto: oculta; reautorizar não volta sozinha; admin remodera.
  await req('POST', '/me/consents/divulgacao_foto/revoke', { token: tokJoana, body: {} });
  const feedAfterFotoRevoke = await req('GET', '/gallery', { token: tokLuna });
  await req('PUT', '/me/consents', { token: tokJoana, body: { consents: { divulgacao_foto: true } } });
  const feedAfterFotoRegrant = await req('GET', '/gallery', { token: tokLuna });
  await req('PATCH', `/admin/gallery/${galleryJoana.data.id}/moderation`, { token: tokAdmin, body: { status: 'approved' } });
  const feedAfterRemoderate = await req('GET', '/gallery', { token: tokLuna });
  await req('PATCH', `/admin/gallery/${galleryNoClient.data.id}/moderation`, { token: tokAdmin, body: { status: 'hidden' } });
  const feedAfterHidden = await req('GET', '/gallery', { token: tokLuna });
  check('revogar divulgacao_foto oculta; reautorizar não republica; remoderar volta; hidden some',
    !feedAfterFotoRevoke.data.some((i) => i.id === galleryJoana.data.id) &&
    !feedAfterFotoRegrant.data.some((i) => i.id === galleryJoana.data.id) &&
    feedAfterRemoderate.data.some((i) => i.id === galleryJoana.data.id) &&
    !feedAfterHidden.data.some((i) => i.id === galleryNoClient.data.id));

  // ---- Taxa de falta/cancelamento tardio ----
  const settingsFee0 = await req('GET', '/salon/settings');
  check('taxa padrão desligada/zero (não inventa cobrança)',
    settingsFee0.data.noShowFee.enabled === false && settingsFee0.data.noShowFee.fixedCents === 0);
  await req('PUT', '/admin/settings', { token: tokAdmin, body: { noShowFee: {
    enabled: true, kind: 'fixed', fixedCents: 2000, minNoticeHours: 24,
    appliesTo: ['no_show', 'late_cancel', 'late_reschedule'],
  } } });
  const availFee = await req('GET', `/availability?serviceId=${svc2.data.id}&professionalId=${P1}&date=${day4}`, { token: tokLuna });
  const feeBookEarly = await req('POST', '/me/appointments', { token: tokLuna, body: {
    serviceId: svc2.data.id, professionalId: P1, startsAt: `${day4}T09:00:00-03:00`,
  } });
  const feeCancelEarly = await req('POST', `/me/appointments/${feeBookEarly.data.id}/cancel`, { token: tokLuna, body: {} });
  check('aviso da taxa na availability e snapshot no agendamento; cancelar cedo sem taxa',
    availFee.data.cancellationPolicyNotice.feeCents === 2000 &&
    availFee.data.cancellationPolicyNotice.minNoticeHours === 24 &&
    feeBookEarly.data.cancellationPolicyNotice.feeCents === 2000 &&
    feeBookEarly.data.cancellationPolicySnapshot.feeCents === 2000 &&
    feeCancelEarly.status === 200 && feeCancelEarly.data.fee === null,
    JSON.stringify(availFee.data.cancellationPolicyNotice));
  const feeBookLate = await req('POST', '/me/appointments', { token: tokLuna, body: {
    serviceId: svc2.data.id, professionalId: P1, startsAt: `${day4}T10:00:00-03:00`,
  } });
  await db.query(`update appointments set starts_at = now() + interval '1 hour', ends_at = now() + interval '2 hours' where id=$1`, [feeBookLate.data.id]);
  const feeCancelLate = await req('POST', `/me/appointments/${feeBookLate.data.id}/cancel`, { token: tokLuna, body: {} });
  const feeRepeat = await setStatus(feeBookLate.data.id, 'cancelado');
  const feeRowsLate = await q(`select * from appointment_fees where appointment_id=$1`, [feeBookLate.data.id]);
  const feeTxLate = await q(`select * from financial_transactions where id=$1`, [feeRowsLate[0].financial_transaction_id]);
  check('cancelar tarde lança recebível único Taxas R$20; repetir status não duplica',
    feeCancelLate.status === 200 && feeCancelLate.data.fee?.amountCents === 2000 &&
    feeRepeat.data.fee?.id === feeRowsLate[0].id && feeRowsLate.length === 1 &&
    feeTxLate[0].category === 'Taxas' && feeTxLate[0].status === 'pendente' && feeTxLate[0].amount_cents === 2000,
    JSON.stringify(feeCancelLate.data.fee));
  await req('PUT', '/admin/settings', { token: tokAdmin, body: { noShowFee: {
    enabled: true, kind: 'percent', percent: 20, minNoticeHours: 24,
    appliesTo: ['no_show', 'late_cancel', 'late_reschedule'],
  } } });
  const feeBookNoShow = await req('POST', '/me/appointments', { token: tokLuna, body: {
    serviceId: svc1.data.id, professionalId: P1, startsAt: `${day4}T11:00:00-03:00`,
  } });
  await setStatus(feeBookNoShow.data.id, 'confirmado');
  const feeNoShow = await setStatus(feeBookNoShow.data.id, 'nao_compareceu');
  const feeNoShowRepeat = await setStatus(feeBookNoShow.data.id, 'nao_compareceu');
  const feeRowsNoShow = await q(`select * from appointment_fees where appointment_id=$1`, [feeBookNoShow.data.id]);
  check('taxa percentual 20% de R$100 = R$20 no no-show, única em repetição',
    feeBookNoShow.data.cancellationPolicyNotice.feeCents === 2000 &&
    feeNoShow.data.fee?.amountCents === 2000 && feeRowsNoShow.length === 1 &&
    feeNoShowRepeat.data.fee?.id === feeRowsNoShow[0].id);
  const waive403 = await req('POST', `/admin/appointments/${feeBookNoShow.data.id}/fee/waive`, { token: tokLuna, body: { reason: 'não quero pagar' } });
  const waiveOk = await req('POST', `/admin/appointments/${feeBookNoShow.data.id}/fee/waive`, { token: tokAdmin, body: { reason: 'Cliente avisou por telefone' } });
  const waivedTx = await q(`select status from financial_transactions where id=$1`, [feeRowsNoShow[0].financial_transaction_id]);
  const waiveAudit = await q(`select * from audit_logs where action='appointment.fee_waive' and entity_id=$1`, [feeBookNoShow.data.id]);
  check('isenção: cliente 403; admin com motivo estorna recebível e audita',
    waive403.status === 403 && waiveOk.status === 200 && waiveOk.data.items[0].status === 'isenta' &&
    waiveOk.data.items[0].waivedReason === 'Cliente avisou por telefone' &&
    waivedTx[0].status === 'estornado' && waiveAudit.length === 1,
    JSON.stringify(waiveOk.data).slice(0, 300));
  // Snapshot antigo vale mesmo desligando depois; desligada não lança.
  const feeBookSnapshot = await req('POST', '/me/appointments', { token: tokLuna, body: {
    serviceId: svc1.data.id, professionalId: P1, startsAt: `${day5}T09:00:00-03:00`,
  } });
  await req('PUT', '/admin/settings', { token: tokAdmin, body: { noShowFee: { enabled: false } } });
  await db.query(`update appointments set starts_at = now() + interval '1 hour', ends_at = now() + interval '2 hours' where id=$1`, [feeBookSnapshot.data.id]);
  await setStatus(feeBookSnapshot.data.id, 'confirmado');
  const feeSnapshotCancel = await setStatus(feeBookSnapshot.data.id, 'cancelado');
  const feeBookDisabled = await req('POST', '/me/appointments', { token: tokLuna, body: {
    serviceId: svc2.data.id, professionalId: P1, startsAt: `${day5}T10:00:00-03:00`,
  } });
  await setStatus(feeBookDisabled.data.id, 'confirmado');
  const feeDisabledNoShow = await setStatus(feeBookDisabled.data.id, 'nao_compareceu');
  check('snapshot antigo cobra mesmo após desligar; taxa desligada não lança nada',
    feeSnapshotCancel.data.fee?.amountCents === 2000 && feeDisabledNoShow.data.fee === null);

  // ---- Pacotes de serviços ----
  const pkgCreate403 = await req('POST', '/admin/packages', { token: tokLuna, body: {
    name: 'X', priceCents: 100, validityKind: 'mes_civil', items: [{ serviceId: svc2.data.id, sessionsPerPeriod: 1 }],
  } });
  const pkgDup = await req('POST', '/admin/packages', { token: tokAdmin, body: {
    name: 'Dup', priceCents: 100, validityKind: 'mes_civil',
    items: [{ serviceId: svc2.data.id, sessionsPerPeriod: 1 }, { serviceId: svc2.data.id, sessionsPerPeriod: 2 }],
  } });
  const pkgDiasSemDias = await req('POST', '/admin/packages', { token: tokAdmin, body: {
    name: 'Dias', priceCents: 100, validityKind: 'dias_corridos', items: [{ serviceId: svc2.data.id, sessionsPerPeriod: 1 }],
  } });
  const pkg = await req('POST', '/admin/packages', { token: tokAdmin, body: {
    name: 'Mão + Pé', description: 'Manicure 4x e gel 2x no mês', priceCents: 30000,
    validityKind: 'mes_civil',
    items: [{ serviceId: svc2.data.id, sessionsPerPeriod: 4 }, { serviceId: svc1.data.id, sessionsPerPeriod: 2 }],
  } });
  check('pacote mão+pé criado (4x+2x/mês R$300); cliente 403; duplicado/dias sem validade 400',
    pkg.status === 201 && pkg.data.totalSessionsPerPeriod === 6 && pkg.data.noShowConsumesSession === false &&
    pkgCreate403.status === 403 && pkgDup.status === 400 && pkgDiasSemDias.status === 400,
    JSON.stringify(pkg.data).slice(0, 300));
  const lunaPurchase = await req('POST', '/me/packages', { token: tokLuna, body: { packageId: pkg.data.id } });
  const pkgTx = await q(`select * from financial_transactions where id=$1`, [lunaPurchase.data.financialTransactionId]);
  const bookAguardando = await req('POST', '/me/appointments', { token: tokLuna, body: {
    serviceId: svc2.data.id, professionalId: P1, startsAt: `${day6}T09:00:00-03:00`,
  } });
  check('contratar: receita única Pacotes pendente presencial, aguardando pagamento cai no avulso com aviso',
    lunaPurchase.status === 201 && lunaPurchase.data.status === 'aguardando_pagamento' &&
    lunaPurchase.data.paymentMethod === 'presencial' && pkgTx.length === 1 &&
    pkgTx[0].category === 'Pacotes' && pkgTx[0].amount_cents === 30000 && pkgTx[0].status === 'pendente' &&
    bookAguardando.data.packageLinked === null && bookAguardando.data.packageNotice?.code === 'aguardando_pagamento' &&
    bookAguardando.data.priceCents === 5000, JSON.stringify(lunaPurchase.data).slice(0, 350));
  await req('POST', `/admin/financial/transactions/${lunaPurchase.data.financialTransactionId}/settle`, { token: tokAdmin, body: { amountCents: 30000, paymentMethod: 'dinheiro' } });
  const lunaPackages1 = await req('GET', '/me/packages', { token: tokLuna });
  const bookLinked1 = await req('POST', '/me/appointments', { token: tokLuna, body: {
    serviceId: svc2.data.id, professionalId: P1, startsAt: `${day6}T10:00:00-03:00`,
  } });
  const bookLinked2 = await req('POST', '/me/appointments', { token: tokLuna, body: {
    serviceId: svc2.data.id, professionalId: P1, startsAt: `${day6}T11:00:00-03:00`,
  } });
  const lunaPackages2 = await req('GET', '/me/packages', { token: tokLuna });
  const itemMao2 = lunaPackages2.data.items[0].items.find((i) => i.serviceId === svc2.data.id);
  check('baixa presencial ativa; agendar vincula sem debitar (saldo oficial igual, reserva conta disponibilidade)',
    lunaPackages1.data.items[0].status === 'ativo' &&
    bookLinked1.data.packageLinked?.remainingBefore === 4 && bookLinked1.data.packageLinked.officialRemaining === 4 &&
    bookLinked1.data.priceCents === 0 && bookLinked2.data.packageLinked?.remainingBefore === 3 &&
    itemMao2.used === 0 && itemMao2.reserved === 2 && itemMao2.remaining === 4 && itemMao2.available === 2,
    JSON.stringify({ linked: bookLinked1.data.packageLinked, itemMao2 }));
  const cancelLinked2 = await req('POST', `/me/appointments/${bookLinked2.data.id}/cancel`, { token: tokLuna, body: {} });
  const lunaPackages3 = await req('GET', '/me/packages', { token: tokLuna });
  const itemMao3 = lunaPackages3.data.items[0].items.find((i) => i.serviceId === svc2.data.id);
  check('cancelar vinculado não debita e libera a reserva',
    cancelLinked2.status === 200 && itemMao3.used === 0 && itemMao3.reserved === 1 && itemMao3.available === 3);
  const completeLinked = await complete(bookLinked1.data.id);
  const completeLinkedAgain = await setStatus(bookLinked1.data.id, 'concluido');
  const lunaPackages4 = await req('GET', '/me/packages', { token: tokLuna });
  const itemMao4 = lunaPackages4.data.items[0].items.find((i) => i.serviceId === svc2.data.id);
  const servicosTxLinked = await q(`select * from financial_transactions where appointment_id=$1 and category='Serviços'`, [bookLinked1.data.id]);
  const pacotesTxLuna = await q(`select * from financial_transactions where client_id=$1 and category='Pacotes'`, [lunaClient.id]);
  const commissionLinked = await q(`select * from commissions where appointment_id=$1`, [bookLinked1.data.id]);
  check('concluir debita 1x só; receita do pacote uma vez, sem avulsa; comissão sobre alocado R$50',
    completeLinked.data.packageDebit?.result === 'debitada' &&
    completeLinkedAgain.data.packageDebit?.result === 'ja_debitada' &&
    itemMao4.used === 1 && itemMao4.remaining === 3 && servicosTxLinked.length === 0 &&
    pacotesTxLuna.length === 1 && commissionLinked.length === 1 && commissionLinked[0].base_cents === 5000,
    JSON.stringify({ debit: completeLinked.data.packageDebit, itemMao4, commissionLinked }).slice(0, 350));
  // Esgotar gel (2x): reservas contam, terceiro cai no avulso.
  const bookGel1 = await req('POST', '/me/appointments', { token: tokLuna, body: {
    serviceId: svc1.data.id, professionalId: P1, startsAt: `${day6}T13:00:00-03:00`,
  } });
  const bookGel2 = await req('POST', '/me/appointments', { token: tokLuna, body: {
    serviceId: svc1.data.id, professionalId: P1, startsAt: `${day6}T14:00:00-03:00`,
  } });
  const bookGel3 = await req('POST', '/me/appointments', { token: tokLuna, body: {
    serviceId: svc1.data.id, professionalId: P1, startsAt: `${day6}T15:00:00-03:00`,
  } });
  await complete(bookGel1.data.id);
  await complete(bookGel2.data.id);
  const lunaPackages5 = await req('GET', '/me/packages', { token: tokLuna });
  const itemGel5 = lunaPackages5.data.items[0].items.find((i) => i.serviceId === svc1.data.id);
  check('esgotar saldo após conclusões: próximo cai no avulso com aviso sem_saldo',
    bookGel1.data.packageLinked?.remainingBefore === 2 && bookGel2.data.packageLinked?.remainingBefore === 1 &&
    bookGel3.data.packageLinked === null && bookGel3.data.packageNotice?.code === 'sem_saldo' &&
    bookGel3.data.priceCents === 10000 && itemGel5.used === 2 && itemGel5.remaining === 0);
  // No-show com taxa NÃO debita pacote (padrão).
  await req('PUT', '/admin/settings', { token: tokAdmin, body: { noShowFee: {
    enabled: true, kind: 'fixed', fixedCents: 1500, minNoticeHours: 24, appliesTo: ['no_show', 'late_cancel'],
  } } });
  const bookNoShowPkg = await req('POST', '/me/appointments', { token: tokLuna, body: {
    serviceId: svc2.data.id, professionalId: P1, startsAt: `${day7}T09:00:00-03:00`,
  } });
  await setStatus(bookNoShowPkg.data.id, 'confirmado');
  const noShowPkg = await setStatus(bookNoShowPkg.data.id, 'nao_compareceu');
  const lunaPackages6 = await req('GET', '/me/packages', { token: tokLuna });
  const itemMao6 = lunaPackages6.data.items[0].items.find((i) => i.serviceId === svc2.data.id);
  check('falta com taxa não debita pacote por padrão (taxa R$15, saldo intacto)',
    bookNoShowPkg.data.packageLinked?.remainingBefore === 3 &&
    noShowPkg.data.fee?.amountCents === 1500 && noShowPkg.data.packageDebit?.result === 'liberada' &&
    itemMao6.used === 1 && itemMao6.reserved === 0 && itemMao6.remaining === 3,
    JSON.stringify({ fee: noShowPkg.data.fee, debit: noShowPkg.data.packageDebit, itemMao6 }));
  // Virada de mês: saldo do mês seguinte cheio.
  const nextMonth = (() => {
    const d = new Date(`${today}T12:00:00-03:00`);
    d.setMonth(d.getMonth() + 1, 10);
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(d);
  })();
  const bookNextMonth = await req('POST', '/me/appointments', { token: tokLuna, body: {
    serviceId: svc2.data.id, professionalId: P1, startsAt: `${nextMonth}T09:00:00-03:00`,
  } });
  check('virada de mês renova saldo mensal sem apagar histórico',
    bookNextMonth.data.packageLinked?.remainingBefore === 4 &&
    bookNextMonth.data.packageLinked.periodKey === nextMonth.slice(0, 7),
    JSON.stringify(bookNextMonth.data.packageLinked));
  await req('POST', `/me/appointments/${bookNextMonth.data.id}/cancel`, { token: tokLuna, body: {} });
  // Dias corridos + ativação manual + vencido na conclusão cai avulso.
  const pkgDias = await req('POST', '/admin/packages', { token: tokAdmin, body: {
    name: 'Manicure 30 dias', priceCents: 5000, validityKind: 'dias_corridos', validityDays: 30,
    items: [{ serviceId: svc2.data.id, sessionsPerPeriod: 1 }],
  } });
  const ninaPurchase = await req('POST', '/me/packages', { token: tokNina, body: { packageId: pkgDias.data.id } });
  const ninaActivate = await req('POST', `/admin/client-packages/${ninaPurchase.data.id}/activate`, { token: tokAdmin, body: {} });
  const ninaBookPkg = await req('POST', '/me/appointments', { token: tokNina, body: {
    serviceId: svc2.data.id, professionalId: P1, startsAt: `${day7}T10:00:00-03:00`,
  } });
  await db.query(`update client_packages set expires_at = $2 where id=$1`,
    [ninaPurchase.data.id, `${day7}T09:00:00-03:00`]);
  const ninaCompletePkg = await complete(ninaBookPkg.data.id);
  const ninaServicosTx = await q(`select * from financial_transactions where appointment_id=$1 and category='Serviços'`, [ninaBookPkg.data.id]);
  const ninaPackages = await req('GET', '/me/packages', { token: tokNina });
  check('ativação manual ativa sem duplicar receita; vencido na conclusão cai avulso sinalizado',
    ninaActivate.data.status === 'ativo' && ninaBookPkg.data.packageLinked?.remainingBefore === 1 &&
    ninaCompletePkg.data.packageDebit?.result === 'avulso' &&
    ninaCompletePkg.data.packageDebit.reason === 'pacote_vencido_na_conclusao' &&
    ninaCompletePkg.data.priceCents === 5000 && ninaServicosTx.length === 1 &&
    ninaPackages.data.items.length === 1 && ninaPackages.data.items[0].clientId === ninaClient.id,
    JSON.stringify(ninaCompletePkg.data.packageDebit));
  const adminClientPackages = await req('GET', '/admin/client-packages', { token: tokAdmin });
  const adminClientPackages403 = await req('GET', '/admin/client-packages', { token: tokLuna });
  const pkgDelete = await req('DELETE', `/admin/packages/${pkgDias.data.id}`, { token: tokAdmin });
  const publicPackages = await req('GET', '/packages', { token: tokLuna });
  check('admin client-packages com resumo; cliente 403; delete soft some do catálogo',
    adminClientPackages.data.summary.total === 2 && adminClientPackages.data.summary.receitaCents === 35000 &&
    adminClientPackages403.status === 403 && pkgDelete.data.package.isActive === false &&
    !publicPackages.data.items.some((i) => i.id === pkgDias.data.id) &&
    publicPackages.data.items.some((i) => i.id === pkg.data.id),
    JSON.stringify(adminClientPackages.data.summary));
  await req('PUT', '/admin/settings', { token: tokAdmin, body: { noShowFee: { enabled: false } } });


  // ---- Reset de senha completo (token controlado no banco descartável) ----
  const forgot = await req('POST', '/auth/forgot-password', { body: { email: 'carla@teste.com' } });
  const resetToken = randomBytes(32).toString('base64url');
  const expiredToken = randomBytes(32).toString('base64url');
  const sha = (v) => createHash('sha256').update(v).digest('hex');
  await db.query(`insert into password_resets (user_id, token_hash, expires_at) values ($1,$2,now()+interval '1 hour'),($1,$3,now()-interval '1 hour')`,
    [carlaClient.user_id, sha(resetToken), sha(expiredToken)]);
  const resetExpired = await req('POST', '/auth/reset-password', { body: { token: expiredToken, newPassword: 'senha-nova-carla-123' } });
  const resetOk = await req('POST', '/auth/reset-password', { body: { token: resetToken, newPassword: 'senha-nova-carla-123' } });
  const resetReuse = await req('POST', '/auth/reset-password', { body: { token: resetToken, newPassword: 'outra-senha-123' } });
  const carlaOldSession = await req('GET', '/auth/me', { token: tokCarla });
  const carlaLoginNew = await req('POST', '/auth/login', { body: { email: 'carla@teste.com', password: 'senha-nova-carla-123' } });
  const carlaLoginOld = await req('POST', '/auth/login', { body: { email: 'carla@teste.com', password: 'senha-carla-123' } });
  check('reset: forgot sem SMTP honesto, expirado recusado, válido troca, reuso recusado, sessões revogadas',
    forgot.status === 200 && forgot.data.emailConfigured === false && resetExpired.status === 400 &&
    resetOk.status === 200 && resetReuse.status === 400 && carlaOldSession.status === 401 &&
    carlaLoginNew.status === 200 && carlaLoginOld.status === 401,
    [forgot, resetExpired, resetOk, resetReuse, carlaOldSession, carlaLoginNew, carlaLoginOld].map((r) => r.status).join(','));

  // ---- LGPD exportação ----
  const exportMaria = await req('POST', '/me/data-export', { token: tokMaria, body: { password: 'senha-maria-123' } });
  const exportText = JSON.stringify(exportMaria.data);
  check('exportação Maria completa (conta/anamnese/documento/financeiro) sem segredos nem terceiros',
    exportMaria.status === 200 && exportMaria.data.conta.email === 'maria@teste.com' &&
    exportText.includes('tolueno') && exportMaria.data.documentos.length >= 1 &&
    exportMaria.data.financeiro.length >= 1 && exportMaria.data.agendamentos.length >= 3 &&
    !exportText.includes('passwordHash') && !exportText.includes('tokenHash') &&
    !exportText.includes('joana@teste.com') &&
    (exportMaria.headers.get('content-disposition') ?? '').includes('attachment'),
    exportText.slice(0, 250));
  const exportJoana = await req('POST', '/me/data-export', { token: tokJoana, body: { password: 'senha-joana-123' } });
  const export401 = await req('POST', '/me/data-export', { body: { password: 'x' } });
  check('exportação isolada por titular; sem login 401',
    exportJoana.data.conta.email === 'joana@teste.com' && !JSON.stringify(exportJoana.data).includes('maria@teste.com') &&
    export401.status === 401);
  const exportAudit = (await db.query(`select count(*)::int as n from audit_logs where action='lgpd.data_export'`)).rows[0].n;
  check('exportação auditada', exportAudit >= 2);

  // ---- Backup + restore em banco descartável ----
  const backupRes = await req('POST', '/admin/backup', { token: tokAdmin, body: { password: 'senha-admin-teste-123' } });
  // Backup sai criptografado (v2, auditoria 2026-12-12 M4): o teste
  // abre com a senha do admin para conferir manifesto/tabelas; o
  // arquivo enviado ao restore é o envelope criptografado.
  const envelope = backupRes.data;
  const decryptForTest = (env, password) => {
    const key = scryptSync(password, Buffer.from(env.kdf.salt, 'base64'), 32,
      { N: env.kdf.N, r: env.kdf.r, p: env.kdf.p, maxmem: 128 * 1024 * 1024 });
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(env.cipher.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(env.cipher.tag, 'base64'));
    return JSON.parse(Buffer.concat([
      decipher.update(Buffer.from(env.cipher.data, 'base64')), decipher.final(),
    ]).toString('utf8'));
  };
  const backup = decryptForTest(envelope, 'senha-admin-teste-123');
  const canonical = (v) => {
    if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
    if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
    return `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(',')}}`;
  };
  const backupText = JSON.stringify(envelope);
  check('backup criptografado v2 (sem dado em texto puro) + manifesto/checksum, sem hash/sessões/tokens/push',
    backupRes.status === 200 && envelope.format === 'meu-salao-backup' && envelope.version === 2 &&
    envelope.encrypted === true && !backupText.includes('Maria Clara') &&
    !backupText.includes('maria@teste.com') && backup.version === 1 &&
    backup.manifest.sha256 === createHash('sha256').update(canonical(backup.tables)).digest('hex') &&
    backup.manifest.tables.clients.rows === backup.tables.clients.length &&
    !backup.tables.users.some((u) => 'password_hash' in u) && !backup.tables.sessions && !backup.tables.push_subscriptions &&
    backup.tables.clients.some((c) => c.name === 'Maria Clara') &&
    backup.tables.appointment_reviews.length >= 4 && backup.tables.gallery_photos.length >= 3 &&
    backup.tables.gallery_likes.length >= 1 && backup.tables.appointment_review_invites.length >= 4 &&
    backup.tables.package_templates.length >= 2 && backup.tables.client_packages.length === 2 &&
    backup.tables.package_usages.length >= 5 && backup.tables.appointment_fees.length >= 4,
    `totalRows=${backup.manifest?.totalRows}`);

  inst2 = await startInstance(API2_PORT, DB2_PORT);
  check('instância destino sobe vazia', await waitFor(`${BASE2}/healthz`), inst2.log().slice(-300));
  const tokAdmin2 = (await req('POST', '/auth/login', { base: BASE2, body: { email: 'admin@meusalao.test', password: 'senha-admin-teste-123' } })).data?.token;
  const restoreWrongConfirm = await req('POST', '/admin/backup/restore', { base: BASE2, token: tokAdmin2, body: { backup: envelope, confirmation: 'restaurar', password: 'senha-admin-teste-123' } });
  const tampered = JSON.parse(backupText);
  tampered.cipher.data = (tampered.cipher.data[0] === 'A' ? 'B' : 'A') + tampered.cipher.data.slice(1);
  const restoreTampered = await req('POST', '/admin/backup/restore', { base: BASE2, token: tokAdmin2, body: { backup: tampered, confirmation: 'RESTAURAR', password: 'senha-admin-teste-123' } });
  const restore = await req('POST', '/admin/backup/restore', { base: BASE2, token: tokAdmin2, body: { backup: envelope, confirmation: 'RESTAURAR', password: 'senha-admin-teste-123' } });
  check('restore: confirmação errada 400, checksum adulterado 400, válido restaura tudo',
    restoreWrongConfirm.status === 400 && restoreTampered.status === 400 && restore.status === 200 &&
    restore.data.totalRows === backup.manifest.totalRows && restore.data.passwordsKept === 1 &&
    restore.data.passwordsResetRequired === backup.tables.users.length - 1,
    JSON.stringify(restore.data).slice(0, 250));
  const counts2 = {};
  for (const table of ['clients', 'appointments', 'financial_transactions', 'documents', 'promotions', 'appointment_reviews', 'gallery_photos', 'gallery_likes', 'package_templates', 'client_packages', 'package_usages', 'appointment_fees']) {
    counts2[table] = (await inst2.db.query(`select count(*)::int as n from ${table}`)).rows[0].n;
  }
  const finSum2 = (await inst2.db.query(`select coalesce(sum(amount_cents),0)::int as s from financial_transactions`)).rows[0].s;
  const finSum1 = backup.tables.financial_transactions.reduce((a, t) => a + t.amount_cents, 0);
  const settings2 = await req('GET', '/salon/settings', { base: BASE2 });
  check('restore confere contagens, valores financeiros e configurações',
    Object.entries(counts2).every(([t, n]) => n === backup.tables[t].length) &&
    finSum2 === finSum1 && settings2.data.salonName === 'Meu Salão Teste',
    JSON.stringify({ counts2, finSum2, finSum1 }));
  const admin2Relogin = await req('POST', '/auth/login', { base: BASE2, body: { email: 'admin@meusalao.test', password: 'senha-admin-teste-123' } });
  const mariaLoginRestored = await req('POST', '/auth/login', { base: BASE2, body: { email: 'maria@teste.com', password: 'senha-maria-123' } });
  const restoreAgain = await req('POST', '/admin/backup/restore', { base: BASE2, token: admin2Relogin.data?.token, body: { backup: envelope, confirmation: 'RESTAURAR', password: 'senha-admin-teste-123' } });
  check('admin que restaurou mantém senha; demais precisam redefinir; restore por cima de dados recusado 409',
    admin2Relogin.status === 200 && mariaLoginRestored.status === 401 && restoreAgain.status === 409,
    [admin2Relogin, mariaLoginRestored, restoreAgain].map((r) => r.status).join(','));

  // ---- LGPD exclusão/anonimização ----
  const deleteWrongPass = await req('POST', '/me/account/delete', { token: tokMaria, body: { password: 'errada', confirmation: 'EXCLUIR MINHA CONTA' } });
  const deleteWrongConfirm = await req('POST', '/me/account/delete', { token: tokMaria, body: { password: 'senha-maria-123', confirmation: 'excluir' } });
  const deleteSoleAdmin = await req('POST', '/me/account/delete', { token: tokAdmin, body: { password: 'senha-admin-teste-123', confirmation: 'EXCLUIR MINHA CONTA' } });
  check('exclusão exige senha + confirmação exata; admin única recusada 409',
    deleteWrongPass.status === 400 && deleteWrongConfirm.status === 400 && deleteSoleAdmin.status === 409,
    [deleteWrongPass, deleteWrongConfirm, deleteSoleAdmin].map((r) => r.status).join(','));
  const finBefore = (await db.query(`select coalesce(sum(amount_cents),0)::int as s from financial_transactions where client_id=$1`, [mariaClient.id])).rows[0].s;
  const deleteMaria = await req('POST', '/me/account/delete', { token: tokMaria, body: { password: 'senha-maria-123', confirmation: 'EXCLUIR MINHA CONTA' } });
  const mariaSessionAfter = await req('GET', '/auth/me', { token: tokMaria });
  const mariaLoginAfter = await req('POST', '/auth/login', { body: { email: 'maria@teste.com', password: 'senha-maria-123' } });
  const mariaRows = (await db.query(
    `select u.name as uname, u.email, u.is_active, c.name as cname, c.cpf, c.whatsapp from users u join clients c on c.user_id=u.id where u.id=$1`,
    [mariaClient.user_id])).rows[0];
  const finAfter = (await db.query(`select coalesce(sum(amount_cents),0)::int as s, count(description)::int as described from financial_transactions where client_id=$1`, [mariaClient.id])).rows[0];
  const docAfter = (await db.query(`select count(*)::int as n from documents where client_id=$1`, [mariaClient.id])).rows[0].n;
  const futureAppt = (await db.query(`select status from appointments where id=$1`, [mariaBooking.data.id])).rows[0];
  check('exclusão Maria: anonimiza, revoga sessão, impede login, cancela futuro, preserva financeiro/documento',
    deleteMaria.status === 200 && deleteMaria.data.summary.cancelledAppointments >= 1 &&
    mariaSessionAfter.status === 401 && mariaLoginAfter.status === 401 &&
    mariaRows.uname === 'Conta excluída' && mariaRows.email.includes('@anonimizado.invalid') &&
    mariaRows.is_active === false && mariaRows.cname === 'Cliente anonimizada' &&
    mariaRows.whatsapp === null && finAfter.s === finBefore && finAfter.described === 0 &&
    docAfter >= 1 && futureAppt.status === 'cancelado',
    JSON.stringify({ deleteMaria: deleteMaria.data, mariaRows, finAfter, futureAppt }).slice(0, 350));
  // Admin não apaga outra pessoa: Joana vira admin e exclui só a si; admin principal intacto.
  await req('PATCH', `/admin/users/${joanaClient.user_id}/role`, { token: tokAdmin, body: { role: 'admin' } });
  const deleteJoanaAdmin = await req('POST', '/me/account/delete', { token: tokJoana, body: { password: 'senha-joana-123', confirmation: 'EXCLUIR MINHA CONTA' } });
  const adminStill = await req('GET', '/admin/dashboard', { token: tokAdmin });
  check('segundo admin exclui só a própria conta; admin principal intacto',
    deleteJoanaAdmin.status === 200 && adminStill.status === 200);

  // ---- Rate limit login (XFF forjado não fura sem trust proxy) ----
  const statuses = [];
  for (let i = 0; i < 14; i++) {
    const r = await req('POST', '/auth/login', {
      body: { email: 'vitima@teste.com', password: 'errada' },
      headers: { 'x-forwarded-for': `203.0.113.${i + 1}` },
    });
    statuses.push(r.status);
  }
  check('rate limit de login dispara 429 e X-Forwarded-For forjado não contorna',
    statuses.includes(429) && statuses.at(-1) === 429, statuses.join(','));

  console.log(`\nFASE8: ${pass}/${pass + fail} PASS`);
  if (fail) process.exitCode = 1;
} finally {
  inst.api.kill('SIGTERM');
  if (inst2) inst2.api.kill('SIGTERM');
  await inst.server.stop().catch(() => {});
  await inst.db.close().catch(() => {});
  if (inst2) {
    await inst2.server.stop().catch(() => {});
    await inst2.db.close().catch(() => {});
  }
}
