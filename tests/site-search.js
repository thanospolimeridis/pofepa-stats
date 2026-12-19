/* Site search: the matching (Pofepa.siteSearch) and the box in the header of the
 * built site: its markup on every page, suggestions for an athlete typed in
 * Latin letters, a team and a competition, the keyboard, the "/" shortcut, the
 * magnifier button, the side menu's width being crossed, and a box that
 * survives the header being redrawn.
 * Run after build: node tests/site-search.js. No browser or network is used. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const C = require('../src/core.js');
const Evidence = require('../src/evidence.js');
const AthleteStats = require('../src/athlete-stats.js');
const root = path.resolve(__dirname, '..');

// The matching.
{
  const players = [{id: 'p-1', name: 'ΠΑΠΑΔΟΠΟΥΛΟΣ ΓΕΩΡΓΙΟΣ', registration: '12', club: 'c-1'}, {id: 'p-2', name: 'ΓΕΩΡΓΙΟΥ ΠΑΠΑΣ', registration: '120', club: 'c-2'},
    {id: 'p-3', name: 'ΝΤΟΥΣΗΣ ΜΠΑΜΠΗΣ', registration: '', club: 'c-1'}];
  const clubs = [{id: 'c-1', name: 'ΑΚΤΩΡ'}, {id: 'c-2', name: 'Α.Σ. ΠΑΠΑΓΟΥ'}, {id: 'c-3', name: 'ΠΑΠΑΓΟΣ'}, {id: 'c-4', name: 'ΠΑΠΑΓΟΥ Β'}];
  const events = [{id: 'e-1', name: 'Α1 ΚΑΤΗΓΟΡΙΑ ΑΤΤΙΚΗΣ', season: '2025-2026'}, {id: 'e-2', name: 'Α1 ΚΑΤΗΓΟΡΙΑ ΑΤΤΙΚΗΣ', season: '2026-2027'},
    {id: 'e-3', name: 'ΚΥΠΕΛΛΟ', season: '2011-2012'}, {id: 'e-4', name: 'ΠΑΠΑΓΟΥ OPEN', season: '2024-2025'}];
  const ranked = {'c-2': 1, 'c-3': 9, 'c-4': 4}, played = {'p-1': 5, 'p-2': 50, 'p-3': 2};
  const find = (query, limits) => C.siteSearch(query, {players, clubs, events}, {playerText: p => [p.name, p.registration, clubs.find(c => c.id === p.club).name].join(' '),
    played: p => played[p.id], clubWeight: c => ranked[c.id] || 0, limits});
  const ids = group => group.results.map(r => r.id);
  const papa = find('papa');
  assert.deepEqual([ids(papa.players), ids(papa.clubs), ids(papa.events)], [['p-1', 'p-2'], ['c-3', 'c-4', 'c-2'], ['e-4']],
    'Latin letters find Greek names of every kind; names starting with the query first, then the heavier record');
  assert.deepEqual([papa.players.total, papa.clubs.total, papa.events.total], [2, 3, 1]);
  assert.deepEqual(ids(find('Παπαγου', {clubs: 1}).clubs), ['c-4'], 'A limit keeps the best match');
  assert.equal(find('Παπαγου', {clubs: 1}).clubs.total, 2, 'and the total found');
  assert.deepEqual(ids(find('α1 αττικης').events), ['e-2', 'e-1'], 'The newest season of a competition comes first');
  assert.deepEqual(ids(find('attikis 2025').events), ['e-1'], 'A competition is found by name and season');
  assert.deepEqual(ids(find('aktor').players), ['p-1', 'p-3'], 'An athlete is found by team, most matches first');
  assert.deepEqual(ids(find('dousis babis').players), ['p-3'], 'Digraphs are read as they sound');
  assert.deepEqual(find('   '), {players: {total: 0, results: []}, clubs: {total: 0, results: []}, events: {total: 0, results: []}}, 'An empty query finds nothing');
  assert.deepEqual(C.siteSearch('x'), {players: {total: 0, results: []}, clubs: {total: 0, results: []}, events: {total: 0, results: []}});
}

/* The built site. The athlete, team and competition that are searched for are
 * taken from the built data, and how many suggestions to expect is read from the
 * totals the page reports, so the checks hold whatever the data is. */
