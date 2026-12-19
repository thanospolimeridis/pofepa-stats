/* "This is me": the stored mark (src/core.js) and what the built site does with
 * it: the control on an athlete's page, the card on Home in both editions, and
 * Head to head starting with the marked athlete.
 * Run after build: node tests/me.js. No browser or network is used. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const C = require('../src/core.js');
const Evidence = require('../src/evidence.js');
const AthleteStats = require('../src/athlete-stats.js');
const root = path.resolve(__dirname, '..');

// The stored mark: anything unreadable is nobody.
{
  for (const text of ['', 'el', 'null', '[]', '{bad json', '{"v":2,"id":"p-1"}', '{"v":1}', '{"v":1,"id":7}', '{"v":1,"id":""}', '{"v":1,"id":["p-1"]}',
    JSON.stringify({v: 1, id: 'p-' + '9'.repeat(80)})]) assert.equal(C.readMe(text), '', text);
  assert.equal(C.readMe(C.writeMe('p-859')), 'p-859', 'Round trip');
  assert.equal(C.readMe(C.writeMe('p-old'), {'p-old': 'p-new'}), 'p-new', 'The id follows a profile redirect');
  assert.equal(C.readMe(C.writeMe('constructor'), {}), 'constructor', 'An id is never looked up on the redirect object’s prototype');
  assert.equal(C.readMe(C.writeMe('p-1'), {'p-1': 7}), 'p-1', 'A redirect that is not an id is ignored');
}

// The club's fixtures ahead: after its latest result in each competition, one from each competition in turn.
{
  const seasonOf = id => ({league: '2026-2027', cup: '2026-2027', old: '2025-2026'})[id];
  const f = (id, event, round, clubs, extra = {}) => ({id, event, round, clubs, home: clubs[0], away: clubs[1], status: 'scheduled', schedule_note: '', ...extra});
  const fixtures = [
    f('a', 'league', '1η', ['me', 'x']),
    f('b', 'league', '2η', ['y', 'me'], {status: 'reported', score: [5, 0]}),
    f('c', 'league', '3η', ['me', 'z'], {schedule_note: 'Μηδενισμός και των δύο ομάδων'}),
    f('d', 'league', '4η', ['w', 'me']), f('e', 'league', '5η', ['me', 'v']), f('g', 'league', '6η', ['u', 'me']),
    f('h', 'cup', 'Α΄ γύρος', ['me', 'q']), f('i', 'league', '7η', ['me', '']), f('j', 'old', '9η', ['me', 'x']),
    f('k', 'league', '2η', ['x', 'y']), f('l', 'cup', 'Α΄ γύρος', ['z', 'w'], {status: 'reported', score: [4, 1]}),
  ];
  const next = C.teamNext(fixtures, 'me', seasonOf);
  assert.equal(next.total, 4, 'A row waiting behind a later result, a settled row, a bye and an older season are not ahead');
  assert.deepEqual(next.rows.map(r => [r.fixture.id, r.event, r.round]), [['d', 'league', '4η'], ['h', 'cup', 'Α΄ γύρος'], ['e', 'league', '5η']]);
  assert.deepEqual(C.teamNext(fixtures, 'me', seasonOf, 1).rows.map(r => r.fixture.id), ['d']);
  assert.deepEqual(C.teamNext(fixtures, 'x', seasonOf).rows.map(r => r.fixture.id), ['a', 'k'], 'With no result yet, every waiting fixture is ahead');
  assert.deepEqual(C.teamNext(fixtures, 'z', seasonOf), {total: 0, rows: []}, 'Nothing is ahead once the latest fixture has its result');
  assert.deepEqual(C.teamNext(fixtures, 'nobody', seasonOf), {total: 0, rows: []});
  // A league that is not played in round order: a round behind the latest result is still ahead while the dates
  // its heading or deadline prints have not passed on the day the sources were checked.
  const loose = [
    f('m', 'league', '1η Αγωνιστική (28/9-04/10/2026)', ['me', 'x']),
    f('n', 'league', '2η Αγωνιστική (11-17/1/2027)', ['y', 'me']),
    f('o', 'league', '3η Αγωνιστική (9-16 /11/2026 )', ['me', 'z'], {deadline: '29/12/2026'}),
    f('p', 'league', '4η Αγωνιστική (21/12/2026 - 10/1/2027)', ['w', 'me'], {status: 'reported', score: [5, 3]}),
    f('q', 'league', '5η Αγωνιστική (5-11/4/2027)', ['me', 'v']),
  ];
  assert.deepEqual(C.teamNext(loose, 'me', seasonOf, 3, '2026-12-18').rows.map(r => r.fixture.id), ['n', 'o', 'q'], 'Dates still to come keep a round ahead; dates that have passed do not');
  assert.deepEqual(C.teamNext(loose, 'me', seasonOf, 3, '2026-12-29').rows.map(r => r.fixture.id), ['n', 'o', 'q'], 'The day itself has not passed');
  assert.deepEqual(C.teamNext(loose, 'me', seasonOf, 3, '2026-12-30').rows.map(r => r.fixture.id), ['n', 'q']);
  assert.deepEqual(C.teamNext(loose, 'me', seasonOf).rows.map(r => r.fixture.id), ['q'], 'Without a day to compare with, only what follows the latest result is ahead');
}

/* The built site. Every example is chosen from the built data by what the case
 * needs, and what the page should show is worked out here from the data files,
 * so the checks hold whatever the data is; a case with no example in the data is
 * skipped and named at the end. */
