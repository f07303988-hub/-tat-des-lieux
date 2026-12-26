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
const CACHE = CACHE_PREFIX + 'v19';
const SHELL_KEY = './index.html';
const OPTIONAL = ['./', './manifest.json', './icon-192.png', './icon-512.png', './icon-maskable-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.add(new Request(SHELL_KEY, { cache: 'reload' })); // indispensable (contourne le cache HTTP)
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

// Télécharge index.html, le compare à la copie locale et la remplace s'il a changé.
// Renvoie true si une nouvelle version vient d'être enregistrée.
async function mettreAJour() {
  const cache = await caches.open(CACHE);
  const res = await fetch(new Request(SHELL_KEY, { cache: 'no-cache' }));
  if (!res || !res.ok || res.type !== 'basic' || res.redirected) return false;
  const neuf = await res.clone().text();
  // Page de connexion d'un wifi public ou fichier incomplet : on garde la version actuelle.
  if (!neuf.includes('id="lockOverlay"') || !neuf.trimEnd().endsWith('</html>')) return false;
  const actuel = await cache.match(SHELL_KEY);
  if (actuel && (await actuel.text()) === neuf) return false;
  await cache.put(SHELL_KEY, res);
  return true;
}

// Résultat de la vérification lancée à l'ouverture de chaque page, pour pouvoir lui répondre.
const verifications = new Map();

self.addEventListener('message', (event) => {
  if (!event.data || event.data.type !== 'verifier-maj' || !event.ports[0]) return;
  const id = event.source && event.source.id;
  const cle = verifications.has(id) ? id : 'sans-id';
  const enCours = verifications.get(cle) || mettreAJour().catch(() => false);
  verifications.delete(cle);
  event.waitUntil(enCours.then((maj) => event.ports[0].postMessage({ maj })));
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
    const verif = new Promise((ok) => setTimeout(ok, 50)).then(mettreAJour).catch(() => false);
    if (verifications.size > 20) verifications.clear();
    verifications.set(event.resultingClientId || 'sans-id', verif);
    event.waitUntil(verif);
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
