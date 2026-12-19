/* The athlete chart's chosen point: its change from the point before and the
 * matches that came in the same workbook (PofepaAthleteStats.rankingPoints),
 * the link between a ranking list and its matches in the built data, and the
 * athlete page on the built site, hosted and offline: the first detail, a tap,
 * the arrow keys, the pointer, and the chosen point kept while the same page is
 * drawn again. The head-to-head chart has none of it.
 *
 * Nothing here depends on what the newest month holds: the months the checks
 * use are found in the built data by the property each check needs, and a
 * check whose month does not exist is left out.
 * Run after build: node tests/ranking-point.js. No browser or network is used. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const C = require('../src/core.js');
const Evidence = require('../src/evidence.js');
const AthleteStats = require('../src/athlete-stats.js');
const {waits, close} = require('./lib/page.js');
const root = path.resolve(__dirname, '..');

// Unit cases.
{
  const m = (id, date, p1, p2, score, source, also = []) => ({id, date, p1, p2, score, source, evidence: [source, ...also].map(s => ({source: s}))});
  const rows = [
    m('m1', '2026-01-10', 'a', 'x', [3, 1], 'jan'),
    m('m2', '2026-01-11', 'y', 'a', [3, 2], 'jan'),
    m('m3', '2026-02-07', 'a', 'z', [3, 0], 'feb-north', ['feb-south']),
    m('m4', '2026-02-08', 'a', 'x', [0, 3], 'feb-south'),
    m('m5', '2026-02-09', 'a', 'w', [3, 0], 'sheet'),            // a match sheet: no workbook
    m('m6', '2026-02-09', 'q', 'r', [3, 0], 'feb-south'),        // not the athlete's match
    {id: 'm7', date: '2026-03-01', p1: 'a', p2: 'v', score: [3, 2], source: 'mar'},   // no evidence list
    m('m8', '2026-01-20', 'a', 'u', [3, 0], 'mar', ['jan']),     // cited by the workbooks of two months
  ];
  const points = [
    {period: '2026-01', points: 100, regions: ['south'], sources: ['jan']},
    {period: '2026-02', points: 90, regions: ['north'], sources: ['feb-north']},
    {period: '2026-02', points: 130.5, regions: ['south'], sources: ['feb-south', 'feb-national']},
    {period: '2026-03', points: 130.5, regions: ['south'], sources: ['mar']},
    {period: '2026-04', points: 80, regions: ['north'], sources: []},
    {period: '2026-06', points: 140, regions: ['national'], sources: ['jun']},
  ];
  const before = JSON.stringify([points, rows]);
  const out = AthleteStats.rankingPoints(points, rows, 'a');
  assert.equal(JSON.stringify([points, rows]), before, 'Inputs are not changed');
  assert.deepEqual(out.map(p => p.change), [null, -10, 30.5, 0, -50.5, 60], 'Change from the point of an earlier month, the same region’s when that month has two');
  assert.deepEqual(out.map(p => p.previous && p.previous.period), [null, '2026-01', '2026-01', '2026-02', '2026-03', '2026-04'],
    'Two points of one month both look back to the month before');
  assert.deepEqual(out.map(p => p.matches.map(r => r.match.id)), [['m8', 'm2', 'm1'], ['m3'], ['m4'], ['m7'], [], []],
    'Each match under one point, newest first: the earliest month that cites it, and of two in a month the one with its own workbook; a match sheet belongs to none');
  assert.deepEqual(out.map(p => [p.wins, p.losses]), [[2, 1], [1, 0], [0, 1], [1, 0], [0, 0], [0, 0]]);
  assert.deepEqual(out[0].matches[1], {match: rows[1], won: false, opponent: 'y', score: [2, 3], date: '2026-01-11'}, 'Scores are from the athlete’s side');
  assert.deepEqual(AthleteStats.rankingPoints([], rows, 'a'), []);
  assert.deepEqual(AthleteStats.rankingPoints([{period: '2026-01', points: 5, regions: ['south']}], [], 'a'),
    [{period: '2026-01', points: 5, previous: null, change: null, matches: [], wins: 0, losses: 0}]);
  assert.deepEqual(AthleteStats.rankingPoints([{period: '2026-01', points: 5}, {period: '2026-02', points: 7}], [], 'a').map(p => p.change), [null, 2], 'Points without regions');

  // A month with several values: which one the next month is measured from, and
  // which one a match of both belongs to, never depends on the order given.
  const january = [
    {period: '2026-01', points: 12, regions: ['north'], sources: ['n']},
    {period: '2026-01', points: 10, regions: ['north'], sources: ['n']},
    {period: '2026-01', points: 15, regions: ['south'], sources: ['s']},
    {period: '2026-01', points: 20, regions: ['national'], sources: ['all']},
  ];
  const later = [
    {period: '2026-02', points: 30, regions: ['south'], sources: []},
    {period: '2026-02', points: 31, regions: ['islands'], sources: []},
  ];
  const shared = [m('s1', '2026-01-05', 'a', 'x', [3, 0], 'elsewhere', ['s', 'all']), m('s2', '2026-01-06', 'a', 'x', [3, 0], 'n')];
  const orders = [january, [...january].reverse(), [january[2], january[0], january[3], january[1]]];
  for (const order of orders) {
    const result = AthleteStats.rankingPoints([...order, ...later], shared, 'a');
    const at = (period, value) => result.find(p => p.period === period && p.points === value);
    assert.equal(at('2026-02', 30).previous.points, 15, 'The same region’s value first');
    assert.equal(at('2026-02', 31).previous.points, 20, 'Else the nationwide list’s');
    assert.deepEqual(at('2026-01', 20).matches.map(r => r.match.id), ['s1'], 'A match of two lists of a month goes to the nationwide one');
    assert.deepEqual(at('2026-01', 10).matches.map(r => r.match.id), ['s2'], 'Of two values in one list, the lower');
    assert.equal(result.reduce((sum, p) => sum + p.matches.length, 0), 2, 'Each match once');
    const regional = AthleteStats.rankingPoints([...order.filter(p => !p.regions.includes('national')), ...later], shared, 'a');
    assert.equal(regional.find(p => p.points === 31).previous.points, 10, 'With no nationwide list, the first region by name and its lower value');
  }
}

// The built site.
const html = name => fs.readFileSync(path.join(root, 'dist', name), 'utf8');
const payloadOf = text => JSON.parse(text.match(/<script type="application\/json" id="site-data">(.*?)<\/script>/s)[1]);
const hosted = payloadOf(html('index.html')), offline = payloadOf(html('offline.html'));
const gunzip = file => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(root, 'dist', file))));
const bootstrap = gunzip(hosted.bootstrap), catalog = gunzip('data/catalog.json.gz');
const snapshots = new Map(bootstrap.snapshots.map(s => [s.id, s]));

// The link the detail rests on: a match read from a monthly workbook carries the
// source id of that workbook's general ranking list. Match sheets carry their own.
// A workbook without a general list only leaves its matches off the chart, so
// this asks for the link to exist, not for every workbook to have it.
{
  const general = new Set(bootstrap.snapshots.filter(s => s.list === 'ΓΕΝΙΚΟΣ').map(s => s.source));
  const linked = catalog.matches.filter(match => [match.source, ...(match.evidence || []).map(e => e.source)].some(source => general.has(source))).length;
  assert(linked > catalog.matches.length / 2, 'Matches carry the source of a general ranking list');
}

// What the page should say for one athlete, worked out here from the athlete's
// archive record alone and by its own steps, not through rankingPoints.
const monthBefore = period => { const [y, mo] = period.split('-').map(Number); return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`; };
const archives = [...new Set(bootstrap.players.map(p => p.archive).filter(Boolean))];
const recordOf = id => gunzip(bootstrap.players.find(p => p.id === id).archive)[id];
const generalHistory = record => record.history.map(([sid, row]) => ({...snapshots.get(sid), row})).filter(h => h.list === 'ΓΕΝΙΚΟΣ' && Number.isFinite(h.row[2]));
function expected(id, record = recordOf(id)) {
  const history = generalHistory(record), key = h => h.period + '|' + h.row[2];
  const values = (point, field) => new Set(history.filter(h => key(h) === key(point)).map(h => h[field]).filter(v => v !== undefined && v !== null && v !== ''));
  const points = [...new Map(history.map(h => [key(h), h])).values()].sort((a, b) => a.period.localeCompare(b.period))
    .map(h => ({period: h.period, points: h.row[2], sources: values(h, 'source'), regions: values(h, 'region'), matches: []}));
  // Two values of one month in a fixed order: nationwide list, region name, lower value.
  const place = p => [p.regions.has('national') ? 0 : 1, [...p.regions].sort().join('|'), p.points];
  const fixed = (a, b) => { const x = place(a), y = place(b); return x[0] - y[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0) || x[2] - y[2]; };
  for (const match of record.matches) {
    const cited = [match.source, ...(match.evidence || []).map(e => e.source)];
    const holders = points.filter(p => cited.some(source => p.sources.has(source)));
    if (!holders.length) continue;
    const first = holders.map(p => p.period).sort()[0], inMonth = holders.filter(p => p.period === first), own = inMonth.filter(p => p.sources.has(match.source));
    (own.length ? own : inMonth).sort(fixed)[0].matches.push(match);
  }
  for (const p of points) {
    const earlier = points.filter(q => q.period < p.period), month = earlier.map(q => q.period).sort().at(-1);
    const values = earlier.filter(q => q.period === month), same = values.filter(q => [...q.regions].some(region => p.regions.has(region)));
    p.before = (same.length ? same : values).sort(fixed)[0] || null;
    p.wins = p.matches.filter(m => m.score[m.p1 === id ? 0 : 1] > m.score[m.p1 === id ? 1 : 0]).length;
    p.losses = p.matches.length - p.wins;
  }
  return points;
}

// Over the whole archive: no match of an athlete is under two points, the helper
// agrees with the steps above, and its answer does not move when the lists and
// the matches are handed over in another order.
{
  let athletes = 0;
  for (const file of archives) for (const [id, record] of Object.entries(gunzip(file))) {
    const want = expected(id, record);
    if (!want.length) continue;
    athletes++;
    const input = points => points.map(p => ({period: p.period, points: p.points, regions: [...p.regions], sources: [...p.sources]}));
    const out = AthleteStats.rankingPoints(input(want), record.matches, id);
    const listed = out.flatMap(p => p.matches.map(r => r.match.id));
    assert.equal(new Set(listed).size, listed.length, `${id}: a match is listed under two points`);
    const say = (points, matches, before) => JSON.stringify(points.map(p => [p.period, p.points, before(p) ? [before(p).period, before(p).points] : null, matches(p).sort()])
      .sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]));
    const told = points => say(points, p => p.matches.map(r => r.match.id), p => p.previous);
    assert.equal(told(out), say(want, p => p.matches.map(m => m.id), p => p.before), `${id}: change and matches of each point`);
    const turned = AthleteStats.rankingPoints(input(want).reverse().map(p => ({...p, regions: p.regions.reverse(), sources: p.sources.reverse()})), [...record.matches].reverse(), id);
    assert.equal(told(turned), told(out), `${id}: the order of the lists decides nothing`);
  }
  assert(athletes > 0, 'The archive has athletes with ranking points');
}

const code = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
// The page in a stand-in DOM: the readout line and the match list are elements
// the handlers write to; a point is what a tap, a key or the pointer lands on.
// The page can be drawn again (language, season, range, width, another address),
// after which the stand-ins are read from the new markup.
//
// One page at a time: opening a page closes the one before it (see tests/lib/page.js), so
// everything is asked of a page before the next is opened.
let closeLast = () => {};
async function open(payload, route, language, width) {
  closeLast();
  const timers = waits();
  const handlers = {}, windowHandlers = {}, readout = {dataset: {}, innerHTML: '', textContent: ''}, list = {innerHTML: ''}, panelElement = {innerHTML: ''};
  const app = {innerHTML: '', addEventListener: (type, callback) => { handlers[type] = callback; }};
  const location = {hash: '#' + route};
  const history = {state: {entry: 'first'}, replaceState(state, title, url) { this.state = state; if (url) location.hash = url; }};
  const window = {addEventListener: (type, callback) => { windowHandlers[type] = callback; }, scrollTo() {}, innerWidth: width, history};
  const context = {
    Pofepa: C, PofepaEvidence: Evidence, PofepaAthleteStats: AthleteStats, Blob, Response, DecompressionStream, Uint8Array, atob,
    URLSearchParams, Intl, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, console: {error() {}, log: console.log, warn() {}},
    document: {getElementById: id => id === 'site-data' ? {textContent: JSON.stringify(payload)} : id === 'ranking-readout' ? readout : id === 'ranking-month' ? list : app,
      documentElement: {}, querySelector: selector => selector === '.athlete-chart-panel' ? panelElement : {addEventListener() {}}},
    location, history, window, localStorage: {getItem: () => language},
    fetch: async request => new Response(fs.readFileSync(path.join(root, 'dist', request.split('?')[0]))),
  };
  closeLast = () => { timers.clear(); close(handlers, windowHandlers); };
  vm.runInNewContext(code, context, require('./lib/source.js')('app.js', {timeout: 20000}));
  await context.window.pofepaReady;
  const chart = {dataset: {}, querySelectorAll: () => page.points};
  const on = point => ({target: {closest: selector => selector === 'button' ? null : point, matches: () => false}});
  const press = button => handlers.click({type: 'click', target: {closest: selector => selector === 'button' ? {dataset: {}, ...button} : null, matches: () => false}});
  const page = {
    chart, readout, list,
    // Reads the chart panel out of the page, or out of `markup` when only the panel was drawn again.
    read(markup) {
      page.html = app.innerHTML;
      page.panel = markup === undefined ? (app.innerHTML.match(/<section class="panel panel-pad athlete-chart-panel[\s\S]*?<\/section>/) || [''])[0] : markup;
      const marks = [...page.panel.matchAll(/<(?:circle|rect) [^>]*data-rank-point="([^"]*)"/g)].map(m => ({tag: m[0], label: m[1]}));
      page.points = marks.map((mark, i) => {
        const index = mark.tag.match(/data-rank-index="(\d+)"/)?.[1];
        const active = new Set(/class="active"/.test(mark.tag) ? ['active'] : []);
        return {i, active, dataset: {rankPoint: mark.label, ...(index === undefined ? {} : {rankIndex: index})},
          classList: {toggle: (name, on) => { if (on) active.add(name); else active.delete(name); }},
          closest: selector => selector === '.athlete-ranking-chart' ? chart : page.points[i]};
      });
      const drawn = page.panel.match(/<svg class="chart athlete-ranking-chart"[^>]*>/)?.[0].match(/data-active="(\d+)"/)?.[1];
      chart.dataset = drawn === undefined ? {} : {active: drawn};
      const line = page.panel.match(/<p class="ranking-readout"([^>]*)>([\s\S]*?)<\/p>/) || [];
      const at = (line[1] || '').match(/data-point="(\d+)"/)?.[1];
      readout.dataset = at === undefined ? {} : {point: at};
      readout.innerHTML = line[2];
      list.innerHTML = (page.panel.match(/<div class="rank-month" id="ranking-month">([\s\S]*?)<\/div><p class="chart-note">/) || [])[1];
      return page;
    },
    // Waits for the page to be drawn again after something that asks for it.
    async redrawn(act) {
      app.innerHTML = '';
      act();
      // A page that has to fetch first shows a waiting state: wait for the chart itself, however long the fetch takes.
      for (let i = 0; i < 6000 && !app.innerHTML.includes('data-rank-index'); i++) await wait(5);
      assert(app.innerHTML.includes('data-rank-index'), 'The page was drawn again, with its chart');
      return page.read();
    },
    language: () => page.redrawn(() => press({id: 'lang'})),
    range: value => page.redrawn(() => press({dataset: {chartRange: value}})),
    season: value => page.redrawn(() => handlers.change({target: {matches: selector => selector === 'select[data-filter]', dataset: {filter: 'season'}, value}})),
    go: (address, entry) => page.redrawn(() => { history.state = {entry}; location.hash = '#' + address; windowHandlers.hashchange(); }),
    async width(value) {
      window.innerWidth = value; panelElement.innerHTML = '';
      windowHandlers.resize();
      for (let i = 0; i < 6000 && !panelElement.innerHTML; i++) await wait(5);
      assert(panelElement.innerHTML, 'The chart was drawn again for the new width');
      return page.read(panelElement.innerHTML);
    },
    tap: point => handlers.click({type: 'click', ...on(point)}),
    over: point => handlers.mouseover({type: 'mouseover', ...on(point)}),
    out: point => handlers.mouseout({type: 'mouseout', ...on(point)}),
    key: name => handlers.keydown({key: name, preventDefault() {}, target: {matches: () => false, closest: selector => selector === '.athlete-ranking-chart' ? chart : null}}),
    chosen: () => page.points.filter(p => p.active.has('active')).map(p => p.i),
  };
  return page.read();
}
const text = markup => markup.replace(/<[^>]+>/g, '');
const rowsIn = markup => (markup.match(/<li>/g) || []).length;
const greek = language => language === 'el';
const number = (language, value, digits = 3) => new Intl.NumberFormat(greek(language) ? 'el-GR' : 'en-GB', {maximumFractionDigits: digits}).format(value);
const monthName = (language, period) => new Intl.DateTimeFormat(greek(language) ? 'el-GR' : 'en-GB', {month: 'short', year: 'numeric', timeZone: 'UTC'}).format(new Date(period + '-01T12:00:00Z'));
const matchWord = (language, n) => greek(language) ? (n === 1 ? 'αγώνας' : 'αγώνες') : n === 1 ? 'match' : 'matches';
// The line of a point: the month the change is measured from is named only when it is not the month before.
function line(language, p) {
  const change = p.before ? p.points - p.before.points : null;
  return `${monthName(language, p.period)}: ${number(language, p.points)} ${greek(language) ? 'βαθμοί' : 'points'}` +
    (change === null ? '' : ` · ${change > 0 ? '+' : change < 0 ? '−' : '±'}${number(language, Math.abs(change))}` +
      (p.before.period === monthBefore(p.period) ? '' : ` ${greek(language) ? 'από' : 'since'} ${monthName(language, p.before.period)}`)) +
    (p.matches.length ? ` · ${number(language, p.matches.length)} ${matchWord(language, p.matches.length)} ${p.wins}–${p.losses}` : '');
}
const heading = (language, p) => `${number(language, p.matches.length)} ${matchWord(language, p.matches.length)} · ${monthName(language, p.period)}`;

(async () => {
  const id = 'p-268', want = expected(id), last = want.length - 1;
  assert(want.length > 0, 'The athlete has ranking points');
  // Months by what they hold; -1 where the athlete has no such month, and its check is left out.
  const find = test => want.findIndex(test);
  const busiest = want.reduce((best, p, i) => p.matches.length > want[best].matches.length ? i : best, 0);
  const months = {
    'a month in two general lists': find(p => p.sources.size > 1 && p.matches.length > 0),
    'the busiest month': want[busiest].matches.length ? busiest : -1,
    'a month with no matches': find(p => p.before && !p.matches.length),
    'a month after a gap': find(p => p.before && p.before.period !== monthBefore(p.period)),
    'a month right after another': find(p => p.before && p.before.period === monthBefore(p.period)),
  };
  const panels = {};
  for (const [edition, payload] of [['hosted', hosted], ['offline', offline]]) for (const language of ['el', 'en']) {
    const page = await open(payload, 'player/' + id, language, 375), where = `${edition} ${language}: `;
    panels[edition + language] = page.panel;
    assert.equal(page.points.length, want.length, where + 'one mark per published point');
    assert(page.points.every((p, i) => p.dataset.rankIndex === String(i)), where + 'every point carries its place');
    assert.deepEqual(page.chosen(), [last], where + 'the latest point starts chosen');
    assert.equal((page.panel.match(/tabindex=/g) || []).length, 2, where + 'the chart stays one tab stop beside its heading');
    assert(/<p class="ranking-readout" id="ranking-readout" aria-live="polite"[^>]*>/.test(page.panel), where + 'the line is announced');
    assert(page.panel.indexOf('id="ranking-readout"') < page.panel.indexOf('id="ranking-month"') &&
      page.panel.indexOf('</p><div class="rank-month" id="ranking-month">') > 0, where + 'the list follows the line, outside it');
    const check = (i, what) => {
      assert.equal(text(page.readout.innerHTML), line(language, want[i]), where + what + ' line');
      assert.equal(rowsIn(page.list.innerHTML), want[i].matches.length, where + what + ' match rows');
      for (const m of want[i].matches) assert(page.list.innerHTML.includes(`href="#player/${m.p1 === id ? m.p2 : m.p1}"`), where + what + ' links each opponent');
      if (want[i].matches.length) assert(page.list.innerHTML.includes(`<p class="rank-month-head">${heading(language, want[i])}</p>`), where + what + ' list is headed by its count and month');
      else assert.equal(page.list.innerHTML, '', where + what + ' has no list');
    };
    check(last, 'first detail');

    for (const [what, i] of Object.entries(months)) if (i >= 0) {
      page.tap(page.points[i]);
      check(i, what);
      assert.deepEqual(page.chosen(), [i], where + 'a tap chooses the point');
    }
    page.tap(page.points[busiest]);
    page.key('ArrowLeft');
    const stepped = Math.max(0, busiest - 1);
    check(stepped, 'arrow key');
    assert.deepEqual(page.chosen(), [stepped], where + 'the arrow steps from the tapped point');
    page.key('End');
    check(last, 'End key');
    page.key('Home');
    check(0, 'Home key');
    assert.equal(want[0].before, null, 'The first point has nothing before it');

    // The pointer previews the line only; leaving puts the chosen point's line back.
    if (last > 0) {
      const kept = page.list.innerHTML;
      page.over(page.points[last]);
      assert.equal(text(page.readout.innerHTML), line(language, want[last]), where + 'pointer line');
      assert.equal(page.list.innerHTML, kept, where + 'the pointer leaves the list alone');
      assert.deepEqual(page.chosen(), [0], where + 'the pointer chooses nothing');
      page.out(page.points[last]);
      assert.equal(text(page.readout.innerHTML), line(language, want[0]), where + 'line back after the pointer leaves');
    }
    assert(!/προκάλεσ|οφείλεται|λόγω|because|caused|due to|ανεπίσημ|unofficial|Excel|workbook/i.test(text(page.panel) + text(page.list.innerHTML)), where + 'no cause, no caveat, no file talk');
  }
  assert.equal(panels.hostedel, panels.offlineel, 'Hosted and offline draw the same chart and detail');
  assert.equal(panels.hosteden, panels.offlineen, 'Hosted and offline draw the same chart and detail (English)');

  // The chosen point stays chosen while the same page is drawn again, in another
  // language, season, range or width, for as long as the range still shows it.
  // Months back from the newest point, as the chart's ranges count them.
  const back = p => { const [y1, m1] = want[last].period.split('-').map(Number), [y, mo] = p.period.split('-').map(Number); return (y1 - y) * 12 + m1 - mo; };
  const inYear = want.filter(p => back(p) <= 12).length, inQuarter = want.filter(p => back(p) <= 3).length;
  // A point the one-year range shows and the three-month range does not, else any point but the newest.
  const pick = inYear > inQuarter ? want.length - inYear : last > 0 ? last - 1 : -1;
  if (pick >= 0) for (const [edition, payload] of [['hosted', hosted], ['offline', offline]]) {
    const page = await open(payload, 'player/' + id, 'el', 375), where = edition + ': ';
    const same = (language, shown, what) => {
      const at = pick - (want.length - shown);
      assert.deepEqual(page.chosen(), [at], where + what + ' keeps the chosen point');
      assert.equal(page.chart.dataset.active, String(at), where + what + ' keeps the place the arrow keys step from');
      assert.equal(page.readout.dataset.point, String(at), where + what + ' line is the chosen point’s');
      assert.equal(text(page.readout.innerHTML), line(language, want[pick]), where + what + ' line');
      assert.equal(rowsIn(page.list.innerHTML), want[pick].matches.length, where + what + ' match rows');
    };
    page.tap(page.points[pick]);
    await page.language();
    same('en', want.length, 'another language');
    const season = [...page.html.matchAll(/<select id="filter-season"[^>]*>([\s\S]*?)<\/select>/g)].flatMap(m => [...m[1].matchAll(/<option value="([^"]+)"/g)].map(o => o[1]))[0];
    if (season) {
      await page.season(season);
      same('en', want.length, 'another season');
      await page.season('');
    }
    await page.width(1280);
    same('en', want.length, 'another width');
    assert.equal(page.points.length, want.length, where + 'the new width draws every point');
    if (pick > 0) {
      page.key('ArrowLeft');
      assert.deepEqual(page.chosen(), [pick - 1], where + 'the arrow keys go on from the kept point');
      page.key('ArrowRight');
    }
    if (inYear < want.length || inYear > inQuarter) {
      await page.range('1y');
      assert.equal(page.points.length, inYear, where + 'the one-year range');
      if (pick >= want.length - inYear) same('en', inYear, 'a range that shows the point');
    }
    if (inYear > inQuarter) {
      await page.range('3m');
      assert.deepEqual(page.chosen(), [inQuarter - 1], where + 'a range without the point goes back to the latest');
      assert.equal(text(page.readout.innerHTML), line('en', want[last]), where + 'and shows its line');
      await page.range('all');
      assert.deepEqual(page.chosen(), [last], where + 'the dropped point does not come back with the range');
      page.tap(page.points[pick]);
    }
    // Another athlete, or the same athlete opened afresh, starts from the latest point.
    const other = [...want[pick].matches, ...want.flatMap(p => p.matches)].map(m => m.p1 === id ? m.p2 : m.p1).find(o => bootstrap.players.some(p => p.id === o && p.archive) && expected(o).length);
    if (other) {
      await page.go('player/' + other, 'second');
      assert.deepEqual(page.chosen(), [expected(other).length - 1], where + 'another athlete starts at the latest point');
      await page.go('player/' + id, 'first');
      assert.deepEqual(page.chosen(), [last], where + 'coming back does not bring the old choice');
      page.tap(page.points[pick]);
    }
    await page.go('player/' + id, 'third');
    assert.deepEqual(page.chosen(), [last], where + 'the page opened afresh starts at the latest point');
  }

  // A shorter range keeps the change of its first point, measured from a point it does not show.
  const short = await open(hosted, 'player/' + id + '?range=3m', 'en', 1280);
  assert(short.points.length > 0 && short.points.length <= want.length);
  short.tap(short.points[0]);
  assert.equal(text(short.readout.innerHTML), line('en', want[want.length - short.points.length]), 'The first point of a short range has its change');

  // The head-to-head chart is as it was: labels only, no index, no list.
  const pair = await open(hosted, 'h2h?p1=p-10&p2=p-114', 'en', 1280);
  assert(pair.points.length > 0 && pair.points.every(p => p.dataset.rankIndex === undefined), 'Pair points carry no index');
  assert(!pair.html.includes('ranking-month') && !pair.html.includes('rank-month') && !pair.panel.includes('data-active') && !pair.panel.includes('data-point='), 'No match list on the pair chart');
  const some = Math.min(3, pair.points.length - 1);
  pair.tap(pair.points[some]);
  assert.equal(pair.readout.textContent, pair.points[some].dataset.rankPoint, 'A pair point shows its label');
  if (pair.points.length > 1) {
    pair.key('ArrowLeft');
    assert.equal(pair.readout.textContent, pair.points.at(-2).dataset.rankPoint, 'Arrow keys step through the pair chart');
  }
  console.log('Passed ranking point checks.');
})().catch(error => { console.error(error); process.exit(1); });