const html = name => fs.readFileSync(path.join(root, 'dist', name), 'utf8');
const payloadOf = text => JSON.parse(text.match(/<script type="application\/json" id="site-data">(.*?)<\/script>/s)[1]);
const hosted = payloadOf(html('index.html')), offline = payloadOf(html('offline.html'));
const files = new Map(), gunzip = file => files.get(file) || files.set(file, JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(root, 'dist', file))))).get(file);
const bootstrap = gunzip(hosted.bootstrap);
const code = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');
const CARD = /<section class="panel me-card"[\s\S]*?<\/section>/;
const PART = key => new RegExp(`(<div class="me-part[^"]*" data-me-part="${key}"><h3>)([\\s\\S]*?)(</h3><div class="me-body">)([\\s\\S]*?)(</div></div>)`);
const skipped = [];

const clubIds = new Set(bootstrap.clubs.map(c => c.id)), playerOf = new Map(bootstrap.players.map(p => [p.id, p]));
const seasons = new Map(bootstrap.events.map(e => [e.id, e.season])), seasonOf = id => seasons.get(id);
const generals = bootstrap.snapshots.filter(s => s.region === 'national' && s.list === 'ΓΕΝΙΚΟΣ').sort((a, b) => a.period < b.period ? -1 : 1);
const general = generals.at(-1), previous = generals.at(-2);
const rowsOf = snapshot => snapshot ? snapshot.rows || gunzip(snapshot.archive) : null;
const generalRows = rowsOf(general) || [], previousRows = rowsOf(previous);
const FIXTURES = bootstrap.archives?.fixtures, fixtures = FIXTURES ? gunzip(FIXTURES) : [];

