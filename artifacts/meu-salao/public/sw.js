/* Meu Salão — service worker (performance sem prender versão velha):
   - HTML/navegação: NETWORK-FIRST (deploy novo aparece na hora; cache só offline).
   - Assets com hash do Vite (/assets/*): CACHE-FIRST — o nome muda a cada
     build, então cache nunca serve código velho e a abertura repetida é
     instantânea, sem rede.
   - Imagens/ícones de nome fixo: stale-while-revalidate (mostra o cache e
     atualiza em segundo plano; troca de logo reflete no acesso seguinte).
   - /api NUNCA é cacheado. */
const CACHE = 'erides-souza-v5';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(['/', '/logo-small.webp', '/manifest.json']))
      .catch(() => { /* shell entra no cache no primeiro acesso */ })
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // API: sempre rede, nunca cache

  const offline = async () => {
    const cached = await caches.match(request, { ignoreSearch: true });
    if (cached) return cached;
    if (request.mode === 'navigate') {
      const shell = await caches.match('/', { ignoreSearch: true });
      if (shell) return shell;
    }
    return new Response('Você está offline. Verifique sua conexão e tente novamente.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  };
  const store = (response) => {
    // Nunca cachear URL com token (ex.: redefinição de senha).
    if (response.ok && !url.searchParams.has('token')) {
      const copy = response.clone();
      caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
    }
    return response;
  };

  // Asset com hash: imutável por construção — cache primeiro, rede só se faltar.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then((cached) => cached || fetch(request).then(store).catch(offline)),
    );
    return;
  }
  // Imagens/ícones de nome fixo: cache imediato + atualização em segundo plano.
  if (/\.(png|webp|jpg|jpeg|svg|ico)$/.test(url.pathname)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const network = fetch(request).then(store).catch(() => cached || offline());
        return cached || network;
      }),
    );
    return;
  }
  // HTML e demais arquivos de nome fixo: rede primeiro (versão nova na hora).
  event.respondWith(fetch(request).then(store).catch(offline));
});

/* Fase 7 — Web Push: exibe a notificação enviada pelo servidor e, ao tocar,
   foca a janela do app já aberta (ou abre uma nova na URL indicada). */
self.addEventListener('push', (event) => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch { payload = {}; }
  const title = payload.title || 'Meu Salão';
  const options = {
    body: payload.body || payload.message || 'Você tem um aviso do salão.',
    icon: payload.icon || '/icon-192.png',
    badge: '/icon-192.png',
    tag: payload.tag || undefined,
    data: { url: payload.url || payload.link || '/' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  let target = '/';
  try {
    const u = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin);
    if (u.origin === self.location.origin) target = u.pathname + u.search;
  } catch { target = '/'; }
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        const url = new URL(client.url);
        if (url.origin === self.location.origin && 'focus' in client) {
          if (target !== '/' && 'navigate' in client) {
            return client.navigate(target).then((c) => (c || client).focus()).catch(() => client.focus());
          }
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    }),
  );
});
