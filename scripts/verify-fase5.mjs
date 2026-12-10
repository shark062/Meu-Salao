// Verificação Fase 5 — Anamnese e Documentos (banco descartável PGlite) + screenshots.
// Uso: node scripts/verify-fase5.mjs   (requer builds prontos)
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const API_PORT = 18085;
const WEB_PORT = 14176;
const DB_PORT = 15437;
const BASE = `http://127.0.0.1:${API_PORT}/api`;
const SHOTS = new URL('../../meu-salao-preview/fase5/', import.meta.url).pathname;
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
  return { status: r.status, data, headers: r.headers };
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
// PNG 1x1 válido (assinatura de teste)
const SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

const db = await PGlite.create();
const server = new PGLiteSocketServer({ db, port: DB_PORT, host: '127.0.0.1' });
await server.start();

const env = {
  ...process.env,
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres?sslmode=disable`,
  AUTH_JWT_SECRET: 'segredo-teste-fase5-com-mais-de-32-caracteres-ok',
  SEED_ADMIN_NAME: 'Erides',
  SEED_ADMIN_EMAIL: 'admin@meusalao.test',
  SEED_ADMIN_PASSWORD: 'senha-admin-teste-123',
  PORT: String(API_PORT),
  PG_POOL_MAX: '1',
  NODE_ENV: 'development',
};
delete env.WHATSAPP_TOKEN; delete env.SMTP_HOST; delete env.EMAIL_FROM;
const api = spawn('node', ['artifacts/api-server/dist/index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let apiLog = '';
api.stdout.on('data', (d) => (apiLog += d));
api.stderr.on('data', (d) => (apiLog += d));

try {
  check('api sobe (healthz)', await waitFor(`${BASE}/healthz`));
  const loginAdmin = await req('POST', '/auth/login', { body: { email: 'admin@meusalao.test', password: 'senha-admin-teste-123' } });
  const tokAdmin = loginAdmin.data.token;
  check('login admin', loginAdmin.status === 200 && !!tokAdmin);

  const openingHours = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [String(i), { start: '08:00', end: '20:00' }]));
  await req('PUT', '/admin/settings', { token: tokAdmin, body: { openingHours, minBookingLeadMinutes: 30, autoConfirm: true } });
  const svc = await req('POST', '/admin/services', { token: tokAdmin, body: { name: 'Alongamento em gel', durationMinutes: 90, bufferMinutes: 15, priceCents: 15000, commissionPercent: 30 } });
  const serviceId = svc.data.id;
  const schedules = Array.from({ length: 7 }, (_, weekday) => ({ weekday, startTime: '08:00', endTime: '20:00' }));
  const prof = await req('POST', '/admin/professionals', { token: tokAdmin, body: { name: 'Erides Silva', specialties: 'Alongamento', commissionPercent: 40, schedules, services: [{ serviceId }] } });
  const professionalId = prof.data.id;
  check('serviço + profissional criados', !!serviceId && !!professionalId, JSON.stringify(prof.data).slice(0, 200));

  const regA = await req('POST', '/auth/register', { body: { name: 'Maria Clara Souza', email: 'maria@teste.com', password: 'senha-maria-123', whatsapp: '11999990000' } });
  const regB = await req('POST', '/auth/register', { body: { name: 'Joana Lima', email: 'joana@teste.com', password: 'senha-joana-123', whatsapp: '11988880000' } });
  const tokA = regA.data.token, tokB = regB.data.token;
  check('cadastro de duas clientes', !!tokA && !!tokB);

  // Agendamento sinaliza anamnese pendente
  const tomorrow = spDate(1);
  const avail = await req('GET', `/availability?serviceId=${serviceId}&professionalId=${professionalId}&date=${tomorrow}`, { token: tokA });
  const slot = (avail.data.slots || avail.data.items || avail.data)[0]?.startsAt || (avail.data.slots || [])[0];
  const booked = await req('POST', '/me/appointments', { token: tokA, body: { serviceId, professionalId, startsAt: typeof slot === 'string' ? slot : slot?.startsAt } });
  const apptId = booked.data.id || booked.data.appointment?.id;
  check('agendamento criado sinaliza anamnese sem ficha válida',
    (booked.status === 201 || booked.status === 200) && booked.data.anamnesis && booked.data.anamnesis.hasValid === false,
    `status=${booked.status} ${JSON.stringify(booked.data).slice(0, 240)}`);

  // Termos modelo
  const terms = await req('GET', '/terms', { token: tokA });
  const termList = terms.data.terms || terms.data;
  check('5 termos ativos com aviso de revisão jurídica',
    Array.isArray(termList) && termList.length === 5 && termList.every((t) => /revis/i.test(t.body || '')),
    JSON.stringify(termList).slice(0, 200));

  // Estado inicial + prefill
  const me0 = await req('GET', '/me/anamnesis', { token: tokA });
  check('anamnese inicial: sem ficha, prefill do cadastro',
    me0.data.status?.hasValid === false && /Maria/.test(me0.data.prefill?.name || ''),
    JSON.stringify(me0.data).slice(0, 240));

  // Rascunho com salvamento automático e retomada
  const draftPut = await req('PUT', '/me/anamnesis/draft', { token: tokA, body: { answers: { gestacao: 'nao', diabetes: 'sim' }, nailConditions: { condicoes: ['descamacao'] } } });
  const meDraft = await req('GET', '/me/anamnesis', { token: tokA });
  check('rascunho salvo e retomado',
    draftPut.status === 200 && meDraft.data.draft?.answers?.diabetes === 'sim',
    `put=${draftPut.status} ${JSON.stringify(meDraft.data.draft).slice(0, 200)}`);

  const answers = {
    gestacao: 'nao', diabetes: 'sim', roeUnhas: 'nao', unhaEncravada: 'sim',
    alergia: 'sim', alergiaDetalhe: 'Esmalte com tolueno', retiraCuticula: 'sim',
    micose: 'nao_sei', medicamento: 'sim', medicamentoDetalhe: 'Metformina',
    atividadeFisica: 'sim', piscinaPraia: 'nao',
  };
  const nail = { condicoes: ['descamacao', 'estrias'] };
  const consents = { procedimento: true, foto_interna: true, divulgacao_foto: false, marketing: true };

  const badAlergia = await req('POST', '/me/anamnesis/submit', { token: tokA, body: { answers: { ...answers, alergiaDetalhe: '' }, nailConditions: nail, consents, signatureImage: SIG } });
  check('alergia SIM sem produto recusada (400/422)', [400, 422].includes(badAlergia.status), `status=${badAlergia.status}`);
  const badNail = await req('POST', '/me/anamnesis/submit', { token: tokA, body: { answers, nailConditions: { condicoes: ['nenhuma', 'manchas'] }, consents, signatureImage: SIG } });
  check('lâmina "nenhuma"+outra recusada (422)', badNail.status === 422, `status=${badNail.status}`);
  const badConsent = await req('POST', '/me/anamnesis/submit', { token: tokA, body: { answers, nailConditions: nail, consents: { ...consents, procedimento: false }, signatureImage: SIG } });
  check('sem consentimento do procedimento não assina (422)', badConsent.status === 422, `status=${badConsent.status}`);

  // Assinatura da cliente (divulgação recusada NÃO bloqueia)
  const submit = await req('POST', '/me/anamnesis/submit', { token: tokA, body: { answers, nailConditions: nail, consents, signatureImage: SIG, appointmentId: apptId } });
  const docId = submit.data.document?.id;
  check('cliente assina anamnese (divulgação recusada não bloqueia)',
    (submit.status === 200 || submit.status === 201) && !!docId && submit.data.document.status === 'aguardando_assinaturas',
    `status=${submit.status} ${JSON.stringify(submit.data).slice(0, 240)}`);

  const me1 = await req('GET', '/me/anamnesis', { token: tokA });
  check('ficha vigente válida + riskFlags (alergia/diabetes)',
    me1.data.status?.hasValid === true && (me1.data.riskFlags || []).join(',').match(/alergia/) && (me1.data.riskFlags || []).join(',').match(/diabetes/),
    JSON.stringify({ status: me1.data.status, riskFlags: me1.data.riskFlags }));
  const consentRows = me1.data.consents || [];
  check('4 consentimentos separados registrados',
    consentRows.length === 4 && consentRows.find((c) => c.kind === 'divulgacao_foto')?.granted === false
    && consentRows.find((c) => c.kind === 'procedimento')?.granted === true,
    JSON.stringify(consentRows).slice(0, 240));

  // Isolamento e imutabilidade
  const joanaDoc = await req('GET', `/me/documents/${docId}`, { token: tokB });
  check('outra cliente não vê documento (404)', joanaDoc.status === 404, `status=${joanaDoc.status}`);
  const patchDoc = await req('PATCH', `/me/documents/${docId}`, { token: tokA, body: { title: 'adulterado' } });
  check('documento assinado é imutável (409)', patchDoc.status === 409, `status=${patchDoc.status}`);
  const mariaFinalize = await req('POST', `/appointments/${apptId}/finalize`, { token: tokA, body: { technique: { tecnica: 'gel', dataProcedimento: tomorrow }, signatureImage: SIG } });
  check('cliente NÃO assina pela profissional (403)', mariaFinalize.status === 403, `status=${mariaFinalize.status}`);
  const pdfEarly = await fetch(`${BASE}/me/documents/${docId}/pdf`, { headers: { authorization: `Bearer ${tokA}` } });
  check('PDF antes de finalizar recusado (409)', pdfEarly.status === 409, `status=${pdfEarly.status}`);

  // Admin: lista sem respostas + leitura auditada
  const adminList = await req('GET', '/admin/anamneses', { token: tokAdmin });
  const adminItems = adminList.data.items || adminList.data;
  const mariaItem = (adminItems || []).find((i) => /Maria/.test(i.clientName || ''));
  check('lista admin com riskFlags e SEM respostas',
    !!mariaItem && (mariaItem.riskFlags || []).length >= 2 && !JSON.stringify(mariaItem).includes('tolueno'),
    JSON.stringify(mariaItem).slice(0, 240));
  const formId = mariaItem?.id || mariaItem?.anamnesisId;
  const adminDetail = await req('GET', `/admin/anamneses/${formId}`, { token: tokAdmin });
  check('admin lê ficha completa', adminDetail.status === 200 && JSON.stringify(adminDetail.data).includes('tolueno'), `status=${adminDetail.status}`);
  const audit = await db.query(`SELECT action FROM audit_logs WHERE action LIKE 'anamnesis%'`);
  check('leitura da anamnese auditada (LGPD)', audit.rows.some((r) => r.action === 'anamnesis.read'), JSON.stringify(audit.rows));
  const clientAdminList = await req('GET', '/admin/anamneses', { token: tokA });
  check('cliente NÃO acessa anamneses admin (403)', clientAdminList.status === 403, `status=${clientAdminList.status}`);

  // Finalizar atendimento e assinar (profissional via admin)
  const technique = {
    tecnica: 'fibra_vidro', cor: 'Nude rosado', formato: 'Amendoado',
    detalhes: 'Curvatura C suave', produtosUtilizados: 'Gel construtor, top coat',
    observacoes: 'Cutícula sensível, hidratar', dataProcedimento: tomorrow,
    manutencaoPrevista: spDate(21), fotos: [SIG],
  };
  const fin = await req('POST', `/appointments/${apptId}/finalize`, { token: tokAdmin, body: { technique, signatureImage: SIG } });
  check('finalizar atendimento e assinar', fin.status === 200 || fin.status === 201, `status=${fin.status} ${JSON.stringify(fin.data).slice(0, 240)}`);
  const finAgain = await req('POST', `/appointments/${apptId}/finalize`, { token: tokAdmin, body: { technique, signatureImage: SIG } });
  check('finalizar de novo não duplica (409)', finAgain.status === 409, `status=${finAgain.status}`);

  // PDF real com hash conferindo
  const docDetail = await req('GET', `/me/documents/${docId}`, { token: tokA });
  const integrity = docDetail.data.integrityHash || docDetail.data.document?.integrityHash;
  const pdfRes = await fetch(`${BASE}/me/documents/${docId}/pdf`, { headers: { authorization: `Bearer ${tokA}` } });
  const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
  const sha = createHash('sha256').update(pdfBytes).digest('hex');
  check('PDF gerado, binário válido e hash confere',
    pdfRes.status === 200 && pdfBytes.subarray(0, 4).toString() === '%PDF' && sha === integrity,
    `status=${pdfRes.status} bytes=${pdfBytes.length} sha=${sha.slice(0, 12)} integrity=${String(integrity).slice(0, 12)}`);
  writeFileSync(`${SHOTS}documento-assinado.pdf`, pdfBytes);
  const sigs = docDetail.data.signatures || docDetail.data.document?.signatures || [];
  check('documento com as duas assinaturas', sigs.length === 2, JSON.stringify(sigs).slice(0, 200));

  // Envio honesto sem credenciais + reenvio
  const deliveries = docDetail.data.deliveries || docDetail.data.document?.deliveries || [];
  check('entregas registradas como aguardando configuração (sem simular)',
    deliveries.length >= 1 && deliveries.every((d) => d.status === 'aguardando_configuracao'),
    JSON.stringify(deliveries).slice(0, 240));
  const resend = await req('POST', `/me/documents/${docId}/resend`, { token: tokA, body: { channel: 'whatsapp' } });
  check('reenvio registra nova tentativa honesta',
    (resend.status === 200 || resend.status === 201) && JSON.stringify(resend.data).includes('aguardando_configuracao'),
    `status=${resend.status} ${JSON.stringify(resend.data).slice(0, 200)}`);

  // Prontuário
  const record = await req('GET', '/me/record', { token: tokA });
  const recordText = JSON.stringify(record.data);
  check('prontuário reflete técnica, documento e manutenção',
    record.status === 200 && recordText.includes('fibra') && recordText.includes(spDate(21)),
    recordText.slice(0, 240));
  const mariaClientId = mariaItem?.clientId;
  const joanaRecord = await req('GET', `/records/${mariaClientId}`, { token: tokB });
  check('outra cliente não vê prontuário (403/404)', [403, 404].includes(joanaRecord.status), `status=${joanaRecord.status}`);

  // Revogação + nova versão substitui documento
  const revoke = await req('POST', '/me/consents/marketing/revoke', { token: tokA, body: {} });
  check('revogar consentimento de marketing', revoke.status === 200, `status=${revoke.status}`);
  const submit2 = await req('POST', '/me/anamnesis/submit', { token: tokA, body: { answers: { ...answers, piscinaPraia: 'sim' }, nailConditions: { condicoes: ['nenhuma'] }, consents: { ...consents, marketing: false }, signatureImage: SIG } });
  const docs = await req('GET', '/me/documents', { token: tokA });
  const docItems = docs.data.items || docs.data;
  check('nova ficha gera nova versão e substitui a anterior',
    (submit2.status === 200 || submit2.status === 201) && docItems.some((d) => d.status === 'substituido') && docItems.length >= 2,
    JSON.stringify(docItems).slice(0, 240));

  // Termos versionados pelo admin
  const termPut = await req('PUT', '/admin/terms/marketing', { token: tokAdmin, body: { title: 'Mensagens promocionais', body: 'Texto atualizado pelo salão. Modelo — revisar juridicamente antes da operação comercial.' } });
  const terms2 = await req('GET', '/terms', { token: tokA });
  const marketing = (terms2.data.terms || terms2.data).find((t) => t.kind === 'marketing');
  check('admin edita termo e versão sobe', termPut.status === 200 && marketing?.version === 2, `put=${termPut.status} version=${marketing?.version}`);
  const clientTermPut = await req('PUT', '/admin/terms/marketing', { token: tokA, body: { title: 'x', body: 'y' } });
  check('cliente NÃO edita termos (403)', clientTermPut.status === 403, `status=${clientTermPut.status}`);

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
      results.push(`SHOT fase5/${name}`);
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
      await page.evaluate(() => document.querySelector('button[aria-label="Abrir menu"]')?.click());
      await sleep(700);
      await page.evaluate((text) => {
        const item = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === text);
        item?.click();
      }, label);
      await sleep(1800);
    };

    // Joana (sem ficha): formulário guiado
    await page.setViewport({ width: 390, height: 844 });
    await loginAs('joana@teste.com', 'senha-joana-123');
    await openMenuItem('Minha anamnese');
    await shot('01-anamnese-etapas-mobile.png', 390, 844);
    const wizardText = await page.evaluate(() => document.body.innerText);
    check('formulário guiado de anamnese renderiza', /anamnese|dados|nome/i.test(wizardText), wizardText.slice(0, 160));

    // Maria: ficha vigente + documentos/prontuário
    await loginAs('maria@teste.com', 'senha-maria-123');
    await openMenuItem('Minha anamnese');
    await shot('02-anamnese-vigente-mobile.png', 390, 844);
    await openMenuItem('Meus documentos');
    await shot('03-documentos-mobile.png', 390, 844);
    await page.evaluate(() => {
      const tab = [...document.querySelectorAll('button')].find((b) => /prontuário/i.test(b.textContent || ''));
      tab?.click();
    });
    await sleep(1500);
    await shot('04-prontuario-mobile.png', 390, 844);
    const recordUi = await page.evaluate(() => document.body.innerText);
    check('prontuário renderiza na tela', /prontuário|fibra|manutenção/i.test(recordUi), recordUi.slice(0, 160));

    // Admin: anamneses com risco
    await loginAs('admin@meusalao.test', 'senha-admin-teste-123');
    await openMenuItem('Anamneses');
    await shot('05-anamneses-admin-desktop.png', 1366, 900);
    const adminUi = await page.evaluate(() => document.body.innerText);
    check('admin vê anamneses com sinalização', /Maria/.test(adminUi), adminUi.slice(0, 160));
    await browser.close();

    // Primeira página do PDF renderizada
    execFileSync('pdftoppm', ['-png', '-r', '110', '-f', '1', '-l', '1', `${SHOTS}documento-assinado.pdf`, `${SHOTS}06-pdf-pagina`]);
    results.push('SHOT fase5/06-pdf-pagina-1.png');
    check('PDF renderiza primeira página', true);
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
console.log(`\nTOTAL FASE 5: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
