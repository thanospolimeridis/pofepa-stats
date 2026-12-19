/* The hosted page's service worker: what lets the site be installed and opened without a
 * connection. scripts/build.py publishes this text unchanged as sw.js beside the page; it names
 * no release and no data revision, so it reaches browsers again only when this file changes.
 * README, "Deployment", states the rules and the switch-off (src/sw-off.js). In short:
 *   - The page is always asked from the network. A kept copy answers only when that fails.
 *   - A data file (data/*.json.gz?data=<revision>) is answered from what is kept; otherwise it
 *     is fetched and kept. The address is matched whole, revision included.
 *   - Each data revision has one cache: the page of that revision and the data it loaded. Once
 *     a revision's cache holds both, every other cache of this site is deleted.
 *   - Any other request, and every other host, is left to the browser as if there were no worker.
 * A later version that names or fills its caches differently has to delete these itself.
 */
'use strict';
const SCOPE = new URL(self.registration.scope);
// Cache Storage is shared by every site of the host, so each name carries this site's path,
// and nothing outside the prefix is ever opened or deleted.
const PREFIX = 'pofepa-stats:' + SCOPE.pathname + ':';
// The page is kept under one address, whichever of its two it was opened by.
const PAGE = SCOPE.href;
const PAGE_PATHS = [SCOPE.pathname, SCOPE.pathname + 'index.html'];
// The full dataset is a 27 MB download a visitor saves to disk, not data the page reads.
const DOWNLOAD = SCOPE.pathname + 'data/catalog.json.gz';
const REVISION = /^[0-9a-f]{16}$/;

const dataFile = url => url.pathname.startsWith(SCOPE.pathname + 'data/') && url.pathname.endsWith('.json.gz') &&
  url.pathname !== DOWNLOAD && REVISION.test(url.searchParams.get('data') || '');

/* The data revision a page was built with, or null for anything that is not a whole copy of
 * the hosted page: a network's sign-in page, an error page, a download cut short. */
function revisionOf(html) {
  try {
    const payload = JSON.parse(html.match(/<script type="application\/json" id="site-data">(.*?)<\/script>/s)[1]);
    return payload.bootstrap && REVISION.test(payload.revision) && /<\/html>\s*$/.test(html) ? payload.revision : null;
  } catch {
    return null;
  }
}

/* A new page takes over here: once the cache of `revision` holds its page and some of its
 * data, it can open without a connection, and the caches of every other revision go. Until
 * then they stay, so a deployment met just before the connection dropped costs nothing. */
async function takeOver(cache, revision) {
  const held = await cache.keys();
  if (held.length < 2 || !held.some(request => request.url === PAGE)) return;
  for (const name of await caches.keys()) {
    if (name.startsWith(PREFIX) && name !== PREFIX + revision) await caches.delete(name);
  }
}

async function keepPage(response) {
  const html = await response.text(), revision = revisionOf(html);
  if (!revision) return;
  const cache = await caches.open(PREFIX + revision);
  await cache.put(PAGE, new Response(html, {headers: {'Content-Type': 'text/html; charset=utf-8'}}));
  await takeOver(cache, revision);
}

async function keepData(cache, url, response) {
  const bytes = await response.arrayBuffer(), start = new Uint8Array(bytes.slice(0, 2));
  // Every data file is gzip. Anything else answered under its name is not kept, because a
  // kept file is never asked for again.
  if (start[0] !== 0x1f || start[1] !== 0x8b) return;
  await cache.put(url.href, new Response(bytes, {headers: {'Content-Type': response.headers.get('Content-Type') || 'application/gzip'}}));
  await takeOver(cache, url.searchParams.get('data'));
}

/* The page to open when the network cannot be reached. One whose data are kept too comes
 * first; a page kept alone is the last resort. */
async function keptPage() {
  let alone;
  for (const name of await caches.keys()) {
    if (!name.startsWith(PREFIX)) continue;
    const cache = await caches.open(name), page = await cache.match(PAGE);
    if (!page) continue;
    if ((await cache.keys()).length > 1) return page;
    alone = page;
  }
  return alone;
}

async function page(event) {
  let response;
  try {
    response = await fetch(event.request);
  } catch (error) {
    const kept = await keptPage().catch(() => null);
    if (kept) return kept;
    throw error;
  }
  if (response.ok && response.type === 'basic' && !response.redirected) event.waitUntil(keepPage(response.clone()).catch(() => {}));
  return response;
}

async function data(event, url) {
  let cache;
  try {
    cache = await caches.open(PREFIX + url.searchParams.get('data'));
    const kept = await cache.match(url.href);
    if (kept) return kept;
  } catch {
    // Storage that cannot be read or written must never keep the file from the page.
    cache = null;
  }
  const response = await fetch(event.request);
  if (cache && response.status === 200 && response.type === 'basic') event.waitUntil(keepData(cache, url, response.clone()).catch(() => {}));
  return response;
}

self.addEventListener('install', event => {
  self.skipWaiting();
  // The page that registered this worker was fetched before it existed, so it is fetched once
  // more to be kept. A failure here leaves it to the next visit.
  event.waitUntil(fetch(PAGE).then(response => response.ok && keepPage(response)).catch(() => {}));
});

self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== SCOPE.origin) return;
  if (request.mode === 'navigate') {
    if (PAGE_PATHS.includes(url.pathname)) event.respondWith(page(event));
    return;
  }
  if (dataFile(url)) event.respondWith(data(event, url));
});