const html = name => fs.readFileSync(path.join(root, 'dist', name), 'utf8');
const payloadOf = text => JSON.parse(text.match(/<script type="application\/json" id="site-data">(.*?)<\/script>/s)[1]);
const hosted = payloadOf(html('index.html')), offline = payloadOf(html('offline.html'));
const gunzip = file => JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(root, 'dist', file))));
const bootstrap = gunzip(hosted.bootstrap);
const code = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');
const attribute = (tag, name) => tag.match(new RegExp(` ${name}="([^"]*)"`))?.[1];
const decode = text => text.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const LIMITS = {players: 5, clubs: 3, events: 3};
const skipped = [];

/* The page with just enough of a document for the search box: the header's box,
 * field, list and button are rebuilt from the markup whenever the page is redrawn,
 * and the list's options from whatever the page wrote into it. */
function open(payload, route, {language = 'el'} = {}) {
  const handlers = {}, windowHandlers = {}, mediaHandlers = [], requests = [];
  const media = {matches: false, addEventListener: (type, callback) => { if (type === 'change') mediaHandlers.push(callback); }};
  let markup = '', parts = null, bottom = 120;
  const element = (extra = {}) => ({attrs: {}, classes: new Set(), dataset: {}, matches: () => false,
    setAttribute(name, value) { this.attrs[name] = String(value); }, getAttribute(name) { return this.attrs[name] ?? null; }, removeAttribute(name) { delete this.attrs[name]; },
    classList: null, closest() { return null; }, ...extra});
  const withClasses = el => { el.classList = {add: c => el.classes.add(c), remove: c => el.classes.delete(c), contains: c => el.classes.has(c), toggle: (c, on) => on ? el.classes.add(c) : el.classes.delete(c)}; return el; };
  function build() {
    const box = markup.match(/<div class="site-search( open)?" id="site-search-box" role="search"[^>]*>/), field = markup.match(/<input id="site-search"[^>]*>/)?.[0];
    const button = markup.match(/<button type="button" class="search-toggle"[^>]*>/)?.[0];
    if (!box || !field || !button) return null;
    const input = withClasses(element({id: 'site-search', value: decode(attribute(field, 'value') || ''), selectionStart: 0, isConnected: true,
      focus() { context.document.activeElement = this; }, blur() { if (context.document.activeElement === this) context.document.activeElement = null; },
      select() {}, setSelectionRange(at) { this.selectionStart = at; }, getBoundingClientRect: () => ({bottom})}));
    input.attrs['aria-expanded'] = attribute(field, 'aria-expanded');
    let written = '', options = [];
    const list = withClasses(element({hidden: true, scrollTop: 0, top: null, style: {setProperty: (name, value) => { list.top = [name, value]; }}, querySelectorAll: () => options}));
    Object.defineProperty(list, 'innerHTML', {
      get: () => written,
      set(value) {
        written = value;
        options = [...value.matchAll(/<a id="(site-search-opt-\d+)" role="option"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map(([, id, href, body]) => {
          const option = withClasses(element({id, body, scrollIntoView() {}, closest: selector => selector.includes('[role=option]') || selector === '.search-list' ? option : null}));
          option.attrs.href = decode(href);
          return option;
        });
      },
    });
    const status = {textContent: ''};
    const toggle = withClasses(element({focus() { context.document.activeElement = this; }, closest: selector => selector === 'button' || selector === '.search-toggle' ? toggle : null}));
    toggle.classes.add('search-toggle');
    toggle.attrs['aria-expanded'] = attribute(button, 'aria-expanded');
    const boxElement = withClasses(element({querySelector: selector => ({'#site-search': input, '#site-search-list': list, '#site-search-status': status})[selector] || null}));
    if (box[1]) boxElement.classes.add('open');
    return {box: boxElement, input, list, status, toggle, get options() { return options; }};
  }
  const app = {
    addEventListener: (type, callback) => { (handlers[type] ||= []).push(callback); },
    get innerHTML() { return markup; },
    set innerHTML(value) { markup = value; parts = build(); },
    querySelector: selector => ({'#site-search-box': parts?.box, '.search-toggle': parts?.toggle, '#site-search': parts?.input})[selector] || null,
  };
  const context = {
    Pofepa: C, PofepaEvidence: Evidence, PofepaAthleteStats: AthleteStats, Blob, Response, DecompressionStream, Uint8Array, atob,
    URLSearchParams, Intl, setTimeout, clearTimeout, console: {error: console.error, log: console.log, warn() {}},
    document: {getElementById: id => id === 'site-data' ? {textContent: JSON.stringify(payload)} : app, activeElement: null,
      documentElement: {}, querySelector: () => ({addEventListener() {}})},
    // As a browser keeps it: always with its "#".
    location: {current: '#' + route, get hash() { return this.current; }, set hash(value) { this.current = '#' + String(value).replace(/^#/, ''); }},
    window: {addEventListener: (type, callback) => { (windowHandlers[type] ||= []).push(callback); }, scrollTo() {}, matchMedia: query => { media.query = query; return media; }},
    localStorage: {getItem: key => key === 'pofepa-lang' ? language : null, setItem() {}},
    fetch: async request => { const file = request.split('?')[0]; requests.push(file); return new Response(fs.readFileSync(path.join(root, 'dist', file))); },
  };
  vm.runInNewContext(code, context, require('./lib/source.js')('app.js', {timeout: 60000}));
  const fire = (list, event) => { for (const handler of list || []) handler(event); return event; };
  const page = {
    context, requests, media,
    get html() { return markup; },
    get parts() { return parts; },
    get hash() { return context.location.hash; },
    type(text) { parts.input.value = text; fire(handlers.input, {target: parts.input}); return parts; },
    key(key, target = parts.input) { const event = {key, target, prevented: false, preventDefault() { this.prevented = true; }}; return fire(handlers.keydown, event); },
    slash(target, extra = {}) { const event = {key: '/', target, prevented: false, preventDefault() { this.prevented = true; }, ...extra}; return fire(windowHandlers.keydown, event); },
    press(target) { return fire(handlers.mousedown, {target, prevented: false, preventDefault() { this.prevented = true; }}); },
    click(target, extra = {}) { return fire(handlers.click, {target, preventDefault() {}, ...extra}); },
    // The window crossing the side menu's width, with the field ending at `at` in the new layout.
    resize(wide, at = bottom) { bottom = at; media.matches = wide; for (const handler of mediaHandlers) handler({matches: wide}); return parts; },
    hrefs() { return parts.options.map(o => o.attrs.href); },
    // What the page says it found for the text in the box, by group.
    found() { return Object.fromEntries(Object.keys(LIMITS).map(group => [group, Number((parts.list.innerHTML.match(new RegExp(`id="site-search-${group}">[^<]*<span>([^<]*)</span>`))?.[1] || '0').replace(/\D/g, ''))])); },
  };
  return context.window.pofepaReady.then(() => page);
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

/* An example to search for: the first candidate whose own name, typed as `query`
 * writes it, finds few enough in its group for the page to show them all. Every
 * candidate tried must at least be found: its own name matches it. */
function example(page, group, candidates, query, link) {
  for (const candidate of candidates.slice(0, 40)) {
    page.type(query(candidate));
    const total = page.found()[group];
    assert(total >= 1, `${query(candidate)}: its own name finds it`);
    if (total > LIMITS[group]) continue;
    assert(page.hrefs().includes(link(candidate)), `${query(candidate)}: ${total} found, so it is listed`);
    return candidate;
  }
  return null;
}
const ranked = new Map();
for (const row of bootstrap.snapshots.filter(s => s.region === 'national' && s.list === 'ΓΕΝΙΚΟΣ' && s.rows).sort((a, b) => a.period < b.period ? 1 : -1)[0]?.rows || []) ranked.set(row[3], (ranked.get(row[3]) || 0) + 1);
const athletes = [...bootstrap.players].sort((a, b) => (b.stats?.played || 0) - (a.stats?.played || 0));
const teams = [...bootstrap.clubs].sort((a, b) => (ranked.get(b.id) || 0) - (ranked.get(a.id) || 0));
const competitions = bootstrap.events.filter(e => e.competition_type === 'cup' || e.match_count > 0).sort((a, b) => a.season < b.season ? 1 : -1);
const latin = p => C.romanize(p.name), teamQuery = c => c.name.toLowerCase(), competitionQuery = e => String(e.name).includes(e.season) ? e.name : e.name + ' ' + e.season;

(async () => {
  // Every page carries the box: a button that opens it, and the field as a combobox with its list.
  for (const language of ['el', 'en']) for (const route of ['home', 'players', 'player/' + athletes[0].id, 'events', 'h2h', 'records', 'following', 'about', 'nonexistent']) {
    const {html: page} = await open(hosted, route, {language}), at = text => page.indexOf(text);
    const button = page.match(/<button type="button" class="search-toggle"[^>]*>/)?.[0] || '', field = page.match(/<input id="site-search"[^>]*>/)?.[0] || '';
    assert(button.includes('aria-expanded="false"') && button.includes('aria-controls="site-search-box"') && button.includes(`aria-label="${language === 'el' ? 'Αναζήτηση' : 'Search'}"`), route + ' has the search button');
    assert(field.includes('role="combobox"') && field.includes('aria-autocomplete="list"') && field.includes('aria-expanded="false"') && field.includes('aria-controls="site-search-list"') && field.includes('value=""'),
      route + ' has the search field as a combobox');
    assert(/<div class="site-search" id="site-search-box" role="search" aria-label="[^"]+"><label class="sr-only" for="site-search">/.test(page) && page.includes('<div id="site-search-list" class="search-list" role="listbox"'), 'The field is labelled and owns a list');
    assert(at('class="brand"') < at('class="search-toggle"') && at('class="search-toggle"') < at('id="site-search-box"') && at('id="site-search-box"') < at('class="nav-more"') && at('class="nav-more"') < at('id="site-nav"'),
      'Search follows the brand and comes before the menu');
    assert(page.includes('</nav><button class="lang" id="lang"'), 'The language button stays after the menu');
    assert.equal((page.match(/id="site-search"/g) || []).length, 1, 'One search field');
    // Every search landmark on a page has a name, and no two share one (Home has its own athlete search too).
    const landmarks = [...page.matchAll(/<[a-z]+ [^>]*role="search"[^>]*>/g)].map(m => attribute(m[0], 'aria-label'));
    assert(landmarks.every(Boolean) && new Set(landmarks).size === landmarks.length && landmarks.length === (route === 'home' ? 2 : 1), route + ': each search landmark has its own name');
  }

  let athlete;
  for (const [edition, payload] of [['hosted', hosted], ['offline', offline]]) {
    const page = await open(payload, 'records', {language: 'en'});
    const downloads = page.requests.length;
    // An athlete typed in Latin letters, from a page that has nothing to do with athletes; a team; a competition by name and season.
    athlete = example(page, 'players', athletes, latin, p => '#player/' + p.id);
    const team = example(page, 'clubs', teams, teamQuery, c => '#team/' + c.id);
    const competition = example(page, 'events', competitions, competitionQuery, e => '#event/' + e.id);
    for (const [name, found] of [['an athlete', athlete], ['a team', team], ['a competition', competition]]) if (!found && edition === 'hosted') skipped.push(name + ' whose name finds few enough to list them all');
    const typed = latin(athletes[0]);
    let parts = page.type(typed);
    assert(!parts.list.hidden && parts.input.attrs['aria-expanded'] === 'true');
    assert(/<div role="group" aria-labelledby="site-search-players"><div class="search-group" id="site-search-players">Players <span>[\d,]+<\/span><\/div><a id="site-search-opt-0" role="option" aria-selected="false" tabindex="-1" href="#player\//.test(parts.list.innerHTML),
      'Suggestions are grouped, each group with the total found');
    assert(/^[\d,]+ players?, [\d,]+ teams?, [\d,]+ competitions?$/.test(parts.status.textContent), 'The totals are announced');
    assert.deepEqual(parts.list.top, ['--search-top', '124px'], 'The list is placed under the field');
    // A few of each kind, athletes first: a short text finds many, and each group shows no more than its share.
    parts = page.type(typed.slice(0, 1));
    const found = page.found();
    const groups = [...parts.list.innerHTML.matchAll(/<div role="group" aria-labelledby="site-search-(\w+)">([\s\S]*?)<\/div>(?=<div role="group"|$)/g)].map(m => [m[1], (m[2].match(/role="option"/g) || []).length]);
    assert.deepEqual(groups, Object.keys(LIMITS).filter(group => found[group]).map(group => [group, Math.min(LIMITS[group], found[group])]), 'A few of each kind, athletes first');
    assert(found.players >= 1, 'The first letter of a name finds its athlete');
    assert.deepEqual(parts.options.map(o => o.id), parts.options.map((_, i) => 'site-search-opt-' + i), 'Options are numbered across the groups');
    parts = page.type('zzzqqq');
    assert(parts.list.innerHTML.includes('Nothing found') && parts.input.attrs['aria-expanded'] === 'false' && parts.status.textContent === 'Nothing found', 'Nothing found is said');
    parts = page.type('  ');
    assert(parts.list.hidden && parts.list.innerHTML === '', 'An empty box shows no list');
    assert.equal(page.requests.length, downloads, edition + ': searching downloads nothing');

    // Keyboard alone: arrows move, Enter opens, and the box is left empty and closed.
    parts = page.type(typed);
    assert(page.key('ArrowDown').prevented);
    assert.equal(parts.input.attrs['aria-activedescendant'], 'site-search-opt-0');
    assert.deepEqual([parts.options[0].attrs['aria-selected'], parts.options[0].classes.has('active')], ['true', true]);
    page.key('ArrowUp');
    assert.equal(parts.input.attrs['aria-activedescendant'], 'site-search-opt-0', 'The first suggestion is the top');
    if (parts.options.length > 1) { page.key('ArrowDown'); assert.equal(parts.input.attrs['aria-activedescendant'], 'site-search-opt-1'); page.key('ArrowUp'); }
    const target = parts.options[0].attrs.href;
    assert(page.key('Enter').prevented);
    assert.equal(page.hash, target, 'Enter opens the chosen suggestion');
    assert.deepEqual([parts.input.value, parts.list.hidden, parts.input.attrs['aria-expanded'], parts.box.classes.has('open')], ['', true, 'false', false], 'and leaves the box empty and closed');
    // Enter with nothing chosen opens the first suggestion.
    page.type(teamQuery(teams[0]));
    const firstHit = page.hrefs()[0];
    assert(firstHit, 'A team’s name finds something');
    page.key('Enter');
    assert.equal(page.hash, firstHit);
    // Escape closes the list and the row, and hands focus to the button.
    parts = page.type(typed);
    parts.box.classes.add('open'); parts.toggle.attrs['aria-expanded'] = 'true';
    assert(page.key('Escape').prevented);
    assert.deepEqual([parts.list.hidden, parts.input.attrs['aria-expanded'], parts.box.classes.has('open'), parts.toggle.attrs['aria-expanded'], page.context.document.activeElement === parts.toggle],
      [true, 'false', false, 'false', true], 'Escape closes');
    assert.equal(parts.input.value, typed, 'Escape keeps what was typed');
    // A click on a suggestion opens it; a click that asks for a new tab is left to the browser.
    for (const newTab of [false, true]) {
      parts = page.type(typed);
      const option = parts.options[0];
      page.context.location.hash = '#records';
      page.click({closest: selector => selector.includes('[role=option]') ? option : null}, newTab ? {metaKey: true} : {});
      assert.equal(page.hash, newTab ? '#records' : option.attrs.href, newTab ? 'A click for a new tab is the browser’s' : 'A click on a suggestion opens it');
      assert.equal(parts.input.value, newTab ? typed : '');
    }
    // A pick of the page already open only closes the box.
    parts = page.type(typed);
    page.context.location.hash = parts.options[0].attrs.href;
    page.key('Enter');
    assert.deepEqual([page.hash, parts.input.value, parts.list.hidden], [parts.options[0].attrs.href, '', true]);
  }
  const typed = latin(athletes[0]);

  // "/" opens and focuses the box from anywhere but a text field; the button opens and closes it.
  {
    const page = await open(hosted, 'home');
    const body = {closest: () => null}, field = {closest: selector => selector.includes('input') ? field : null};
    const state = () => [page.parts.box.classes.has('open'), page.parts.toggle.attrs['aria-expanded']];
    assert(!page.slash(field).prevented && !page.parts.box.classes.has('open'), '"/" typed into a field is left alone');
    for (const modifier of ['ctrlKey', 'metaKey', 'altKey']) assert(!page.slash(body, {[modifier]: true}).prevented && !page.parts.box.classes.has('open'), 'A shortcut with "/" is left alone');
    assert(page.slash(body).prevented, '"/" is taken');
    assert.deepEqual([...state(), page.context.document.activeElement === page.parts.input], [true, 'true', true], '"/" opens and focuses the box');
    page.click(page.parts.toggle);
    assert.deepEqual([...state(), page.context.document.activeElement === page.parts.toggle], [false, 'false', true], 'The button closes an open box and takes the focus');
    page.click(page.parts.toggle);
    assert.deepEqual([...state(), page.context.document.activeElement === page.parts.input], [true, 'true', true], 'and opens a closed one, with focus in the field');
    // A press with the mouse does not take focus from the field, and the click acts on how the box was when
    // pressed: a box that lost focus and closed while the button was held is not opened again by the click.
    assert(page.press(page.parts.toggle).prevented, 'A press on the button leaves focus where it is');
    page.parts.box.classes.delete('open'); page.parts.toggle.attrs['aria-expanded'] = 'false';
    page.click(page.parts.toggle, {detail: 1});
    assert.deepEqual(state(), [false, 'false'], 'A click that began on an open box closes it, whatever happened while it was held');
    page.press(page.parts.toggle);
    page.click(page.parts.toggle, {detail: 1});
    assert.deepEqual(state(), [true, 'true'], 'and one that began on a closed box opens it');
    page.press(page.parts.toggle);
    page.click(page.parts.toggle);
    assert.deepEqual(state(), [false, 'false'], 'A click from the keyboard goes by how the box is');
  }

  // Crossing the side menu's width with the box in use, and not in use.
  {
    const page = await open(hosted, 'home', {language: 'en'});
    assert.equal(page.media.query, '(min-width:1180px)', 'The page watches the side menu’s width');
    page.media.matches = true;
    let parts = page.parts;
    parts.input.focus();
    page.type(typed);
    assert(!parts.box.classes.has('open') && !parts.list.hidden, 'In the side menu the box is used without being opened');
    page.resize(false);
    assert.deepEqual([parts.box.classes.has('open'), parts.toggle.attrs['aria-expanded'], page.context.document.activeElement === parts.input, parts.list.hidden], [true, 'true', true, false],
      'Narrower, a box in use becomes the open row and keeps its focus and list');
    page.resize(true, 300);
    assert.deepEqual([parts.box.classes.has('open'), parts.toggle.attrs['aria-expanded'], page.context.document.activeElement === parts.input, parts.list.hidden], [false, 'false', true, false],
      'Wider, the row’s state is dropped and the box stays in use');
    assert.deepEqual(parts.list.top, ['--search-top', '304px'], 'and the list is placed under the field where it is now');
    parts.input.blur(); parts.list.hidden = true;
    page.resize(false);
    assert.deepEqual([parts.box.classes.has('open'), parts.toggle.attrs['aria-expanded']], [false, 'false'], 'A box that is not in use stays closed when the page narrows');
  }

  // The header is redrawn on every render: the text is carried over, and a box being typed in keeps its focus, caret and list.
  {
    const page = await open(hosted, 'home', {language: 'en'});
    const drawn = async text => { for (let i = 0; i < 300 && !page.html.includes(text); i++) await new Promise(resolve => setTimeout(resolve, 10)); await tick(); };
    page.slash({closest: () => null});
    const before = page.type(typed);
    before.input.selectionStart = 4;
    const language = {id: 'lang', dataset: {}, classList: {contains: () => false}, getAttribute: () => null, closest(selector) { return selector === 'button' ? this : null; }};
    page.click(language);
    await drawn('Ποιος είναι στην κορυφή');
    const kept = page.parts;
    assert(kept.input !== before.input, 'The header was redrawn');
    assert.deepEqual([kept.input.value, kept.input.selectionStart, kept.box.classes.has('open'), kept.toggle.attrs['aria-expanded'], page.context.document.activeElement === kept.input, kept.list.hidden],
      [typed, 4, true, 'true', true, false], 'A box being typed in survives the redraw, with its text, caret, focus and list');
    assert(kept.list.innerHTML.includes('Αθλητές'), 'and its suggestions follow the language');
    kept.input.blur();
    page.click(language);
    await drawn('Who is on top');
    assert.deepEqual([page.parts.input.value, page.parts.box.classes.has('open'), page.parts.toggle.attrs['aria-expanded'], page.parts.list.hidden, page.context.document.activeElement === page.parts.input],
      [typed, false, 'false', true, false], 'A box that is not in use keeps its text and stays closed');
  }
  if (skipped.length) console.log('site-search: no example in the data for ' + skipped.join(', '));
  console.log('site-search: ok');
})().catch(error => { console.error(error); process.exitCode = 1; });
