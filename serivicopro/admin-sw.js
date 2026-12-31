// Service worker do PWA Admin — escopo /admin, separado do app principal.
const CACHE = 'autonomopro-admin-v1';
const FILES = [
  '/admin',
  '/admin-manifest.json',
  '/admin-icon-192.png',
  '/admin-icon-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  // Só limpa caches antigos do Admin; nunca toca nos do app principal.
  e.waitUntil(caches.keys().then(keys =>
    Promise.all(keys
      .filter(k => k.startsWith('autonomopro-admin-') && k !== CACHE)
      .map(k => caches.delete(k)))
  ));
  self.clients.claim();
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // API sempre da rede: número do painel nunca vem de cache.
  if (url.pathname.startsWith('/api/')) return;
  e.respondWith(
    fetch(e.request)
      .then(res => {
        const clone = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, clone));
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});