// The fixtures a club has ahead, worked out apart from the site's code: its rows of the newest season, without byes,
// that come after its latest row with a result in each competition, or whose round still prints a date on or after
// the day the sources were checked; taken one competition at a time, three at most. `stale` are the other rows
// still waiting behind a later result.
const newestSeason = fixtures.reduce((newest, f) => (seasonOf(f.event) || '') > newest ? seasonOf(f.event) : newest, '');
const label = f => String(f.round || '').trim().replace(/\s+/g, ' ');
const hasResult = f => f.status === 'reported' || /μηδενισμ|α\s*[./]\s*α/.test(C.fold(f.schedule_note || ''));
const AS_OF = bootstrap.coverage.as_of;
const toCome = f => [...`${f.round || ''} ${f.deadline || ''}`.matchAll(/(\d+)\s*\/\s*(\d+)\s*\/\s*(\d{4})/g)].some(([, day, month, year]) => new Date(Date.UTC(year, month - 1, day)) >= new Date(AS_OF));
const plans = new Map();
function ahead(club) {
  if (plans.has(club)) return plans.get(club);
  const competitions = new Map();
  for (const f of fixtures) if (f.clubs?.includes(club) && f.clubs[0] && f.clubs[1] && seasonOf(f.event) === newestSeason) competitions.set(f.event, [...(competitions.get(f.event) || []), f]);
  const queues = [], stale = [], rows = [];
  for (const all of competitions.values()) {
    const latest = all.findLastIndex(hasResult), rest = all.filter((f, i) => !hasResult(f) && (i > latest || toCome(f)));
    stale.push(...all.slice(0, latest + 1).filter(f => !hasResult(f) && !toCome(f)));
    const queue = [...new Set(rest.map(label))].flatMap(round => rest.filter(f => label(f) === round));
    if (queue.length) queues.push(queue);
  }
  for (let i = 0; rows.length < 3 && queues.some(q => i < q.length); i++) for (const q of queues) if (i < q.length && rows.length < 3) rows.push(q[i]);
  return plans.set(club, {rows, total: queues.reduce((n, q) => n + q.length, 0), stale}).get(club);
}

// The examples. `pick` narrows a list by each wish in turn, keeping the wider list when a wish leaves nobody.
const pick = (list, ...wishes) => wishes.reduce((best, wish) => best.some(wish) ? best.filter(wish) : best, list)[0];
const inPrevious = p => Boolean(previousRows?.some(r => r[0] === p.id && r[2] != null));
const ranked = generalRows.filter(r => r[2] != null).map(r => playerOf.get(r[0])).filter(p => p?.archive && p.stats?.played > 0);
const withClub = ranked.filter(p => clubIds.has(p.club));
const examples = {
  // A club with fixtures ahead; if there is one, a club that also has a row waiting behind a later result.
  busy: pick(withClub.filter(p => ahead(p.club).rows.length), p => ahead(p.club).stale.length, inPrevious),
  // A club with nothing ahead.
  quiet: pick(withClub.filter(p => !ahead(p.club).rows.length), inPrevious),
  // An athlete with no club the archive knows.
  loner: pick(bootstrap.players.filter(p => p.archive && !clubIds.has(p.club)), p => p.stats?.played > 0, p => generalRows.some(r => r[0] === p.id && r[2] != null)),
};
const main = examples.busy || examples.quiet || ranked[0] || bootstrap.players.find(p => p.archive);
const man = pick(bootstrap.players, p => !String(p.category || '').startsWith('ΓΥΝ'), p => p.id === main.id);
const woman = bootstrap.players.find(p => String(p.category || '').startsWith('ΓΥΝ'));
const other = bootstrap.players.find(p => p.archive && p.id !== main.id && p.id !== man.id);
const isWoman = p => String(p.category || '').startsWith('ΓΥΝ');

// One browser store for both keys; `refuse` makes every write fail.
const memory = (start = {}) => {
  const values = {...start};
  return {values, refuse: false,
    getItem: key => key in values ? values[key] : null,
    setItem(key, text) { if (this.refuse) throw new Error('quota'); values[key] = String(text); },
    removeItem(key) { if (this.refuse) throw new Error('denied'); delete values[key]; }};
};
const marked = id => memory({'pofepa-me': C.writeMe(id)});

