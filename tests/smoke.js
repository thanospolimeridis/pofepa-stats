/* Run all routes against the real data plus domain edge cases, without a browser dependency. */
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const C=require('../src/core.js'),Evidence=require('../src/evidence.js'),AthleteStats=require('../src/athlete-stats.js');
const rows=[{p1:'a',p2:'b',score:[3,2]},{p1:'b',p2:'a',score:[3,0]},{p1:'c',p2:'a',score:[1,3]}];
assert.deepEqual(C.stats(rows,'a'),{played:3,wins:2,losses:1,winRate:2/3,gamesWon:6,gamesLost:6,deciding:1,decidingWins:1});
assert.equal(C.stats([], 'a').winRate,null);
assert.equal(C.h2h(rows,'a','b').length,2);
assert.equal(C.h2h(rows,'a','a').length,0);
assert(C.search('ΠΟΛΥΜΕΡΙΔΗΣ ΑΘΑΝΑΣΙΟΣ','πολυμερίδης'));
assert(C.search('ΠΟΛΥΜΕΡΙΔΗΣ ΑΘΑΝΑΣΙΟΣ','polymeridis'));
{const names=['ΠΟΛΥΜΕΡΙΔΗΣ ΑΘΑΝΑΣΙΟΣ','ΠΑΠΑΔΟΠΟΥΛΟΣ ΓΕΩΡΓΙΟΣ','ΝΤΟΥΣΗΣ ΜΠΑΜΠΗΣ','Ελένη Ζαχαρίου','NGA ESSOE JOEL'];
  const queries=['','  ','πολυμ','polymeridis','Παπαδόπουλος γεωργ','papadopoulos georgios','dousis','ou','σ ζ','joel ελένη','αθανασιος γεωργ','xyz'];
  for(const q of queries)for(const a of names)for(const b of names)assert.equal(C.pairSearch(q)(a,b),C.search(a+' '+b,q),'pairSearch must equal search: '+[q,a,b].join(' | '));}
{const people=[{id:'a',name:'ΠΑΠΑΔΟΠΟΥΛΟΣ ΓΕΩΡΓΙΟΣ',registration:'12',team:'ΑΚΤΩΡ'},{id:'b',name:'ΓΕΩΡΓΙΟΥ ΠΑΠΑΣ',registration:'120',team:'ΑΡΗΣ'},{id:'c',name:'ΝΙΚΟΛΑΟΥ ΜΑΡΙΑ',registration:'',team:'ΑΚΤΩΡ'}];
  const played={a:5,b:1,c:9},suggest=(q,limit)=>C.playerSuggestions(people,q,{text:p=>[p.name,p.registration,p.team].join(' '),played:p=>played[p.id],limit});
  const ids=q=>suggest(q).results.map(p=>p.id);
  assert.deepEqual(ids('γεωργ'),['b','a'],'Names starting with the query come first');
  assert.deepEqual(ids('12'),['a','b'],'An exact registration comes first');
  assert.deepEqual(ids('papad'),['a'],'Latin input matches Greek names');
  assert.deepEqual(ids('Παπαδόπουλος'),['a'],'Accents are ignored');
  assert.deepEqual(ids('ακτωρ'),['c','a'],'Team matches rank by matches played');
  assert.deepEqual(ids('  '),[]);
  assert.deepEqual(suggest('α',1),{total:3,results:[people[2]]},'Limit keeps the total');}
