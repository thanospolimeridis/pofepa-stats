/* Share as a picture: the card's data (PofepaAthleteStats.shareCard and
 * pairShareCard), and the button on the built site, hosted and offline: what is
 * drawn on the card for an athlete and for a pair, in whose colours and face,
 * when the picture is made (before the tap, so the tap shares it with no wait),
 * and where it goes (the share sheet, else a download). A recording canvas
 * stands in for the real one; the drawing itself is looked at in a browser.
 *
 * The athletes are named here, but nothing is asked of what they hold today:
 * what a card should say is worked out from the built data when the test runs.
 * Run after build: node tests/share-card.js. No browser or network is used. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const C = require('../src/core.js');
const Evidence = require('../src/evidence.js');
const AthleteStats = require('../src/athlete-stats.js');
const {close} = require('./lib/page.js');
const root = path.resolve(__dirname, '..');

// Unit cases.
{
  const m = (id, date, p1, p2, score) => ({id, date, p1, p2, score});
  const rows = [
    m('m1', '2026-01-10', 'a', 'x', [3, 1]), m('m2', '2026-01-11', 'y', 'a', [3, 2]), m('m3', '2026-02-07', 'a', 'b', [3, 0]),
    m('m4', '2026-02-08', 'b', 'a', [3, 1]), m('m5', '2026-03-01', 'a', 'b', [3, 2]), m('m6', '2026-03-02', 'q', 'r', [3, 0]),
  ];
  const history = [{period: '2026-01', points: 10}, {period: '2026-03', points: 30.5}, {period: '2026-03', points: 28}, {period: '2026-03', points: 30.5},
    {period: '2026-04', points: null}, {period: '2026-02', points: 20}];
  const before = JSON.stringify([rows, history]);
  assert.deepEqual(AthleteStats.shareCard(rows, 'a', history),
    {played: 5, wins: 3, losses: 2, winRate: 3 / 5, form: [true, false, true, false, true], period: '2026-03', points: [30.5, 28]},
    'Every match of the athlete, newest result first, and each value of the latest month with points');
  assert.equal(JSON.stringify([rows, history]), before, 'Inputs are not changed');
  assert.deepEqual(AthleteStats.shareCard(rows, 'a', history, {formSize: 2}).form, [true, false], 'The form is cut to its size');
  assert.deepEqual(AthleteStats.shareCard(rows, 'a', history).form, AthleteStats.career(rows, 'a').form.map(r => r.won), 'The same marks as the page’s form strip');
  assert.deepEqual(AthleteStats.shareCard([], 'a'), {played: 0, wins: 0, losses: 0, winRate: null, form: [], period: null, points: []});
  assert.deepEqual(AthleteStats.pairShareCard(rows, 'a', 'b'), {meetings: 3, wins: [2, 1]});
  assert.deepEqual(AthleteStats.pairShareCard(rows, 'b', 'a'), {meetings: 3, wins: [1, 2]}, 'Each side from its own place');
  assert.deepEqual(AthleteStats.pairShareCard(rows, 'a', 'r'), {meetings: 0, wins: [0, 0]});
  assert.deepEqual(AthleteStats.pairShareCard(rows, 'a', 'a'), {meetings: 0, wins: [0, 0]}, 'An athlete has no record against themself');
}

// The built site.
const html = name => fs.readFileSync(path.join(root, 'dist', name), 'utf8');
const payloadOf = text => JSON.parse(text.match(/<script type="application\/json" id="site-data">(.*?)<\/script>/s)[1]);
const hosted = payloadOf(html('index.html')), offline = payloadOf(html('offline.html'));
const gunzip = file => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(root, 'dist', file))));
const bootstrap = gunzip(hosted.bootstrap);
const snapshots = new Map(bootstrap.snapshots.map(s => [s.id, s]));
const record = id => gunzip(bootstrap.players.find(p => p.id === id).archive)[id];
const code = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');

// The page with a canvas that writes down what is drawn on it. `device` is the
// browser's navigator; `canvas: false` is a browser (or stand-in) without one;
// `fontsIn: false` is a page whose typeface has not arrived yet, and
// `fontsIn: 'never'` one whose typeface never does.
//
// One page at a time: opening a page closes the one before it (see tests/lib/page.js), so
// everything is asked of a page before the next is opened.
let closeLast = () => {};
async function open(payload, route, language, {device, canvas = true, location = {}, fontsIn = true} = {}) {
  closeLast();
  const handlers = {}, requests = [], drawn = [], downloads = [], fonts = [], timers = [], urls = {made: 0, revoked: []};
  const app = {innerHTML: '', addEventListener: (type, callback) => { handlers[type] = callback; }};
  const context2d = {
    fillStyle: '', strokeStyle: '', font: '', textAlign: '', textBaseline: '', lineWidth: 1,
    fillRect(x, y, w, h) { drawn.push({rect: [x, y, w, h], fill: this.fillStyle}); },
    fillText(text, x, y) { drawn.push({text, x, y, fill: this.fillStyle, font: this.font, align: this.textAlign}); },
    // Half an em a letter: wide names do not fit at full size, as on a real canvas.
    measureText(text) { return {width: String(text).length * parseFloat(this.font.match(/(\d+)px/)[1]) * 0.6}; },
    beginPath() {}, moveTo() {}, arcTo() {}, closePath() {}, stroke() {},
    fill() { drawn.push({box: true, fill: this.fillStyle}); },
  };
  const sheet = {width: 0, height: 0, getContext: kind => kind === '2d' ? context2d : null,
    toDataURL: type => `data:${type};base64,` + Buffer.from('png').toString('base64')};
  let arrived = fontsIn === true;
  const document = {
    title: '', documentElement: {}, querySelector: () => ({addEventListener() {}}),
    getElementById: id => id === 'site-data' ? {textContent: JSON.stringify(payload)} : app,
    body: {append() {}}, fonts: {ready: Promise.resolve(), check: () => arrived,
      load: (font, text) => { fonts.push({font, text}); if (fontsIn === 'never') return new Promise(() => {}); arrived = true; return Promise.resolve(); }},
  };
  if (canvas) document.createElement = tag => tag === 'canvas' ? sheet :
    tag === 'a' ? {click() { downloads.push({name: this.download, href: this.href}); }} : {style: {}, remove() {}};
  const context = {
    Pofepa: C, PofepaEvidence: Evidence, PofepaAthleteStats: AthleteStats, Blob, File, Response, DecompressionStream, Uint8Array, atob,
    URLSearchParams, Intl, clearTimeout, console: {error() {}, log: console.log, warn() {}},
    // Long waits are written down and do not hold the test: run() plays one out.
    setTimeout: (callback, ms, ...rest) => { const timer = setTimeout(callback, ms, ...rest); timers.push({ms, callback, timer}); if (ms >= 1000) timer.unref(); return timer; },
    URL: {createObjectURL: () => 'blob:picture-' + (++urls.made), revokeObjectURL: url => urls.revoked.push(url)}, document,
    // A custom property resolves to something else than it is written as: the card must use the resolved colour.
    getComputedStyle: element => ({color: 'resolved ' + (element.style?.color || ''), fontFamily: 'Inter, "Fallback Sans"'}),
    location: {hash: '#' + route, ...location}, window: {addEventListener() {}, scrollTo() {}}, localStorage: {getItem: () => language},
    fetch: async request => { requests.push(request); return new Response(fs.readFileSync(path.join(root, 'dist', request.split('?')[0]))); },
  };
  if (device) context.navigator = device;
  closeLast = () => { for (const {timer} of timers.splice(0)) clearTimeout(timer); close(handlers); };
  vm.runInNewContext(code, context, require('./lib/source.js')('app.js', {timeout: 20000}));
  await context.window.pofepaReady;
  const status = {textContent: ''}, attributes = {};
  const button = {dataset: {share: 'picture'}, parentElement: {querySelector: () => status},
    getAttribute: name => attributes[name] ?? null, setAttribute: (name, value) => { attributes[name] = value; }};
  const on = {closest: selector => selector === 'button' || selector === 'button[data-share]' ? button : null};
  const page = {
    html: app.innerHTML, requests, drawn, downloads, fonts, sheet, status, timers, urls,
    texts: () => drawn.filter(d => d.text !== undefined),
    // How many times the card was painted: each starts by filling the whole sheet.
    paintings: () => drawn.filter(d => d.rect && d.rect.join() === '0,0,1080,1350').length,
    busy: () => attributes['aria-busy'] ?? null,
    // A finger or the pointer comes down on the button.
    down: () => handlers.pointerdown({type: 'pointerdown', target: on}),
    // The tap itself: whatever happens in it, before anything it started has been waited for.
    tap: () => handlers.click({type: 'click', target: on}),
    settle: async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); },
    // A tap, then everything it started.
    async share() { page.tap(); await page.settle(); return page.busy(); },
    // Plays out a written-down wait of that length.
    run(ms) { const waits = timers.filter(t => t.ms === ms); assert(waits.length, `A wait of ${ms} ms was set`); for (const t of waits) { clearTimeout(t.timer); t.callback(); } },
  };
  return page;
}
const control = '<span class="share-control"><button type="button" class="button secondary share" data-share="picture">';
const named = name => Object.assign(new Error(name), {name});
const general = id => record(id).history.map(([sid, row]) => ({period: snapshots.get(sid).period, list: snapshots.get(sid).list, points: row[2]})).filter(h => h.list === 'ΓΕΝΙΚΟΣ');
const formatter = language => {
  const greek = language === 'el';
  const number = (value, digits = 0) => new Intl.NumberFormat(greek ? 'el-GR' : 'en-GB', {maximumFractionDigits: digits}).format(value);
  const month = period => new Intl.DateTimeFormat(greek ? 'el-GR' : 'en-GB', {month: 'short', year: 'numeric', timeZone: 'UTC'}).format(new Date(period + '-01T12:00:00Z'));
  // The points tile: every value of the latest month, or a dash for an athlete without points.
  const points = d => d.points.length ? [(greek ? 'Βαθμοί γενικής κατάταξης' : 'General-ranking points') + ' · ' + month(d.period), d.points.map(v => number(v, 3)).join(' / ')] :
    [greek ? 'Βαθμοί γενικής κατάταξης' : 'General-ranking points', '—'];
  return {greek, number, month, points};
};
// A line of the card: whole, or set too wide and cut short with an ellipsis.
const says = (said, text) => said.some(t => t === text || (t.endsWith('…') && t.length > 3 && text.startsWith(t.slice(0, -1).trimEnd())));

(async () => {
  const id = 'p-268', player = bootstrap.players.find(p => p.id === id), club = bootstrap.clubs.find(c => c.id === player.club)?.name;
  const own = record(id), want = AthleteStats.shareCard(own.matches, id, general(id));
  assert.equal(want.played, player.stats.played, 'The card counts what the athlete list counts');
  const address = 'thanospolimeridis.github.io/pofepa-stats/#player/' + id;

  for (const [edition, payload] of [['hosted', hosted], ['offline', offline]]) for (const language of ['el', 'en']) {
    const where = `${edition} ${language}: `, {greek, number, points} = formatter(language);
    const shared = [];
    const page = await open(payload, 'player/' + id + '?season=2025-2026&range=1y', language,
      {device: {canShare: data => data.files?.length === 1, share: async data => { shared.push(data); }}});
    const actions = page.html.match(/<div class="profile-actions">[\s\S]*?<\/div><\/div>/)[0];
    assert(actions.indexOf('data-follow="players"') < actions.indexOf('href="#h2h?p1=' + id) && actions.indexOf('href="#h2h?p1=' + id) < actions.indexOf(control),
      where + 'the share button follows the header’s two actions');
    assert(actions.includes(`${control}${greek ? 'Κοινοποίηση' : 'Share'}</button><span class="share-status" role="status"></span></span>`), where + 'a labelled button with an empty status line');

    // The picture is made when the finger comes down, and the tap hands it over before it returns.
    assert.equal(page.paintings(), 0, where + 'nothing is painted before the button is touched');
    page.down();
    assert.equal(page.paintings(), 1, where + 'the picture is made when the finger comes down');
    page.tap();
    assert.equal(shared.length, 1, where + 'the tap itself opens the share sheet, with nothing waited for');
    assert.equal(page.paintings(), 1, where + 'the tap uses the picture already made');
    await page.settle();
    assert.equal(page.busy(), 'false', where + 'the button is free again');
    assert.deepEqual([page.sheet.width, page.sheet.height], [1080, 1350], where + 'a portrait card');
    const texts = page.texts(), said = texts.map(t => t.text), has = text => assert(says(said, text), where + 'the card says ' + text + ', not ' + JSON.stringify(said));
    const lines = said.map((t, i) => [t, t + ' ' + said[i + 1]]).flat();
    assert(lines.includes(player.name), where + 'the name, on one line or two');
    if (player.registration) has('ΔΑΙ ' + player.registration);
    if (club) has(club);
    points(want).forEach(has);
    has(greek ? 'Νίκες–ήττες' : 'Wins–losses');
    if (want.played) { has(number(want.wins)); has('–'); has(number(want.losses)); has(number(want.winRate * 100, 1) + '%'); }
    has(greek ? 'Ποσοστό νικών' : 'Win rate');
    has(want.played ? (greek ? `Τελευταίοι ${want.form.length} αγώνες` : `Last ${want.form.length} matches`) : greek ? 'Χωρίς αγώνες' : 'No matches');
    const marks = texts.filter(t => t.align === 'center');
    assert.deepEqual(marks.map(t => t.text), want.form.map(won => won ? (greek ? 'Ν' : 'W') : (greek ? 'Η' : 'L')), where + 'the latest results, newest first');
    assert(want.form.length <= 10 && marks.every((t, i) => !i || t.x > marks[i - 1].x), where + 'at most ten marks, left to right');
    has('POFEPA STATS'); has(address);
    assert(texts.every(t => t.x >= 60 && t.x <= 1020 && t.y > 60 && t.y < 1320), where + 'all text sits inside the card');

    // Colours are the page's custom properties, resolved; the face is the page's own.
    assert.deepEqual(page.drawn[0], {rect: [0, 0, 1080, 1350], fill: 'resolved var(--bg)'}, where + 'the page background fills the card');
    const fills = new Set(page.drawn.map(d => d.fill));
    for (const name of ['brand', 'paper', 'ink', 'muted', 'mint', 'on-brand', 'raised', 'chip-ink'].concat(want.form.includes(true) ? ['won'] : [], want.form.includes(false) ? ['lost'] : [], want.played ? ['on-accent'] : []))
      if (name !== 'raised' && name !== 'chip-ink' || club) assert(fills.has(`resolved var(--${name})`), where + 'uses --' + name);
    assert([...fills].every(fill => /^resolved var\(--[a-z-]+\)$/.test(fill)), where + 'no colour of its own');
    assert(texts.every(t => /^\d+ \d+px Inter, "Fallback Sans"$/.test(t.font)), where + 'every line is set in the page’s face');

    // The share sheet gets the PNG and the page's address, without the season or chart range.
    assert.deepEqual([shared[0].files.length, shared[0].files[0].name, shared[0].files[0].type], [1, `pofepa-stats-${id}.png`, 'image/png']);
    assert.equal(shared[0].url, 'https://' + address);
    assert.deepEqual(page.downloads, [], where + 'nothing is downloaded when the share sheet took it');
    assert(page.requests.every(request => !/^[a-z]+:/i.test(request)), where + 'no request leaves the site');
    assert.equal(page.status.textContent, '', where + 'no message when it worked');

    // A second tap shares the same picture again without painting it again.
    page.tap();
    assert.deepEqual([shared.length, page.paintings()], [2, 1], where + 'the picture is kept for the next tap');
    await page.settle();
  }

  // When the picture is made, and what the tap waits for.
  const sheetOf = (answer, calls = []) => ({canShare: () => true, share: data => { calls.push(data); return answer(calls.length); }});
  {
    // From the keyboard nothing comes down on the button first: the tap makes the picture and still shares at once.
    const calls = [], keys = await open(hosted, 'player/' + id, 'el', {device: sheetOf(async () => {}, calls)});
    keys.tap();
    assert.deepEqual([calls.length, keys.paintings()], [1, 1], 'A tap with no picture ready makes it and shares it before it returns');
    await keys.settle();

    // The typeface is still on its way: the button waits for it, for the very text of the card, and then shares.
    const late = [], slow = await open(hosted, 'player/' + id, 'el', {fontsIn: false, device: sheetOf(async () => {}, late)});
    slow.tap();
    assert.deepEqual([late.length, slow.paintings(), slow.busy()], [0, 0, 'true'], 'Nothing is painted in a face that has not arrived');
    await slow.settle();
    assert.deepEqual([late.length, slow.paintings(), slow.busy()], [1, 1, 'false'], 'Once the face is in, the picture is made and shared');
    assert(slow.fonts.length >= 3 && slow.fonts.every(f => f.font.includes('Inter') && f.text.includes(player.name)), 'The face is asked for, for the card’s own text');
    const early = await open(hosted, 'player/' + id, 'el', {fontsIn: false, device: sheetOf(async () => {})});
    early.down();
    assert.equal(early.paintings(), 0);
    await early.settle();
    assert.equal(early.paintings(), 1, 'A finger down before the face arrived has the picture made as soon as it does');

    // A browser that refuses the late share: no silent download, the picture is ready and the next tap shares it at once.
    const twice = [], strict = await open(hosted, 'player/' + id, 'en', {fontsIn: false, device: sheetOf(n => n === 1 ? Promise.reject(named('NotAllowedError')) : Promise.resolve(), twice)});
    await strict.share();
    assert.deepEqual([twice.length, strict.downloads.length, strict.status.textContent, strict.busy()], [1, 0, 'The picture is ready. Tap again.', 'false'], 'A share refused for coming late asks for another tap');
    strict.tap();
    assert.deepEqual([twice.length, strict.paintings(), strict.status.textContent], [2, 1, ''], 'The next tap shares the ready picture at once');
    await strict.settle();
    assert.equal(strict.downloads.length, 0);

    // A typeface that never arrives is waited for once, three seconds, and never again:
    // the refused late share must not come back on every tap.
    const tries = [], faceless = await open(hosted, 'player/' + id, 'en', {fontsIn: 'never', device: sheetOf(n => n === 1 ? Promise.reject(named('NotAllowedError')) : Promise.resolve(), tries)});
    faceless.tap();
    await faceless.settle();
    assert.deepEqual([tries.length, faceless.paintings(), faceless.busy()], [0, 0, 'true'], 'The face is waited for');
    faceless.run(3000);
    await faceless.settle();
    assert.deepEqual([tries.length, faceless.paintings(), faceless.status.textContent, faceless.downloads.length], [1, 1, 'The picture is ready. Tap again.', 0], 'After the wait the card is drawn in the face there is');
    faceless.tap();
    assert.deepEqual([tries.length, faceless.status.textContent], [2, ''], 'The next tap shares at once, though the face never came');
    await faceless.settle();
    const never = await open(hosted, 'player/' + id, 'en', {fontsIn: 'never', device: {}});
    never.down();
    never.run(3000);
    await never.settle();
    never.tap();
    assert.deepEqual([never.paintings(), never.downloads.length, never.busy()], [1, 1, null], 'A finger down starts the one wait; the tap after it does not wait again');

    // A share sheet that never answers does not lock the button.
    const silent = [], stuck = await open(hosted, 'player/' + id, 'el', {device: sheetOf(() => new Promise(() => {}), silent)});
    await stuck.share();
    assert.equal(stuck.busy(), 'true', 'The button is busy while the share sheet is open');
    stuck.tap();
    assert.equal(silent.length, 1, 'A busy button does not share twice');
    stuck.run(4000);
    assert.equal(stuck.busy(), 'false', 'Busy ends by itself');
    stuck.tap();
    assert.equal(silent.length, 2, 'And the button works again');
  }

  // Where the picture goes. A served page names its own address.
  const served = {protocol: 'https:', origin: 'https://example.org', pathname: '/stats/'};
  const plain = await open(hosted, 'player/' + id, 'el', {device: {}, location: served});
  await plain.share();
  assert.deepEqual(plain.downloads, [{name: `pofepa-stats-${id}.png`, href: 'blob:picture-1'}], 'Without a share sheet the PNG is downloaded');
  assert(plain.texts().some(t => t.text === 'example.org/stats/#player/' + id), 'A served copy prints its own address');
  assert.equal(plain.busy(), null, 'A download never makes the button busy');
  await plain.share();
  assert.deepEqual([plain.downloads.length, plain.downloads[1].href, plain.urls.made, plain.urls.revoked.length], [2, 'blob:picture-1', 1, 0],
    'The download’s address is kept for as long as the picture is, not taken away under it');
  assert(!plain.timers.some(t => t.ms === 1000), 'No wait is set to take the address away');
  const noFiles = await open(hosted, 'player/' + id, 'el', {device: {canShare: () => false, share: async () => { throw new Error('must not be called'); }}});
  await noFiles.share();
  assert.equal(noFiles.downloads.length, 1, 'A share sheet that takes no files leaves the download');
  for (const name of ['AbortError', 'InvalidStateError']) {
    const closed = await open(hosted, 'player/' + id, 'el', {device: sheetOf(() => Promise.reject(named(name)))});
    await closed.share();
    assert.deepEqual([closed.downloads.length, closed.status.textContent, closed.busy()], [0, '', 'false'], name + ': closing the share sheet, or one already open, is neither a download nor an error');
  }
  for (const refusal of [() => Promise.reject(named('NotAllowedError')), () => Promise.reject(named('DataError')), () => { throw new TypeError('no files'); }]) {
    const refused = await open(hosted, 'player/' + id, 'el', {device: sheetOf(refusal)});
    await refused.share();
    assert.deepEqual([refused.downloads.length, refused.busy()], [1, 'false'], 'A share refused though it came at once falls back to the download');
  }
  const fromFile = await open(offline, 'player/' + id, 'en', {location: {protocol: 'file:', origin: 'null', pathname: '/Users/someone/offline.html'}});
  await fromFile.share();
  assert(fromFile.texts().some(t => t.text === address) && !JSON.stringify(fromFile.texts()).includes('someone'),
    'A copy opened from a file prints the public address, never the file path');

  // No canvas: a short notice, no error, the button usable again.
  const bare = await open(hosted, 'player/' + id, 'en', {canvas: false});
  bare.down();
  assert.notEqual(await bare.share(), 'true');
  assert.equal(bare.status.textContent, 'The picture could not be made.');

  // An athlete with no matches, when the archive has one.
  const quiet = bootstrap.players.find(p => p.stats.played === 0 && p.registration && p.archive);
  if (quiet) {
    const empty = await open(hosted, 'player/' + quiet.id, 'en');
    await empty.share();
    const emptyTexts = empty.texts().map(t => t.text);
    assert(emptyTexts.includes('No matches') && emptyTexts.filter(t => t === '—').length >= 2 && !emptyTexts.some(t => /undefined|NaN|null/.test(t)), 'An empty career draws dashes');
  }

  // Head to head: a button only for two different athletes whose record is known.
  for (const route of ['h2h', 'h2h?p1=p-859', 'h2h?p1=p-859&p2=missing', 'h2h?p1=p-10&p2=p-10'])
    assert(!(await open(hosted, route, 'el')).html.includes('data-share'), route + ' offers no picture');
  const tallyOf = said => said.filter(t => /^\S+ : \S+$/.test(t));
  // What a pair's card should say: the tally only when the two have met.
  const pairCheck = async (a, b, where, payload, language) => {
    const {greek, number, points} = formatter(language), shared = [];
    const met = AthleteStats.pairShareCard(record(a.id).matches, a.id, b.id);
    const page = await open(payload, `h2h?p1=${a.id}&p2=${b.id}&page=1`, language, {device: {canShare: () => true, share: async data => { shared.push(data); }}});
    const tally = page.html.match(/<div class="compare-tally">[\s\S]*?<\/div>/)[0];
    assert(tally.includes(control), where + 'the button sits with the record');
    assert.notEqual(await page.share(), 'true');
    const said = page.texts().map(t => t.text), has = text => assert(says(said, text), where + 'the card says ' + text + ', not ' + JSON.stringify(said));
    has(greek ? 'Σύγκριση αθλητών' : 'Head to head');
    const between = met.meetings ? met.wins.map(n => number(n)).join(' : ') :
      greek ? 'Καμία συνάντηση στο αρχείο' : 'No meetings in the archive';
    has(between);
    if (met.meetings) {
      has(greek ? `${number(met.meetings)} ${met.meetings === 1 ? 'συνάντηση' : 'συναντήσεις'} στο αρχείο` : `${number(met.meetings)} ${met.meetings === 1 ? 'meeting' : 'meetings'} in the archive`);
      assert.deepEqual(tallyOf(said), [between], where + 'one tally');
    } else {
      assert.deepEqual(tallyOf(said), [], where + 'two athletes who never met have no tally on the card');
      assert(!/\d\s*[:–-]\s*\d/.test(shared[0].title), where + 'nor in what the share sheet is told');
    }
    for (const p of [a, b]) {
      assert.equal(said.filter(t => t === p.name).length, 2, where + p.name + ' is named beside the record and beside its points');
      points(AthleteStats.shareCard([], p.id, general(p.id))).forEach(has);
    }
    const height = text => page.texts().find(t => t.text === text).y;
    assert(height(a.name) < height(between) && height(between) < height(b.name), where + 'what stands between the names');
    has(`thanospolimeridis.github.io/pofepa-stats/#h2h?p1=${a.id}&p2=${b.id}`);
    assert.deepEqual([shared[0].files[0].name, shared[0].url], [`pofepa-stats-${a.id}-${b.id}.png`, `https://thanospolimeridis.github.io/pofepa-stats/#h2h?p1=${a.id}&p2=${b.id}`]);
    assert.deepEqual([page.sheet.width, page.sheet.height], [1080, 1350]);
    assert(page.texts().every(t => t.x >= 60 && t.x <= 1020 && t.y > 60 && t.y < 1320), where + 'all text sits inside the card');
    return met;
  };
  const [a, b] = ['p-10', 'p-114'].map(pid => bootstrap.players.find(p => p.id === pid));
  let pairWant;
  for (const [edition, payload] of [['hosted', hosted], ['offline', offline]]) for (const language of ['el', 'en'])
    pairWant = await pairCheck(a, b, `${edition} ${language} pair: `, payload, language);
  // Two athletes who never met, found in the built data: someone with matches and points whom the first has never played.
  const faced = new Set(own.matches.flatMap(m => [m.p1, m.p2]));
  const stranger = bootstrap.players.find(p => p.archive && p.registration && p.stats.played > 0 && p.name !== player.name && p.name.length <= 30 && !faced.has(p.id) && general(p.id).length);
  if (stranger) for (const [edition, payload] of [['hosted', hosted], ['offline', offline]]) for (const language of ['el', 'en']) {
    const met = await pairCheck(player, stranger, `${edition} ${language} never met: `, payload, language);
    assert.equal(met.meetings, 0);
  }
  // Only one archive arrived: the record is still known, and the other side's points come from the latest list.
  const half = await openWith(hosted, `h2h?p1=${a.id}&p2=${b.id}`, 'en', b.archive);
  assert(half.html.includes('h2h-failed') && half.html.includes('data-share'), 'One archive is enough for the picture');
  await half.share();
  const halfSaid = half.texts().map(t => t.text);
  assert.deepEqual(tallyOf(halfSaid), pairWant.meetings ? [pairWant.wins.join(' : ')] : [], 'The record from the archive that arrived');
  assert(!halfSaid.some(t => /undefined|NaN|null/.test(t)));
  const neither = await openWith(hosted, `h2h?p1=${a.id}&p2=${b.id}`, 'en', a.archive, b.archive);
  assert(!neither.html.includes('data-share'), 'No picture when neither archive arrived');
  console.log('Passed share card checks.');
})().catch(error => { console.error(error); process.exit(1); });

// As open(), with the named archive files failing to download.
async function openWith(payload, route, language, ...failing) {
  const real = fs.readFileSync;
  fs.readFileSync = (file, ...rest) => { if (failing.some(name => String(file).endsWith(name))) throw new Error('unavailable'); return real(file, ...rest); };
  try { return await open(payload, route, language); } finally { fs.readFileSync = real; }
}
