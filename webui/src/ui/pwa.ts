/**
 * PWA bootstrap, scaffold level (issue 014).
 *
 * The service worker (`public/sw.js`) is a deliberate stub: no fetch
 * handler, nothing cached, no request intercepted. Registration is
 * additionally production-only so the dev server can never be shadowed
 * by a worker. The real offline cache strategy lands in the M5 PWA
 * hardening pass.
 */

export function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator)) return;
  if (!import.meta.env.PROD) return;

  navigator.serviceWorker.register('/sw.js').catch((error: unknown) => {
    console.warn('service worker registration failed:', error);
  });
}
