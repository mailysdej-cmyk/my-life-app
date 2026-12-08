// Service worker My Life (v2) : affiche les rappels envoyés par le programme en ligne
// (dossier notifications/), même quand l'appli est fermée. Pas de mise en cache des pages.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  // Vraie notification du système, avec le son habituel du téléphone (même écran verrouillé) :
  // silent: false, et renotify pour que chaque rappel sonne même s'il remplace le précédent.
  const tag = d.tag || `mylife-${Date.now()}`;
  e.waitUntil(self.registration.showNotification(d.title || 'My Life', {
    body: d.body || '',
    tag,
    renotify: true,
    silent: false,
    vibrate: [200, 100, 200],
    timestamp: Date.now(),
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    data: { url: './' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const scope = self.registration.scope;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if (c.url.startsWith(scope) && !c.url.includes('/serelys/') && 'focus' in c) return c.focus();
    return self.clients.openWindow('./');
  }));
});
