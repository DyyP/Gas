// Service Worker – nur für die App-Hülle (damit die App auch ohne Netz öffnet).
// Alle Dateien einer Version werden gemeinsam gespeichert und nur aus diesem einen Cache ausgeliefert – nie eine
// Mischung aus alten und neuen Dateien. Der Browser prüft dabei jede Datei gegen ihre Prüfsumme: Liefert GitHub
// kurz nach einem Update noch eine alte Datei, schlägt die Installation fehl, die bisherige Version bleibt aktiv
// und der Browser versucht es beim nächsten Öffnen erneut.
// Ausnahme config.js: Netz zuerst (die URL wird direkt auf GitHub geändert). Anfragen an Google fasst er nicht an.

// GENERIERT mit `node tools/stamp.mjs` (nach jeder Änderung in docs/; die Tests prüfen es)
const BUILD = '481c79c724ef';
const SHELL = {
  './app.css': 'sha256-gDvjrARrVvlPVoDO1htX9+0nuzUa69h1LZWWZJQ8DVk=',
  './icons/apple-touch-icon.png': 'sha256-y06qYyC0sA7G9UnOfPlNlKPbWIKqlTs9aPaVo/vIElw=',
  './icons/icon-192.png': 'sha256-mDX4ku1rV7dnkIGvq4iusETqoE/Lw+3bWP6boxCNJZ8=',
  './icons/icon-512.png': 'sha256-44kpz/wCXZUcJDO09wq98IJKG0OrTcFVcJjfnlK7fJ4=',
  './index.html': 'sha256-xn3/CkHWkPuWJzGl8yfGMzCHXLmUKO5+y+ZgKRC5CBs=',
  './js/api.js': 'sha256-wYbopNSkIjBER9TyTwuKZE1OlEvAfW8UNDugchUeCKo=',
  './js/charts.js': 'sha256-+pl1l/WATG7sX1UoChQxEGPysCu+Pey8+9dHzYolxZ8=',
  './js/diagramme.js': 'sha256-q0FWAKYQmDZdSpl6ixEdYYDbRWJUoExw/ph1XkDN4Eg=',
  './js/format.js': 'sha256-BP+jQldoDp6d5I21Oy0aG84LWphWTpD41WQ3P30X53I=',
  './js/guard.js': 'sha256-IsrbxpUrHQYvkyKH2DUYEMbt6OuMyNtoRP9WEV30TXA=',
  './js/main.js': 'sha256-kHpE5Xd6Kfvpbl/KiojZChnkCRhi2YrS3jhWgjbO3Mw=',
  './js/plausi.js': 'sha256-nKOYoA48iR7Lv01XzCDA+RzJ47eWec0GGeXpS81TUT0=',
  './js/queue.js': 'sha256-vEY9KiRh0nRx8jm6eV/4ENkZiT7F+BA5FI5O81N925A=',
  './js/render.js': 'sha256-+HIzG02bcevxLv5GHGk+vzVghTI9QE2lTa2sUcrFICE=',
  './js/storage.js': 'sha256-lCwO6ee54FGzUjNDs1W47eq3+p2KEuJ8c5dvPBEf840=',
  './js/version.js': 'sha256-n14sfk2Chb8JAcW9Tjq2YUXCOPSjLeJ8SaPHB1a/Pdk=',
  './manifest.webmanifest': 'sha256-3ep6mR+o+yTyC2jw3IqAexChdqAW8iT7PCN8C5fBUBQ=',
};
// ENDE GENERIERT

const CACHE = `gas-shell-${BUILD}`;
const CONFIG_TIMEOUT_MS = 3000;

self.addEventListener('install', event => {
  const files = Object.entries(SHELL).map(([url, integrity]) => new Request(url, { cache: 'reload', integrity }));
  event.waitUntil(
    caches
      .open(CACHE)
      .then(cache => cache.addAll([...files, new Request('./config.js', { cache: 'reload' })]))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches
      .keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('gas-shell-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // API & Fremdes: direkt ans Netz
  const scope = self.registration.scope;
  const key = req.mode === 'navigate' ? new URL('./index.html', scope).href : url.origin + url.pathname;
  event.respondWith(key === new URL('./config.js', scope).href ? networkFirst(key) : cacheFirst(key));
});

/** Vom Server holen (am Browser-Cache vorbei) und merken. */
async function fromNetwork(cache, key) {
  const res = await fetch(key, { cache: 'no-cache' });
  if (res.ok) await cache.put(key, res.clone());
  return res;
}

async function cacheFirst(key) {
  const cache = await caches.open(CACHE);
  return (await cache.match(key)) || fromNetwork(cache, key).catch(offline);
}

async function networkFirst(key) {
  const cache = await caches.open(CACHE);
  const network = fromNetwork(cache, key).catch(() => null);
  const timeout = new Promise(resolve => setTimeout(resolve, CONFIG_TIMEOUT_MS, null));
  return (await Promise.race([network, timeout])) || (await cache.match(key)) || (await network) || offline();
}

function offline() {
  return new Response('Offline – die App wurde noch nie online geöffnet.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
