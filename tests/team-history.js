/* Team page history: node tests/team-history.js (after scripts/build.py for the built-data checks). */
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),zlib=require('node:zlib');
const C=require('../src/core.js');

let serial=0;
const fx=(event,round,home,away,score,extra={})=>({id:'f-'+(++serial),event,round,home,away,score,status:score?'reported':'scheduled',
  schedule_note:'',deadline:'',clubs:[home&&home!=='XXX'?'c-'+home:'',away&&away!=='XXX'?'c-'+away:''],...extra});
const season={old:'2024-2025',league:'2025-2026',cup:'2025-2026',now:'2026-2027',now2:'2026-2027'};
const seasonOf=id=>season[id];
const events={old:{name:'Old league',season:season.old,competition_type:'league'},league:{name:'League',season:season.league,competition_type:'league'},
  cup:{name:'Cup',season:season.cup,competition_type:'cup'},now:{name:'Current league',season:season.now,competition_type:'league'},now2:{name:'Current cup',season:season.now2,competition_type:'cup'}};

// Not yet reported: only the newest season in the archive, no byes, no settled rows; by competition, then round.
{
  const rows=[
    fx('old','1η Αγωνιστική','A','B',null),
    fx('now','1η Αγωνιστική (28/9 - 4/10/2026)','A','B',[5,2]),
    fx('now','2η Αγωνιστική (5-11/10/2026)','C','A',null,{deadline:'16/10/2026',schedule_note:'14/10, 20:30, ΤΑΥΡΟΣ'}),
    fx('now','2η Αγωνιστική (5-11/10/2026)','B','C',null),
    fx('now','3η Αγωνιστική','A','XXX',null),
    fx('now2','1η Αγωνιστική','D','A',null),
    fx('now','3η Αγωνιστική','A','D',null,{schedule_note:'Μηδενισμός αμφοτέρων'}),
    fx('now','4η Αγωνιστική','A','E',null,{schedule_note:'α.α.'}),
    fx('now','5η Αγωνιστική','E','A',null,{schedule_note:'-'}),
  ];
  assert.equal(C.newestFixtureSeason(rows,seasonOf),'2026-2027');
  const due=C.teamUnreported(rows,'c-A',seasonOf);
  assert.equal(due.season,'2026-2027');
  assert.equal(due.fixtures,3,'A finished season, a bye, a voided and an unscored walkover are not waiting for a result');
  assert.deepEqual(due.competitions.map(c=>[c.event,c.rounds.map(r=>[r.label,r.rows.length])]),
    [['now',[['2η Αγωνιστική (5-11/10/2026)',1],['5η Αγωνιστική',1]]],['now2',[['1η Αγωνιστική',1]]]],'Grouped by competition, then round, in source order');
  assert.equal(due.competitions[0].rounds[0].rows[0].deadline,'16/10/2026','Deadlines stay as the source prints them');
  const gone=C.teamUnreported(rows,'c-B',seasonOf);
  assert.deepEqual(gone.competitions.map(c=>c.event),['now'],'Only the newest season, even for a team that has fixtures in older ones');
  assert.equal(C.teamUnreported(rows.filter(f=>f.event==='old'),'c-A',seasonOf).fixtures,1,'The newest season is the archive’s, here the old one');
  assert.equal(C.teamUnreported(rows,'c-Z',seasonOf).fixtures,0);
}

// Season by season: reported results, draws, unreported rows; a league position from the computed standings.
{
  const rows=[
    fx('league','1η Αγωνιστική','A','B',[5,2]),
    fx('league','1η Αγωνιστική','C','XXX',null),
    fx('league','2η Αγωνιστική','C','A',[5,4]),
    fx('league','2η Αγωνιστική','B','XXX',null),
    fx('league','3η Αγωνιστική','A *','C',[5,0],{clubs:['c-A','c-C'],score_text:'5-0 α.α.'}),
    fx('league','3η Αγωνιστική','B','C',null),
    fx('cup','Α Φάση','A','D',[3,3]),
    fx('cup','Β Φάση','A','E',null),
    fx('old','1η Αγωνιστική','A','B',[2,5]),
    fx('old','1η Αγωνιστική','A','XXX',null),
  ];
  const seasons=C.teamSeasons(rows,'c-A',id=>events[id]);
  assert.deepEqual(seasons.map(s=>s.season),['2025-2026','2024-2025'],'Newest season first');
  const [cup,league]=seasons[0].competitions;
  assert.deepEqual([cup.event,cup.played,cup.won,cup.drawn,cup.lost,cup.unreported,cup.standing],['cup',1,0,1,0,1,null],'A cup has no position');
  assert.deepEqual([league.event,league.played,league.won,league.lost,league.unreported],['league',3,2,1,0],'Walkovers count with the score as published; byes are not fixtures');
  const table=C.leagueStandings(rows.filter(f=>f.event==='league'));
  const a=table.groups[0].find(t=>t.club==='c-A');
  assert.deepEqual(league.standing,{position:a.position,teams:3,groups:1,played:3,laterPhase:false},'Position as in the unofficial league table');
  assert.equal(league.standing.position,1);
  assert.deepEqual(seasons[1].competitions.map(c=>[c.played,c.lost,c.standing?.position]),[[1,1,2]]);
  assert.deepEqual(C.teamSeasons(rows,'c-Z',id=>events[id]),[]);
  // A club spelled differently from the spelling the table shows (a footnote mark) still finds its row.
  const marked=[fx('league','1η Αγωνιστική','A*','B',[2,5],{clubs:['c-Astar','c-B']}),fx('league','2η Αγωνιστική','B','A',[5,1])];
  assert.deepEqual(C.teamSeasons(marked,'c-Astar',id=>events[id])[0].competitions[0].standing,{position:2,teams:2,groups:1,played:2,laterPhase:false});
  // A later phase is left out of the table; the position says so.
  const phased=[fx('league','1η Αγωνιστική','A','B',[5,0]),fx('league','PLAY OFF','A','B',[0,5])];
  const s=C.teamSeasons(phased,'c-A',id=>events[id])[0].competitions[0];
  assert.deepEqual([s.played,s.won,s.lost,s.standing.position,s.standing.played,s.standing.laterPhase],[2,1,1,1,1,true]);
}