assert.equal(C.escape('<script>'), '&lt;script&gt;');
const roundFixtures=[{id:'a',round:' 2η Αγωνιστική '},{id:'b',round:'1η Αγωνιστική'},{id:'c',round:'2η   Αγωνιστική'},{id:'d',round:'Τελικός'},{id:'e',round:''},{id:'f',round:'1η Αγωνιστική (δεύτερη φάση)'}];
assert.deepEqual(C.fixtureRounds(roundFixtures).map(g=>[g.label,g.rows.map(f=>f.id)]),[
  ['2η Αγωνιστική',['a','c']],['1η Αγωνιστική',['b']],['Τελικός',['d']],['',['e']],['1η Αγωνιστική (δεύτερη φάση)',['f']]
],'Group non-adjacent round records without sorting source stages or merging different phases');
const db=JSON.parse(require('node:zlib').gunzipSync(fs.readFileSync('dist/data/bootstrap.json.gz')));
const about=JSON.parse(require('node:zlib').gunzipSync(fs.readFileSync('dist/data/about.json.gz')));
const manifest=JSON.parse(fs.readFileSync('dist/index.html','utf8').match(/<script type="application\/json" id="site-data">(.*?)<\/script>/s)[1]);
db.version='test';db.ranking_index='https://www.pofepa.gr/';
const event=db.events.find(e=>e.kind==='singles'), fixtureEvent=db.events.find(e=>e.kind==='fixtures');
const routes=['home','rankings','rankings?region=north&class=BET&age=40-49','rankings?region=south&class=ANE&age=70%2B','rankings?class=WOMEN','rankings?class=GENERAL','rankings?region=nonsense','players','players?q=polymeridis','players?q=nevermatch123','player/p-859','player/p-859?region=north','player/missing','matches','matches?view=teams&status=reported','matches?view=teams&status=scheduled','events','event/'+event.id,'event/'+fixtureEvent.id,'teams','team/'+db.clubs[0].id,'h2h','h2h?p1=p-859&p2=p-7','h2h?p1=p-859&p2=p-859','about','bad-route','latest','following'];
routes.push('rankings?class=BET_ALL','rankings?class=ANE_ALL','fixture/f-6d660564606fb6d7','event/e-66dcedb84af0e353','fixture/f-9f408bf420078fb3','event/e-57f499e3ab829abf');
routes.push('players?category=BET%2040-49','players?category=ANE%2050-59','player/p-859?range=3m','player/p-859?season=2025-2026','player/p-859?season=missing','player/p-1912','player/p-2926','player/p-313','player/p-1692');
routes.push('events?region=crete&season=2025-2026','events?region=central-macedonia&season=2026-2027','events?season=all&kind=all','events?kind=singles');
routes.push('event/e-872537db429e91ee','event/e-076a3ed10707b3f2','event/e-c3a3dcdc39edcc8e','event/e-df9707fab1c9c47f','event/e-5d1c3230f89cd9aa','event/e-d7de6d7827232949','events?competition=cup');
routes.push('event/e-517d2fa8e574a147','event/e-517d2fa8e574a147?page=1','event/e-517d2fa8e574a147?page=99');
// League standings: a later play-off phase, unaligned rounds, byes with merged spellings, two regional groups, a current season.
const leagues={kmaka:'e-121617516af9d9e1',unaligned:'e-95cea143e91b63b7',e1:'e-e7e45c368cca3702',dmak:'e-c24cb11252728208',current:'e-0a4444a448b58221'};
routes.push(...Object.values(leagues).map(id=>'event/'+id));
// Team history: many seasons (ΑΚΤΩΡ), a long name, and later pages of its lists.
routes.push('team/c-8d4cde7c4115d0b8','team/c-7dbf3445eafeae98','team/c-8d4cde7c4115d0b8?athletepage=3&duepage=1');
routes.push('records','records?scope=season','records?scope=nonsense','records?division=BET','records?scope=season&division=ANE','records?division=nonsense');
// Head to head: one athlete only, an unknown second id, and a pair from two archive files.
routes.push('h2h?p1=p-859','h2h?p1=p-859&p2=missing','h2h?p1=p-10&p2=p-114');
const otherSeasonEvent=db.events.find(e=>e.kind==='singles'&&e.season==='2024-2025');
routes.push('home?list=BET%2050-59','home?list=%CE%93%CE%A5%CE%9D%CE%91%CE%99%CE%9A%CE%A9%CE%9D','home?list=nonsense');
routes.push('matches?season=2025-2026','matches?q=papadopoulos&season=2025-2026','matches?season=2025-2026&event='+otherSeasonEvent.id,'matches?view=teams&season=2025-2026','nonexistent','event/missing');
const fullMatches=JSON.parse(require('node:zlib').gunzipSync(fs.readFileSync('dist/data/matches.json.gz')));
const eventSeason=new Map(db.events.map(e=>[e.id,e.season]));
const fixtures=JSON.parse(require('node:zlib').gunzipSync(fs.readFileSync('dist/data/fixtures.json.gz')));
// Fixture page: one waiting for its result in the newest season and one played with a match sheet, taken from the
// data as it is today (either may have no example), and an unknown id.
{
  const known=new Set(db.clubs.map(c=>c.id)),between=f=>known.has(f.clubs[0])&&known.has(f.clubs[1])&&f.clubs[0]!==f.clubs[1];
  const newest=C.newestFixtureSeason(fixtures,id=>eventSeason.get(id));
  const due=fixtures.find(f=>between(f)&&C.fixtureAwaited(f)&&eventSeason.get(f.event)===newest),played=fixtures.find(f=>between(f)&&f.score&&f.rubbers?.length);
  routes.push(...[due,played].filter(Boolean).map(f=>'fixture/'+f.id),'fixture/missing');
}
routes.push('play','play?mode=links','play?mode=quiz','play?mode=print&formId=p-859&window=50','play?mode=race&trackSeason=2025-2026');
const rendered=new Map();
// Rendered at a phone's width: an athlete ranked since 2012, whose chart once ran its date labels together.
const phoneRoutes=new Set(['player/p-268']);
routes.push(...phoneRoutes);
(async()=>{
for(const language of ['el','en']) for(const route of routes){
  const app={innerHTML:'',addEventListener(){}},skip={addEventListener(){}},requests=[];
  const context={Pofepa:C,PofepaEvidence:Evidence,PofepaAthleteStats:AthleteStats,document:{getElementById:id=>id==='site-data'?{textContent:JSON.stringify(manifest)}:app,documentElement:{},querySelector:()=>skip},location:{hash:'#'+route},window:{addEventListener(){},scrollTo(){},innerWidth:phoneRoutes.has(route)?375:undefined},localStorage:{getItem:()=>language},URLSearchParams,Intl,console,setTimeout,clearTimeout,Blob,Response,DecompressionStream,Uint8Array,atob,fetch:async path=>new Response(fs.readFileSync('dist/'+path.split('?')[0]))};
  const fetchArchive=context.fetch;context.fetch=async path=>{requests.push(path.split('?')[0]);return fetchArchive(path);};
  vm.runInNewContext(fs.readFileSync('src/app.js','utf8'),context,require('./lib/source.js')('app.js',{timeout:10000}));
  await context.window.pofepaReady;
  rendered.set(language+':'+route,app.innerHTML);
  assert(app.innerHTML.includes('<main'),route+' main is missing');
  assert(!app.innerHTML.includes('undefined'),route+' leaks undefined');
  assert(!app.innerHTML.includes('Unable to load'),route+' failed to load its archive');
  assert(!app.innerHTML.includes('NaN'),route+' leaks NaN');
  const eventId=route.startsWith('event/')?route.split('?')[0].split('/')[1]:null;
  const isFixtureEvent=db.events.find(e=>e.id===eventId)?.kind==='fixtures';
  const fixtureRoute=route.startsWith('team/')||route.startsWith('fixture/')||route.startsWith('matches?view=teams')||isFixtureEvent;
  assert.equal(requests.includes('data/fixtures.json.gz'),fixtureRoute,route+' fixture download scope');
  assert.equal(requests.includes('data/about.json.gz'),route==='about',route+' source-report download scope');
  assert.equal(requests.includes('data/latest.json.gz'),route==='latest',route+' What’s new download scope');
  assert.equal(requests.includes('data/team-players.json.gz'),route.startsWith('team/'),route+' team history download scope');
  assert.equal(requests.includes('data/records.json.gz'),route.split('?')[0]==='records',route+' Records download scope');
  const play=route.split('?')[0]==='play';
  assert.equal(requests.includes('data/play.json.gz'),play,route+' Explore styles download scope');
  assert(!app.innerHTML.includes('href="#play?mode=links'),route+' must not offer Match Links');
  if(play||route==='home'){
    for(const mode of ['quiz','print','race'])assert(app.innerHTML.includes('href="#play?mode='+mode+'"'));
  }
  if(play){
    assert(requests.includes('data/match-list.json.gz')&&!requests.includes('data/matches.json.gz'));
    assert(app.innerHTML.includes('href="#play" class="active" aria-current="page"'));
    const mode=route==='play?mode=links'?'quiz':new URLSearchParams(route.split('?')[1]).get('mode')||'quiz';
    assert(app.innerHTML.includes(`href="#play?mode=${mode}" aria-current="page"`));
    if(mode==='quiz'){
      assert.equal((app.innerHTML.match(/data-guess=/g)||[]).length,2);
      assert(app.innerHTML.includes('01 / 05')&&!app.innerHTML.includes('data-question'));
    }
    if(mode==='print'){
      const last=fullMatches.filter(m=>[m.p1,m.p2].includes('p-859')).slice(0,50);
      assert.equal((app.innerHTML.match(/data-ball=/g)||[]).length,last.length);
      assert.equal((app.innerHTML.match(/class="good"/g)||[]).length,C.stats(last,'p-859').wins);
    }
    if(mode==='race'){
      const season=fullMatches.filter(m=>eventSeason.get(m.event)==='2025-2026');
      const runners=[...app.innerHTML.matchAll(/data-runner="([^"]+)"[^>]*>[^]*?<strong>(\d+)<\/strong>/g)];
      assert.equal(runners.length,7);
      for(const [,id,n] of runners)assert.equal(C.stats(season,id).wins,Number(n));
    }
  }
  const cup=db.events.find(e=>e.id===eventId&&e.competition_type==='cup');
  const drawRequests=requests.filter(p=>p.startsWith('data/cup-draws/'));
  assert.deepEqual(drawRequests,cup?.draw_archive?[cup.draw_archive]:[],route+' only downloads its own draw');
  if(cup){
    assert(!app.innerHTML.includes('class="fixture-round"'),'Cups must not use league rounds');
    if(cup.draw_archive){const draw=JSON.parse(require('node:zlib').gunzipSync(fs.readFileSync('dist/'+cup.draw_archive)));assert.equal((app.innerHTML.match(/class="draw-image"/g)||[]).length,draw.pages.length,'Every original draw page is shown');assert(app.innerHTML.includes('data-draw-zoom'));}
    else{const model=C.cupBracket(fixtures.filter(f=>f.event===eventId));assert.equal((app.innerHTML.match(/class="knockout-match"/g)||[]).length,model.rounds.reduce((n,r)=>n+r.matches.length,0),'Keep every published knockout fixture');}
  }
  if(isFixtureEvent&&!cup){
    const groups=C.fixtureRounds(fixtures.filter(f=>f.event===eventId));
    const requested=Number(new URLSearchParams(route.split('?')[1]).get('page'))||0;
    const page=Math.min(requested,Math.max(0,Math.ceil(groups.length/4)-1));
    const visible=groups.slice(page*4,page*4+4);
    assert.equal((app.innerHTML.match(/class="fixture-round"/g)||[]).length,visible.length,'One section per complete round');
    const standings=C.leagueStandings(fixtures.filter(f=>f.event===eventId),{name:db.events.find(e=>e.id===eventId).name});
    const table=app.innerHTML.match(/<section class="league-standings"[\s\S]*?<\/section>/)?.[0];
    assert.equal(Boolean(table),standings.kind==='table',route+' shows computed standings only for a league with results');
    if(table){
      assert(!/class="(chart-note|notice)|νεπίσημ|nofficial|επίσημη βαθμολογία|official table/.test(table),'Standings carry no caveat notes');
      assert.equal((table.match(/<tr><td class="number rank-num">/g)||[]).length,standings.groups.flat().length,'One row per team');
      assert(app.innerHTML.indexOf('class="league-standings"')<app.innerHTML.indexOf('class="fixture-round"'),'Standings come before the rounds');
      if(eventId===leagues.kmaka)assert(!table.includes('rank-num">9<'),'Only the eight first-phase teams');
      if(eventId===leagues.dmak)assert.equal((table.match(/<div class="standings-group"><h3>/g)||[]).length,2,'One table per regional group');
    }
    const tbody=[...app.innerHTML.replace(table||'','').replace(/<section class="league-individuals"[\s\S]*?<\/section>/,'').matchAll(/<tbody>([\s\S]*?)<\/tbody>/g)];
    assert.deepEqual(tbody.map(t=>(t[1].match(/<tr>/g)||[]).length),visible.map(g=>g.rows.length),'Round pagination must not split or lose fixtures');
    for(const group of visible)assert(app.innerHTML.includes(C.escape(group.label)),'Published round/date label must be retained');
    assert(!app.innerHTML.includes('<th scope="col">'+(language==='el'?'Αγωνιστική':'Round')+'</th>'),'Round belongs in the section heading');
  }
  if(route==='events?competition=cup'){assert(app.innerHTML.includes('data-competition-type="cup"'));assert(!app.innerHTML.includes('data-competition-type="league"'));}
  if(route.startsWith('player/p-859')){assert(!app.innerHTML.includes('data-filter="region"'));assert(!app.innerHTML.includes('data-filter="list"'));assert(app.innerHTML.includes('id="athlete-rankings"'));assert(!app.innerHTML.includes('data-page-key="rpage"'));assert(!app.innerHTML.includes('All rankings'));assert(!app.innerHTML.includes('Όλες οι κατατάξεις'));}
  if(route==='player/p-1692'){
    const charts=[...app.innerHTML.matchAll(/<svg class="chart athlete-ranking-chart"[\s\S]*?<\/svg>/g)];
    assert.equal(charts.length,1,'Athlete history must use one combined chart');
    const player=db.players.find(p=>p.id==='p-1692');
    const history=JSON.parse(require('node:zlib').gunzipSync(fs.readFileSync('dist/'+player.archive)))[player.id].history;
    const records=history.map(([id,row])=>({snapshot:db.snapshots.find(s=>s.id===id),points:row[2]})).filter(h=>h.snapshot.list==='ΓΕΝΙΚΟΣ'&&h.points!==null);
    assert(new Set(records.map(h=>h.snapshot.region)).size>1,'Fixture must cover multiple source regions');
    const unique=new Set(records.map(h=>JSON.stringify([h.snapshot.period,h.points])));
    assert.equal((charts[0][0].match(/<circle /g)||[]).length,unique.size,'Preserve distinct points and collapse only identical month/value pairs');
    assert(!charts[0][0].includes('<h3>'),'Combined chart must have no regional or national subheadings');
    assert.equal((charts[0][0].match(/tabindex=/g)||[]).length,1,'The chart is a single tab stop');
    assert(/^<svg [^>]*tabindex="0"[^>]*aria-describedby="ranking-readout"/.test(charts[0][0]),'The chart itself takes focus and describes the readout');
  }
  if(route==='event/e-66dcedb84af0e353')assert(app.innerHTML.includes('ΚΡΗΤΗ ΔΥΤΙΚΟΣ ΟΜΙΛΟΣ 2026-2027')&&app.innerHTML.includes('11.1'));
  if(route==='fixture/f-6d660564606fb6d7')assert(app.innerHTML.includes('5–1')&&app.innerHTML.includes('11.1')&&/ΧΑΝΙΑ expelled|Αποβολή ΧΑΝΙΑ/.test(app.innerHTML));
  // A withdrawn team: void with the old score, no article, and the reviewed games still listed.
  if(route==='event/e-57f499e3ab829abf')assert(/BLOCK MAMBA withdrew|Απόσυρση BLOCK MAMBA/.test(app.innerHTML)&&!app.innerHTML.includes('11.1'));
  if(route==='fixture/f-9f408bf420078fb3')assert(/BLOCK MAMBA withdrew|Απόσυρση BLOCK MAMBA/.test(app.innerHTML)&&app.innerHTML.includes('0–5')&&app.innerHTML.includes('id="fixture-rubbers-title"'));
  if(route.endsWith('_ALL'))assert(app.innerHTML.includes('<tbody><tr>')&&!app.innerHTML.includes('id="filter-age"'));
  if(route==='rankings?region=north&class=BET&age=40-49')assert(app.innerHTML.includes('ΠΟΛΥΜΕΡΙΔΗΣ ΑΘΑΝΑΣΙΟΣ'));
  if(route==='events'||route==='teams'){
    assert.equal((app.innerHTML.match(/class="competition-group"/g)||[]).length,9,'Current season must expose the nine original regional groups');
    assert(app.innerHTML.includes('id="competition-crete"'));
    assert(app.innerHTML.includes('id="competition-central-macedonia"'));
    assert(!app.innerHTML.includes('id="competition-unspecified"'));
    for(const section of app.innerHTML.split('data-competition-type="').slice(1).filter(k=>!k.startsWith('cup')))
      assert(!section.split('</table>')[0].includes('<td class="number">0</td>'),'Only a cup, for its draw, is listed with nothing archived');
  }
  if(route==='events?region=crete&season=2025-2026'){
    assert.equal((app.innerHTML.match(/class="competition-group"/g)||[]).length,1);
    assert(app.innerHTML.includes('id="competition-crete"'));
    assert(app.innerHTML.includes('Play off (final four)'),'Generic document title must inherit the source region');
    assert(!app.innerHTML.includes('Α1-Α2'),'Attica cup must not leak into Crete');
  }
  const title=context.document.title,notFoundTitle=language==='el'?'Η σελίδα δεν βρέθηκε':'Page not found';
  const showsNotFound=app.innerHTML.includes('<h1>'+notFoundTitle+'</h1>');
  if(['player/missing','nonexistent','event/missing','fixture/missing'].includes(route))assert(showsNotFound,route+' must render the not-found page');
  assert.equal(title.startsWith(notFoundTitle),showsNotFound,route+' title must match the page shown, got '+title);
  if(route==='about')assert(title.startsWith(language==='el'?'Κάλυψη & πηγές':'Coverage & sources'),'About title');
  if(route.startsWith('player/p-')||route.startsWith('team/c-'))assert(app.innerHTML.includes('<div class="profile-identity has-avatar"><div class="avatar"'),route+' marks a header that has an avatar');
  if(route==='player/p-268'){
    const chart=app.innerHTML.match(/<svg class="chart athlete-ranking-chart" viewBox="0 0 (\d+) 330"[\s\S]*?<\/svg>/);
    assert.equal(chart[1],'287','The chart is drawn for the phone width');
    const labels=[...chart[0].matchAll(/<text x="([\d.]+)" y="312" text-anchor="(end|middle)">([^<]+)<\/text>/g)].map(m=>m[2]==='end'?[+m[1]-60,+m[1]]:[+m[1]-30,+m[1]+30]);
    assert(labels.length>=2&&labels.length<=3,'A phone-width chart names two or three dates, got '+labels.length);
    labels.forEach(([from,to],i)=>{assert(from>=0&&to<=287,'Date labels stay inside the chart');
      if(i)assert(from>=labels[i-1][1]+6,'Date labels must not run into each other');});
  }
  if(route==='player/p-268')assert(/<circle [^>]*data-rank-index="\d+" class="active"/.test(app.innerHTML)&&/<div class="rank-month" id="ranking-month">(?:<p class="rank-month-head">[^<]+<\/p><ul class="rank-month-list"|<\/div>)/.test(app.innerHTML),'The chart opens on its latest point, with that month’s matches listed when it has any');
  if(route.startsWith('h2h'))assert(!app.innerHTML.includes('data-rank-index')&&!app.innerHTML.includes('ranking-month'),'The head-to-head chart has no point detail');
  if(route.startsWith('player/p-')||route.startsWith('h2h'))assert.equal((app.innerHTML.match(/<button type="button" class="button secondary share" data-share="picture">/g)||[]).length,route.startsWith('player/')||new Set(['p1','p2'].map(k=>new URLSearchParams(route.split('?')[1]).get(k)).filter(id=>db.players.some(p=>p.id===id))).size===2?1:0,route+' offers its picture on an athlete page and for a pair only');
  if(route.startsWith('player/p-')||route.split('?')[0]==='records')assert(!/career-scope|δεν καταγράφεται|not recorded|ενώνει αγώνες της ίδιας ημέρας|joins matches played|κατά κωδικό αγώνα|chosen by match ID|υψηλότερη τιμή που δημοσιεύθηκε|highest value published|φίλτρο περιόδου|season filter|Ίδια τιμή|share a rank|Η περίοδος αλλάζει|Season filters|ξεχωριστό διάστημα|own date range/.test(app.innerHTML),route+' explains no counting method on the page');
  if(route==='home'||route==='players'||route==='players?q=polymeridis'){
    const fmt=n=>new Intl.NumberFormat(language==='el'?'el-GR':'en-GB').format(n),label=language==='el'?' αθλητές':' players';
    const catalog=db.players;
    const linked=catalog.filter(p=>!p.provisional).length;
    assert(linked>0&&linked<catalog.length,'the archive holds linked athletes and unlinked names');
    if(route==='home')assert(app.innerHTML.includes(fmt(linked)+label+' · '),'Home counts the linked athletes');
    if(route==='players')assert(app.innerHTML.includes('role="status">'+fmt(linked)+label)&&!app.innerHTML.includes('Προσωρινή ταυτότητα')&&!app.innerHTML.includes('Provisional identity'),'Browsing the athletes list shows linked athletes only');
    if(route==='players?q=polymeridis'){
      const found=catalog.filter(p=>C.search([p.name,p.aliases.join(' '),p.registration].join(' '),'polymeridis'));
      if(found.some(p=>p.provisional))assert(app.innerHTML.includes(language==='el'?'Προσωρινή ταυτότητα':'Provisional identity'),'A search still finds unlinked names');
    }
  }
  if(route==='following')assert(!/προηγούμενη επίσκεψή σας|previous visit to this page|γραφή του ονόματός|spelling of its name/.test(app.innerHTML)&&/δεν στέλνεται πουθενά|never sent anywhere/.test(app.innerHTML),'Following says where the list is kept and explains nothing else');
  const more=app.innerHTML.match(/<button type="button" class="nav-more"[^>]*>/)?.[0]||'';
  assert(more.includes('aria-expanded="false"')&&more.includes('aria-controls="site-nav"')&&/ hidden>$/.test(more),route+' offers the whole menu from a button that starts out of the page');
  assert(app.innerHTML.indexOf(more)<app.innerHTML.indexOf('<nav class="nav" id="site-nav"'),'The menu button comes before the menu it opens');
  const nav=app.innerHTML.match(/<nav class="nav"[\s\S]*?<\/nav>/)[0];
  assert(!nav.includes('id="lang"')&&app.innerHTML.includes('</nav><button class="lang" id="lang"'),'Language toggle must sit outside the scrolling nav');
  if(route==='about'){
    const monthText=p=>new Intl.DateTimeFormat(language==='el'?'el-GR':'en-GB',{month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(p+'-01T12:00:00Z'));
    const periods=about.coverage.ranking_periods;
    assert(app.innerHTML.includes(monthText(periods[0]))&&app.innerHTML.includes(monthText(periods.at(-1))),'Coverage dates come from the ranking periods');
    assert(!app.innerHTML.includes('${'),'No uninterpolated template text');
    const html=app.innerHTML,size=25;
    assert(html.indexOf('<h1>')<html.indexOf('id="about-sheet-list"'),'Explanations precede the match-sheet audit');
    assert(html.indexOf('id="about-sheet-list"')<html.indexOf('id="about-sources"'),'Source inventory comes last');
    assert.equal((html.match(/<td class="source-cell">/g)||[]).length,Math.min(size,about.sources.length),'Source inventory is paginated');
    assert(html.includes('data-page-key="sheetpage"')&&html.includes('data-page-key="sourcepage"'),'Long audit lists have pagers');
  }
  if(route==='matches?season=2025-2026'){
    const cells=app.innerHTML.match(/<td class="match-source[^"]*">[\s\S]*?<\/td>/g)||[];
    assert.equal(cells.length,(app.innerHTML.match(/<td class="match-players">/g)||[]).length,'Every match row has a source cell');
    for(const cell of cells)assert.equal(cell.startsWith('<td class="match-source single">'),(cell.match(/class="source-link"/g)||[]).length===1&&!cell.includes('correction-evidence'),'Only a lone source link is marked to sit beside the date');
    assert(cells.some(cell=>cell.startsWith('<td class="match-source single">')),'The fixture includes rows with one source');
  }
  if(route.startsWith('home?list=BET')){
    const latest=db.coverage.ranking_periods.at(-1),snaps=db.snapshots.filter(s=>s.region==='national'&&s.list==='BET 50-59'&&s.period<=latest).sort((a,b)=>a.period<b.period?-1:1);
    for(const s of snaps.slice(-2))assert(requests.includes(s.archive),route+' loads its list and the month before: '+s.period);
    assert.equal(requests.filter(r=>r.startsWith('data/r-')).length,2,route+' loads no other ranking tables');
  }
  if(route==='home'){
    const season=db.events.filter(e=>e.kind==='singles'&&e.region==='national').map(e=>e.season).sort().at(-1).replace('-','–');
    assert(app.innerHTML.includes(language==='el'?'Αγωνιστική περίοδος '+season:season+' season'),'Home competitions follow the newest season in the data');
    const names=Object.fromEntries((db.competition_regions||[]).map(r=>[r.id,language==='el'?r.el:r.en]));
    for(const m of db.recent_matches){
      const region=db.events.find(e=>e.id===m.event)?.competition_region;
      if(region&&region!=='unspecified'&&region!=='nationwide')assert(app.innerHTML.includes('<span class="meta">'+C.escape(names[region])+'</span>'),'Match rows show where the competition is played');
    }
  }
  if(route.startsWith('h2h')){
    assert(!app.innerHTML.includes('<datalist'),'Head to head must not ship a datalist of every profile');
    assert.equal((app.innerHTML.match(/<input id="compare-[ab]" type="text" role="combobox"/g)||[]).length,2,'Two player pickers');
    const chosen=[...app.innerHTML.matchAll(/<input type="hidden" name="(p[12])" value="([^"]*)">/g)].map(m=>m[1]+'='+m[2]);
    const params=new URLSearchParams(route.split('?')[1]||'');
    assert.deepEqual(chosen,['p1','p2'].map(k=>k+'='+(db.players.some(p=>p.id===params.get(k))?params.get(k):'')),'Pickers carry the chosen player ids');
    const picked=[...new Set(['p1','p2'].map(k=>db.players.find(p=>p.id===params.get(k))).filter(Boolean))],wanted=[...new Set(picked.map(p=>p.archive))].sort();
    assert.deepEqual(requests.filter(p=>p.startsWith('data/players-')).sort(),wanted,route+' downloads the archive of each chosen athlete, and no other');
    const pair=picked.length===2;
    assert.equal(app.innerHTML.includes('id="h2h-opponents"'),pair,route+' shows the comparison only for two different athletes');
  }
  if(route.startsWith('matches')){
    const singles=!route.includes('view=teams');
    assert.equal(requests.includes('data/match-list.json.gz'),singles,route+' compact match-list download scope');
    assert(!requests.includes('data/matches.json.gz'),route+' must not download full match records');
    assert(app.innerHTML.includes('id="filter-season"')&&app.innerHTML.includes('<optgroup label="'),route+' needs a season filter and season-grouped competitions');
  }
  if(route==='matches?q=papadopoulos&season=2025-2026'){
    const expected=fullMatches.filter(m=>eventSeason.get(m.event)==='2025-2026'&&C.search(m.names.join(' '),'papadopoulos')).length;
    assert(expected>0&&app.innerHTML.includes('role="status">'+new Intl.NumberFormat(language==='el'?'el-GR':'en-GB').format(expected)+' '),'Compact list search and season filter must match the full records');
  }
  if(route==='matches?season=2025-2026&event='+otherSeasonEvent.id){
    assert(!app.innerHTML.includes('value="'+otherSeasonEvent.id+'"'),'Competitions from other seasons are not offered');
    assert(app.innerHTML.includes('<optgroup label="2025-2026">')&&!app.innerHTML.includes('<optgroup label="2024-2025">'));
    assert(!app.innerHTML.includes(language==='el'?'Δεν βρέθηκαν εγγραφές':'No records match'),'A competition outside the chosen season is ignored, not applied');
  }
}
for(const language of ['el','en']){
  const profile=route=>rendered.get(language+':player/p-859'+route);
  const metrics=html=>html.match(/<div class="athlete-results">[\s\S]*?<\/div><section/)[0];
  const points=html=>(html.match(/data-rank-point=/g)||[]).length;
  assert.equal(metrics(profile('')),metrics(profile('?range=3m')),'Chart range must not filter match statistics');
  assert(points(profile('?range=3m'))<points(profile('')),'Short range must shorten the ranking chart');
  assert.equal(points(profile('')),points(profile('?season=2025-2026')),'Match season must not shorten ranking history');
  assert.notEqual(metrics(profile('')),metrics(profile('?season=2025-2026')),'Season must update match statistics');
  assert(profile('').indexOf('id="athlete-rankings"')<profile('').indexOf('id="athlete-matches"'),'Keep ranking chart before matches');
  // Home layout: heading and search, list links, then the ranking with its context tiles, then recent results.
  const home=rendered.get(language+':home'),at=text=>home.indexOf(text),count=(html,pattern)=>(html.match(pattern)||[]).length;
  assert(home.includes(`<b>POFEPA STATS</b> · <a class="source-link version-link" href="https://github.com/thanospolimeridis/pofepa-stats/blob/main/CHANGELOG.md" target="_blank" rel="noopener noreferrer">v${fs.readFileSync('VERSION','utf8').trim()}</a>`),'The footer names the release and links to its notes');
  assert(at('<main')<at('class="home-head"')&&at('class="home-head"')<at('class="chips home-tabs"')&&at('class="chips home-tabs"')<at('class="home-board"'),'Home opens with its heading, then the list links, then the board');
  assert(at('class="home-board"')<at('<td class="match-players">'),'Recent results follow the ranking board');
  const tabs=home.match(/<nav class="chips home-tabs"[\s\S]*?<\/nav>/)[0];
  assert.equal(count(tabs,/aria-current="page"/g),1,'Exactly one ranking list is current');
  assert(tabs.includes('href="#home"')&&count(tabs,/href="#home\?list=/g)>=3,'The first list is plain #home, the others carry list=');
  const lead=home.match(/<section class="panel lead-ranking"[\s\S]*?<\/section>/)[0];
  assert.equal(count(lead,/<td class="rank-num/g),10,'The home ranking shows the top ten');
  assert.equal(count(lead,/<span class="move /g),10,'Each row shows its change from the month before');
  assert(lead.includes('href="#rankings?class=GENERAL"'),'The full-table link opens the same list');
  for(const id of ['home-gainers','home-months','home-regions'])assert(home.includes(`id="${id}"`),'Home shows the '+id+' tile');
  assert(home.includes('id="home-latest"')&&home.includes('href="#latest"'),'Home links to What’s new');
  assert.equal(count(home.match(/class="month-bars"[\s\S]*?<\/div>/)[0],/<span /g),13,'Thirteen months of matches');
  const women=rendered.get(language+':home?list=%CE%93%CE%A5%CE%9D%CE%91%CE%99%CE%9A%CE%A9%CE%9D');
  assert(women.includes('href="#rankings?class=WOMEN"')&&women.includes('aria-current="page">'+(language==='el'?'Γυναίκες':'Women')+'</a>'),'A chosen list is shown and marked current');
  assert.equal(rendered.get(language+':home?list=nonsense').match(/<section class="panel lead-ranking"[\s\S]*?<\/section>/)[0],lead,'An unknown list falls back to the overall ranking');
  const rankings=rendered.get(language+':rankings');
  assert(!rankings.includes('<span class="badge neutral">'),'A list of one category does not repeat it on every row');
  assert(rendered.get(language+':rankings?class=GENERAL').includes('<span class="badge neutral">'),'The general list keeps each athlete’s category');
  const el=language==='el';
  assert(home.match(/<section class="panel tile" aria-labelledby="home-gainers">[\s\S]*?<\/section>/)[0].includes('<span class="meta">'+(el?'Θέση ':'Position ')),'Points gainers label their change of position');
  assert(home.includes(el?'Πηγή<span class="source-row"> · γραμμή ':'Source<span class="source-row"> · row '),'A source link says its number is a row');
  const team=rendered.get(language+':team/'+db.clubs[0].id);
  assert(!team.includes(el?'Ομάδα στην πηγή':'Team in source'),'A team’s roster does not repeat the team on every row');
  // Page headers: no page repeats the site name above its title; team and competition pages open with the dark header and a trail of links.
  for(const [route,html] of rendered)if(route.startsWith(language+':'))assert(!html.includes('<div class="eyebrow">POFEPA STATS</div>'),'No page repeats the site name above its title: '+route);
  const crumb=html=>(html.match(/<nav class="breadcrumb"[\s\S]*?<\/nav>/)||[''])[0];
  assert(team.includes('class="profile-head athlete-hero"')&&crumb(team).includes('href="#events"'),'A team page opens with the dark header under a link back to the competitions');
  assert(!team.includes(el?'Η σύνθεση βασίζεται':'The roster is based'),'The team roster carries its month in the heading, not a note');
  const league=rendered.get(language+':event/'+leagues.current);
  assert(league.includes('class="profile-head athlete-hero"')&&league.includes(el?'<div class="eyebrow">Πρωτάθλημα</div>':'<div class="eyebrow">League</div>'),'A league page opens with the dark header and its kind');
  assert(count(crumb(league),/<a /g)===2&&crumb(league).includes('href="#events?region='),'A league’s trail links the competitions and its region');
  assert(crumb(profile('')).includes('href="#players"'),'An athlete page links back to the athletes');
  // Home charts: the ranking bars span first to tenth, and every third month under the chart is named.
  const bars=[...lead.matchAll(/class="pts-bar" aria-hidden="true"><i style="width:(\d+)%"/g)].map(m=>Number(m[1]));
  assert(bars.length===10&&bars[0]===100&&Math.min(...bars)===20&&bars.every((w,i)=>!i||w<=bars[i-1]),'The home ranking bars run from the first athlete’s 100% down to the tenth’s 20%');
  const monthLabels=[...home.match(/class="month-bars"[\s\S]*?<\/div>/)[0].matchAll(/<small>([^<]*)<\/small>/g)].map(m=>m[1]);
  assert.deepEqual(monthLabels.map(Boolean),[0,3,6,9,12].reduce((a,i)=>(a[i]=true,a),Array(13).fill(false)),'Every third month is named, the newest included');
  assert(monthLabels.filter(Boolean).every(m=>m.length>1),'Month labels are not single letters');
  // Stacked tables share a fixed layout so their columns line up.
  assert(rendered.get(language+':events').includes('<table class="competition-list">'),'The competitions list uses the shared column layout');
  // Match rows carry each player's games beside the name; score bars scale to the most frequent score.
  assert(count(home,/<td class="match-players">/g)>0,'Home lists recent matches');
  for(const html of [home,profile('')])assert.equal(count(html,/class="set-score"/g),2*count(html,/<td class="match-players">/g),'Every player in a match row carries their games');
  const widths=[...profile('').matchAll(/<span class="score-bar (?:won|lost)" aria-hidden="true"><i style="width:(\d+)%">/g)].map(m=>Number(m[1]));
  assert(widths.length>0&&Math.max(...widths)===100&&widths.every(w=>w>=0&&w<=100),'Score bars scale to the most frequent score');
}
// The dark theme follows the device: one token block under the media query, and a browser-bar colour for each scheme.
{
  const page=fs.readFileSync('dist/index.html','utf8');
  assert(/@media\(prefers-color-scheme:dark\)\{\s*:root\{[^}]*--bg:[^}]*color-scheme:dark/.test(page),'The page carries dark values for its colour tokens');
  assert.equal((page.match(/<meta name="theme-color"/g)||[]).length,2,'One browser-bar colour per colour scheme');
}
console.log(`Passed domain checks and ${routes.length*2} route/language renders.`);

// A tab opened before a deployment can fetch a newer player shard with an
// event absent from its already-loaded index. It must offer a full reload.
const zlib=require('node:zlib'),stale=JSON.parse(zlib.gunzipSync(fs.readFileSync('dist/data/bootstrap.json.gz')));
const player=stale.players.find(p=>p.id==='p-1912');
const record=JSON.parse(zlib.gunzipSync(fs.readFileSync('dist/'+player.archive)))[player.id];
const newEvent=record.matches.find(m=>m.date==='2026-10-31').event;
stale.events=stale.events.filter(e=>e.id!==newEvent);
const handlers={},errors=[];let reloaded=false;
const app={innerHTML:'',addEventListener:(name,fn)=>{handlers[name]=fn;}};
const context={Pofepa:C,PofepaEvidence:Evidence,PofepaAthleteStats:AthleteStats,document:{getElementById:id=>id==='site-data'?{textContent:JSON.stringify(manifest)}:app,documentElement:{},querySelector:()=>({addEventListener(){}})},location:{hash:'#player/p-1912',reload:()=>{reloaded=true;}},window:{addEventListener(){},scrollTo(){}},localStorage:{getItem:()=> 'en'},URLSearchParams,Intl,console:{error:error=>errors.push(error)},setTimeout,clearTimeout,Blob,Response,DecompressionStream,Uint8Array,atob,fetch:async path=>new Response(path.split('?')[0]===manifest.bootstrap?zlib.gzipSync(JSON.stringify(stale)):fs.readFileSync('dist/'+path.split('?')[0]))};
vm.runInNewContext(fs.readFileSync('src/app.js','utf8'),context,require('./lib/source.js')('app.js',{timeout:10000}));
await context.window.pofepaReady;
assert.equal(errors.length,1,'Stale index should exercise the rendering failure');
assert(app.innerHTML.includes('id="reload"'),'Stale data must offer a full page reload');
assert(!app.innerHTML.includes('Loading archive'),'Rendering failure must not leave a loading message');
handlers.click({target:{closest:()=>({id:'reload',dataset:{}})}});
assert(reloaded,'Recovery must refresh the index as well as the player data');
console.log('Passed stale deployment recovery check.');

// The month before is context only: if its table cannot be fetched, home still
// shows the latest ranking, without the change column or the points-gained tile.
{const latest=db.coverage.ranking_periods.at(-1);
  const previous=db.snapshots.filter(s=>s.region==='national'&&s.list==='ΓΕΝΙΚΟΣ'&&s.period<latest).sort((a,b)=>a.period<b.period?-1:1).at(-1);
  const app={innerHTML:'',addEventListener(){}},errors=[];
  const context={Pofepa:C,PofepaEvidence:Evidence,PofepaAthleteStats:AthleteStats,document:{getElementById:id=>id==='site-data'?{textContent:JSON.stringify(manifest)}:app,documentElement:{},querySelector:()=>({addEventListener(){}})},location:{hash:'#home'},window:{addEventListener(){},scrollTo(){}},localStorage:{getItem:()=>'el'},URLSearchParams,Intl,console:{error:error=>errors.push(error)},setTimeout,clearTimeout,Blob,Response,DecompressionStream,Uint8Array,atob,
    fetch:async path=>path.split('?')[0]===previous.archive?new Response('',{status:503}):new Response(fs.readFileSync('dist/'+path.split('?')[0]))};
  vm.runInNewContext(fs.readFileSync('src/app.js','utf8'),context,require('./lib/source.js')('app.js',{timeout:10000}));
  await context.window.pofepaReady;
  assert.equal(errors.length,0,'A missing previous month is not an error');
  const lead=app.innerHTML.match(/<section class="panel lead-ranking"[\s\S]*?<\/section>/)?.[0]||'';
  assert.equal((lead.match(/<td class="rank-num/g)||[]).length,10,'The latest ranking still shows');
  assert(!lead.includes('class="move ')&&!app.innerHTML.includes('id="home-gainers"'),'Without the month before there is no change column or gainers tile');
  console.log('Passed home without the previous month.');}

// Following: kept in localStorage, compared by content, advanced only for what loaded.
{const athlete=db.players.find(p=>p.id==='p-859'),club=athlete.club;
  const moved=Object.entries(db.player_redirects||{}).find(([,to])=>db.players.some(p=>p.id===to&&to!=='p-859'));
  const memory=stored=>{let value=stored;return {getItem:key=>key==='pofepa-follow'?value:'en',setItem:(key,text)=>{if(key==='pofepa-follow')value=text;},get state(){return value&&JSON.parse(value);}};};
  const run=async(hash,stored,{failArchive,setItem,storage=memory(stored)}={})=>{
    const app={innerHTML:'',addEventListener:(name,fn)=>{handlers[name]=fn;}},handlers={},errors=[],requests=[];
    if(setItem)storage.setItem=setItem;
    const context={Pofepa:C,PofepaEvidence:Evidence,PofepaAthleteStats:AthleteStats,document:{getElementById:id=>id==='site-data'?{textContent:JSON.stringify(manifest)}:app,documentElement:{},querySelector:()=>({addEventListener(){}})},location:{hash},window:{addEventListener(){},scrollTo(){}},localStorage:storage,URLSearchParams,Intl,console:{error:error=>errors.push(error)},setTimeout,clearTimeout,Blob,Response,DecompressionStream,Uint8Array,atob,
      fetch:async path=>{const file=path.split('?')[0];requests.push(file);return file===failArchive?new Response('',{status:503}):new Response(fs.readFileSync('dist/'+file));}};
    vm.runInNewContext(fs.readFileSync('src/app.js','utf8'),context,require('./lib/source.js')('app.js',{timeout:10000}));
    await context.window.pofepaReady;
    assert.equal(errors.length,0,hash+' renders without errors');
    return {html:app.innerHTML,requests,get saved(){return storage.state;},handlers,storage};
  };
  const stored=JSON.stringify({v:1,p:{'p-859':{s:[],n:0,pt:0},...(moved?{[moved[0]]:{s:[]}}:{}),'p-gone':{s:[]}},c:{[club]:{s:[]}}});
  const record=JSON.parse(require('node:zlib').gunzipSync(fs.readFileSync('dist/'+athlete.archive)))['p-859'];
  const page=await run('#following',stored);
  assert.equal((page.html.match(/class="panel follow-card"/g)||[]).length,moved?3:2,'One card per followed athlete or team that still exists');
  const firstCard=page.html.match(/<section class="panel follow-card">[\s\S]*?<\/section>/)[0];
  assert.equal((firstCard.match(/<tr><td>/g)||[]).length,Math.min(8,record.matches.length),'A baseline of nothing seen shows the newest results as new');
  assert(firstCard.includes(record.matches.length+' new results'));
  const pts=page.saved.p['p-859'].pt;
  assert(firstCard.includes(new Intl.NumberFormat('en-GB',{maximumFractionDigits:3}).format(pts)+' points'));
  const small=await run('#following',JSON.stringify({v:1,p:{'p-859':{s:[],n:0,pt:pts-0.001}},c:{}}));
  assert(small.html.includes('+0.001'), 'Following keeps the third decimal even for small changes');
  assert.equal(page.requests.filter(p=>p==='data/fixtures.json.gz').length,1,'Followed teams load the fixtures once');
  assert.deepEqual(page.saved.p['p-859'].s.length,record.matches.length,'Seen results advance to everything loaded');
  assert.equal(page.saved.p['p-859'].n,athlete.stats.played);
  assert(!('p-gone' in page.saved.p),'Profiles the archive no longer has are dropped');
  if(moved)assert(moved[1] in page.saved.p&&!(moved[0] in page.saved.p),'A redirected profile is followed under its new id');
  const again=await run('#following',JSON.stringify(page.saved));
  assert(again.html.includes('Nothing new since your previous visit'),'A second visit with nothing added shows nothing new');
  const failed=await run('#following',stored,{failArchive:athlete.archive});
  assert(failed.html.includes('could not be loaded'),'A failed archive says so');
  assert.deepEqual(failed.saved.p['p-859'].s,[],'A failed archive does not mark anything seen');
  const home=await run('#home',stored);
  assert(home.html.includes('id="home-following"')&&home.html.includes('href="#following"'),'Home shows what is followed');
  assert(!home.requests.includes('data/fixtures.json.gz')&&!home.requests.includes(athlete.archive),'Home needs no extra download');
  // Pressing Follow saves; a browser that refuses storage leaves the button unpressed.
  const button=(id='p-7')=>{const status={textContent:''};return {status,attrs:{},innerHTML:'',dataset:{follow:'players',id},setAttribute(k,v){this.attrs[k]=v;},parentElement:{querySelector:()=>status},closest(){return this;}};};
  const profile=await run('#player/p-7','');
  assert(profile.html.includes('data-follow="players" data-id="p-7" aria-pressed="false"'),'Athlete pages offer Follow');
  const pressed=button();profile.handlers.click({target:pressed});
  assert.equal(pressed.attrs['aria-pressed'],'true');
  const blocked=await run('#player/p-7','',{setItem:()=>{throw new Error('quota');}});
  const refused=button();blocked.handlers.click({target:refused});
  assert.equal(refused.attrs['aria-pressed'],'false','A refused write does not claim to follow');
  assert(refused.status.textContent.includes('does not allow saving'));
  const team=await run('#team/'+club,'');
  assert(team.html.includes(`data-follow="clubs" data-id="${club}"`),'Team pages offer Follow');
  // Tabs share one list: each save re-reads it and applies only its own change.
  {const shared=memory('');const older=await run('#home','',{storage:shared});
    const tabA=await run('#player/p-7','',{storage:shared}),tabB=await run('#player/p-859','',{storage:shared});
    tabA.handlers.click({target:button('p-7')});tabB.handlers.click({target:button('p-859')});older.handlers.click({target:button('p-1')});
    assert.deepEqual(Object.keys(shared.state.p).sort(),['p-1','p-7','p-859'].sort(),'A follow in one tab does not remove one made in another');
    const viewer=await run('#following','',{storage:shared});
    const unfollow=button('p-7');tabA.handlers.click({target:unfollow});
    assert.equal(unfollow.attrs['aria-pressed'],'false');
    viewer.handlers.click({target:{closest:()=>({id:'lang',dataset:{}})}});
    await new Promise(resolve=>setTimeout(resolve,500));
    assert(!('p-7' in shared.state.p)&&'p-859' in shared.state.p,'Visiting Following in an older tab does not bring back an unfollow');}
  console.log('Passed following checks.');}

})().catch(error=>{console.error(error);process.exitCode=1;});
