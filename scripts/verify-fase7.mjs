// Verificação Fase 7 — Automações (banco descartável PGlite).
// WhatsApp falso é um servidor HTTP LOCAL só neste teste (WHATSAPP_API_BASE_URL);
// no produto, sem credencial a mensagem fica aguardando_configuracao.
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import http from 'node:http';

const API_PORT = 18087;
const DB_PORT = 15439;
const WA_PORT = 18088;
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
function spDate(offsetDays) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' })
    .format(new Date(Date.now() + offsetDays * 86400000));
}

// Provedor WhatsApp falso local: 1ª chamada falha 500, demais confirmam.
let waCalls = 0;
let waFailNext = false;
const waServer = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    waCalls++;
    res.setHeader('content-type', 'application/json');
    if (waFailNext) {
      waFailNext = false;
      res.statusCode = 500;
      res.end(JSON.stringify({ error: { message: 'falha temporária do provedor (teste)' } }));
    } else {
      res.end(JSON.stringify({ messages: [{ id: `wamid.teste.${waCalls}` }] }));
    }
  });
});
await new Promise((r) => waServer.listen(WA_PORT, '127.0.0.1', r));

const db = await PGlite.create();
const server = new PGLiteSocketServer({ db, port: DB_PORT, host: '127.0.0.1' });
await server.start();

