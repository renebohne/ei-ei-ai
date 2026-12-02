/*
 * EggDuino NG service worker — scaffold stub (issue 014).
 *
 * Deliberately inert: no fetch handler, nothing cached, no request is
 * ever intercepted, so it cannot break the dev server or shadow
 * deployments. The real offline cache strategy lands in the M5 PWA
 * hardening pass; registration itself is production-only
 * (see src/ui/pwa.ts).
 */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});
