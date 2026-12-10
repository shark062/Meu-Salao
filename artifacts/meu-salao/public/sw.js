/* Meu Salão — service worker NETWORK-FIRST.
   HTML e arquivos de nome fixo: rede primeiro, cache só como reserva offline.
   /api NUNCA é cacheado. Assets com hash do Vite também vão à rede primeiro. */
const CACHE = 'erides-souza-v4';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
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

  event.respondWith(
    fetch(request)
      .then((response) => {
        // Nunca cachear URL com token (ex.: redefinição de senha).
        if (response.ok && !url.searchParams.has('token')) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(async () => {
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
      }),
  );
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