// Athletes: line-ups on the club's side, singles listed with the club, each result once.
{
  const matches=[
    {id:'m-1',event:'league',p1:'p-1',p2:'p-2',score:[3,1],clubs:['c-A','c-B']},
    {id:'m-2',event:'old',p1:'p-3',p2:'p-1',score:[3,2],clubs:['c-B','c-A']},
    {id:'m-3',event:'league',p1:'p-1',p2:'p-4',score:[3,0],clubs:['c-A','']},
    {id:'m-4',event:'league',p1:'p-5',p2:'p-1',score:[0,3],clubs:['c-B2','c-A2']},
  ];
  const rubbers=[{kind:'singles',match:'m-4',players:['p-1','p-5'],score:[3,0],row:1},{kind:'singles',status:'walkover',names:['X','Y'],score:[3,0],row:2},
    {kind:'doubles',home:['X','Y'],away:['Z','W'],score:[3,1],row:3},{kind:'singles',match:'m-9',players:['p-6','p-5'],score:[1,3],row:4}];
  const fixtures=[fx('now','1η Αγωνιστική','A','B',[2,2],{rubbers}),fx('now','2η Αγωνιστική','A','C',null)];
  const singles=C.clubSingles(matches,fixtures,seasonOf);
  assert.deepEqual(Object.keys(singles),['c-A','c-B'],'A result a line-up links to is counted from the fixture, not from its listed clubs');
  assert.deepEqual(singles['c-A'],[['p-1',3,2,['2024-2025','2025-2026']]]);
  assert.deepEqual(singles['c-B'],[['p-2',1,0,['2025-2026']],['p-3',1,1,['2024-2025']]]);
  const {players,sheets}=C.teamPlayers(fixtures,'c-A',seasonOf,singles['c-A']);
  assert.equal(sheets,1);
  assert.deepEqual(players.map(p=>[p.id,p.played,p.wins,p.lineup,p.listed,p.seasons]),[
    ['p-1',4,3,1,3,['2024-2025','2025-2026','2026-2027']],['p-6',1,0,1,0,['2026-2027']]],'Walkover and doubles rubbers name no athlete');
  // A void fixture is out of its league, but the athletes still played its singles.
  const voided=[{...fixtures[0],status:'void',score:null,original_result:{score:[2,2]}},fixtures[1]];
  assert.deepEqual(C.teamPlayers(voided,'c-A',seasonOf,C.clubSingles(matches,voided,seasonOf)['c-A']),{players,sheets});
  assert.deepEqual(C.leagueIndividuals(voided).rows,[],'The league table of athletes leaves a void fixture out');
  assert.deepEqual(C.teamPlayers(fixtures,'c-B',seasonOf,singles['c-B']).players.map(p=>[p.id,p.played,p.lineup]),[['p-5',2,2],['p-3',1,0],['p-2',1,0]],'The away side; more wins first on equal results');
  const top=C.teamTopPerformers([{id:'a',played:9,wins:9},{id:'b',played:20,wins:10},{id:'c',played:12,wins:10},{id:'d',played:30,wins:12}],{min:10,limit:2});
  assert.deepEqual(top.map(p=>p.id),['d','c'],'Most wins among those with enough results; a better rate breaks a tie');
}
console.log('Team history logic passed.');

