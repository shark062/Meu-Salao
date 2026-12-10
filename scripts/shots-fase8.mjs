// Fase 8 — Validação frontend/responsividade/a11y (banco descartável PGlite).
// Uso: node scripts/shots-fase8.mjs   (requer builds prontos: api dist + meu-salao dist)
// Semeia dados reais de teste no banco descartável (nada fictício como produção),
// varre telas principais em mobile/tablet/desktop, tema escuro e claro champagne,
// tira screenshots em ~/workspace/meu-salao-preview/fase8/ e FALHA (exit 1) se
// encontrar: overflow horizontal, elemento interativo cortado/fora da viewport,
// alvo tocável < 40px nas ações, contraste óbvio ilegível, campo sem label,
// botão sem nome acessível, img sem alt, role=img sem aria-label, gráfico pizza
// sem descrição textual, hambúrguer sem aria-expanded/controls, foco invisível
// ou navegação por teclado quebrada em login/menu/modal.
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const API_PORT = 18091, WEB_PORT = 14180, DB_PORT = 15442;
const BASE = `http://127.0.0.1:${API_PORT}/api`;
const SHOTS = new URL('../../meu-salao-preview/fase8/', import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(url, tries = 60) {
  for (let i = 0; i < tries; i++) { try { const r = await fetch(url); if (r.ok) return true; } catch {} await sleep(1000); }
  return false;
}
async function req(method, path, { token, body } = {}) {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await r.json(); } catch {}
  return { status: r.status, data };
}
const spDate = (off) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(Date.now() + off * 86400000));

const VIEWPORTS = [
  { id: 'mobile', width: 390, height: 844 },
  { id: 'tablet', width: 834, height: 1112 },
  { id: 'desktop', width: 1440, height: 1000 },
];