function open(payload, route, {storage = memory(), language = 'el', fail = () => false} = {}) {
  storage.values['pofepa-lang'] = language;
  const handlers = {}, windowHandlers = {}, requests = [], errors = [], written = [];
  let markup = '', replaced = false;
  /* The card as the page reaches into it: a part's heading and body can be written, and the busy mark removed.
   * Replacing the whole card is noticed, because the page must not do it (focus inside the card would be lost). */
  const card = {
    set outerHTML(value) { replaced = true; markup = markup.replace(CARD, () => value); },
    removeAttribute(name) { markup = markup.replace(CARD, text => text.replace(new RegExp(`^(<section[^>]*?) ${name}="[^"]*"`), '$1')); },
    querySelector(selector) {
      const key = selector.match(/^\[data-me-part="(\w+)"\]$/)?.[1];
      if (!key || !PART(key).test(markup)) return null;
      const write = change => { written.push(key); markup = markup.replace(PART(key), (all, start, heading, middle, body, end) => change({start, heading, middle, body, end})); };
      return {classList: {contains: name => markup.match(PART(key))[1].match(/class="([^"]*)"/)[1].split(' ').includes(name)}, querySelector: inner => inner === 'h3' ? {set textContent(value) { write(p => p.start + C.escape(value) + p.middle + p.body + p.end); }} :
        inner === '.me-body' ? {set innerHTML(value) { write(p => p.start + p.heading + p.middle + value + p.end); }} : null};
    },
  };
  const app = {
    addEventListener: (type, callback) => { (handlers[type] ||= []).push(callback); },
    get innerHTML() { return markup; },
    set innerHTML(value) { markup = value; },
    querySelector: selector => selector === '#home-me' && CARD.test(markup) ? card : null,
  };
  const context = {
    Pofepa: C, PofepaEvidence: Evidence, PofepaAthleteStats: AthleteStats, Blob, Response, DecompressionStream, Uint8Array, atob,
    URLSearchParams, Intl, setTimeout, clearTimeout, console: {error: error => errors.push(error), log: console.log, warn() {}},
    document: {getElementById: id => id === 'site-data' ? {textContent: JSON.stringify(payload)} : app,
      documentElement: {}, querySelector: () => ({addEventListener() {}})},
    location: {hash: '#' + route}, window: {addEventListener: (type, callback) => { (windowHandlers[type] ||= []).push(callback); }, scrollTo() {}}, localStorage: storage,
    fetch: async request => {
      const file = request.split('?')[0];
      requests.push(file);
      return fail(file) ? new Response('', {status: 503}) : new Response(fs.readFileSync(path.join(root, 'dist', file)));
    },
  };
  vm.runInNewContext(code, context, require('./lib/source.js')('app.js', {timeout: 60000}));
  const page = {
    requests, errors, storage,
    get html() { return markup; },
    get card() { return markup.match(CARD)?.[0] || ''; },
    get replaced() { return replaced; },
    // The parts of the card the page wrote into after drawing it.
    get written() { return [...new Set(written)]; },
    // Another page in the same visit, with everything downloaded so far still in memory.
    async go(next) {
      context.location.hash = '#' + next;
      for (const handler of windowHandlers.hashchange || []) handler({});
      for (let i = 0; i < 400 && !(markup.includes('<main') && !markup.includes('role="status">Loading archive') && !markup.includes('role="status">Φόρτωση αρχείου')); i++) await new Promise(resolve => setTimeout(resolve, 10));
    },
    click: target => { for (const handler of handlers.click || []) handler({target}); },
    // The card is complete once nothing in it is still loading.
    async filled() { for (let i = 0; i < 400 && this.card.includes('aria-busy'); i++) await new Promise(resolve => setTimeout(resolve, 10)); return this.card; },
  };
  return context.window.pofepaReady.then(() => page);
}
// The page's own button, as far as the click handlers use it.
function control(id) {
  const mark = {hidden: true}, status = {textContent: ''};
  return {mark, status, attrs: {}, textContent: '', dataset: {me: id},
    setAttribute(name, value) { this.attrs[name] = value; }, removeAttribute(name) { delete this.attrs[name]; },
    parentElement: {querySelector: selector => selector === '.me-mark' ? mark : selector === '.me-status' ? status : null},
    closest() { return this; }};
}
const count = (text, pattern) => (text.match(pattern) || []).length;
const english = (value, digits = 0) => new Intl.NumberFormat('en-GB', {maximumFractionDigits: digits}).format(value);
const head = card => card.match(/<div class="me-head">[\s\S]*?<div class="me-parts">/)?.[0];
const partOf = (card, key) => card.match(PART(key))?.[0] || '';

