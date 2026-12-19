/* Head to head: common opponents (Pofepa.commonOpponents), and the h2h page on the
 * built site: both athletes' archives, a failed archive on either side, a retry,
 * the section order, the two-line chart and an equal hosted and offline render.
 * Run after build: node tests/h2h.js. No browser or network is used. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const C = require('../src/core.js');
const Evidence = require('../src/evidence.js');
const AthleteStats = require('../src/athlete-stats.js');
const root = path.resolve(__dirname, '..');

// Unit cases.
{
  const m = (p1, p2, score, names = [p1, p2]) => ({p1, p2, score, names});
  const a = [
    m('a', 'x', [3, 1]), m('x', 'a', [3, 2]), m('a', 'y', [3, 0]), m('a', 'z', [0, 3]),
    m('a', 'b', [3, 0]),                                // a meeting: never a common opponent
    m('a', 'u-1', [3, 0], ['A', 'Παπάς  Γιώργος']),      // placeholders, matched by name only in the count
    m('u-2', 'a', [3, 0], ['ΜΟΝΟ ΕΔΩ', 'A']),
    m('q', 'r', [3, 0]),                                // not a's match
  ];
  const b = [
    m('b', 'x', [3, 0]), m('y', 'b', [3, 1]), m('y', 'b', [0, 3]), m('b', 'w', [3, 0]),
    m('b', 'a', [0, 3]), m('b', 'u-9', [3, 1], ['B', 'ΠΑΠΑΣ ΓΙΩΡΓΟΣ']),
  ];
  const result = C.commonOpponents(a, b, 'a', 'b');
  assert.deepEqual(result.rows, [
    {id: 'x', a: {played: 2, wins: 1, losses: 1}, b: {played: 1, wins: 1, losses: 0}, played: 3},
    {id: 'y', a: {played: 1, wins: 1, losses: 0}, b: {played: 2, wins: 1, losses: 1}, played: 3},
  ], 'Opponents both played, each side from its own perspective, most matches first');
  assert.equal(result.placeholderNames, 1, 'Placeholder names met by both are counted (case, accents and spaces folded), not listed');
  assert(!result.rows.some(r => r.id.startsWith('u-')), 'Placeholder ids are left out');
  assert.deepEqual(C.commonOpponents(a, b, 'a', 'b', {name: id => ({x: 'Ω', y: 'Α'})[id]}).rows.map(r => r.id), ['y', 'x'],
    'Ties go by name (Greek order), then id');
  assert.deepEqual(C.commonOpponents(a, a, 'a', 'a'), {rows: [], placeholderNames: 0}, 'The same athlete twice has no common opponents');
  assert.deepEqual(C.commonOpponents(a, undefined, 'a', ''), {rows: [], placeholderNames: 0}, 'A missing athlete has none');
  assert.deepEqual(C.commonOpponents([], undefined, 'a', 'b'), {rows: [], placeholderNames: 0}, 'Missing match lists are empty');
  const shared = C.commonOpponents([m('a', 'u-5', [3, 0])], [m('b', 'u-5', [3, 0])], 'a', 'b');
  assert.deepEqual(shared.rows, [], 'Even one shared placeholder record stays out of the table');
}

// The built site.
const html = name => fs.readFileSync(path.join(root, 'dist', name), 'utf8');
const payloadOf = text => JSON.parse(text.match(/<script type="application\/json" id="site-data">(.*?)<\/script>/s)[1]);
const hosted = payloadOf(html('index.html')), offline = payloadOf(html('offline.html'));
const gunzip = file => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(root, 'dist', file))));
const bootstrap = gunzip(hosted.bootstrap);
const playerOf = id => bootstrap.players.find(p => p.id === id);
const code = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');

const {waits, close} = require('./lib/page.js');

// A page is closed once nothing more is asked of it: see tests/lib/page.js.
function open(payload, route, {fail = () => false, language = 'en'} = {}) {
  const handlers = {}, requests = [], timers = waits();
  let markup = '', changed;
  const app = {
    addEventListener: (type, callback) => { handlers[type] = callback; },
    get innerHTML() { return markup; },
    set innerHTML(value) { markup = value; if (changed && value.includes('<footer')) { const done = changed; changed = undefined; done(value); } },
  };
  const context = {
    Pofepa: C, PofepaEvidence: Evidence, PofepaAthleteStats: AthleteStats, Blob, Response, DecompressionStream, Uint8Array, atob,
    URLSearchParams, Intl, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, console: {error() {}, log: console.log, warn() {}},
    document: {getElementById: id => id === 'site-data' ? {textContent: JSON.stringify(payload)} : app,
      documentElement: {}, querySelector: () => ({addEventListener() {}})},
    location: {hash: '#' + route}, window: {addEventListener() {}, scrollTo() {}}, localStorage: {getItem: () => language},
    fetch: async request => {
      const file = request.split('?')[0];
      requests.push(file);
      return fail(file) ? new Response('', {status: 503}) : new Response(fs.readFileSync(path.join(root, 'dist', file)));
    },
  };
  vm.runInNewContext(code, context, require('./lib/source.js')('app.js', {timeout: 20000}));
  return {
    ready: context.window.pofepaReady, requests, get html() { return markup; },
    close() { timers.clear(); close(handlers); },
    // Clicks a button by id, as the page's own click handler sees it, and waits for the next page.
    click(id) {
      const rendered = new Promise(resolve => { changed = resolve; });
      const button = {id, dataset: {}};
      handlers.click({target: {closest: selector => selector === 'button' ? button : null}});
      return rendered;
    },
  };
}
const clean = (route, page) => {
  for (const leak of ['undefined', 'NaN', 'Unable to load']) assert(!page.includes(leak), route + ' leaks ' + leak);
};

(async () => {
  // Two long careers in different archive files.
  const [a, b] = ['p-10', 'p-114'].map(playerOf);
  assert.notEqual(a.archive, b.archive, 'The pair must sit in different archive files');
  const route = `h2h?p1=${a.id}&p2=${b.id}`;

  const both = open(hosted, route);
  await both.ready;
  clean(route, both.html);
  assert.deepEqual(both.requests.filter(p => p.startsWith('data/players-')).sort(), [a.archive, b.archive].sort(),
    'Both athletes’ archives, and no other, are downloaded');
  const order = ['class="panel compare-score"', 'id="h2h-stats"', 'id="h2h-meetings"', 'id="athlete-rankings"', 'id="h2h-opponents"']
    .map(marker => both.html.indexOf(marker));
  assert(order.every((at, i) => at > 0 && (!i || at > order[i - 1])), 'The record comes first, then figures, meetings, chart and common opponents');
  assert(!both.html.includes('h2h-failed'), 'No failure notice when both archives arrive');

  // The chart: two lines told apart by more than colour, one keyboard stop, labelled points in date order.
  const chart = both.html.match(/<section class="panel panel-pad athlete-chart-panel rank-pair"[\s\S]*?<\/section>/)[0];
  assert(chart.includes('class="rank-line rank-line-0"') && chart.includes('class="rank-line rank-line-1"'), 'One line per athlete');
  assert((chart.match(/<li><svg/g) || []).length === 2 && chart.includes(C.escape(a.name)) && chart.includes(C.escape(b.name)), 'A legend names both lines');
  const svg = chart.match(/<svg class="chart athlete-ranking-chart"[^>]*>/)[0];
  assert(svg.includes('tabindex="0"') && svg.includes('role="group"') && svg.includes('aria-describedby="ranking-readout"'), 'The chart is one labelled tab stop');
  const labels = [...chart.matchAll(/data-rank-point="([^"]*)"/g)].map(m => m[1]);
  assert(labels.some(l => l.startsWith(C.escape(a.name) + ' · ')) && labels.some(l => l.startsWith(C.escape(b.name) + ' · ')), 'Each point names its athlete');
  assert(chart.includes('<rect ') && chart.includes('data-rank-point'), 'The second line has its own marker shape');
  const shardHistory = id => gunzip(playerOf(id).archive)[id].history;
  const periods = labels.map(l => l.split(' · ')[1].split(':')[0]);
  assert.equal(new Set(labels).size, labels.length, 'Every point is listed once');
  assert(periods.length > 0 && shardHistory(a.id).length && shardHistory(b.id).length);

  // Common opponents agree with every archived match of the two.
  // The catalog is read for these two figures only, and let go with them worked out.
  const {expected, meetings} = (() => {
    const all = gunzip('data/catalog.json.gz').matches;
    const own = id => all.filter(m => m.p1 === id || m.p2 === id);
    return {expected: C.commonOpponents(own(a.id), own(b.id), a.id, b.id), meetings: C.h2h(all, a.id, b.id).length};
  })();
  assert(expected.rows.length > 15, 'The long-career pair is paged');
  assert(both.html.includes(`role="status">${expected.rows.length} common opponents</div>`), 'The table counts every common opponent');
  assert(both.html.includes(`<a href="#player/${expected.rows[0].id}">`), 'The most-played common opponent is listed');
  assert(both.html.includes(`${meetings} ${meetings === 1 ? 'meeting' : 'meetings'} in the archive`), 'The tally counts every meeting');
  both.close();

  // A failed archive on either side keeps the rest of the page and offers a retry.
  for (const [lost, kept] of [[b, a], [a, b]]) {
    let down = true;
    const page = open(hosted, route, {fail: file => down && file === lost.archive});
    await page.ready;
    clean(route + ' without ' + lost.id, page.html);
    assert(page.html.includes('class="notice h2h-failed" role="alert"') && page.html.includes(C.escape(lost.name)) && page.html.includes('id="retry"'),
      'The failure names the athlete and offers a retry');
    assert.equal((page.html.match(/class="match-players"/g) || []).length, Math.min(20, meetings), 'Meetings still come from the other archive');
    assert(page.html.includes(`<b>${new Intl.NumberFormat('en-GB').format(lost.stats.played)}</b>`), 'Totals fall back to the initial download');
    assert(page.html.includes('This needs both players’ archives.'), 'Common opponents wait for both archives');
    assert(page.html.includes('archive not loaded'), 'The chart legend says which line is missing');
    assert(page.html.includes(C.escape(kept.name)));
    down = false;
    const again = await page.click('retry');
    assert(!again.includes('h2h-failed') && again.includes(`role="status">${expected.rows.length} common opponents</div>`), 'Retry loads the missing archive');
    page.close();
  }

  // Both archives failing is the ordinary download error.
  const none = open(hosted, route, {fail: file => file.startsWith('data/players-')});
  await none.ready;
  assert(none.html.includes('id="retry"') && !none.html.includes('compare-score'), 'With neither archive the page asks to retry');
  none.close();

  // An athlete with almost no history against a long career, and the offline edition.
  for (const pair of [route, 'h2h?p1=p-10&p2=p-5038', 'h2h?p1=p-859&p2=p-7&epage=1&range=1y']) {
    for (const language of ['el', 'en']) {
      const web = open(hosted, pair, {language}), file = open(offline, pair, {language});
      await Promise.all([web.ready, file.ready]);
      clean(pair, web.html);
      assert.equal(file.requests.length, 0, 'The offline edition downloads nothing');
      const body = page => page.replace(/<footer[\s\S]*$/, '');
      assert.equal(body(web.html), body(file.html), pair + ' renders the same hosted and offline (' + language + ')');
      web.close(); file.close();
    }
  }
  const sparse = open(hosted, 'h2h?p1=p-10&p2=p-5038');
  await sparse.ready;
  assert(sparse.html.includes('No common opponents in the archive.') && sparse.html.includes('No meetings in the archive') && !sparse.html.includes('never played'),
    'An athlete with no matches gets plain empty states');
  assert(!sparse.html.includes('id="h2h-meetings"') && !sparse.html.includes('data-jump="h2h-meetings"') && !/<strong>\s*0 : 0/.test(sparse.html),
    'Two athletes who never met get no tally and no empty meetings section');
  sparse.close();
  console.log('Passed head-to-head checks.');
})().catch(error => { console.error(error); process.exit(1); });