const env = {
  ...process.env,
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres?sslmode=disable`,
  AUTH_JWT_SECRET: 'segredo-teste-fase7-com-mais-de-32-caracteres-ok',
  SEED_ADMIN_NAME: 'Erides',
  SEED_ADMIN_EMAIL: 'admin@meusalao.test',
  SEED_ADMIN_PASSWORD: 'senha-admin-teste-123',
  PORT: String(API_PORT),
  PG_POOL_MAX: '1',
  NODE_ENV: 'development',
  AUTOMATION_WORKER_ENABLED: 'false',
  AUTOMATION_RETRY_BASE_MS: '1000',
  WHATSAPP_TOKEN: 'token-teste-local',
  WHATSAPP_PHONE_NUMBER_ID: '1234567890',
  WHATSAPP_API_BASE_URL: `http://127.0.0.1:${WA_PORT}`,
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

  const openingHours = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [String(i), { start: '08:00', end: '20:00' }]));
  await req('PUT', '/admin/settings', { token: tokAdmin, body: { openingHours, cancelMinHours: 2, rescheduleMinHours: 2, slotStepMinutes: 30, minBookingLeadMinutes: 30, bookingAdvanceDays: 60, autoConfirm: true } });
  const svc = await req('POST', '/admin/services', { token: tokAdmin, body: { name: 'Gel teste', durationMinutes: 60, bufferMinutes: 0, priceCents: 10000 } });
  const serviceId = svc.data.id;
  const schedules = Array.from({ length: 7 }, (_, weekday) => ({ weekday, startTime: '08:00', endTime: '19:00', isActive: true }));
  const prof = await req('POST', '/admin/professionals', { token: tokAdmin, body: { name: 'Erides Silva', schedules, services: [{ serviceId }] } });
  const professionalId = prof.data.id;
  check('serviço + profissional', svc.status === 201 && prof.status === 201);

  const today = spDate(0);
  const tomorrow = spDate(1);
  const birthToday = `1990-${today.slice(5)}`;
  const regMaria = await req('POST', '/auth/register', { body: { name: 'Maria Clara', email: 'maria@teste.com', password: 'senha-maria-123', whatsapp: '11999990000', birthDate: birthToday } });
  const regJoana = await req('POST', '/auth/register', { body: { name: 'Joana Lima', email: 'joana@teste.com', password: 'senha-joana-123', whatsapp: '11988880000', birthDate: '1990-01-15' } });
  const regDuda = await req('POST', '/auth/register', { body: { name: 'Duda Sem Consentimento', email: 'duda@teste.com', password: 'senha-duda-123', whatsapp: '11977770000', birthDate: birthToday } });
  const regCarla = await req('POST', '/auth/register', { body: { name: 'Carla Email', email: 'carla@teste.com', password: 'senha-carla-123' } });
  const tokMaria = regMaria.data.token, tokJoana = regJoana.data.token, tokCarla = regCarla.data.token;
  check('clientes cadastradas', regMaria.status === 201 && regJoana.status === 201 && regCarla.status === 201 && regDuda.status === 201);

  // Consentimento marketing só da Maria (setup direto no banco descartável).
  const mariaClient = (await db.query(`select c.id from clients c join users u on u.id=c.user_id where u.email='maria@teste.com'`)).rows[0];
  await db.query(
    `insert into consents (client_id, kind, granted, granted_at) values ($1,'marketing',true,now())`,
    [mariaClient.id],
  );

  // Config automações: desconto aniversário 20%, janela 0..7, 1 uso.
  const settings = {
    reminders: { enabled: true, before24h: true, sameDay: true, sameDayTime: '08:00', before2h: true },
    birthday: { enabled: true, time: '09:00' },
    birthdayDiscount: { enabled: true, kind: 'percentual', value: 20, serviceIds: [], windowDaysBefore: 0, windowDaysAfter: 7, maxUsesPerClient: 1 },
  };
  const putSettings = await req('PUT', '/admin/automations/settings', { token: tokAdmin, body: { settings } });
  check('admin salva settings automações', putSettings.status === 200 && putSettings.data.settings.birthdayDiscount.value === 20, JSON.stringify(putSettings.data).slice(0, 200));
  const overview = await req('GET', '/admin/automations', { token: tokAdmin });
  check('canais honestos: whatsapp configurado, email/push aguardando',
    overview.data.channels.whatsapp.configured === true &&
    overview.data.channels.email.configured === false &&
    overview.data.channels.push.configured === false,
    JSON.stringify(overview.data.channels).slice(0, 300));
  const client403 = await req('GET', '/admin/automations', { token: tokMaria });
  const client403b = await req('GET', '/admin/messages', { token: tokMaria });
  const client403c = await req('POST', '/admin/promotions', { token: tokMaria, body: { name: 'X', discountKind: 'percentual', discountValue: 10 } });
  check('cliente 403 nas rotas admin fase7', client403.status === 403 && client403b.status === 403 && client403c.status === 403);

  // Promoção 10%, limite total 2, por cliente 1.
  const promo = await req('POST', '/admin/promotions', { token: tokAdmin, body: { name: 'Promo 10', discountKind: 'percentual', discountValue: 10, serviceIds: [serviceId], maxUses: 2, maxUsesPerClient: 1, isActive: true } });
  check('cria promoção', promo.status === 201, JSON.stringify(promo.data).slice(0, 200));
  const promotionId = promo.data.id;
  const showcase = await req('GET', '/promotions', { token: tokMaria });
  check('vitrine cliente vê promoção', showcase.status === 200 && showcase.data.some((p) => p.id === promotionId));

  const at = (day, time) => `${day}T${time}:00-03:00`;
  // Maria amanhã 14h com promoção: aniversário 20% vence (não acumula).
  const apptMaria = await req('POST', '/me/appointments', { token: tokMaria, body: { serviceId, professionalId, startsAt: at(tomorrow, '14:00'), promotionId } });
  check('aniversário 20% vence promoção 10% (maior, sem acumular)',
    apptMaria.status === 201 && apptMaria.data.discountCents === 2000 && apptMaria.data.discountSource === 'aniversario',
    `status=${apptMaria.status} ${JSON.stringify(apptMaria.data).slice(0, 300)}`);
  // Joana amanhã 15h com promoção: 10% = 1000.
  const apptJoana = await req('POST', '/me/appointments', { token: tokJoana, body: { serviceId, professionalId, startsAt: at(tomorrow, '15:00'), promotionId } });
  check('promoção aplicada e snapshot', apptJoana.status === 201 && apptJoana.data.discountCents === 1000 && apptJoana.data.discountSource === 'promocao', JSON.stringify(apptJoana.data).slice(0, 200));
  // Joana de novo com promoção: limite por cliente.
  const apptJoana2 = await req('POST', '/me/appointments', { token: tokJoana, body: { serviceId, professionalId, startsAt: at(tomorrow, '16:00'), promotionId } });
  check('limite por cliente recusado 422', apptJoana2.status === 422, `status=${apptJoana2.status}`);
  // Carla (só e-mail) amanhã 17h com promoção: 2º uso total.
  const apptCarla = await req('POST', '/me/appointments', { token: tokCarla, body: { serviceId, professionalId, startsAt: at(tomorrow, '17:00'), promotionId } });
  check('segundo uso total da promoção', apptCarla.status === 201 && apptCarla.data.discountCents === 1000);
  // Maria outro horário pedindo promoção: total esgotado (aniversário já usado 1x).
  const apptMaria2 = await req('POST', '/me/appointments', { token: tokMaria, body: { serviceId, professionalId, startsAt: at(tomorrow, '18:00'), promotionId } });
  check('limite total esgotado recusado 422', apptMaria2.status === 422, `status=${apptMaria2.status} ${JSON.stringify(apptMaria2.data).slice(0, 200)}`);

  // Lembretes da Maria: 3 programados nos momentos certos.
  const msgsMaria = await req('GET', '/admin/messages?q=Maria&limit=100', { token: tokAdmin });
  const remindersMaria = msgsMaria.data.messages.filter((m) => m.appointmentId === apptMaria.data.id);
  const byTemplate = Object.fromEntries(remindersMaria.map((m) => [m.templateKey, m]));
  check('3 lembretes programados (24h/dia/2h)',
    remindersMaria.length === 3 && remindersMaria.every((m) => m.status === 'programada'),
    JSON.stringify(remindersMaria.map((m) => [m.templateKey, m.scheduledAt, m.status])));
  check('horários dos lembretes corretos SP',
    byTemplate.lembrete_24h?.scheduledAt === new Date(at(today, '14:00')).toISOString() &&
    byTemplate.lembrete_dia?.scheduledAt === new Date(at(tomorrow, '08:00')).toISOString() &&
    byTemplate.lembrete_2h?.scheduledAt === new Date(at(tomorrow, '12:00')).toISOString(),
    JSON.stringify(remindersMaria.map((m) => m.scheduledAt)));
  check('corpo renderizado com variáveis', /Maria/.test(byTemplate.lembrete_24h?.body ?? '') && !/\{primeiro_nome\}/.test(byTemplate.lembrete_24h?.body ?? ''));

  // Dedupe: salvar settings de novo não duplica.
  await req('PUT', '/admin/automations/settings', { token: tokAdmin, body: { settings } });
  const msgsMaria2 = await req('GET', '/admin/messages?q=Maria&limit=100', { token: tokAdmin });
  check('dedupe: reagendar não duplica lembretes',
    msgsMaria2.data.messages.filter((m) => m.appointmentId === apptMaria.data.id && m.status !== 'cancelada').length === 3);

  // Cancelamento cancela lembretes (Joana) e libera uso da promoção.
  const cancelJoana = await req('POST', `/me/appointments/${apptJoana.data.id}/cancel`, { token: tokJoana, body: {} });
  const msgsJoana = await req('GET', '/admin/messages?q=Joana&limit=100', { token: tokAdmin });
  check('cancelamento cancela lembretes',
    cancelJoana.status === 200 && msgsJoana.data.messages.filter((m) => m.appointmentId === apptJoana.data.id).every((m) => m.status === 'cancelada'));
  const promoAfter = await req('GET', '/promotions', { token: tokAdmin });
  const promoRow = promoAfter.data.find((p) => p.id === promotionId);
  check('cancelamento libera uso da promoção', promoRow.usedCount === 1 && promoRow.remaining === 1, JSON.stringify(promoRow).slice(0, 200));

  // Remarcação reagenda lembretes (Carla 17h -> 18h30 amanhã... usa dia+2 10h).
  const day2 = spDate(2);
  const resched = await req('POST', `/me/appointments/${apptCarla.data.id}/reschedule`, { token: tokCarla, body: { startsAt: at(day2, '10:00') } });
  const msgsCarla = await req('GET', '/admin/messages?q=Carla&limit=100', { token: tokAdmin });
  const carla24 = msgsCarla.data.messages.find((m) => m.appointmentId === apptCarla.data.id && m.templateKey === 'lembrete_24h');
  check('remarcação reagenda lembrete 24h',
    resched.status === 200 && carla24?.scheduledAt === new Date(at(tomorrow, '10:00')).toISOString() && carla24?.channel === 'email',
    `status=${resched.status} ${JSON.stringify(carla24).slice(0, 200)}`);

  // Aniversário: sweep hoje 09h SP. Maria com consentimento; Joana sem.
  const runBirthday = await req('POST', '/admin/automations/run', { token: tokAdmin, body: { now: at(today, '09:00') } });
  const msgsAll1 = await req('GET', '/admin/messages?limit=200', { token: tokAdmin });
  const birthdayMsgs = msgsAll1.data.messages.filter((m) => m.templateKey === 'aniversario');
  check('aniversariante com consentimento enfileirada 1x, sem consentimento fora',
    birthdayMsgs.length === 1 && birthdayMsgs[0].clientName?.includes('Maria'),
    JSON.stringify({ run: runBirthday.data, birthdayMsgs: birthdayMsgs.map((m) => [m.clientName, m.status]) }).slice(0, 300));
  await req('POST', '/admin/automations/run', { token: tokAdmin, body: { now: at(today, '09:30') } });
  const msgsAll2 = await req('GET', '/admin/messages?limit=200', { token: tokAdmin });
  check('sweep repetido não duplica aniversário',
    msgsAll2.data.messages.filter((m) => m.templateKey === 'aniversario').length === 1);
  const birthdays = await req('GET', '/admin/birthdays?days=30', { token: tokAdmin });
  check('painel aniversariantes lista hoje', JSON.stringify(birthdays.data).includes('Maria'));

  // Worker: run hoje 14h SP vence lembrete 24h da Maria + aniversário (09h).
  // 1ª chamada WhatsApp falha 500 -> retry; demais confirmam.
  waFailNext = true;
  const run1 = await req('POST', '/admin/automations/run', { token: tokAdmin, body: { now: at(today, '14:00') } });
  const msgsAfterRun1 = await req('GET', '/admin/messages?limit=200', { token: tokAdmin });
  const failedOrRetry = msgsAfterRun1.data.messages.filter((m) => m.attempts >= 1 && m.status !== 'enviada');
  const sent1 = msgsAfterRun1.data.messages.filter((m) => m.status === 'enviada');
  check('falha do provedor registrada com retry agendado (não marcada enviada)',
    failedOrRetry.length === 1 && !!failedOrRetry[0].lastError && !!failedOrRetry[0].nextAttemptAt,
    JSON.stringify({ run: run1.data.queue, failedOrRetry }).slice(0, 400));
  check('envios confirmados viram enviada com providerMessageId',
    sent1.length >= 1 && sent1.every((m) => !!m.providerMessageId),
    JSON.stringify(sent1.map((m) => [m.templateKey, m.providerMessageId])));
  const run2 = await req('POST', '/admin/automations/run', { token: tokAdmin, body: { now: new Date(new Date(at(today, '14:00')).getTime() + 5000).toISOString() } });
  const msgsAfterRun2 = await req('GET', '/admin/messages?limit=200', { token: tokAdmin });
  const retried = msgsAfterRun2.data.messages.find((m) => m.id === failedOrRetry[0]?.id);
  check('retry envia e marca enviada', retried?.status === 'enviada' && retried.attempts >= 2, JSON.stringify(retried ?? null).slice(0, 250));

  // E-mail sem SMTP: lembrete da Carla vence amanhã 10h -> aguardando_configuracao.
  await req('POST', '/admin/automations/run', { token: tokAdmin, body: { now: at(tomorrow, '10:00') } });
  const msgsCarla2 = await req('GET', '/admin/messages?q=Carla&limit=100', { token: tokAdmin });
  const carlaEmail = msgsCarla2.data.messages.find((m) => m.templateKey === 'lembrete_24h');
  check('sem credencial: aguardando_configuracao, 0 tentativas, nunca enviada',
    carlaEmail?.status === 'aguardando_configuracao' && carlaEmail.attempts === 0,
    JSON.stringify(carlaEmail).slice(0, 250));

  // Templates: preview + edição.
  const preview = await req('POST', '/admin/message-templates/preview', { token: tokAdmin, body: { body: 'Oi {primeiro_nome}, {servico} às {horario} no {salao}', variables: { primeiro_nome: 'Maria', servico: 'Gel', horario: '14:00', salao: 'Meu Salão' } } });
  check('preview de template renderiza variáveis', preview.status === 200 && /Maria/.test(preview.data.body) && !preview.data.body.includes('{'), JSON.stringify(preview.data).slice(0, 200));

  // Retry/cancel manual numa mensagem futura.
  const future = msgsAfterRun2.data.messages.find((m) => m.status === 'programada');
  const cancelMsg = await req('POST', `/admin/messages/${future.id}/cancel`, { token: tokAdmin, body: {} });
  const retryMsg = await req('POST', `/admin/messages/${future.id}/retry`, { token: tokAdmin, body: {} });
  check('cancel + retry manual de mensagem', cancelMsg.status === 200 && retryMsg.status === 200 && retryMsg.data.message.status !== 'cancelada',
    JSON.stringify({ cancelMsg: cancelMsg.data, retryMsg: retryMsg.data }).slice(0, 250));

  // Preferências: Maria desliga WhatsApp transacional -> lembretes futuros cancelam; religa -> reagenda.
  const prefsOff = await req('PUT', '/me/notification-preferences', { token: tokMaria, body: { preferences: { transactional: { enabled: true, whatsapp: false, email: false, push: false, internal: true }, promotional: { enabled: true, whatsapp: true, email: true, push: true } } } });
  const msgsMariaOff = await req('GET', '/admin/messages?q=Maria&limit=100', { token: tokAdmin });
  const mariaFutureOff = msgsMariaOff.data.messages.filter((m) => m.appointmentId === apptMaria.data.id && ['programada', 'pendente'].includes(m.status));
  check('preferência desligada cancela lembretes futuros', prefsOff.status === 200 && mariaFutureOff.length === 0,
    JSON.stringify(mariaFutureOff.map((m) => [m.templateKey, m.status])));
  await req('PUT', '/me/notification-preferences', { token: tokMaria, body: { preferences: { transactional: { enabled: true, whatsapp: true, email: true, push: true, internal: true }, promotional: { enabled: true, whatsapp: true, email: true, push: true } } } });
  const prefsGet = await req('GET', '/me/notification-preferences', { token: tokMaria });
  check('preferências + push honesto sem VAPID',
    prefsGet.status === 200 && prefsGet.data.push.configured === false && !prefsGet.data.push.publicKey);

  // Desconto especial: solicitação não aplica; recusa não altera; aprovação aplica.
  const apptMaria3 = await req('POST', '/me/appointments', { token: tokMaria, body: { serviceId, professionalId, startsAt: at(day2, '14:00') } });
  const approvalReq = await req('POST', '/admin/discount-approvals', { token: tokAdmin, body: { appointmentId: apptMaria3.data.id, discountCents: 3000, reason: 'Cliente fiel' } });
  check('solicitação de desconto criada sem aplicar', approvalReq.status === 201 && apptMaria3.data.discountCents === 0, JSON.stringify(approvalReq.data).slice(0, 250));
  const reject = await req('POST', `/admin/discount-approvals/${approvalReq.data.id}/reject`, { token: tokAdmin, body: { reason: 'Fora da política' } });
  const apptAfterReject = (await req('GET', '/me/appointments?filter=proximos', { token: tokMaria })).data.find((a) => a.id === apptMaria3.data.id);
  check('recusa não altera agendamento', reject.status === 200 && (apptAfterReject?.discountCents ?? 0) === 0);
  const approvalReq2 = await req('POST', '/admin/discount-approvals', { token: tokAdmin, body: { appointmentId: apptMaria3.data.id, discountCents: 3000, reason: 'Cliente fiel' } });
  const clientApprove = await req('POST', `/admin/discount-approvals/${approvalReq2.data.id}/approve`, { token: tokMaria, body: {} });
  const approve = await req('POST', `/admin/discount-approvals/${approvalReq2.data.id}/approve`, { token: tokAdmin, body: { reason: 'Autorizado' } });
  const apptAfterApprove = (await req('GET', '/me/appointments?filter=proximos', { token: tokMaria })).data.find((a) => a.id === apptMaria3.data.id);
  check('aprovação admin aplica desconto; cliente 403',
    clientApprove.status === 403 && approve.status === 200 && apptAfterApprove?.discountCents === 3000 && apptAfterApprove?.discountSource === 'aprovado',
    JSON.stringify({ approve: approve.data, apptAfterApprove }).slice(0, 300));

  // Sorteio auditável.
  const raffle = await req('POST', '/admin/raffles', { token: tokAdmin, body: { name: 'Sorteio teste', prize: 'Manicure grátis', rules: 'Participação gratuita', status: 'ativa', startsAt: at(today, '00:00'), endsAt: at(spDate(7), '23:59'), drawAt: at(spDate(7), '20:00') } });
  check('cria sorteio com aviso legal', raffle.status === 201 && !!raffle.data.legalNotice, JSON.stringify(raffle.data).slice(0, 250));
  const raffleId = raffle.data.id;
  const enter1 = await req('POST', `/raffles/${raffleId}/enter`, { token: tokMaria, body: {} });
  const enterDup = await req('POST', `/raffles/${raffleId}/enter`, { token: tokMaria, body: {} });
  const enter2 = await req('POST', `/raffles/${raffleId}/enter`, { token: tokJoana, body: {} });
  check('inscrição idempotente', [200, 201].includes(enter1.status) && [200, 201].includes(enterDup.status) && [200, 201].includes(enter2.status));
  const myEntries = await req('GET', '/me/raffle-entries', { token: tokMaria });
  check('minhas inscrições isoladas', myEntries.status === 200 && JSON.stringify(myEntries.data).includes(String(raffleId)));
  const draw = await req('POST', `/admin/raffles/${raffleId}/draw`, { token: tokAdmin, body: { seed: 'semente-teste-fase7' } });
  const snapshot = draw.data.participantsSnapshot ?? draw.data.draw?.participantsSnapshot ?? [];
  const hash = draw.data.participantsHash ?? draw.data.draw?.participantsHash;
  const winnerId = draw.data.winnerClientId ?? draw.data.winner?.clientId;
  // Reproduz: hash = SHA256(seed + '.' + JSON canônico); índice = HMAC(seed, hash) mod n.
  const canonical = JSON.stringify(snapshot.map((x) => ({ entryId: x.entryId, clientId: x.clientId, clientName: x.clientName, enteredAt: x.enteredAt })));
  const expectedHash = createHash('sha256').update(`semente-teste-fase7.${canonical}`).digest('hex');
  const idx = Number(BigInt(`0x${createHmac('sha256', 'semente-teste-fase7').update(expectedHash).digest('hex')}`) % BigInt(snapshot.length || 1));
  check('sorteio congela participantes e resultado reproduzível pela semente',
    draw.status === 200 && snapshot.length === 2 && hash === expectedHash && winnerId === snapshot[idx]?.clientId,
    JSON.stringify({ draw: draw.data, expectedHash, idx }).slice(0, 500));
  const redraw = await req('POST', `/admin/raffles/${raffleId}/draw`, { token: tokAdmin, body: { seed: 'outra' } });
  check('re-sorteio proibido 409', redraw.status === 409, `status=${redraw.status}`);

  console.log(`\nFASE7: ${pass}/${pass + fail} PASS`);
  if (fail) process.exitCode = 1;
} finally {
  api.kill('SIGTERM');
  waServer.close();
  await server.stop().catch(() => {});
  await db.close().catch(() => {});
}