// A complete card in English, against what the data files say about the athlete.
function checkCard(card, p, why) {
  assert(card.includes(`<a href="#player/${p.id}">${C.escape(p.name)}</a>`) && card.includes(`href="#h2h?p1=${p.id}"`), why + ': the card names the athlete and links to the profile and to a comparison');
  assert(!card.includes('aria-busy') && !card.includes('Loading'), why + ': nothing is left loading');
  // Points, position and the change from the list before.
  const row = generalRows.find(r => r[0] === p.id), before = previousRows?.find(r => r[0] === p.id);
  if (row && row[2] != null) {
    assert(card.includes(`<b>${english(row[2], 3)}</b> points${row[1] != null ? ` · Position ${english(row[1])}` : ''}`), why + ': the latest general-ranking points and position');
    const diff = before && before[2] != null ? row[2] - before[2] : null;
    if (diff == null) assert(!card.includes('class="me-change"'), why + ': no change without points in the list before');
    else assert(card.includes(`<p class="me-change"><span class="${diff > 0 ? 'gain' : diff < 0 ? 'loss' : 'muted'}">${diff > 0 ? '+' : diff < 0 ? '−' : '±'}${english(Math.abs(diff), 3)}</span> points since `),
      why + ': the change in points from the list before');
  } else assert(partOf(card, 'points').includes('not listed'), why + ': an athlete outside the list is said to be');
  // The last ten results, newest first.
  const mine = (gunzip(p.archive)[p.id]?.matches || []).filter(m => m.p1 === p.id || m.p2 === p.id);
  const latest = mine.sort((a, b) => a.date !== b.date ? (a.date < b.date ? 1 : -1) : a.id < b.id ? -1 : 1).slice(0, 10);
  const won = m => m.score[m.p1 === p.id ? 0 : 1] > m.score[m.p1 === p.id ? 1 : 0];
  assert.deepEqual([...partOf(card, 'form').matchAll(/<li class="form-mark (won|lost)[^"]*"><a href="#player\/([^"?]+)/g)].map(m => [m[1], m[2]]), latest.map(m => [won(m) ? 'won' : 'lost', p.id]),
    why + ': the last ten results as form marks that open the athlete’s match history');
  if (latest.length) assert(partOf(card, 'form').includes(`Last ${latest.length} matches · ${latest.filter(won).length}–${latest.filter(m => !won(m)).length}`), why + ': the form is headed by its record');
  else assert(partOf(card, 'form').includes('No archived matches.'), why + ': no matches is said');
  // The club's fixtures ahead.
  const part = partOf(card, 'fixtures');
  if (!clubIds.has(p.club)) return assert.equal(part, '', why + ': no fixtures part without a club');
  const plan = ahead(p.club), opponent = f => f.clubs[f.clubs[0] === p.club ? 1 : 0];
  const shown = [...part.matchAll(/<li><span class="me-round">([\s\S]*?)<\/span><span>(?:<a href="#team\/([^"]+)">)?/g)].map(m => [m[1], m[2] || '']);
  assert.deepEqual(shown, plan.rows.map(f => [label(f) ? C.escape(label(f)) : 'Round not specified', clubIds.has(opponent(f)) ? opponent(f) : '']),
    why + ': the fixtures ahead, each with its round as written and the opponent');
  for (const f of plan.stale) assert(!shown.some(([round, club]) => round === C.escape(label(f)) && club === opponent(f)), why + ': a fixture waiting behind a later result is not shown as next');
  assert.equal(part.includes('No fixtures ahead.'), !plan.rows.length, why + ': nothing ahead is said');
  assert.equal(part.includes(`>All · ${english(plan.total)}</a>`), plan.total > plan.rows.length, why + ': the rest are a link away');
}

(async () => {
  // The athlete page: marking, undoing, a reload, and a browser that refuses to save.
  {
    const wording = isWoman(man) ? 'Αυτή είμαι εγώ' : 'Αυτός είμαι εγώ';
    const profile = await open(hosted, 'player/' + man.id);
    assert(profile.html.includes(`<div class="me-control"><span class="me-mark" hidden>`) && profile.html.includes(`<button type="button" class="me-toggle" data-me="${man.id}">${wording}</button>`), 'An athlete page offers the mark');
    const actions = profile.html.match(/<div class="profile-actions">[\s\S]*?<\/div>/)[0];
    assert(!actions.includes('data-me'), 'The mark is not a third button in the header’s action row');
    const button = control(man.id);
    profile.click(button);
    assert.equal(profile.storage.values['pofepa-me'], C.writeMe(man.id), 'Marking is saved under its own key');
    assert.equal(profile.storage.values['pofepa-follow'], undefined, 'The follow list is left alone');
    assert.deepEqual([button.textContent, button.mark.hidden, button.attrs['aria-label']], ['Αναίρεση', false, 'Αναίρεση: ' + wording]);
    assert.equal(profile.requests.filter(file => !file.startsWith('data/')).length, 0, 'Nothing is sent anywhere');

    const reloaded = await open(hosted, 'player/' + man.id, {storage: profile.storage, language: 'en'});
    assert(reloaded.html.includes(`<span class="me-mark"><span aria-hidden="true">✓</span> This is me</span><button type="button" class="me-toggle" data-me="${man.id}" aria-label="Undo: This is me">Undo</button>`), 'A reload keeps the mark');
    if (other) assert((await open(hosted, 'player/' + other.id, {storage: profile.storage})).html.includes('<span class="me-mark" hidden>'), 'Another athlete’s page is not marked');
    else skipped.push('another athlete’s page');
    const undo = control(man.id);
    reloaded.click(undo);
    assert(!('pofepa-me' in reloaded.storage.values), 'Undo removes the mark');
    assert.deepEqual([undo.textContent, undo.mark.hidden, undo.attrs['aria-label'], undo.status.textContent], ['This is me', true, undefined, 'Removed.']);
    assert.equal((await open(hosted, 'home', {storage: reloaded.storage})).card, '', 'No card once the mark is undone');

    if (woman) assert((await open(hosted, 'player/' + woman.id)).html.includes(`data-me="${woman.id}">Αυτή είμαι εγώ</button>`), 'A woman’s page words the mark for her');
    else skipped.push('a woman’s page');

    const blocked = memory();
    blocked.refuse = true;
    const refused = await open(hosted, 'player/' + man.id, {storage: blocked, language: 'en'}), pressed = control(man.id);
    refused.click(pressed);
    assert.deepEqual([pressed.textContent, pressed.mark.hidden], ['This is me', true], 'A refused write does not claim the mark');
    assert(pressed.status.textContent.includes('does not allow saving'));
  }

  // A mark the archive cannot use: a moved profile is followed, a missing one is nobody.
  {
    const moved = Object.entries(bootstrap.player_redirects || {}).find(([, to]) => playerOf.has(to));
    if (moved) {
      const page = await open(hosted, 'player/' + moved[1], {storage: marked(moved[0])});
      assert(page.html.includes('<span class="me-mark"><span'), 'A redirected profile stays marked under its new id');
    } else skipped.push('a redirected profile');
    for (const storage of [marked('p-gone'), memory({'pofepa-me': '{broken'})]) {
      const home = await open(hosted, 'home', {storage});
      assert.equal(home.card, '', 'An unusable mark shows no card');
      assert.equal(home.errors.length, 0);
    }
  }

  // Home, hosted: the bootstrap part at once, the rest after the page is drawn, filled in place.
  const needsArchive = main.stats?.played !== 0, hasClub = clubIds.has(main.club);
  let hostedCard;
  {
    const plain = await open(hosted, 'home');
    assert.equal(plain.card, '', 'No mark, no card');
    await new Promise(resolve => setTimeout(resolve, 50));
    assert(!plain.requests.includes(main.archive) && !plain.requests.includes(FIXTURES), 'No mark, no extra download');

    const home = await open(hosted, 'home', {storage: marked(main.id), language: 'en'});
    const first = home.card;
    assert(home.html.indexOf('class="home-head"') < home.html.indexOf('id="home-me"') && home.html.indexOf('id="home-me"') < home.html.indexOf('class="panel lead-ranking"'), 'The card sits above the ranking table');
    assert(first.includes(`<a href="#player/${main.id}">${C.escape(main.name)}</a>`) && first.includes('href="#h2h?p1=' + main.id + '"'), 'The first paint names me and links to my profile and to a comparison');
    const row = generalRows.find(r => r[0] === main.id);
    if (row && row[2] != null) assert(first.includes(`<b>${english(row[2], 3)}</b> points`), 'The first paint has my latest general-ranking points');
    if (needsArchive) {
      assert(first.includes('aria-busy="true"') && !first.includes('class="form-strip"'), 'The results are not in the bootstrap');
      assert(/<div class="me-part me-form me-wait" data-me-part="form">/.test(first), 'A part that is still to come holds its room');
    }
    if (hasClub) assert(/<div class="me-part me-wait" data-me-part="fixtures">/.test(first), 'The fixtures are not in the bootstrap either');
    hostedCard = await home.filled();
    assert.equal(home.requests.includes(main.archive), needsArchive, 'My archive is downloaded afterwards');
    assert.equal(home.requests.includes(FIXTURES), hasClub, 'The fixtures are downloaded for an athlete with a club');
    assert.equal(home.errors.length, 0);
    assert(!home.replaced, 'The card is filled in place, never replaced');
    assert.equal(head(hostedCard), head(first), 'The card’s own links are left as they were');
    if (hasClub) assert.equal(partOf(hostedCard, 'fixtures').match(/<h3>[\s\S]*?<\/h3>/)[0], partOf(first, 'fixtures').match(/<h3>[\s\S]*?<\/h3>/)[0], 'and so is the link to my club');
    assert.equal(count(hostedCard, / me-wait"/g), count(first, / me-wait"/g), 'A filled part keeps the room it held, so the page below does not move');
    checkCard(hostedCard, main, 'hosted');

    // Another ranking list on Home: the general list before is fetched for the card alone.
    const veterans = await open(hosted, 'home?list=BET%2050-59', {storage: marked(main.id), language: 'en'});
    checkCard(await veterans.filled(), main, 'another ranking list');
    if (previous?.archive) assert(veterans.requests.includes(previous.archive), 'The general list before is downloaded under any ranking list');

    // A failed download leaves what the bootstrap has, says so, and is no page error.
    const failed = await open(hosted, 'home', {storage: marked(main.id), language: 'en', fail: file => file === main.archive || file === FIXTURES});
    const partial = await failed.filled();
    assert.equal(count(partial, /Could not be loaded/g), Number(needsArchive) + Number(hasClub), 'A failed download is said in the card, part by part');
    assert(!partial.includes('aria-busy') && partial.includes(`<a href="#player/${main.id}">`));
    assert.equal(failed.errors.length, 0);
    assert(failed.html.includes('class="panel lead-ranking"'), 'The rest of Home is unaffected');
  }

  // Home after my own page in the same visit: my results are already here, so that part is drawn complete and
  // is not written again when the fixtures arrive (a link in it that has the keyboard focus keeps it).
  if (needsArchive && hasClub) {
    const visit = await open(hosted, 'player/' + main.id, {storage: marked(main.id), language: 'en'});
    await visit.go('home');
    const first = visit.card;
    assert(first.includes('class="form-strip"') && /<div class="me-part me-form" data-me-part="form">/.test(first) && /<div class="me-part me-wait" data-me-part="fixtures">/.test(first),
      'With my archive in memory the results are drawn at once and only the fixtures wait');
    checkCard(await visit.filled(), main, 'after my own page');
    assert(visit.written.includes('fixtures') && !visit.written.includes('form'), 'Only a part that was waiting is filled');
    assert.equal(partOf(visit.card, 'form'), partOf(first, 'form'), 'A complete part is left exactly as it was');
  } else skipped.push('an athlete with results and a club, for a card with one part already loaded');

  // Home, offline: the whole card at once, nothing downloaded, the same as hosted.
  {
    const home = await open(offline, 'home', {storage: marked(main.id), language: 'en'});
    assert.equal(home.requests.length, 0, 'The offline edition downloads nothing');
    assert.equal(home.card, hostedCard.replaceAll(' me-wait"', '"'), 'The card is the same hosted and offline');
  }

  // The other kinds of athlete: a club with fixtures ahead (and a stale row behind them, if the data has one),
  // a club with nothing ahead, and an athlete with no club, for whom the fixtures are not downloaded at all.
  for (const [kind, p] of Object.entries(examples)) {
    if (!p) { skipped.push({busy: 'a club with fixtures ahead', quiet: 'a club with nothing ahead', loner: 'an athlete with no club'}[kind]); continue; }
    if (p.id === main.id && kind !== 'loner') continue;
    const home = await open(hosted, 'home', {storage: marked(p.id), language: 'en'});
    checkCard(await home.filled(), p, kind);
    assert.equal(home.errors.length, 0);
    if (kind === 'loner') assert(!home.requests.includes(FIXTURES), 'An athlete with no club needs no fixtures: they are not downloaded');
  }
  if (examples.busy && !ahead(examples.busy.club).stale.length) skipped.push('a fixture waiting behind a later result');

  // Head to head opens with me as the first athlete unless the address names one.
  {
    const first = text => text.match(/<input id="compare-a"[^>]*>/)[0], second = text => text.match(/<input id="compare-b"[^>]*>/)[0];
    const mine = `value="${C.escape(main.name)} · `;
    const bare = await open(hosted, 'h2h', {storage: marked(main.id)});
    assert(first(bare.html).includes(mine) && second(bare.html).includes('value=""'), 'With no first athlete, it is me');
    assert(!bare.requests.includes(main.archive), 'Filling me in downloads nothing');
    const offlineBare = await open(hosted, 'h2h', {storage: marked(main.id), fail: file => file === main.archive});
    assert(first(offlineBare.html).includes(mine) && !offlineBare.html.includes('id="retry"') && offlineBare.errors.length === 0, 'so the page cannot fail on my archive');
    const self = await open(hosted, 'h2h?p2=' + main.id, {storage: marked(main.id)});
    assert(first(self.html).includes('value=""') && second(self.html).includes(mine), 'I am not compared with myself');
    const nobody = await open(hosted, 'h2h');
    assert(first(nobody.html).includes('value=""'), 'Without a mark the first athlete is empty');
    if (other) {
      const named = await open(hosted, 'h2h?p1=' + other.id, {storage: marked(main.id)});
      assert(!first(named.html).includes(mine), 'An address that names the first athlete is left as it is');
      const pair = await open(hosted, 'h2h?p2=' + other.id, {storage: marked(main.id), language: 'en'});
      assert(pair.requests.includes(main.archive) && pair.html.includes('id="h2h-stats"') && !pair.html.includes('h2h-failed'), 'Me against the named second athlete, with my archive loaded');
    } else skipped.push('a second athlete for Head to head');
  }
  if (skipped.length) console.log('me: no example in the data for ' + skipped.join(', '));
  console.log('me: ok');
})().catch(error => { console.error(error); process.exitCode = 1; });
