/*
 * Service worker — État des lieux numérique
 * Rôle : rendre l'appli utilisable hors connexion et installable (PWA).
 * Il ne touche JAMAIS à IndexedDB ni aux données : il ne gère que les fichiers de l'appli
 * (index.html, manifest, icônes) dans le Cache Storage.
 *
 * Stratégie : "stale-while-revalidate" — l'appli s'ouvre instantanément depuis le cache
 * (pas d'écran blanc, même sans réseau) et se met à jour en arrière-plan. La page demande
 * ensuite (message 'verifier-maj') si une nouvelle version vient d'arriver, et se recharge
 * ou propose de le faire : voir « Mise à jour automatique » dans index.html.
 *
 * Le nom du cache est préfixé : ce service worker ne supprime que SES anciens caches
 * (le Cache Storage est partagé par tout le domaine, par ex. github.io).
 */
const CACHE_PREFIX = 'edl-numerique-shell-';
const CACHE = CACHE_PREFIX + 'v20';
const SHELL_KEY = './index.html';
const OPTIONAL = ['./', './manifest.json', './icon-192.png', './icon-512.png', './icon-maskable-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.add(new Request(SHELL_KEY, { cache: 'reload' })); // indispensable (contourne le cache HTTP)
    if (self.registration.active) await cache.put(DATE_KEY, new Response(String(Date.now()))); // remplacement : les pages ouvertes sont plus anciennes
    await Promise.all(OPTIONAL.map((u) => cache.add(u).catch(() => {}))); // au mieux
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(
      names.filter((n) => n.startsWith(CACHE_PREFIX) && n !== CACHE).map((n) => caches.delete(n))
    );
    await self.clients.claim();
  })());
});

// Télécharge index.html, le compare à la copie locale et la remplace s'il a changé, en notant
// l'heure (DATE_KEY). Une page ouverte avant cette heure affiche donc une ancienne version : ce
// repère reste juste même si le téléphone arrête puis relance ce service worker.
const DATE_KEY = './__date-version';
async function mettreAJour() {
  const cache = await caches.open(CACHE);
  const res = await fetch(new Request(SHELL_KEY, { cache: 'no-cache' }));
  if (!res || !res.ok || res.type !== 'basic' || res.redirected) return false;
  const neuf = await res.clone().text();
  // Page de connexion d'un wifi public ou fichier incomplet : on garde la version actuelle.
  if (!neuf.includes('id="lockOverlay"') || !neuf.trimEnd().endsWith('</html>')) return false;
  const actuel = await cache.match(SHELL_KEY);
  if (actuel && (await actuel.text()) === neuf) return true;
  await cache.put(SHELL_KEY, res);
  await cache.put(DATE_KEY, new Response(String(Date.now())));
  return true;
}
// Une seule vérification à la fois. Renvoie true si la vérification a pu se faire.
let enCours = null;
function verifier() {
  if (!enCours) enCours = mettreAJour().catch(() => false).finally(() => { enCours = null; });
  return enCours;
}

self.addEventListener('message', (event) => {
  if (!event.data || event.data.type !== 'verifier-maj' || !event.ports[0]) return;
  event.waitUntil((async () => {
    const ok = await verifier();
    const date = await (await caches.open(CACHE)).match(DATE_KEY);
    const enregistree = date ? Number(await date.text()) : 0;
    event.ports[0].postMessage({ ok, maj: !!event.data.depuis && enregistree > event.data.depuis });
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const copie = await cache.match(SHELL_KEY);
      if (!copie) return fetch(req);
      return copie;
    })());
    event.waitUntil(new Promise((ok) => setTimeout(ok, 50)).then(verifier));
    return;
  }

  const cachePromise = caches.open(CACHE);
  const update = cachePromise.then((cache) =>
    fetch(req).then((res) => {
      if (res && res.ok && res.type === 'basic') cache.put(req, res.clone());
      return res;
    })
  );
  event.waitUntil(update.catch(() => {}));
  event.respondWith(
    cachePromise
      .then((cache) => cache.match(req, { ignoreSearch: true }))
      .then((cached) => cached || update)
  );
});