// Built data: the hosted summary equals the offline computation, and the team
// page reads the same in the hosted and the offline edition.
if(fs.existsSync('dist/data/team-players.json.gz'))(async()=>{
  const archive=name=>JSON.parse(zlib.gunzipSync(fs.readFileSync('dist/'+name)));
  const embedded=name=>JSON.parse(fs.readFileSync('dist/'+name,'utf8').match(/<script type="application\/json" id="site-data">(.*?)<\/script>/s)[1]);
  const full=archive('data/catalog.json.gz'),eventSeason=new Map(full.events.map(e=>[e.id,e.season]));
  assert.deepEqual(archive('data/team-players.json.gz'),C.clubSingles(full.matches,full.fixtures,id=>eventSeason.get(id)),'scripts/build.py and core.js clubSingles must agree');
  const bootstrap=archive('data/bootstrap.json.gz');
  assert(!Object.hasOwn(bootstrap.archives,'team_players')&&!Object.hasOwn(bootstrap,'club_singles'),'The team summary stays out of the bootstrap');
  const render=async(manifest,route,language='en')=>{
    const app={innerHTML:'',addEventListener(){}},requests=[];
    const context={Pofepa:C,PofepaEvidence:require('../src/evidence.js'),PofepaAthleteStats:require('../src/athlete-stats.js'),
      document:{getElementById:id=>id==='site-data'?{textContent:JSON.stringify(manifest)}:app,documentElement:{},querySelector:()=>({addEventListener(){}})},
      location:{hash:'#'+route},window:{addEventListener(){},scrollTo(){}},localStorage:{getItem:()=>language},URLSearchParams,Intl,console,setTimeout,clearTimeout,
      Blob,Response,DecompressionStream,Uint8Array,atob,fetch:async path=>{requests.push(path.split('?')[0]);return new Response(fs.readFileSync('dist/'+path.split('?')[0]));}};
    vm.runInNewContext(fs.readFileSync('src/app.js','utf8'),context,require('./lib/source.js')('app.js',{timeout:60000}));
    await context.window.pofepaReady;
    return {html:app.innerHTML,requests};
  };
  const history=html=>html.slice(html.indexOf('<section class="team-seasons"'),html.indexOf('<div class="section-title"><h2 id="team-fixtures-title"'));
  const hosted=embedded('index.html'),offline=embedded('offline.html');
  const newest=C.newestFixtureSeason(full.fixtures,id=>eventSeason.get(id));
  const teams=['c-8d4cde7c4115d0b8','c-7dbf3445eafeae98',full.fixtures.find(f=>eventSeason.get(f.event)===newest&&f.status==='scheduled'&&f.clubs[0]&&f.clubs[1]).clubs[0]];
  for(const club of teams){
    const a=await render(hosted,'team/'+club),b=await render(offline,'team/'+club);
    assert(a.requests.includes('data/team-players.json.gz')&&a.requests.includes('data/fixtures.json.gz'),'The hosted team page loads its data');
    assert.deepEqual(b.requests,[],'The offline edition downloads nothing');
    for(const page of [a,b]){
      assert(!/undefined|NaN/.test(page.html),club+' leaks undefined or NaN');
      assert(page.html.includes('Season by season')&&page.html.includes('>Position<')&&!/nofficial/.test(page.html),club+' season table');
      assert(page.html.includes('Everyone who has played for the team'),club+' athletes');
      assert(!page.html.includes('team-spelling')&&!page.html.includes('Line-ups exist only for about'),club+' carries no caveat notes');
      assert(!/upcoming match/i.test(page.html),'Never “upcoming matches”');
    }
    assert(history(a.html).length>1000,club+' history sections found');
    assert.equal(history(a.html),history(b.html),club+' reads the same hosted and offline');
    const due=C.teamUnreported(full.fixtures,club,id=>eventSeason.get(id));
    assert.equal(a.html.includes('Not yet reported · '+newest),due.fixtures>0,club+' shows unreported fixtures only when it has some');
    assert(!a.html.includes('not confirmed match dates'),'No deadline caveat');
    const greek=await render(hosted,'team/'+club,'el');
    assert(!/undefined|NaN/.test(greek.html),club+' leaks undefined or NaN in Greek');
    assert.equal(greek.html.includes('Δεν έχει δηλωθεί αποτέλεσμα · '+newest),due.fixtures>0,club+' Greek label for fixtures not yet reported');
    assert(greek.html.includes('Ανά σεζόν')&&greek.html.includes('>Θέση<')&&!/νεπίσημ/.test(greek.html)&&greek.html.includes('Όλοι οι αθλητές της ομάδας'),club+' Greek sections');
  }
  const home=await render(hosted,'home');
  assert(!home.requests.includes('data/team-players.json.gz'),'Only the team route downloads the team summary');
  console.log('Team history pages passed (hosted and offline).');
})().catch(error=>{console.error(error);process.exitCode=1;});
