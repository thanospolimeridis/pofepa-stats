/* The switch-off for the hosted page's service worker (README, "Deployment"). While
 * OFFLINE_WORKER in scripts/build.py is False, the build publishes this text as sw.js in place
 * of src/sw.js, and the page registers nothing. A browser that still holds the earlier worker
 * asks for sw.js again on its next visit, finds this text and runs it: it deletes this site's
 * caches and removes itself. It has no fetch listener, so until then, and for pages already
 * open, every request goes to the network as if there were no worker.
 */
'use strict';
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', event => event.waitUntil((async () => {
  // The same names src/sw.js gives its caches. Other sites of the host share Cache Storage,
  // and theirs are left alone.
  const prefix = 'pofepa-stats:' + new URL(self.registration.scope).pathname + ':';
  try {
    for (const name of await caches.keys()) {
      if (name.startsWith(prefix)) await caches.delete(name);
    }
  } finally {
    await self.registration.unregister();
  }
})()));
