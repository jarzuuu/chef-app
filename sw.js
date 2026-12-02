// =====================================================================
// CHEF — service worker
//  * pliki aplikacji: od razu z pamięci telefonu, w tle pobiera nowszą wersję
//  * biblioteka Supabase z CDN: z pamięci (wersja w adresie jest stała)
//  * zapytania do Supabase (dane, logowanie, realtime): NIGDY nie są cache'owane
// Przy większych zmianach podbij VERSION — stare pliki zostaną usunięte.
// =====================================================================
const VERSION = 'chef-v0.7.0';

const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './js/config.js',
  './js/app.js',
  './js/db.js',
  './js/sync.js',
  './js/ui.js',
  './js/screens.js',
  './js/list.js',
  './js/pantry.js',
  './js/nutrition.js',
  './js/recipes.js',
  './js/week.js',
  './js/ai.js',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/apple-touch-icon.png',
];

const CDN = [
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.4/dist/umd/supabase.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    await cache.addAll(SHELL);
    await Promise.all(CDN.map(async (url) => {
      try { await cache.add(new Request(url, { mode: 'cors' })); } catch (e) { console.warn('SW: CDN', e); }
    }));
  })());
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Biblioteka z CDN: najpierw pamięć
  if (url.hostname === 'cdn.jsdelivr.net') {
    event.respondWith(caches.match(req).then((hit) => hit || fetchAndStore(req)));
    return;
  }

  // Tylko własne pliki; Supabase i reszta świata idą prosto do sieci
  if (url.origin !== self.location.origin) return;

  // Nawigacja (otwarcie aplikacji): zawsze index.html z pamięci
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cached = await caches.match('./index.html');
      const network = fetchAndStore(new Request('./index.html')).catch(() => null);
      return cached || (await network) || new Response('Offline', { status: 503 });
    })());
    return;
  }

  // Pozostałe pliki: z pamięci od razu, w tle odświeżenie (stale-while-revalidate)
  event.respondWith((async () => {
    const cached = await caches.match(req, { ignoreSearch: true });
    const network = fetchAndStore(req).catch(() => null);
    return cached || (await network) || new Response('', { status: 504 });
  })());
});

async function fetchAndStore(req) {
  const res = await fetch(req);
  if (res.ok) {
    const cache = await caches.open(VERSION);
    cache.put(req, res.clone());
  }
  return res;
}
