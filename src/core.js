/* Pure domain functions shared by the offline website and Node regression tests. */
(function(root) {
  'use strict';
  const fold = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/ς/g, 'σ');
  const romanize = value => fold(value).replace(/ου/g,'ou').replace(/αι/g,'ai').replace(/ει/g,'ei').replace(/οι/g,'oi').replace(/γγ/g,'ng').replace(/μπ/g,'b').replace(/ντ/g,'d').replace(/[αβγδεζηθικλμνξοπρστυφχψω]/g,c=>({α:'a',β:'v',γ:'g',δ:'d',ε:'e',ζ:'z',η:'i',θ:'th',ι:'i',κ:'k',λ:'l',μ:'m',ν:'n',ξ:'x',ο:'o',π:'p',ρ:'r',σ:'s',τ:'t',υ:'y',φ:'f',χ:'ch',ψ:'ps',ω:'o'}[c]));
  const search = (value, query) => fold(query).split(/\s+/).every(q => fold(value).includes(q) || romanize(value).includes(q));
  // search(a + ' ' + b, query) for two-name records (players or teams), with
  // folded forms cached per distinct name so a keystroke does not re-normalise
  // every row. Equivalent because query tokens never contain the separating space.
  function pairSearch(query, cache = new Map()) {
    const tokens = fold(query).split(/\s+/);
    if (tokens.every(token => !token)) return () => true;
    const forms = name => {
      let value = cache.get(name);
      if (!value) { value = [fold(name), romanize(name)]; cache.set(name, value); }
      return value;
    };
    const has = (name, token) => { const [folded, roman] = forms(name); return folded.includes(token) || roman.includes(token); };
    return (a, b) => tokens.every(token => has(a, token) || has(b, token));
  }
  // Player suggestions (Head to head picker). Every query token must match the
  // player's text (accent-insensitive, Greek or Latin). Exact registration
  // first, then names starting with the first token, then most matches played.
  function playerSuggestions(players, query, {text, played = () => 0, limit = 8, cache = new Map()} = {}) {
    const q = String(query || '').trim();
    if (!q) return {total: 0, results: []};
    const found = pairSearch(q, cache), first = fold(q).split(/\s+/)[0];
    const rank = p => p.registration && p.registration === q ? 0 : fold(p.name).startsWith(first) || romanize(p.name).startsWith(first) ? 1 : 2;
    const matches = players.filter(p => found(text(p), '')).map(p => [rank(p), played(p), p]);
    matches.sort((a, b) => a[0] - b[0] || b[1] - a[1] || a[2].name.localeCompare(b[2].name, 'el'));
    return {total: matches.length, results: matches.slice(0, limit).map(m => m[2])};
  }
  // Reverse of build.py match_list(): restores the fields the Matches page
  // filters and renders. Single primary citations stay implicit (source/row).
  function expandMatchList(list) {
    const pairs = refs => {
      const out = [];
      for (let i = 0; i < (refs || []).length; i += 2) out.push({source: list.sources[refs[i]], row: refs[i + 1]});
      return out;
    };
    return list.rows.map((values, index) => {
      const [date, event, p1, p2, a, b, n1, n2, place, evidenceRefs, documentRefs] = values;
      const [region, regions] = list.regions[place], evidence = pairs(evidenceRefs);
      const match = {date, event: list.events[event], p1, p2, score: [a, b], names: [list.names[n1], list.names[n2]],
        region, source: evidence[0].source, row: evidence[0].row};
      if (regions) match.regions = regions;
      if (evidence.length > 1) match.evidence = evidence;
      if (documentRefs) match.document_evidence = pairs(documentRefs);
      if (list.corrections?.[index]) match.sheet_corrections = list.corrections[index];
      return match;
    });
  }
  function stats(matches, id) {
    const rows = matches.filter(m => m.p1 === id || m.p2 === id);
    let wins=0, gamesWon=0, gamesLost=0, deciding=0, decidingWins=0;
    for(const m of rows) {
      const [a,b] = m.p1 === id ? m.score : [...m.score].reverse();
      wins += a>b; gamesWon += a; gamesLost += b;
      if(a+b===5) { deciding++; decidingWins += a>b; }
    }
    return {played:rows.length, wins, losses:rows.length-wins, winRate:rows.length ? wins/rows.length : null, gamesWon, gamesLost, deciding, decidingWins};
  }
  const h2h = (matches,a,b) => a && b && a!==b ? matches.filter(m => (m.p1===a && m.p2===b)||(m.p1===b && m.p2===a)) : [];
  /* Head to head: opponents both athletes have played, by profile id, with each
   * athlete's record against them. Matches between the two are not counted.
   * Placeholder ids (u-) are scoped to one source and competition and the archive
   * keeps them apart from namesakes, so they are left out; `placeholderNames`
   * counts the names (as written, case and accents folded) that both athletes
   * met under such ids. Sorted by total matches, then by `name(id)`, then id. */
  function commonOpponents(rowsA, rowsB, a, b, {name = id => id} = {}) {
    const tally = (rows, pid) => {
      const opponents = new Map(), placeholders = new Set();
      for (const m of rows || []) {
        if (m.p1 !== pid && m.p2 !== pid) continue;
        const side = m.p1 === pid ? 0 : 1, other = side ? m.p1 : m.p2;
        if (!other || other === a || other === b) continue;
        if (other.startsWith('u-')) { placeholders.add(fold(m.names?.[1 - side]).replace(/\s+/g, ' ').trim()); continue; }
        const r = opponents.get(other) || {played: 0, wins: 0, losses: 0};
        const won = m.score[side] > m.score[1 - side];
        r.played++; r.wins += Number(won); r.losses += Number(!won);
        opponents.set(other, r);
      }
      placeholders.delete('');
      return {opponents, placeholders};
    };
    if (!a || !b || a === b) return {rows: [], placeholderNames: 0};
    const left = tally(rowsA, a), right = tally(rowsB, b);
    const rows = [...left.opponents].filter(([id]) => right.opponents.has(id)).map(([id, ra]) => {
      const rb = right.opponents.get(id);
      return {id, a: ra, b: rb, played: ra.played + rb.played};
    });
    const label = id => String(name(id) ?? id);
    rows.sort((x, y) => y.played - x.played || label(x.id).localeCompare(label(y.id), 'el') || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    return {rows, placeholderNames: [...left.placeholders].filter(n => right.placeholders.has(n)).length};
  }
  function fixtureRounds(fixtures) {
    const groups = new Map();
    for (const fixture of fixtures) {
      const label = String(fixture.round || '').trim().replace(/\s+/g, ' ');
      if (!groups.has(label)) groups.set(label, {label, rows:[]});
      groups.get(label).rows.push(fixture);
    }
    return [...groups.values()];
  }
  function cupBracket(fixtures) {
    // One competition, in published source order. A feeder is an existing
    // fixture ID, never a fabricated match or an inference from row position.
    // Groups and placement matches retain their source rows outside the draw.
    // Explicit bye slots stay in the draw with bye=true and their original
    // null score; they advance a named team without becoming a played match.
    const rounds=[], groups=[], placement=[];
    const vacant=name => /^(?:[xχ]{2,}|bye|βυε|βyε|ανευ αγωνοσ)$/i.test(fold(String(name||'').trim()));
    const team=(f,i) => {
      const name=String((i===0?f.home:f.away)||'').trim().replace(/\s+/g,' ');
      return !name || vacant(name) ? null : f.clubs?.[i] || 'name:'+name;
    };
    const advance=f => {
      const keys=[team(f,0),team(f,1)];
      const bye=/^(?:bye|βυε|βyε|ανευ αγωνοσ)$/i.test(fold(String(f.schedule_note||'').trim())) && keys.filter(Boolean).length===1;
      let side=bye ? (keys[0]?0:1) : null;
      if (!bye && f.status==='reported' && keys[0] && keys[1] && keys[0]!==keys[1] &&
          Array.isArray(f.score) && f.score.length===2 && f.score.every(n=>Number.isInteger(n)&&n>=0) && f.score[0]!==f.score[1]) side=f.score[0]>f.score[1]?0:1;
      return {key:side===null?null:keys[side],winner:side===null?null:f.clubs?.[side]||null,bye};
    };
    const isFinal=label=>/^(?:τελικοσ(?:\s|$)|final(?:\s|$))/.test(fold(label)) && !/final four/.test(fold(label));
    let previous=null;
    for (const group of fixtureRounds(fixtures)) {
      const label=fold(group.label);
      if (/ομιλ|πουλ|\bpool\b|\bgroup\b/.test(label)) { groups.push(group); previous=null; continue; }
      if (/μικρο.*τελικ|καταταξ|θεσεισ|\bthird\b|\b3rd\b|\bconsolation\b|\bplacement\b/.test(label)) { placement.push(group); continue; }
      const matches=group.rows.map(fixture=>{
        const {winner,bye}=advance(fixture);
        return {fixture,feeders:[null,null],winner,bye};
      });
      // Match both ends uniquely. A repeated team or a tied/unreported result
      // leaves an unconnected slot rather than guessing the advancement.
      if (previous) for (const match of matches) for (let side=0;side<2;side++) {
        const key=team(match.fixture,side);
        if (!key || group.rows.reduce((n,f)=>n+[0,1].filter(i=>team(f,i)===key).length,0)!==1) continue;
        const candidates=previous.matches.filter(m=>m.fixture.event===match.fixture.event && advance(m.fixture).key===key);
        if (candidates.length===1 && candidates[0].fixture.id!==match.fixture.id) match.feeders[side]=candidates[0].fixture.id;
      }
      const round={label:group.label,matches};
      rounds.push(round); previous=round;
    }
    const finals=rounds.filter(r=>isFinal(r.label)).flatMap(r=>r.matches);
    return {rounds,groups,placement,champion:finals.length===1?finals[0].winner:null};
  }
  // Unofficial standings for one league, computed from its archived team fixtures.
  // Points follow POFEPA's published tables (2010-11 A, 2016-17 Attica A, 2025-26
  // Central Macedonia A): 3 for a win, 1 for a loss, 0 for a loss by walkover.
  // A result the source prints with a walkover note ("α.α.", "α/α") or a zeroing
  // note ("μηδενισμός", "αντικανονική συμμετοχή") keeps it in score_text, from
  // league pages and PDFs alike; such a loss scores 0, as the published tables
  // count a walkover (2024-25 E1 calls one a "μηδενισμός"). Equal points: points in the games between the tied teams, then
  // their rubber difference in those games, overall rubber difference, rubbers
  // won, name. A draw has no published rule, so a league with one is ordered
  // without points: wins, rubber difference, rubbers won, name.
  // A team is its club id; spellings that differ only in footnote marks, spacing,
  // punctuation, accents or look-alike Latin/Greek capitals are one team. A side
  // with no club id is a bye. Rounds split into segments at each restart of the
  // round numbering and at each play-off / placement heading. A restarted segment
  // is kept when its teams are all new (a parallel regional group) or are exactly
  // those of a kept segment over as many rounds, or in one pool with no pairing
  // repeated (a second leg); the first other
  // segment starts a later phase, which is left out. Teams that never meet
  // (directly or through others) get separate tables.
  const LOOKALIKE = {α:'a',β:'b',ε:'e',ζ:'z',η:'h',ι:'i',κ:'k',μ:'m',ν:'n',ο:'o',ρ:'p',τ:'t',υ:'y',χ:'x'};
  const teamKey = name => fold(name).replace(/[αβεζηικμνορτυχ]/g, c => LOOKALIKE[c]).replace(/[^\p{L}\p{N}]/gu, '');
  const LATER_PHASE = /play|πλει|final|τελικ|καταταξ|θεσει/;
  function leagueStandings(fixtures, {name = ''} = {}) {
    const counts = {results:0, unreported:0, voided:0, unscoredWalkovers:0, byes:0, walkovers:0, zeroed:0, draws:0};
    if (LATER_PHASE.test(fold(name))) return {kind:'playoff', groups:[], counts, points:false, merged:0, laterPhase:null};
    const eligible = fixtures.filter(f => f.status !== 'void');
    counts.voided = fixtures.length - eligible.length;
    const rounds = fixtureRounds(eligible);
    const keysOf = rows => rows.flatMap(f => [0, 1].filter(i => f.clubs?.[i]).map(i => teamKey(i ? f.away : f.home) || f.clubs[i]));
    const segments = [];
    let max = 0;
    for (const round of rounds) {
      const label = fold(round.label).replace(/(\d)\s+(?=\d)/g, '$1');
      const number = Number(label.match(/^(\d+)\s*(?:η|ος|ο)(?=[\s(]|$)/)?.[1]) || 0;
      const phase = LATER_PHASE.test(label);
      if (!segments.length || phase || (number && number < max)) { segments.push({phase, start:round.label, rounds:[]}); max = 0; }
      segments.at(-1).rounds.push(round);
      max = Math.max(max, number);
    }
    if (segments[0]?.phase) return {kind:'playoff', groups:[], counts, points:false, merged:0, laterPhase:null};
    const teamSet = segment => new Set(keysOf(segment.rounds.flatMap(r => r.rows)));
    const same = (a, b) => a.size === b.size && [...a].every(key => b.has(key));
    // A restart among all the same teams that does not split them into separate
    // pools (as a play-off / play-out does) and repeats no pairing is a second leg.
    const connected = segment => {
      const parent = new Map(), find = k => parent.get(k) === k ? k : find(parent.get(k)), pairs = new Set();
      for (const f of segment.rounds.flatMap(r => r.rows)) {
        const [a, b] = keysOf([f]).length === 2 ? keysOf([f]) : [];
        if (!a || a === b) continue;
        const pair = [a, b].sort().join('|');
        if (pairs.has(pair)) return false;
        pairs.add(pair);
        for (const k of [a, b]) if (!parent.has(k)) parent.set(k, k);
        parent.set(find(a), find(b));
      }
      return new Set([...parent.keys()].map(find)).size === 1;
    };
    const kept = segments.length ? [{set:teamSet(segments[0]), rounds:segments[0].rounds.length}] : [];
    const included = new Set(kept[0]?.set);
    let next = 1;
    for (; next < segments.length; next++) {
      const segment = segments[next], set = teamSet(segment);
      if (segment.phase) break;
      const parallel = [...set].every(key => !included.has(key));
      const secondLeg = kept.some(k => same(k.set, set) && (k.rounds === segment.rounds.length || connected(segment)));
      if (!parallel && !secondLeg) break;
      kept.push({set, rounds:segment.rounds.length});
      set.forEach(key => included.add(key));
    }
    const cut = segments.slice(0, next).reduce((n, s) => n + s.rounds.length, 0);
    const later = rounds.slice(cut).flatMap(r => r.rows);
    const laterPhase = later.length ? {label:rounds[cut].label, restart:!segments[next].phase, fixtures:later.length, reported:later.filter(f => f.status === 'reported').length} : null;
    const teams = new Map(), links = new Map(), counted = [];
    const team = (f, i) => {
      const club = f.clubs?.[i];
      if (!club) return null;
      const printed = String((i === 0 ? f.home : f.away) || '');
      const key = teamKey(printed) || club;
      if (!teams.has(key)) {
        teams.set(key, {key, clubs:new Map(), names:new Map(), spellings:new Set()});
        links.set(key, new Set());
      }
      const t = teams.get(key);
      const shown = printed.replace(/\s*(?:\*+|\((?:\*+|[-–])\))\s*$/, '').trim().replace(/\s+/g, ' ');
      t.clubs.set(club, (t.clubs.get(club) || 0) + 1);
      t.names.set(shown, (t.names.get(shown) || 0) + 1);
      t.spellings.add(club);
      return key;
    };
    const valid = s => Array.isArray(s) && s.length === 2 && s.every(n => Number.isInteger(n) && n >= 0);
    // 'walkover' or 'zeroed' for a result printed with that note, else ''.
    const forfeit = f => { const note = fold(f.score_text);
      return /α\s*[./]\s*α/.test(note) ? 'walkover' : /μηδ|αντικανονικ/.test(note) ? 'zeroed' : ''; };
    for (const f of rounds.slice(0, cut).flatMap(r => r.rows)) {
      const keys = [team(f, 0), team(f, 1)];
      if (!keys[0] || !keys[1]) { counts.byes++; continue; }
      if (keys[0] === keys[1]) continue;
      links.get(keys[0]).add(keys[1]); links.get(keys[1]).add(keys[0]);
      if (f.status !== 'reported' || !valid(f.score)) {
        const note = fold(f.schedule_note);
        if (/μηδενισμ/.test(note)) counts.voided++;
        else if (/α\s*[./]\s*α/.test(note)) counts.unscoredWalkovers++;
        else counts.unreported++;
        continue;
      }
      counts.results++;
      const kind = forfeit(f);
      if (kind === 'walkover') counts.walkovers++;
      else if (kind === 'zeroed') counts.zeroed++;
      if (f.score[0] === f.score[1]) counts.draws++;
      counted.push({keys, score:f.score, walkover:Boolean(kind)});
    }
    const points = counts.draws === 0;
    const record = (rows, accept = () => true) => {
      const totals = new Map();
      for (const r of rows) if (r.keys.every(accept)) r.keys.forEach((key, i) => {
        const a = r.score[i], b = r.score[1 - i], t = totals.get(key) || {played:0, won:0, drawn:0, lost:0, for:0, against:0, forfeits:0, points:0};
        t.played++; t.for += a; t.against += b;
        if (a > b) { t.won++; t.points += 3; }
        else if (a === b) t.drawn++;
        else if (r.walkover) { t.lost++; t.forfeits++; }
        else { t.lost++; t.points += 1; }
        totals.set(key, t);
      });
      return totals;
    };
    const totals = record(counted);
    const rows = [...teams.values()].map(t => {
      const top = values => [...values].sort((a, b) => b[1] - a[1])[0][0];
      const s = totals.get(t.key) || {played:0, won:0, drawn:0, lost:0, for:0, against:0, forfeits:0, points:0};
      return {key:t.key, club:top(t.clubs), name:top(t.names), spellings:t.spellings.size, ...s, diff:s.for - s.against, points:points ? s.points : null, h2h:null};
    });
    // Connected groups; a team that met nobody joins the largest group.
    const seen = new Set(), groups = [];
    for (const row of rows) {
      if (seen.has(row.key)) continue;
      const members = new Set(), stack = [row.key];
      while (stack.length) {
        const key = stack.pop();
        if (members.has(key)) continue;
        members.add(key); seen.add(key);
        stack.push(...links.get(key));
      }
      groups.push(rows.filter(r => members.has(r.key)));
    }
    const lone = groups.filter(g => g.length === 1 && !links.get(g[0].key).size).flat();
    let tables = groups.filter(g => !(g.length === 1 && !links.get(g[0].key).size));
    if (!tables.length) tables = lone.length ? [lone] : [];
    else if (lone.length) tables.sort((a, b) => b.length - a.length)[0].push(...lone);
    const byName = (a, b) => a.name.localeCompare(b.name, 'el') || a.key.localeCompare(b.key);
    const order = group => {
      const base = (a, b) => points ? b.points - a.points : b.won - a.won;
      group.sort((a, b) => base(a, b) || byName(a, b));
      if (points) for (let i = 0; i < group.length;) {
        let j = i + 1;
        while (j < group.length && group[j].points === group[i].points) j++;
        if (j - i > 1) {
          const tied = new Set(group.slice(i, j).map(r => r.key)), mini = record(counted, key => tied.has(key));
          for (const r of group.slice(i, j)) { const m = mini.get(r.key); r.h2h = {points:m?.points || 0, diff:m ? m.for - m.against : 0}; }
        }
        i = j;
      }
      const keys = r => [points ? r.points : r.won, r.h2h?.points || 0, r.h2h?.diff || 0, r.diff, r.for];
      const compare = (a, b) => { const x = keys(a), y = keys(b); for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) return y[k] - x[k]; return 0; };
      group.sort((a, b) => compare(a, b) || byName(a, b));
      group.forEach((r, i) => { r.position = i && !compare(group[i - 1], r) ? group[i - 1].position : i + 1; });
      return group;
    };
    return {kind:counts.results ? 'table' : 'empty', groups:tables.map(order), counts, points, laterPhase,
      merged:rows.filter(r => r.spellings > 1).length};
  }
  /* Following: athletes and teams a visitor follows, kept only in this browser
   * (localStorage). Results are recognised by content, never by record id:
   * workbook match ids are renewed when a workbook is re-issued and fixture ids
   * follow their row on the page. A match is its date, opponent (registered id,
   * else the name as written) and score from the athlete's side, as
   * scripts/data_guard.py compares results; a fixture is its competition, teams
   * and score. Each key is stored as a short hash.
   */
  const FOLLOW_LIMIT = 50;
  const shortHash = text => { let h = 0x811c9dc5;
    for (const ch of String(text)) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(36); };
  function followMatchKey(match, pid) {
    const side = match.p1 === pid ? 0 : 1, other = 1 - side;
    const id = String([match.p1, match.p2][other] || ''), name = (match.names || [])[other] || '';
    const opponent = id.startsWith('u-') || !id ? 'name:' + fold(name).replace(/\s+/g, ' ').trim() : id;
    return shortHash([match.date, opponent, match.score?.[side], match.score?.[other]].join('|'));
  }
  const followFixtureKey = f => shortHash([f.event, f.home, f.away, (f.score || []).join('-')].join('|'));
  // Stored text to {players, clubs}: id -> {seen: [keys] | null, played, points}.
  // Anything unreadable is an empty list; ids follow profile redirects, and ids
  // the archive no longer has are dropped by the caller (it knows the catalog).
  function readFollows(text, redirects = {}) {
    const state = {players: {}, clubs: {}};
    let raw;
    try { raw = JSON.parse(text); } catch { return state; }
    if (!raw || typeof raw !== 'object' || raw.v !== 1) return state;
    const entry = value => ({
      seen: Array.isArray(value?.s) ? value.s.filter(k => typeof k === 'string') : null,
      played: Number.isFinite(value?.n) ? value.n : null,
      points: Number.isFinite(value?.pt) ? value.pt : null,
    });
    for (const [kind, short] of [['players', 'p'], ['clubs', 'c']]) {
      const items = raw[short] && typeof raw[short] === 'object' && !Array.isArray(raw[short]) ? raw[short] : {};
      for (const [id, value] of Object.entries(items).slice(0, FOLLOW_LIMIT)) {
        const key = kind === 'players' ? redirects[id] || id : id;
        if (typeof key === 'string' && key && !state[kind][key]) state[kind][key] = entry(value);
      }
    }
    return state;
  }
  function writeFollows(state) {
    const pack = items => Object.fromEntries(Object.entries(items).map(([id, e]) => [id, {
      ...(e.seen ? {s: e.seen} : {}), ...(e.played != null ? {n: e.played} : {}), ...(e.points != null ? {pt: e.points} : {})}]));
    return JSON.stringify({v: 1, p: pack(state.players), c: pack(state.clubs)});
  }
  // Rows beyond what `seen` holds, key by key: an athlete can play the same
  // opponent twice in a day with the same score, so keys are counted, not just
  // looked up. Rows keep their order; with no baseline yet nothing is new.
  function unseenRows(rows, keyOf, seen) {
    if (!seen) return [];
    const left = new Map();
    for (const k of seen) left.set(k, (left.get(k) || 0) + 1);
    return rows.filter(r => { const k = keyOf(r), n = left.get(k) || 0; if (n) { left.set(k, n - 1); return false; } return true; });
  }
  /* Team page (#team/<club id>): fixtures not yet reported, season-by-season
   * record and the athletes who played. A club id is one spelling of a team
   * name, so a renamed team is a different club. A side with no club id is a
   * bye, as in leagueStandings. Nothing here is an official figure.
   */
  const teamBye = f => !f.clubs?.[0] || !f.clubs?.[1];
  const validTeamScore = s => Array.isArray(s) && s.length === 2 && s.every(n => Number.isInteger(n) && n >= 0);
  // No score, but the note settles it: both teams zeroed, or a walkover recorded without a score.
  const settledWithoutScore = f => { if (f.status === 'void') return true; const note = fold(f.schedule_note); return /μηδενισμ/.test(note) || /α\s*[./]\s*α/.test(note); };
  // The newest season that has any fixtures in the archive: older seasons are
  // finished, so their rows without a score are byes or results never reported.
  function newestFixtureSeason(fixtures, seasonOf) {
    let newest = '';
    for (const f of fixtures) { const season = seasonOf(f.event) || ''; if (season > newest) newest = season; }
    return newest;
  }
  // The club's fixtures of that season with no result yet, by competition (in
  // source order) and then by round. Byes and settled rows are left out.
  function teamUnreported(fixtures, club, seasonOf) {
    const season = newestFixtureSeason(fixtures, seasonOf), competitions = new Map();
    for (const f of fixtures) {
      if (f.status === 'reported' || !f.clubs?.includes(club) || teamBye(f) || settledWithoutScore(f) || seasonOf(f.event) !== season) continue;
      if (!competitions.has(f.event)) competitions.set(f.event, []);
      competitions.get(f.event).push(f);
    }
    const list = [...competitions].map(([event, rows]) => ({event, rounds:fixtureRounds(rows), fixtures:rows.length}));
    return {season, competitions:list, fixtures:list.reduce((n, c) => n + c.fixtures, 0)};
  }
  // Individual records in one competition, from the singles rubbers of its match
  // sheets: {rows:[{id, club, wins, losses, played, position}], sheets, reported}.
  // Walkover rubbers and doubles name no athlete id and are not counted. Most wins
  // first, then fewer losses, then `name(id)`; equal wins and losses share a
  // position. An athlete's team is the club they played most rubbers for.
  // `sheets` counts the fixtures that carry rubbers, `reported` those with a result.
  // A fixture the catalog holds with one club on both sides counts as a result
  // only: its sheet is not read, as in teamPlayers.
  function leagueIndividuals(fixtures, {name = id => id} = {}) {
    const athletes = new Map();
    let sheets = 0, reported = 0;
    for (const f of fixtures) {
      if (f.status === 'void') continue;
      if (f.status === 'reported' || f.rubbers?.length) reported++;
      if (!f.rubbers?.length || (f.clubs?.[0] && f.clubs[0] === f.clubs[1])) continue;
      sheets++;
      for (const r of f.rubbers) {
        if (r.kind !== 'singles' || r.status === 'walkover' || !validTeamScore(r.score) || r.score[0] === r.score[1]) continue;
        for (const side of [0, 1]) {
          const id = r.players?.[side];
          if (!id) continue;
          const athlete = athletes.get(id) || {id, wins:0, losses:0, clubs:new Map()};
          athlete[r.score[side] > r.score[1 - side] ? 'wins' : 'losses']++;
          const club = f.clubs?.[side] || '';
          athlete.clubs.set(club, (athlete.clubs.get(club) || 0) + 1);
          athletes.set(id, athlete);
        }
      }
    }
    const text = id => fold(name(id));
    const rows = [...athletes.values()].map(({clubs, ...a}) => ({...a, played:a.wins + a.losses, club:[...clubs].sort((x, y) => y[1] - x[1])[0][0]}))
      .sort((x, y) => y.wins - x.wins || x.losses - y.losses || text(x.id).localeCompare(text(y.id), 'el') || (x.id < y.id ? -1 : 1));
    rows.forEach((row, i) => { const above = rows[i - 1]; row.position = above && above.wins === row.wins && above.losses === row.losses ? above.position : i + 1; });
    return {rows, sheets, reported};
  }
  // Fixture page. A fixture is waiting for its result when it is not reported, both
  // sides are teams (no bye) and no note settles it without a score.
  const fixtureAwaited = f => f.status !== 'reported' && !f.score && !teamBye(f) && !settledWithoutScore(f);
  // Every pair of athletes, one from each list, who have met in singles, with the
  // wins of each: {home, away, homeWins, awayWins, played, last}. Most meetings
  // first, then the latest meeting, then `name(id)` of the first list's athlete.
  // `matches` may repeat a match (it is read from several athletes' archives).
  function rosterMeetings(matches, home, away, {name = id => id} = {}) {
    const first = new Set(home), second = new Set(away), pairs = new Map(), seen = new Set();
    for (const m of matches) {
      const direct = first.has(m.p1) && second.has(m.p2);
      if (!direct && !(first.has(m.p2) && second.has(m.p1))) continue;
      if (m.p1 === m.p2 || seen.has(m.id) || !Array.isArray(m.score) || m.score[0] === m.score[1]) continue;
      seen.add(m.id);
      const [a, b] = direct ? [m.p1, m.p2] : [m.p2, m.p1], key = a + '|' + b;
      const pair = pairs.get(key) || {home:a, away:b, homeWins:0, awayWins:0, played:0, last:''};
      const won = (m.score[0] > m.score[1]) === direct;
      pair.played++; pair[won ? 'homeWins' : 'awayWins']++;
      if ((m.date || '') > pair.last) pair.last = m.date;
      pairs.set(key, pair);
    }
    const text = id => fold(name(id));
    return [...pairs.values()].sort((x, y) => y.played - x.played || (x.last < y.last ? 1 : x.last > y.last ? -1 : 0) ||
      text(x.home).localeCompare(text(y.home), 'el') || text(x.away).localeCompare(text(y.away), 'el') || (x.home + x.away < y.home + y.away ? -1 : 1));
  }
  // The reported fixtures between two clubs, the newest season first and, within a
  // competition, the later round first. `except` leaves out the fixture being shown.
  function clubMeetings(fixtures, a, b, seasonOf, except = '') {
    if (!a || !b || a === b) return [];
    return fixtures.map((f, index) => ({f, index, season:seasonOf(f.event) || ''}))
      .filter(({f}) => f.id !== except && validTeamScore(f.score) && f.clubs?.includes(a) && f.clubs.includes(b))
      .sort((x, y) => (x.season < y.season ? 1 : x.season > y.season ? -1 : 0) || y.index - x.index).map(row => row.f);
  }
  // Played, won, drawn and lost in each competition from the club's reported
  // fixtures (walkovers and zeroed results with the score as published); for a
  // league, also the club's unofficial position in leagueStandings.
  function teamSeasons(fixtures, club, eventOf) {
    const mine = new Set(fixtures.filter(f => f.clubs?.includes(club) && !teamBye(f)).map(f => f.event));
    const byEvent = new Map([...mine].map(id => [id, []]));
    for (const f of fixtures) if (byEvent.has(f.event)) byEvent.get(f.event).push(f);
    const seasons = new Map();
    for (const [id, rows] of byEvent) {
      const event = eventOf(id) || {}, record = {event:id, played:0, won:0, drawn:0, lost:0, unreported:0, standing:null};
      for (const f of rows) {
        const side = f.clubs.indexOf(club);
        if (side < 0 || teamBye(f) || f.clubs[0] === f.clubs[1]) continue;
        if (f.status !== 'reported' || !validTeamScore(f.score)) { if (!settledWithoutScore(f)) record.unreported++; continue; }
        const a = f.score[side], b = f.score[1 - side];
        record.played++;
        if (a > b) record.won++; else if (a < b) record.lost++; else record.drawn++;
      }
      if (event.competition_type === 'league') {
        const s = leagueStandings(rows, {name:event.name});
        // The club's team in the table: the same key leagueStandings gives its printed name.
        const keys = new Set(rows.flatMap(f => [0, 1].filter(i => f.clubs[i] === club).map(i => teamKey(i ? f.away : f.home) || club)));
        const group = s.kind === 'table' ? s.groups.find(g => g.some(t => keys.has(t.key))) : null, row = group?.find(t => keys.has(t.key));
        if (row && row.played) record.standing = {position:row.position, teams:group.length, groups:s.groups.length, played:row.played, laterPhase:Boolean(s.laterPhase)};
      }
      const season = event.season || '';
      if (!seasons.has(season)) seasons.set(season, []);
      seasons.get(season).push({...record, name:event.name || id});
    }
    return [...seasons].sort((a, b) => b[0].localeCompare(a[0])).map(([season, competitions]) => ({
      season, competitions:competitions.sort((a, b) => a.name.localeCompare(b.name, 'el') || a.event.localeCompare(b.event)).map(({name, ...c}) => c)
    }));
  }
  // Singles results the source lists with each club (match.clubs), per athlete:
  // [athlete, played, wins, seasons]. A result a match-sheet line-up links to
  // (rubber.match) belongs to that fixture's side instead, so it is left out
  // here and counted from the fixture (teamPlayers). scripts/build.py writes the
  // same summary to data/team-players.json.gz for the hosted site.
  function clubSingles(matches, fixtures, seasonOf) {
    const linked = new Set();
    for (const f of fixtures) for (const r of f.rubbers || []) if (r.match) linked.add(r.match);
    const totals = new Map();
    for (const m of matches) {
      if (linked.has(m.id)) continue;
      (m.clubs || []).forEach((club, i) => {
        if (!club) return;
        const id = i ? m.p2 : m.p1;
        if (!totals.has(club)) totals.set(club, new Map());
        const players = totals.get(club), t = players.get(id) || [0, 0, new Set()];
        t[0]++; if (m.score[i] > m.score[1 - i]) t[1]++; t[2].add(seasonOf(m.event));
        players.set(id, t);
      });
    }
    const byId = (a, b) => a < b ? -1 : a > b ? 1 : 0;
    return Object.fromEntries([...totals.keys()].sort(byId).map(club => [club,
      [...totals.get(club)].sort((a, b) => byId(a[0], b[0])).map(([id, [played, wins, seasons]]) => [id, played, wins, [...seasons].sort(byId)])]));
  }
  // Everyone who played for the club: singles rubbers on its side of a match
  // sheet (lineup) plus the singles results listed with it (listed, from
  // clubSingles). Walkover and doubles rubbers name no athlete id. A void fixture
  // counts for nobody's league, but its singles were played and stay counted here.
  function teamPlayers(fixtures, club, seasonOf, singles = []) {
    const players = new Map(), add = (id, played, wins, seasons, source) => {
      const p = players.get(id) || {id, played:0, wins:0, lineup:0, listed:0, seasons:new Set()};
      p.played += played; p.wins += wins; p[source] += played; seasons.forEach(s => p.seasons.add(s));
      players.set(id, p);
    };
    let sheets = 0;
    for (const f of fixtures) {
      const side = f.clubs?.indexOf(club) ?? -1;
      if (side < 0 || !f.rubbers?.length || f.clubs[0] === f.clubs[1]) continue;
      sheets++;
      for (const r of f.rubbers) {
        const id = r.players?.[side];
        if (r.kind !== 'singles' || r.status === 'walkover' || !id || !validTeamScore(r.score)) continue;
        add(id, 1, r.score[side] > r.score[1 - side] ? 1 : 0, [seasonOf(f.event)], 'lineup');
      }
    }
    for (const [id, played, wins, seasons] of singles) add(id, played, wins, seasons, 'listed');
    const list = [...players.values()].map(p => ({...p, seasons:[...p.seasons].filter(Boolean).sort()}))
      .sort((a, b) => b.played - a.played || b.wins - a.wins || (a.id < b.id ? -1 : 1));
    return {players:list, sheets};
  }
  // Most wins for the club among athletes with at least `min` results for it.
  const teamTopPerformers = (players, {min = 10, limit = 10} = {}) => players.filter(p => p.played >= min)
    .sort((a, b) => b.wins - a.wins || b.wins / b.played - a.wins / a.played || (a.id < b.id ? -1 : 1)).slice(0, limit);
  const escape = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const api={fold,romanize,search,pairSearch,playerSuggestions,expandMatchList,stats,h2h,fixtureRounds,cupBracket,leagueStandings,escape,FOLLOW_LIMIT,followMatchKey,followFixtureKey,readFollows,writeFollows,unseenRows};
  Object.assign(api,{newestFixtureSeason,teamUnreported,teamSeasons,clubSingles,teamPlayers,teamTopPerformers});
  Object.assign(api,{fixtureAwaited,rosterMeetings,clubMeetings});
  Object.assign(api,{leagueIndividuals});
  // The side that won a doubles game, 0 or 1: a tournament sheet may name the winner without a score.
  const doublesWinner = g => g.score ? (g.score[0] > g.score[1] ? 0 : 1) : g.winner;
  // An athlete's doubles, kept apart from every singles figure: wins, losses and the
  // record with each partner. A partner the source only names has no id and is told
  // apart by that name. A game that was not played counts nowhere.
  function doublesRecord(games, id, {name = id => id} = {}) {
    const partners = new Map(), record = {played:0, wins:0, losses:0};
    for (const g of games) {
      const side = g.players.findIndex(ids => ids.includes(id));
      if (side < 0 || g.status === 'walkover') continue;
      const seat = 1 - g.players[side].indexOf(id), partner = g.players[side][seat], printed = g.names[side][seat];
      const key = partner || 'name:' + fold(printed).trim(), won = doublesWinner(g) === side;
      const p = partners.get(key) || {id:partner, name:partner ? name(partner) : printed, wins:0, losses:0};
      record.played++; record[won ? 'wins' : 'losses']++; p[won ? 'wins' : 'losses']++;
      partners.set(key, p);
    }
    const text = p => fold(p.name);
    return {...record, partners:[...partners.values()].sort((x, y) => (y.wins + y.losses) - (x.wins + x.losses) || y.wins - x.wins || text(x).localeCompare(text(y), 'el'))};
  }
  Object.assign(api,{doublesRecord,doublesWinner});
  if(typeof module!=='undefined' && module.exports) module.exports=api;
  else root.Pofepa=api;
  // Exported by reference, so added here, apart from the lines other features edit.
  Object.assign(api,{commonOpponents});
  /* "This is me": the one athlete a visitor marks as themselves, kept only in
   * this browser under its own key beside the follow list (whose saves rewrite
   * that whole value). Anything unreadable is nobody; the id follows profile
   * redirects, and the caller drops an id the archive no longer has.
   */
  const ME_ID_LIMIT = 64;
  function readMe(text, redirects = {}) {
    let raw;
    try { raw = JSON.parse(text); } catch { return ''; }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.v !== 1) return '';
    const id = raw.id;
    if (typeof id !== 'string' || !id || id.length > ME_ID_LIMIT) return '';
    const moved = Object.hasOwn(redirects, id) ? redirects[id] : '';
    return typeof moved === 'string' && moved ? moved : id;
  }
  const writeMe = id => JSON.stringify({v: 1, id: String(id)});
  // The last date a fixture's round names, as its heading and deadline print it
  // ("12-18/10/2026" is 2026-10-18); '' when they name none.
  function fixtureLastDate(f) {
    let last = '';
    for (const m of (String(f.round || '') + ' ' + String(f.deadline || '')).matchAll(/(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{4})/g)) {
      const iso = m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
      if (iso > last) last = iso;
    }
    return last;
  }
  // The club's fixtures that are ahead, in the newest season with fixtures. In
  // each competition, in source order: the waiting ones after the club's latest
  // fixture with a result, and of those before it only the ones whose round
  // still names a date on or after `asOf` (a league that is not played in round
  // order). Any other row waiting behind a later result was never reported, so
  // it is not ahead. One from each competition in turn, so a cup tie is not left
  // behind a league's rounds; `total` counts all that are ahead.
  function teamNext(fixtures, club, seasonOf, limit = 3, asOf = '') {
    const season = newestFixtureSeason(fixtures, seasonOf), competitions = new Map();
    for (const f of fixtures) {
      if (!f.clubs?.includes(club) || teamBye(f) || seasonOf(f.event) !== season) continue;
      if (!competitions.has(f.event)) competitions.set(f.event, []);
      competitions.get(f.event).push(f);
    }
    const queues = [], rows = [], settled = f => f.status === 'reported' || settledWithoutScore(f);
    for (const [event, all] of competitions) {
      let latest = -1;
      all.forEach((f, i) => { if (settled(f)) latest = i; });
      const ahead = all.filter((f, i) => !settled(f) && (i > latest || Boolean(asOf) && fixtureLastDate(f) >= asOf));
      if (ahead.length) queues.push(fixtureRounds(ahead).flatMap(r => r.rows.map(f => ({event, round: r.label, fixture: f}))));
    }
    for (let i = 0; rows.length < limit && queues.some(q => i < q.length); i++)
      for (const q of queues) if (i < q.length && rows.length < limit) rows.push(q[i]);
    return {total: queues.reduce((n, q) => n + q.length, 0), rows};
  }
  Object.assign(api,{readMe,writeMe,teamNext});
  /* Site search (the box in the header): athletes, teams and competitions for
   * one query, a few of each with the total found. Each kind is matched as
   * playerSuggestions matches athletes: every query token in the record's text,
   * accents ignored, Greek or Latin; names that start with the first token come
   * first, then the heavier record (an athlete's matches played, a team's
   * ranked athletes, a competition's season), then the name.
   */
  function siteSearch(query, {players = [], clubs = [], events = []} = {}, {playerText = p => p.name, played, clubWeight, eventText = e => e.name + ' ' + (e.season || ''),
    eventWeight = e => Number(String(e.season || '').slice(0, 4)) || 0, limits = {}, cache = new Map()} = {}) {
    const limit = {players: 5, clubs: 3, events: 3, ...limits};
    return {
      players: playerSuggestions(players, query, {text: playerText, played, limit: limit.players, cache}),
      clubs: playerSuggestions(clubs, query, {text: c => c.name, played: clubWeight, limit: limit.clubs, cache}),
      events: playerSuggestions(events, query, {text: eventText, played: eventWeight, limit: limit.events, cache}),
    };
  }
  Object.assign(api,{siteSearch});
})(globalThis);