/* ---------------- checks executados dentro da página ---------------- */
function pageChecks() {
  const vw = window.innerWidth;
  const fails = [];
  const describe = (el) => {
    const name = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    return `<${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.') : ''}> "${name}"`;
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  const inScrollX = (el) => {
    let p = el.parentElement;
    while (p && p !== document.body) {
      const ox = getComputedStyle(p).overflowX;
      if (ox === 'auto' || ox === 'scroll' || ox === 'hidden') return true;
      p = p.parentElement;
    }
    return false;
  };

  // 1) overflow horizontal da página + elementos fora da viewport
  const docW = Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth || 0);
  if (docW > vw + 1) fails.push({ check: 'overflow-pagina', detail: `scrollWidth=${docW} > viewport=${vw}` });
  const offenders = [];
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('svg') || el.classList?.contains('login-orbs') || el.closest('.login-orbs')) continue;
    if (!visible(el) || inScrollX(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width >= vw && r.left <= 0) continue; // backdrop de tela cheia
    if (r.right > vw + 2 || r.left < -2) offenders.push(`${describe(el)} [${Math.round(r.left)}..${Math.round(r.right)}]`);
    if (offenders.length >= 6) break;
  }
  if (offenders.length) fails.push({ check: 'fora-da-viewport', detail: offenders.join(' | ') });

  // 2) alvos tocáveis + nome acessível + texto cortado em interativos
  const small = [], unnamed = [], clipped = [];
  const interactive = document.querySelectorAll('button, a[href], input, select, textarea, [role="button"], [role="tab"], [role="switch"]');
  for (const el of interactive) {
    if (el.closest('svg') || !visible(el)) continue;
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (type === 'hidden' || type === 'file') continue;
    const r = el.getBoundingClientRect();
    const isBackdrop = r.width >= vw * 0.9 && r.height >= window.innerHeight * 0.9;
    if (!isBackdrop && type !== 'checkbox' && type !== 'radio' && (r.height < 40 || r.width < 40)) {
      small.push(`${describe(el)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    if (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button') {
      const name = (el.getAttribute('aria-label') || el.textContent || '').trim();
      if (!name) unnamed.push(describe(el));
    }
    if ((el.tagName === 'BUTTON' || el.tagName === 'A') && el.scrollWidth > el.clientWidth + 4
      && !el.querySelector('.truncate') && getComputedStyle(el).overflowX !== 'visible') {
      clipped.push(`${describe(el)} scrollW=${el.scrollWidth} clientW=${el.clientWidth}`);
    }
  }
  if (small.length) fails.push({ check: 'alvo-tocavel<40px', detail: [...new Set(small)].slice(0, 8).join(' | ') });
  if (unnamed.length) fails.push({ check: 'botao-sem-nome', detail: [...new Set(unnamed)].slice(0, 6).join(' | ') });
  if (clipped.length) fails.push({ check: 'texto-cortado', detail: [...new Set(clipped)].slice(0, 6).join(' | ') });

  // 3) labels associados
  const unlabeled = [];
  for (const el of document.querySelectorAll('input, select, textarea')) {
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (type === 'hidden' || !visible(el)) continue;
    const ok = el.getAttribute('aria-label') || el.getAttribute('aria-labelledby')
      || (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)) || el.closest('label');
    if (!ok) unlabeled.push(describe(el));
  }
  if (unlabeled.length) fails.push({ check: 'campo-sem-label', detail: unlabeled.slice(0, 8).join(' | ') });

  // 4) img sem alt / role=img sem descrição
  const noAlt = [...document.querySelectorAll('img')].filter((i) => !i.hasAttribute('alt')).map(describe);
  if (noAlt.length) fails.push({ check: 'img-sem-alt', detail: noAlt.slice(0, 4).join(' | ') });
  const noDesc = [...document.querySelectorAll('[role="img"]')]
    .filter((e) => !(e.getAttribute('aria-label') || '').trim()).map(describe);
  if (noDesc.length) fails.push({ check: 'role-img-sem-aria-label', detail: noDesc.slice(0, 4).join(' | ') });

  // 5) contraste óbvio (texto vs fundo efetivo aproximado do glassmorphism)
  const parse = (s) => {
    const m = /rgba?\(([^)]+)\)/.exec(s || '');
    if (!m) return null;
    const parts = m[1].split(',').map((x) => parseFloat(x));
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  };
  const over = (fg, bg) => ({
    r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1,
  });
  const lum = ({ r, g, b }) => {
    const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const light = document.documentElement.dataset.theme === 'light';
  const base = light ? { r: 244, g: 238, b: 229, a: 1 } : { r: 20, g: 18, b: 16, a: 1 };
  const effBg = (el) => {
    const layers = [];
    let p = el;
    while (p && p !== document.documentElement) {
      const cs = getComputedStyle(p);
      const img = cs.backgroundImage;
      if (img && img !== 'none' && /gradient/.test(img)) {
        const colors = [...img.matchAll(/rgba?\([^)]+\)/g)].map((m) => parse(m[0])).filter(Boolean);
        if (colors.length) {
          // gradiente dourado de botão: usa a cor média das paradas opacas
          const opaque = colors.filter((c) => c.a > 0.85);
          if (opaque.length) {
            const avg = opaque.reduce((acc, c) => ({ r: acc.r + c.r / opaque.length, g: acc.g + c.g / opaque.length, b: acc.b + c.b / opaque.length, a: 1 }), { r: 0, g: 0, b: 0, a: 1 });
            layers.push(avg);
            break;
          }
        }
      }
      const bg = parse(cs.backgroundColor);
      if (bg && bg.a > 0) { layers.push(bg); if (bg.a >= 0.98) break; }
      p = p.parentElement;
    }
    let out = base;
    for (let i = layers.length - 1; i >= 0; i--) out = over(layers[i], out);
    return out;
  };
  const badContrast = [];
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('svg') || el.children.length > 0 || el.getAttribute('aria-hidden') === 'true') continue;
    const text = (el.textContent || '').trim();
    if (!text || !visible(el)) continue;
    const cs = getComputedStyle(el);
    if (parseFloat(cs.opacity) < 0.6 || el.closest('[disabled]') || el.disabled) continue;
    const fg = parse(cs.color);
    if (!fg || fg.a === 0) continue; // gold-text (gradiente) etc.
    const bg = effBg(el);
    const fgEff = fg.a < 1 ? over(fg, bg) : fg;
    const ratio = (Math.max(lum(fgEff), lum(bg)) + 0.05) / (Math.min(lum(fgEff), lum(bg)) + 0.05);
    const size = parseFloat(cs.fontSize);
    const bold = parseInt(cs.fontWeight, 10) >= 700;
    const need = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5;
    if (ratio < need) badContrast.push(`${describe(el)} ${ratio.toFixed(2)}:1 (precisa ${need}) ${size}px`);
  }
  if (badContrast.length) {
    fails.push({ check: 'contraste', detail: [...new Set(badContrast)].slice(0, 8).join(' | ') + (badContrast.length > 8 ? ` (+${badContrast.length - 8})` : '') });
  }

  return fails;
}

/* ---------------- seed + varredura ---------------- */
const db = await PGlite.create();
const server = new PGLiteSocketServer({ db, port: DB_PORT, host: '127.0.0.1' });
await server.start();
const env = {
  ...process.env,
  DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres?sslmode=disable`,
  AUTH_JWT_SECRET: 'segredo-teste-shots-fase8-com-mais-de-32-caracteres',
  SEED_ADMIN_NAME: 'Erides', SEED_ADMIN_EMAIL: 'admin@meusalao.test',
  SEED_ADMIN_PASSWORD: 'senha-admin-teste-123',
  PORT: String(API_PORT), PG_POOL_MAX: '1', NODE_ENV: 'development',
  AUTOMATION_WORKER_ENABLED: 'false',
};
const api = spawn('node', ['artifacts/api-server/dist/index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; api.stdout.on('data', (d) => (log += d)); api.stderr.on('data', (d) => (log += d));
let web, browser;
const results = []; // {screen, viewport, theme, fails[]}
const shots = [];
try {
  if (!(await waitFor(`${BASE}/healthz`))) throw new Error('api não subiu: ' + log.slice(-800));
  const tok = (await req('POST', '/auth/login', { body: { email: 'admin@meusalao.test', password: 'senha-admin-teste-123' } })).data.token;
  const openingHours = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [String(i), { start: '08:00', end: '20:00' }]));
  await req('PUT', '/admin/settings', { token: tok, body: { openingHours, autoConfirm: true } });
  await req('PUT', '/admin/automations/settings', { token: tok, body: { settings: {
    reminders: { enabled: true, before24h: true, sameDay: true, sameDayTime: '08:00', before2h: true },
    birthday: { enabled: true, time: '09:00' },
    birthdayDiscount: { enabled: true, kind: 'percentual', value: 20, serviceIds: [], windowDaysBefore: 0, windowDaysAfter: 7, maxUsesPerClient: 1 },
  } } });

  const mkService = async (name, priceCents, commissionPercent, durationMinutes = 60) =>
    (await req('POST', '/admin/services', { token: tok, body: { name, durationMinutes, priceCents, commissionPercent } })).data.id;
  const fibra = await mkService('Alongamento em fibra', 22000, 30, 120);
  const gel = await mkService('Manutenção em gel', 14000, 30);
  const mani = await mkService('Manicure clássica', 6000, 40);
  const pedi = await mkService('Pedicure', 7000, 40);
  const spa = await mkService('Spa dos pés', 9000, 35);
  const schedules = Array.from({ length: 7 }, (_, weekday) => ({ weekday, startTime: '08:00', endTime: '19:00', isActive: true }));
  const profA = (await req('POST', '/admin/professionals', { token: tok, body: { name: 'Mariana Souza', commissionPercent: 35, schedules, services: [{ serviceId: fibra }, { serviceId: gel }, { serviceId: mani }] } })).data.id;
  const profB = (await req('POST', '/admin/professionals', { token: tok, body: { name: 'Juliana Lima', commissionPercent: 35, schedules, services: [{ serviceId: pedi }, { serviceId: spa }, { serviceId: mani }] } })).data.id;

  const today = spDate(0), tomorrow = spDate(1);
  const names = ['Ana Beatriz', 'Camila Rocha', 'Fernanda Alves', 'Patrícia Gomes', 'Renata Dias', 'Larissa Melo'];
  const clients = [];
  for (const name of names) clients.push((await req('POST', '/admin/clients', { token: tok, body: { name } })).data.id);
  // concluídos de amanhã (criar no passado é recusado; período do mês inclui)
  const jobsDay = tomorrow.slice(0, 7) === today.slice(0, 7) ? tomorrow : today;
  const jobs = [[0, fibra, profA, '09:00'], [1, gel, profA, '11:00'], [2, mani, profB, '09:00'], [3, pedi, profB, '11:00'], [4, spa, profB, '14:00'], [5, fibra, profA, '14:00']];
  for (const [ci, svc, prof, time] of jobs) {
    const a = await req('POST', '/admin/appointments', { token: tok, body: { clientId: clients[ci], serviceId: svc, professionalId: prof, startsAt: `${jobsDay}T${time}:00-03:00`, status: 'confirmado', force: true } });
    if (!a.data?.id) console.log('seed job falhou', a.status, JSON.stringify(a.data).slice(0, 200));
    if (ci === 0) await req('POST', '/admin/financial/deposits', { token: tok, body: { appointmentId: a.data.id, amountCents: 5000, paymentMethod: 'pix' } });
    await req('POST', `/admin/appointments/${a.data.id}/status`, { token: tok, body: { status: 'em_andamento' } });
    await req('POST', `/admin/appointments/${a.data.id}/status`, { token: tok, body: { status: 'concluido' } });
  }
  // atendimento de HOJE em andamento -> agenda admin + modal finalizar/assinar
  const hojeAppt = await req('POST', '/admin/appointments', { token: tok, body: { clientId: clients[1], serviceId: gel, professionalId: profA, startsAt: `${today}T18:00:00-03:00`, status: 'confirmado', force: true } });
  // cancelado + falta no período (relatório por profissional honesto)
  const canc = await req('POST', '/admin/appointments', { token: tok, body: { clientId: clients[3], serviceId: mani, professionalId: profA, startsAt: `${today}T16:00:00-03:00`, status: 'confirmado', force: true } });
  await req('POST', `/admin/appointments/${canc.data.id}/status`, { token: tok, body: { status: 'cancelado', reason: 'Cliente remarcou' } });
  const falta = await req('POST', '/admin/appointments', { token: tok, body: { clientId: clients[4], serviceId: pedi, professionalId: profB, startsAt: `${today}T17:00:00-03:00`, status: 'confirmado', force: true } });
  await req('POST', `/admin/appointments/${falta.data.id}/status`, { token: tok, body: { status: 'nao_compareceu' } });
  await req('POST', `/admin/appointments/${hojeAppt.data.id}/status`, { token: tok, body: { status: 'em_andamento' } });
  await req('POST', '/admin/appointments', { token: tok, body: { clientId: clients[2], serviceId: mani, professionalId: profB, startsAt: `${today}T15:00:00-03:00`, status: 'confirmado', force: true } });

  const prod = await req('POST', '/admin/products', { token: tok, body: { name: 'Óleo de cutícula', priceCents: 3500, costCents: 1500, minStock: 2, initialStock: 12 } });
  await req('POST', `/admin/products/${prod.data.id}/sell`, { token: tok, body: { quantity: 3, paymentMethod: 'pix', clientId: clients[0] } });
  const mkTx = (body) => req('POST', '/admin/financial/transactions', { token: tok, body });
  await mkTx({ kind: 'despesa', category: 'Aluguel', description: 'Aluguel do salão', amountCents: 180000, paymentMethod: 'pix', status: 'pago' });
  await mkTx({ kind: 'despesa', category: 'Energia', description: 'Conta de energia', amountCents: 32000, paymentMethod: 'debito', status: 'pago' });
  await mkTx({ kind: 'despesa', category: 'Internet', description: 'Internet fibra', amountCents: 12990, paymentMethod: 'credito', status: 'pago' });
  await mkTx({ kind: 'despesa', category: 'Materiais', description: 'Géis e fibras', amountCents: 45600, paymentMethod: 'pix', status: 'pago' });
  await mkTx({ kind: 'despesa', category: 'Produtos', description: 'Reposição de esmaltes', amountCents: 28900, paymentMethod: 'dinheiro', status: 'pendente', dueDate: spDate(5) });
  await mkTx({ kind: 'receita', category: 'Outras receitas', description: 'Venda de kit presente', amountCents: 15000, paymentMethod: 'credito', status: 'recebido' });
  await mkTx({ kind: 'receita', category: 'Serviços', description: 'Pacote mensal — fiado', amountCents: 20000, status: 'pendente', dueDate: spDate(-2) });
  const comms = await req('GET', '/admin/financial/commissions?status=pendente', { token: tok });
  const commIds = (comms.data.items || []).slice(0, 3).map((c) => c.id);
  if (commIds.length) await req('POST', '/admin/financial/commissions/pay', { token: tok, body: { commissionIds: commIds, paymentMethod: 'pix' } });

  // cliente real registrada (painel/agendar/anamnese) + promoção + fila de automações
  const maria = await req('POST', '/auth/register', { body: { name: 'Maria Clara Souza', email: 'maria@teste.com', password: 'senha-maria-123', whatsapp: '11999990000', birthDate: `1995-${today.slice(5)}` } });
  const mariaTok = maria.data.token;
  const mariaClient = (await db.query(`select c.id from clients c join users u on u.id=c.user_id where u.email='maria@teste.com'`)).rows[0];
  await db.query(`insert into consents (client_id, kind, granted, granted_at) values ($1,'marketing',true,now())`, [mariaClient.id]);
  const promo = await req('POST', '/admin/promotions', { token: tok, body: { name: 'Semana da Fibra — 15% OFF', description: 'Alongamento em fibra com 15% de desconto nesta semana.', discountKind: 'percentual', discountValue: 15, serviceIds: [fibra], maxUses: 20, maxUsesPerClient: 1, isActive: true } });
  await req('POST', '/me/appointments', { token: mariaTok, body: { serviceId: fibra, professionalId: profA, startsAt: `${tomorrow}T16:00:00-03:00`, promotionId: promo.data.id } });
  await req('POST', '/admin/automations/run', { token: tok, body: { now: `${today}T09:00:00-03:00` } });
  const fotoMaria = 'data:image/jpeg;base64,' + readFileSync('docs/referencias-visuais/06-script-circulo-pincelado.jpg').toString('base64');
  const fotoAdmin = 'data:image/jpeg;base64,' + readFileSync('docs/referencias-visuais/04-monograma-dourado-preto-puro.jpg').toString('base64');
  // satisfação: Maria com atendimento concluído aguardando avaliação;
  // Camila avalia 5 estrelas autorizando publicação (painel admin).
  const mariaDone = await req('POST', '/admin/appointments', { token: tok, body: { clientId: mariaClient.id, serviceId: mani, professionalId: profB, startsAt: `${jobsDay}T10:00:00-03:00`, status: 'confirmado', force: true } });
  if (mariaDone.data?.id) {
    await req('POST', `/admin/appointments/${mariaDone.data.id}/status`, { token: tok, body: { status: 'em_andamento' } });
    await req('POST', `/admin/appointments/${mariaDone.data.id}/status`, { token: tok, body: { status: 'concluido' } });
  }
  const camila = await req('POST', '/auth/register', { body: { name: 'Camila Rocha', email: 'camila@teste.com', password: 'senha-camila-123', whatsapp: '11977770000' } });
  const camilaClient = (await db.query(`select c.id from clients c join users u on u.id=c.user_id where u.email='camila@teste.com'`)).rows[0];
  const camilaDone = await req('POST', '/admin/appointments', { token: tok, body: { clientId: camilaClient?.id, serviceId: fibra, professionalId: profA, startsAt: `${jobsDay}T12:00:00-03:00`, status: 'confirmado', force: true } });
  if (camilaDone.data?.id) {
    await req('POST', `/admin/appointments/${camilaDone.data.id}/status`, { token: tok, body: { status: 'em_andamento' } });
    await req('POST', `/admin/appointments/${camilaDone.data.id}/status`, { token: tok, body: { status: 'concluido' } });
    await req('PUT', '/me/consents', { token: camila.data.token, body: { consents: { divulgacao_foto: true, divulgacao_comentario: { granted: true, identity: 'name_photo' } } } });
    const review = await req('PUT', `/me/reviews/${camilaDone.data.id}`, { token: camila.data.token, body: { rating: 5, comment: 'Alongamento perfeito, durou o mês inteiro!', publishConsent: true, publishIdentity: 'name_photo' } });
    console.log('review seed:', review.status);
    const adminReviews = await req('GET', '/admin/reviews?period=mes', { token: tok });
    const firstReview = adminReviews.data?.items?.[0];
    if (firstReview?.id) await req('PATCH', `/admin/reviews/${firstReview.id}/publication`, { token: tok, body: { published: true } });
  }
  // galeria: trabalho publicado + aprovado (foto de referência do projeto)
  const galleryImg = 'data:image/jpeg;base64,' + readFileSync('docs/referencias-visuais/03-telas-app-preto-dourado-luminoso.jpg').toString('base64');
  const galleryItem = await req('POST', '/gallery', { token: tok, body: { serviceId: fibra, professionalId: profA, appointmentId: camilaDone.data?.id, clientId: camilaClient?.id, imageUrl: galleryImg, caption: 'Fibra almond com francesinha delicada', shape: 'Almond', color: 'Nude rosado', technique: 'Alongamento em fibra' } });
  console.log('gallery seed:', galleryItem.status, JSON.stringify(galleryItem.data).slice(0, 160));
  const galleryId = galleryItem.data?.id ?? galleryItem.data?.item?.id;
  if (galleryId) await req('PATCH', `/admin/gallery/${galleryId}/moderation`, { token: tok, body: { status: 'approved' } });
  const pkgMaoPe = await req('POST', '/admin/packages', { token: tok, body: { name: 'Mão + Pé do mês', description: 'Manicure toda semana e pedicure quinzenal.', priceCents: 22000, validityKind: 'mes_civil', items: [{ serviceId: mani, sessionsPerPeriod: 4 }, { serviceId: pedi, sessionsPerPeriod: 2 }], isActive: true, noShowConsumesSession: true } });
  await req('POST', '/admin/packages', { token: tok, body: { name: 'Só mão do mês', priceCents: 14000, validityKind: 'mes_civil', items: [{ serviceId: mani, sessionsPerPeriod: 4 }], isActive: true } });
  const pkgId = pkgMaoPe.data?.id ?? pkgMaoPe.data?.item?.id;
  let pkgContract = null;
  if (pkgId) {
    pkgContract = await req('POST', '/me/packages', { token: mariaTok, body: { packageId: pkgId } });
    const tx = (await db.query(`select financial_transaction_id as tx from client_packages order by id desc limit 1`)).rows[0];
    if (tx?.tx) {
      const settle = await req('POST', `/admin/financial/transactions/${tx.tx}/settle`, { token: tok, body: { amountCents: 22000, paymentMethod: 'pix' } });
      console.log('package settle:', settle.status);
    }
  }
  console.log('package seed:', pkgMaoPe.status, pkgContract?.status);
  const feePolicy = await req('PUT', '/admin/settings', { token: tok, body: { noShowFee: { enabled: true, kind: 'fixed', fixedCents: 3000, percent: 0, minNoticeHours: 12, appliesTo: ['no_show', 'late_cancel'] } } });
  console.log('cancellation fee policy seed:', feePolicy.status);
  console.log('debug professionals:', JSON.stringify((await req('GET', '/professionals')).data).slice(0, 300));
  const avatarMaria = await req('PATCH', '/me/profile', { token: mariaTok, body: { avatarUrl: fotoMaria } });
  const avatarAdmin = await req('PATCH', '/me/profile', { token: tok, body: { avatarUrl: fotoAdmin } });
  console.log('avatar seed:', avatarMaria.status, avatarAdmin.status);

  web = spawn('node', ['node_modules/vite/bin/vite.js', 'preview', '--port', String(WEB_PORT), '--host', '127.0.0.1'],
    { cwd: 'artifacts/meu-salao', env: { ...process.env, VITE_API_PROXY: `http://127.0.0.1:${API_PORT}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  if (!(await waitFor(`http://127.0.0.1:${WEB_PORT}/`))) throw new Error('web não subiu');
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/home/hatch/workspace/menu-test/chrome-linux/chrome', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', String(e).slice(0, 200)));

  const capture = async (screen, theme, { scrollTo = null, extraChecks = null } = {}) => {
    for (const vp of VIEWPORTS) {
      await page.setViewport({ width: vp.width, height: vp.height });
      await sleep(650);
      if (scrollTo !== null) { await page.evaluate((y) => window.scrollTo(0, y), scrollTo); await sleep(500); }
      else await page.evaluate(() => window.scrollTo(0, 0));
      const name = `${screen}-${vp.id}-${theme}.png`;
      await page.screenshot({ path: SHOTS + name });
      shots.push(name);
      const fails = await page.evaluate(pageChecks);
      if (extraChecks) fails.push(...(await extraChecks(vp)));
      results.push({ screen, viewport: vp.id, theme, fails });
      console.log(`${fails.length ? 'FAIL' : ' ok '} ${screen} ${vp.id} ${theme}${fails.length ? ' :: ' + fails.map((f) => f.check).join(', ') : ''}`);
    }
    await page.evaluate(() => window.scrollTo(0, 0));
  };
  const openMenuItem = async (label) => {
    await page.setViewport({ width: 1440, height: 1000 });
    await page.evaluate(() => document.querySelector('button[aria-label="Abrir menu"]')?.click());
    await sleep(600);
    const clicked = await page.evaluate((text) => {
      const b = [...document.querySelectorAll('nav button')].find((x) => (x.textContent || '').trim().startsWith(text));
      b?.click(); return Boolean(b);
    }, label);
    if (!clicked) throw new Error(`menu item não encontrado: ${label}`);
    await sleep(1800);
  };
  const loginUI = async (email, password) => {
    await page.setViewport({ width: 1440, height: 1000 });
    await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle2', timeout: 60000 });
    await sleep(700);
    const inputs = await page.$$('input');
    await inputs[0].type(email);
    await inputs[1].type(password);
    await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /entrar/i.test(b.textContent || ''))?.click());
    await sleep(2600);
  };
  const logoutUI = async () => {
    await page.evaluate(() => localStorage.clear());
    await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle2', timeout: 60000 });
    await sleep(900);
  };

  /* ===== tema escuro (padrão Black & Gold) ===== */
  await page.setViewport({ width: 1440, height: 1000 });
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle2', timeout: 60000 });
  await sleep(900);

  // teclado no login: Tab alcança e-mail, senha e Entrar, com foco visível
  const kbLogin = [];
  await page.evaluate(() => document.body.focus());
  const seen = [];
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab');
    await sleep(150);
    seen.push(await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const cs = getComputedStyle(el);
      return {
        desc: el.id || el.getAttribute('aria-label') || (el.textContent || '').trim().slice(0, 30),
        outline: `${cs.outlineStyle} ${cs.outlineWidth}`, shadow: cs.boxShadow !== 'none',
      };
    }));
  }
  const seq = seen.filter(Boolean);
  if (!seq.some((s) => s.desc === 'auth-email') || !seq.some((s) => s.desc === 'auth-password')
    || !seq.some((s) => /entrar/i.test(s.desc))) {
    kbLogin.push({ check: 'teclado-login', detail: 'Tab não alcançou e-mail/senha/Entrar: ' + seq.map((s) => s.desc).join(' > ') });
  }
  const invisible = seq.filter((s) => (s.outline.startsWith('none') || s.outline.endsWith(' 0px')) && !s.shadow);
  if (invisible.length) kbLogin.push({ check: 'foco-invisivel-login', detail: invisible.map((s) => s.desc).join(', ') });
  results.push({ screen: 'login-teclado', viewport: 'desktop', theme: 'escuro', fails: kbLogin });
  console.log(`${kbLogin.length ? 'FAIL' : ' ok '} login-teclado desktop escuro`);

  await capture('login', 'escuro');

  // cadastro novo -> passo de foto de perfil (sem bloquear, com pular)
  const fotoFails = [];
  await page.setViewport({ width: 390, height: 844 });
  await page.goto(`http://127.0.0.1:${WEB_PORT}/`, { waitUntil: 'networkidle2', timeout: 60000 });
  await sleep(800);
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /cadastre-se/i.test(b.textContent || ''))?.click());
  await sleep(600);
  await page.type('#auth-name', 'Beatriz Nova');
  await page.type('#auth-email', 'beatriz@teste.com');
  await page.type('#auth-password', 'senha-beatriz-123');
  await page.type('#auth-confirm', 'senha-beatriz-123');
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /criar minha conta/i.test(b.textContent || ''))?.click());
  await sleep(3000);
  const promptVisible = await page.evaluate(() => Boolean(document.querySelector('[role="dialog"][aria-label="Sua foto de perfil"]')));
  if (!promptVisible) fotoFails.push({ check: 'foto-passo-aparece', detail: 'passo de foto não apareceu após cadastro sem foto' });
  await capture('foto-passo-cadastro', 'escuro');
  const fileInput = await page.$('input[type="file"][aria-label="Escolher foto da galeria"]');
  if (!fileInput) fotoFails.push({ check: 'foto-input-galeria', detail: 'input de galeria não encontrado' });
  else {
    await fileInput.uploadFile('docs/referencias-visuais/06-script-circulo-pincelado.jpg');
    await sleep(1200);
    await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /salvar minha foto/i.test(b.textContent || ''))?.click());
    await sleep(2200);
    const afterSave = await page.evaluate(() => ({
      prompt: Boolean(document.querySelector('[role="dialog"][aria-label="Sua foto de perfil"]')),
      headerImg: Boolean(document.querySelector('header img[alt^="Foto de"]')),
    }));
    if (afterSave.prompt) fotoFails.push({ check: 'foto-salva-fecha', detail: 'passo não fechou após salvar foto' });
    if (!afterSave.headerImg) fotoFails.push({ check: 'foto-cabecalho', detail: 'avatar com foto não apareceu no cabeçalho' });
    await page.reload({ waitUntil: 'networkidle2' });
    await sleep(1800);
    const promptAgain = await page.evaluate(() => Boolean(document.querySelector('[role="dialog"][aria-label="Sua foto de perfil"]')));
    if (promptAgain) fotoFails.push({ check: 'foto-nao-repete', detail: 'passo repetiu após foto salva' });
  }
  results.push({ screen: 'foto-passo-fluxo', viewport: 'mobile', theme: 'escuro', fails: fotoFails });
  console.log(`${fotoFails.length ? 'FAIL' : ' ok '} foto-passo-fluxo mobile escuro`);
  await logoutUI();

  // cliente
  await loginUI('maria@teste.com', 'senha-maria-123');
  await capture('painel-cliente', 'escuro');

  // teclado no menu (mobile): hambúrguer -> Enter abre, foco entra, Esc fecha e devolve o foco
  await page.setViewport({ width: 390, height: 844 });
  await sleep(500);
  const kbMenu = [];
  const burger = await page.evaluate(() => {
    const b = document.querySelector('button[aria-label="Abrir menu"]');
    return b ? { expanded: b.getAttribute('aria-expanded'), controls: b.getAttribute('aria-controls') } : null;
  });
  if (!burger || burger.expanded === null) kbMenu.push({ check: 'hamburger-aria-expanded', detail: JSON.stringify(burger) });
  if (!burger?.controls) kbMenu.push({ check: 'hamburger-aria-controls', detail: 'sem aria-controls' });
  await page.focus('button[aria-label="Abrir menu"]');
  await page.keyboard.press('Enter');
  await sleep(700);
  const menuState = await page.evaluate(() => {
    const b = document.querySelector('button[aria-label="Abrir menu"]');
    const dlg = document.querySelector('[role="dialog"][aria-label="Menu principal"]');
    return {
      expanded: b?.getAttribute('aria-expanded'),
      controlsTarget: b?.getAttribute('aria-controls') ? Boolean(document.getElementById(b.getAttribute('aria-controls'))) : false,
      open: Boolean(dlg),
      focusInside: dlg ? dlg.contains(document.activeElement) : false,
      navLabel: dlg?.querySelector('nav')?.getAttribute('aria-label') || null,
    };
  });
  if (!menuState.open || menuState.expanded !== 'true') kbMenu.push({ check: 'menu-abre-teclado', detail: JSON.stringify(menuState) });
  if (burger?.controls && !menuState.controlsTarget) kbMenu.push({ check: 'hamburger-aria-controls-alvo', detail: 'aria-controls aponta para id inexistente com menu aberto' });
  if (!menuState.focusInside) kbMenu.push({ check: 'menu-foco-entra', detail: 'foco não entrou no menu ao abrir' });
  await page.screenshot({ path: SHOTS + 'menu-mobile-escuro.png' }); shots.push('menu-mobile-escuro.png');
  const menuFails = await page.evaluate(pageChecks);
  results.push({ screen: 'menu-aberto', viewport: 'mobile', theme: 'escuro', fails: menuFails });
  console.log(`${menuFails.length ? 'FAIL' : ' ok '} menu-aberto mobile escuro`);
  await page.keyboard.press('Escape');
  await sleep(500);
  const afterEsc = await page.evaluate(() => ({
    open: Boolean(document.querySelector('[role="dialog"][aria-label="Menu principal"]')),
    focusBack: document.activeElement?.getAttribute('aria-label') === 'Abrir menu',
  }));
  if (afterEsc.open) kbMenu.push({ check: 'menu-esc-fecha', detail: 'Escape não fechou o menu' });
  if (!afterEsc.open && !afterEsc.focusBack) kbMenu.push({ check: 'menu-foco-devolve', detail: 'foco não voltou ao hambúrguer' });
  results.push({ screen: 'menu-teclado', viewport: 'mobile', theme: 'escuro', fails: kbMenu });
  console.log(`${kbMenu.length ? 'FAIL' : ' ok '} menu-teclado mobile escuro${kbMenu.length ? ' :: ' + kbMenu.map((f) => f.check).join(', ') : ''}`);

  await openMenuItem('Agendar horário');
  await capture('agendar', 'escuro');
  // revisão: autorizações (nunca respondeu) + pacote vinculado + taxa
  await page.setViewport({ width: 390, height: 844 });
  await page.evaluate(() => [...document.querySelectorAll('button')]
    .find((b) => /^Manicure clássica/.test((b.textContent || '').trim()))?.click());
  await sleep(900);
  await page.evaluate(() => [...document.querySelectorAll('button')]
    .find((b) => /Mariana Souza/.test(b.textContent || ''))?.click());
  await sleep(1800);
  // amanhã no calendário (hoje pode não ter mais horários)
  await page.evaluate(() => {
    const days = [...document.querySelectorAll('button')]
      .filter((b) => /^\d{1,2}$/.test((b.textContent || '').trim()) && !b.disabled);
    const todayNum = new Date().getDate();
    (days.find((b) => Number(b.textContent.trim()) === todayNum + 1) || days[days.length - 1])?.click();
  });
  await sleep(1800);
  await page.evaluate(() => {
    const slot = [...document.querySelectorAll('button')]
      .find((b) => /^\d{2}:\d{2}$/.test((b.textContent || '').trim()) && !b.disabled);
    slot?.click();
  });
  await sleep(600);
  await page.evaluate(() => [...document.querySelectorAll('button')]
    .find((b) => /revisar e confirmar/i.test(b.textContent || ''))?.click());
  await sleep(1500);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await sleep(500);
  await capture('agendar-revisao', 'escuro', {
    extraChecks: async () => page.evaluate(() => {
      const fails = [];
      const text = document.body.innerText;
      if (!/Suas autorizações/.test(text)) fails.push({ check: 'agendar-autorizacoes', detail: 'etapa de autorizações ausente na revisão' });
      if (!/Recusar não impede/.test(text)) fails.push({ check: 'agendar-autorizacoes-texto', detail: 'texto de recusa sem bloqueio ausente' });
      if (!/Vinculado ao seu pacote/.test(text)) fails.push({ check: 'agendar-pacote', detail: 'aviso de pacote vinculado ausente' });
      if (!/débito|debitada ao concluir/.test(text)) fails.push({ check: 'agendar-pacote-debito', detail: 'débito na conclusão não explicado' });
      if (!/Política de cancelamento/.test(text) || !/30,00/.test(text)) {
        fails.push({ check: 'agendar-taxa', detail: 'aviso de taxa R$ 30 ausente na revisão' });
      }
      return fails;
    }),
  });
  await openMenuItem('Minha anamnese');
  await capture('anamnese', 'escuro');

  // notificações: promoção publicada + limpar (mesma página p/ cliente/admin)
  await openMenuItem('Notificações');
  const notifChecks = async () => page.evaluate(() => {
    const fails = [];
    const text = document.body.innerText;
    if (!/promoção nova/i.test(text)) fails.push({ check: 'notif-promocao', detail: 'notificação de promoção não aparece na lista' });
    for (const label of ['Marcar todas como lidas', 'Limpar lidas', 'Limpar todas']) {
      const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').includes(label));
      if (!b) fails.push({ check: 'notif-botao-limpar', detail: `botão "${label}" ausente` });
    }
    const bell = document.querySelector('button[aria-label^="Notificações"]');
    if (!/não lidas/.test(bell?.getAttribute('aria-label') || '')) {
      fails.push({ check: 'notif-sino-contador', detail: 'sino sem contador de não lidas: ' + bell?.getAttribute('aria-label') });
    }
    return fails;
  });
  await capture('notificacoes-cliente', 'escuro', { extraChecks: notifChecks });
  const clearFails = [];
  await page.setViewport({ width: 1440, height: 1000 });
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /marcar todas como lidas/i.test(b.textContent || ''))?.click());
  await sleep(1800);
  let stateText = await page.evaluate(() => document.body.innerText);
  if (!/marcada/.test(stateText)) clearFails.push({ check: 'notif-marcar-todas', detail: 'sem feedback ao marcar todas como lidas' });
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'Limpar lidas')?.click());
  await sleep(1800);
  stateText = await page.evaluate(() => document.body.innerText);
  if (!/removida/.test(stateText)) clearFails.push({ check: 'notif-limpar-lidas', detail: 'sem feedback com quantidade removida' });
  const bellAfter = await page.evaluate(() => document.querySelector('button[aria-label^="Notificações"]')?.getAttribute('aria-label'));
  if (/não lidas/.test(bellAfter || '')) clearFails.push({ check: 'notif-sino-zera', detail: 'sino continuou com não lidas: ' + bellAfter });
  results.push({ screen: 'notificacoes-limpar-fluxo', viewport: 'desktop', theme: 'escuro', fails: clearFails });
  console.log(`${clearFails.length ? 'FAIL' : ' ok '} notificacoes-limpar-fluxo desktop escuro`);

  await openMenuItem('Configurações');
  await capture('configuracoes-privacidade', 'escuro', {
    extraChecks: async () => page.evaluate(() => {
      const fails = [];
      const text = document.body.innerText;
      if (!/baixar meus dados/i.test(text)) fails.push({ check: 'lgpd-export-ui', detail: 'botão de exportar dados ausente' });
      if (!/excluir minha conta/i.test(text)) fails.push({ check: 'lgpd-delete-ui', detail: 'exclusão de conta ausente' });
      return fails;
    }),
  });

  await openMenuItem('Avaliar atendimento');
  await page.setViewport({ width: 390, height: 844 });
  await sleep(600);
  await page.evaluate(() => document.querySelector('button[aria-label="5 estrelas"]')?.click());
  await sleep(400);
  await capture('avaliar-cliente', 'escuro', {
    extraChecks: async () => page.evaluate(() => {
      const fails = [];
      if (!document.querySelector('[role="radiogroup"][aria-label*="estrelas"]')) {
        fails.push({ check: 'avaliar-estrelas', detail: 'radiogroup de estrelas ausente' });
      }
      if (!/não será divulgado|autorizou divulgar/i.test(document.body.innerText)) {
        fails.push({ check: 'avaliar-consentimento', detail: 'estado vigente da autorização ausente' });
      }
      if (/autorizo publicar/i.test(document.body.innerText)) {
        fails.push({ check: 'avaliar-repergunta', detail: 'avaliação reperguntou autorização' });
      }
      return fails;
    }),
  });

  await openMenuItem('Galeria');
  await capture('galeria-cliente', 'escuro', {
    extraChecks: async () => page.evaluate(() => {
      const fails = [];
      const text = document.body.innerText;
      if (!/agendar este serviço/i.test(text)) fails.push({ check: 'galeria-agendar', detail: 'botão Agendar este serviço ausente (feed vazio?)' });
      if (!document.querySelector('button[aria-label*="urtir este trabalho"]')) {
        fails.push({ check: 'galeria-curtir', detail: 'botão de curtir ausente' });
      }
      if (!/Mariana Souza/.test(text)) fails.push({ check: 'galeria-profissional', detail: 'nome da profissional ausente' });
      if (!/avaliaç(ão|ões) da profissional/.test(text)) fails.push({ check: 'galeria-media', detail: 'média da profissional ausente' });
      if (!/Alongamento perfeito/.test(text)) fails.push({ check: 'galeria-review', detail: 'comentário autorizado ausente' });
      if (!/Camila Rocha/.test(text)) fails.push({ check: 'galeria-review-autora', detail: 'autora do comentário ausente' });
      return fails;
    }),
  });

  await openMenuItem('Pacotes');
  await capture('pacotes-cliente', 'escuro', {
    extraChecks: async () => page.evaluate(() => {
      const fails = [];
      const text = document.body.innerText;
      if (!/Meu pacote/.test(text)) fails.push({ check: 'pacotes-meu', detail: 'seção Meu pacote ausente' });
      if (!/restam \d+/.test(text)) fails.push({ check: 'pacotes-saldo', detail: 'sessões restantes ausentes' });
      if (!/Mão \+ Pé do mês/.test(text)) fails.push({ check: 'pacotes-nome', detail: 'pacote contratado ausente' });
      return fails;
    }),
  });

  await openMenuItem('Meu perfil');
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await sleep(500);
  await capture('autorizacoes-perfil', 'escuro', {
    extraChecks: async () => page.evaluate(() => {
      const fails = [];
      const text = document.body.innerText;
      if (!/Minhas autorizações/.test(text)) fails.push({ check: 'autorizacoes-secao', detail: 'seção Minhas autorizações ausente' });
      const switches = [...document.querySelectorAll('[role="switch"]')].length;
      if (switches < 4) fails.push({ check: 'autorizacoes-toggles', detail: 'switches de autorização: ' + switches });
      return fails;
    }),
  });

  // admin
  await logoutUI();
  await loginUI('admin@meusalao.test', 'senha-admin-teste-123');
  await openMenuItem('Agenda geral');
  await capture('agenda-admin', 'escuro');

  // finalizar/assinar (modal a partir da agenda de hoje)
  const finalizeFails = [];
  await page.setViewport({ width: 1440, height: 1000 });
  const opened = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').includes('Finalizar e assinar'));
    b?.click(); return Boolean(b);
  });
  await sleep(1600);
  if (!opened) finalizeFails.push({ check: 'finalizar-acessivel', detail: 'botão "Finalizar e assinar" não encontrado na agenda de hoje' });
  else {
    const modalState = await page.evaluate(() => {
      const dlg = document.querySelector('[role="dialog"]');
      return { open: Boolean(dlg), label: dlg?.getAttribute('aria-label'), focusInside: dlg ? dlg.contains(document.activeElement) : false };
    });
    if (!modalState.open) finalizeFails.push({ check: 'finalizar-modal', detail: 'modal não abriu' });
    if (modalState.open && !modalState.focusInside) finalizeFails.push({ check: 'modal-foco-entra', detail: 'foco não entrou no modal' });
    await capture('finalizar-assinatura', 'escuro');
    await page.keyboard.press('Escape');
    await sleep(500);
    const closed = await page.evaluate(() => !document.querySelector('[role="dialog"]'));
    if (!closed) finalizeFails.push({ check: 'modal-esc-fecha', detail: 'Escape não fechou o modal' });
  }
  results.push({ screen: 'finalizar-teclado', viewport: 'desktop', theme: 'escuro', fails: finalizeFails });
  console.log(`${finalizeFails.length ? 'FAIL' : ' ok '} finalizar-teclado desktop escuro`);

  await openMenuItem('Financeiro');
  await capture('financeiro', 'escuro');
  const pieChecks = async () => page.evaluate(() => {
    const fails = [];
    const charts = [...document.querySelectorAll('svg[role="img"], svg[role="group"]')];
    const withValues = charts.filter((c) => /R\$/.test(c.getAttribute('aria-label') || ''));
    if (charts.length < 2) fails.push({ check: 'pizzas-presentes', detail: `só ${charts.length} gráfico(s) pizza/rosca no financeiro` });
    if (withValues.length < charts.length) fails.push({ check: 'pizza-aria-valores', detail: `${charts.length - withValues.length} gráfico(s) sem valores R$ no aria-label` });
    const legend = [...document.querySelectorAll('ul[aria-label^="Legenda"] button')];
    const legendOk = legend.filter((b) => /R\$/.test(b.textContent || '') && /%/.test(b.textContent || ''));
    if (!legend.length || legendOk.length < legend.length) {
      fails.push({ check: 'pizza-legenda-textual', detail: `legenda ${legendOk.length}/${legend.length} com valor+percentual` });
    }
    return fails;
  });
  await capture('financeiro-pizzas', 'escuro', { scrollTo: 1100, extraChecks: pieChecks });

  await openMenuItem('Mensagens automáticas');
  await capture('automacoes', 'escuro', {
    extraChecks: async () => page.evaluate(() => {
      const fails = [];
      if (!/limpeza de notificações/i.test(document.body.innerText)) {
        fails.push({ check: 'retencao-ui', detail: 'controle de retenção de notificações ausente em Automações' });
      }
      return fails;
    }),
  });

  // relatório por profissional: comparativo da empresa (Relatórios)
  await openMenuItem('Relatórios');
  const teamChecks = async () => page.evaluate(() => {
    const fails = [];
    const text = document.body.innerText;
    if (!/desempenho da equipe/i.test(text)) fails.push({ check: 'equipe-presente', detail: 'seção Desempenho da equipe ausente' });
    if (!/mariana souza/i.test(text) || !/juliana lima/i.test(text)) {
      fails.push({ check: 'equipe-profissionais', detail: 'profissionais semeadas não aparecem no comparativo' });
    }
    if (!/clientes únicas/i.test(text)) fails.push({ check: 'equipe-clientes-unicas', detail: 'clientes únicas ausente' });
    return fails;
  });
  await capture('relatorios-equipe', 'escuro', { extraChecks: teamChecks });
  const rankFails = [];
  await page.setViewport({ width: 1440, height: 1000 });
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'Faturamento')?.click());
  await sleep(700);
  const rankPressed = await page.evaluate(() =>
    [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'Faturamento')?.getAttribute('aria-pressed'));
  if (rankPressed !== 'true') rankFails.push({ check: 'equipe-ranking', detail: 'seletor de ranking não marcou Faturamento' });
  results.push({ screen: 'relatorios-equipe-ranking', viewport: 'desktop', theme: 'escuro', fails: rankFails });
  console.log(`${rankFails.length ? 'FAIL' : ' ok '} relatorios-equipe-ranking desktop escuro`);

  // ficha da profissional (aba Desempenho com pizzas)
  await openMenuItem('Profissionais');
  const fichaFails = [];
  await page.evaluate(() => document.querySelector('button[aria-label^="Ver desempenho de Mariana"]')?.click());
  await sleep(2200);
  const fichaText = await page.evaluate(() => document.body.innerText);
  if (!/serviços mais realizados/i.test(fichaText)) fichaFails.push({ check: 'ficha-top-servicos', detail: 'serviços mais realizados ausente na ficha' });
  if (!/formas de pagamento/i.test(fichaText)) fichaFails.push({ check: 'ficha-pizza-pagamento', detail: 'pizza de formas de pagamento ausente' });
  await capture('ficha-profissional', 'escuro', { extraChecks: pieChecks });
  await page.keyboard.press('Escape');
  await sleep(600);
  results.push({ screen: 'ficha-profissional-fluxo', viewport: 'desktop', theme: 'escuro', fails: fichaFails });
  console.log(`${fichaFails.length ? 'FAIL' : ' ok '} ficha-profissional-fluxo desktop escuro`);

  // backup admin
  await openMenuItem('Backup');
  await capture('backup-admin', 'escuro', {
    extraChecks: async () => page.evaluate(() => {
      const fails = [];
      const text = document.body.innerText;
      if (!/baixar backup completo/i.test(text)) fails.push({ check: 'backup-download-ui', detail: 'botão de baixar backup ausente' });
      if (!/banco novo e vazio/i.test(text)) fails.push({ check: 'backup-restore-aviso', detail: 'aviso de restauração só em banco vazio ausente' });
      return fails;
    }),
  });

  // publicar promoção pela UI -> resumo real do aviso (announcement)
  await openMenuItem('Promoções');
  const promoFails = [];
  await page.setViewport({ width: 1440, height: 1000 });
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /nova promoção/i.test(b.textContent || ''))?.click());
  await sleep(900);
  const promoInputs = await page.$$('input');
  // título é o primeiro campo de texto do modal
  await page.evaluate(() => {
    const setVal = (el, v) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const inputs = [...document.querySelectorAll('[role="dialog"] input')];
    const title = inputs.find((i) => /semana do cabelo/i.test(i.placeholder || ''));
    if (title) setVal(title, 'Semana da Fibra — aviso imediato');
    const percent = inputs.find((i) => /ex\.: 20/i.test(i.placeholder || ''));
    if (percent) setVal(percent, '15');
  });
  await sleep(400);
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /salvar promoção/i.test(b.textContent || ''))?.click());
  await sleep(2800);
  const summaryText = await page.evaluate(() => document.body.innerText);
  if (!/aviso da promoção/i.test(summaryText)) promoFails.push({ check: 'promo-resumo', detail: 'resumo não apareceu; tela: ' + summaryText.replace(/\s+/g, ' ').slice(0, 400) });
  if (!/notificação\(ões\) criada\(s\) no app/i.test(summaryText)) promoFails.push({ check: 'promo-resumo-app', detail: 'resumo sem contagem de notificações no app' });
  if (!/whatsapp/i.test(summaryText) || !/enfileirada/i.test(summaryText)) {
    promoFails.push({ check: 'promo-resumo-whatsapp', detail: 'resumo sem WhatsApp enfileirado/aguardando' });
  }
  await capture('promocoes-admin-resumo', 'escuro');
  results.push({ screen: 'promocoes-resumo-fluxo', viewport: 'desktop', theme: 'escuro', fails: promoFails });
  console.log(`${promoFails.length ? 'FAIL' : ' ok '} promocoes-resumo-fluxo desktop escuro`);

  await openMenuItem('Serviços');
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await sleep(600);
  await capture('pacotes-admin', 'escuro', {
    extraChecks: async () => page.evaluate(() => {
      const fails = [];
      const text = document.body.innerText;
      if (!/Pacotes vendidos/.test(text)) fails.push({ check: 'pacotes-vendidos', detail: 'lista de vendidos ausente' });
      if (!/Mão \+ Pé do mês/.test(text)) fails.push({ check: 'pacotes-modelo', detail: 'modelo de pacote ausente' });
      if (!/Maria Clara/.test(text)) fails.push({ check: 'pacotes-compradora', detail: 'compradora ausente nos vendidos' });
      return fails;
    }),
  });

  await openMenuItem('Satisfação');
  await capture('satisfacao-admin', 'escuro', {
    extraChecks: async () => page.evaluate(() => {
      const fails = [];
      const text = document.body.innerText;
      if (!/distribuição das notas/i.test(text)) fails.push({ check: 'satisfacao-distribuicao', detail: 'distribuição ausente' });
      if (!/camila/i.test(text)) fails.push({ check: 'satisfacao-avaliacao', detail: 'avaliação semeada não aparece' });
      return fails;
    }),
  });

  // importar contatos: .vcf com duplicado/conflito/inválido + multisseleção
  writeFileSync('/tmp/contatos-fase8.vcf', [
    'BEGIN:VCARD', 'VERSION:3.0', 'FN:Maria Clara Souza', 'TEL;TYPE=CELL:+55 11 99999-0000',
    'EMAIL:maria@teste.com', 'END:VCARD',
    'BEGIN:VCARD', 'VERSION:3.0', 'FN:Helena Prado', 'TEL;TYPE=CELL:+55 11 96666-1234',
    'EMAIL:helena@teste.com', 'END:VCARD',
    'BEGIN:VCARD', 'VERSION:3.0', 'FN:Conflito Email', 'TEL;TYPE=CELL:+55 11 95555-0000',
    'EMAIL:maria@teste.com', 'END:VCARD',
    'BEGIN:VCARD', 'VERSION:3.0', 'FN:Sem Telefone', 'END:VCARD', '',
  ].join('\r\n'));
  await openMenuItem('Clientes');
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /importar contatos/i.test(b.textContent || ''))?.click());
  await sleep(1200);
  const vcfInput = await page.$('input[type="file"][accept*="vcf"]');
  const importFails = [];
  if (!vcfInput) importFails.push({ check: 'importar-input-vcf', detail: 'input .vcf ausente' });
  else {
    await vcfInput.uploadFile('/tmp/contatos-fase8.vcf');
    await sleep(2500);
    const previewText = await page.evaluate(() => document.body.innerText);
    if (!/confira quem entra/i.test(previewText)) importFails.push({ check: 'importar-preview', detail: 'pré-visualização não apareceu: ' + previewText.replace(/\s+/g, ' ').slice(0, 300) });
    if (!/selecionado/i.test(previewText)) importFails.push({ check: 'importar-contador', detail: 'contador de selecionados ausente' });
    await capture('importar-contatos-preview', 'escuro');
    // exercita: desmarcar todos -> selecionar um só -> selecionar todos
    await page.setViewport({ width: 1440, height: 1000 });
    await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'Desmarcar todos')?.click());
    await sleep(400);
    let counter = await page.evaluate(() => document.body.innerText.match(/(\d+) de (\d+) selecionado/)?.[0] ?? '');
    if (!counter.startsWith('0 de')) importFails.push({ check: 'importar-desmarcar-todos', detail: 'contador após desmarcar: ' + counter });
    await page.evaluate(() => document.querySelector('input[type="checkbox"][aria-label*="Helena"]')?.click());
    await sleep(400);
    counter = await page.evaluate(() => document.body.innerText.match(/(\d+) de (\d+) selecionado/)?.[0] ?? '');
    if (!counter.startsWith('1 de')) importFails.push({ check: 'importar-um-so', detail: 'contador com um selecionado: ' + counter });
    const importBtn = await page.evaluate(() =>
      [...document.querySelectorAll('button')].find((b) => /importar 1 contato/i.test(b.textContent || ''))?.textContent?.trim());
    if (!importBtn) importFails.push({ check: 'importar-botao-quantidade', detail: 'botão não mostra quantidade 1' });
    await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'Selecionar todos')?.click());
    await sleep(400);
    counter = await page.evaluate(() => document.body.innerText.match(/(\d+) de (\d+) selecionado/)?.[0] ?? '');
    const [sel, totalSel] = counter.match(/(\d+) de (\d+)/)?.slice(1).map(Number) ?? [0, 0];
    if (!totalSel || sel !== totalSel) importFails.push({ check: 'importar-selecionar-todos', detail: 'contador selecionar todos: ' + counter });
    // importa só a Helena (um a um) para conferir o relatório
    await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'Desmarcar todos')?.click());
    await sleep(300);
    await page.evaluate(() => document.querySelector('input[type="checkbox"][aria-label*="Helena"]')?.click());
    await sleep(300);
    await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /importar 1 contato/i.test(b.textContent || ''))?.click());
    await sleep(2500);
    const resultText = await page.evaluate(() => document.body.innerText);
    if (!/importação concluída/i.test(resultText)) importFails.push({ check: 'importar-relatorio', detail: 'relatório final ausente: ' + resultText.replace(/\s+/g, ' ').slice(0, 300) });
  }
  results.push({ screen: 'importar-contatos-fluxo', viewport: 'desktop', theme: 'escuro', fails: importFails });
  console.log(`${importFails.length ? 'FAIL' : ' ok '} importar-contatos-fluxo desktop escuro`);

  await openMenuItem('Galeria');
  await capture('galeria-admin', 'escuro', {
    scrollTo: 900,
    extraChecks: async () => page.evaluate(() => {
      const fails = [];
      const text = document.body.innerText;
      if (!/publicar trabalho/i.test(text)) fails.push({ check: 'galeria-publicar', detail: 'formulário de publicar ausente p/ admin' });
      if (!/moderação/i.test(text)) fails.push({ check: 'galeria-moderacao', detail: 'moderação ausente p/ admin' });
      return fails;
    }),
  });

  /* ===== tema claro champagne (telas representativas) ===== */
  const LIGHT = { mode: 'light', wallpaper: 'champagne', accent: '#c5a15b', font: 'sistema', fontSize: 16, glassOpacity: 0.45, blur: 18, radius: 20 };
  await req('PUT', '/me/preferences', { token: tok, body: { theme: LIGHT } });
  await req('PUT', '/me/preferences', { token: mariaTok, body: { theme: LIGHT } });
  await page.reload({ waitUntil: 'networkidle2' });
  await sleep(1800);
  await openMenuItem('Relatórios');
  await capture('relatorios-equipe', 'claro', { extraChecks: teamChecks });
  await openMenuItem('Financeiro');
  await capture('financeiro', 'claro');
  await capture('financeiro-pizzas', 'claro', { scrollTo: 1100, extraChecks: pieChecks });

  await logoutUI();
  await loginUI('maria@teste.com', 'senha-maria-123');
  await capture('painel-cliente', 'claro');
  await openMenuItem('Agendar horário');
  await capture('agendar', 'claro');

  // login claro: tema oficial do salão em champagne
  await req('PUT', '/admin/theme', { token: tok, body: { theme: LIGHT } });
  await logoutUI();
  await capture('login', 'claro');
  await req('POST', '/admin/theme/reset', { token: tok, body: {} });

  /* ===== contratos da API (sem inventar número: resposta real) ===== */
  const apiFails = [];
  const expect = (cond, check, detail) => { if (!cond) apiFails.push({ check, detail }); };
  const repAdmin = await req('GET', '/admin/reports/professionals?period=mes', { token: tok });
  expect(repAdmin.status === 200 && repAdmin.data?.company && Array.isArray(repAdmin.data?.professionals),
    'api-relatorio-equipe', `status=${repAdmin.status}`);
  expect(repAdmin.data?.company?.completedAppointments === 8,
    'api-relatorio-concluidos', `empresa concluídos=${repAdmin.data?.company?.completedAppointments} (esperado 8 semeados)`);
  const repClient = await req('GET', '/admin/reports/professionals?period=mes', { token: mariaTok });
  expect(repClient.status === 403, 'api-relatorio-cliente-403', `status=${repClient.status}`);
  const repDetail = await req('GET', `/admin/reports/professionals/${profA}?period=mes`, { token: tok });
  expect(repDetail.status === 200 && Array.isArray(repDetail.data?.topServices) && repDetail.data?.charts,
    'api-relatorio-ficha', `status=${repDetail.status}`);
  const backupAdmin = await fetch(`${BASE}/admin/backup`, { headers: { authorization: `Bearer ${tok}` } });
  const backupJson = backupAdmin.ok ? await backupAdmin.json().catch(() => null) : null;
  expect(backupAdmin.status === 200 && backupJson?.manifest, 'api-backup-admin', `status=${backupAdmin.status}`);
  const backupClient = await req('GET', '/admin/backup', { token: mariaTok });
  expect(backupClient.status === 403, 'api-backup-cliente-403', `status=${backupClient.status}`);
  const exportMaria = await fetch(`${BASE}/me/data-export`, { headers: { authorization: `Bearer ${mariaTok}` } });
  expect(exportMaria.status === 200, 'api-lgpd-export', `status=${exportMaria.status}`);
  // exclusão LGPD em conta descartável + login passa a falhar
  const temp = await req('POST', '/auth/register', { body: { name: 'Conta Temporária', email: 'temp@teste.com', password: 'senha-temp-123' } });
  const del = await req('POST', '/me/account/delete', { token: temp.data.token, body: { password: 'senha-temp-123', confirmation: 'EXCLUIR MINHA CONTA' } });
  expect(del.status === 200, 'api-lgpd-delete', `status=${del.status} ${JSON.stringify(del.data).slice(0, 160)}`);
  const relogin = await req('POST', '/auth/login', { body: { email: 'temp@teste.com', password: 'senha-temp-123' } });
  expect(relogin.status !== 200, 'api-lgpd-login-apos-excluir', `status=${relogin.status}`);
  // announcement: ativar dispara, reeditar não redispara
  const promoOff = await req('POST', '/admin/promotions', { token: tok, body: { name: 'Promo contrato API', discountKind: 'percentual', discountValue: 10, serviceIds: [mani], isActive: false } });
  expect(promoOff.data?.announcement?.triggered === false, 'api-announcement-inativa',
    JSON.stringify(promoOff.data?.announcement ?? null));
  const promoOn = await req('PUT', `/admin/promotions/${promoOff.data.id}`, { token: tok, body: { name: 'Promo contrato API', discountKind: 'percentual', discountValue: 10, serviceIds: [mani], isActive: true } });
  expect(promoOn.data?.announcement?.triggered === true && promoOn.data.announcement.internalNotificationsCreated >= 1,
    'api-announcement-ativar', JSON.stringify(promoOn.data?.announcement ?? null));
  const promoEdit = await req('PUT', `/admin/promotions/${promoOff.data.id}`, { token: tok, body: { name: 'Promo contrato API editada', discountKind: 'percentual', discountValue: 12, serviceIds: [mani], isActive: true } });
  expect(promoEdit.data?.announcement?.triggered === false, 'api-announcement-reeditar',
    JSON.stringify(promoEdit.data?.announcement ?? null));
  results.push({ screen: 'contratos-api', viewport: 'desktop', theme: 'escuro', fails: apiFails });
  console.log(`${apiFails.length ? 'FAIL' : ' ok '} contratos-api${apiFails.length ? ' :: ' + apiFails.map((f) => f.check).join(', ') : ''}`);
} finally {
  const total = results.length;
  const failed = results.filter((r) => r.fails.length);
  const summary = {
    geradoEm: new Date().toISOString(),
    combinacoes: total,
    aprovadas: total - failed.length,
    reprovadas: failed.length,
    screenshots: shots.length,
    resultados: results,
  };
  writeFileSync(SHOTS + 'checks.json', JSON.stringify(summary, null, 2));
  console.log(`\n=== Fase 8: ${summary.aprovadas}/${total} combinações ok, ${failed.length} com falha, ${shots.length} screenshots ===`);
  for (const r of failed) {
    console.log(`\n✗ ${r.screen} ${r.viewport} ${r.theme}`);
    for (const f of r.fails) console.log(`   [${f.check}] ${f.detail}`);
  }
  if (browser) await browser.close().catch(() => {});
  if (web) web.kill();
  api.kill();
  await server.stop().catch(() => {});
  await db.close().catch(() => {});
  if (failed.length) process.exitCode = 1;
}
