/* Fixture page: node tests/fixture-preview.js (after scripts/build.py for the built-data checks). */
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),zlib=require('node:zlib');
const C=require('../src/core.js');
const {waits,close}=require('./lib/page.js');

// Waiting for a result: not reported, two teams, no note that settles it.
{
  const f=(extra={})=>({status:'scheduled',score:null,schedule_note:'',clubs:['c-A','c-B'],...extra});
  assert.equal(C.fixtureAwaited(f()),true);
  assert.equal(C.fixtureAwaited(f({status:'reported',score:[5,2]})),false,'A reported fixture is not waiting');
  assert.equal(C.fixtureAwaited(f({clubs:['c-A','']})),false,'A bye is not waiting');
  assert.equal(C.fixtureAwaited(f({schedule_note:'Μηδενισμός αμφοτέρων'})),false,'A fixture both teams forfeited is settled');
  assert.equal(C.fixtureAwaited(f({schedule_note:'α.α.'})),false,'A walkover without a score is settled');
  assert.equal(C.fixtureAwaited(f({schedule_note:'14/10, 20:30'})),true,'A note with the arrangement leaves it waiting');
}

// Athletes of the two lists who have met: wins by side, latest date, most meetings first.
{
  const m=(id,date,p1,p2,score)=>({id,date,p1,p2,score});
  const matches=[
    m('1','2024-01-10','a1','b1',[3,0]),m('2','2025-03-02','b1','a1',[3,2]),m('3','2023-05-05','a1','b1',[3,1]),
    m('4','2026-02-01','b2','a2',[1,3]),m('5','2020-01-01','a1','a2',[3,0]),m('6','2020-01-01','a1','x',[3,0]),
    m('7','2021-06-06','a3','b2',[0,3]),m('1','2024-01-10','a1','b1',[3,0]),m('8','2022-02-02','b1','b2',[3,0]),
  ];
  const names={a1:'ΩΜΕΓΑ',a2:'ΑΛΦΑ',a3:'Βήτα',b1:'ΔΕΛΤΑ',b2:'ΓΑΜΑ'};
  const rows=C.rosterMeetings(matches,['a1','a2','a3'],['b1','b2'],{name:id=>names[id]});
  assert.deepEqual(rows,[
    {home:'a1',away:'b1',homeWins:2,awayWins:1,played:3,last:'2025-03-02'},
    {home:'a2',away:'b2',homeWins:1,awayWins:0,played:1,last:'2026-02-01'},
    {home:'a3',away:'b2',homeWins:0,awayWins:1,played:1,last:'2021-06-06'},
  ],'One row per pair; a match read twice counts once; team-mates and outsiders are left out');
  assert.deepEqual(C.rosterMeetings(matches,['b1','b2'],['a1','a2','a3'],{name:id=>names[id]}).map(r=>[r.home,r.away,r.homeWins,r.awayWins]),
    [['b1','a1',1,2],['b2','a2',0,1],['b2','a3',1,0]],'The same pairs from the other side');
  assert.deepEqual(C.rosterMeetings(matches,[],['b1']),[]);
  const tie=[m('1','2024-01-01','a2','b1',[3,0]),m('2','2024-01-01','a1','b1',[3,0])];
  assert.deepEqual(C.rosterMeetings(tie,['a1','a2'],['b1'],{name:id=>names[id]}).map(r=>r.home),['a2','a1'],'Equal pairs go by name');
}

// The other fixtures between two clubs: reported ones only, newest season first, later round first.
{
  const season={old:'2024-2025',now:'2026-2027'},seasonOf=id=>season[id];
  const fx=(id,event,home,away,score)=>({id,event,score,status:score?'reported':'scheduled',clubs:['c-'+home,'c-'+away]});
  const rows=[fx('1','old','A','B',[5,2]),fx('2','old','B','A',[5,4]),fx('3','now','A','B',[5,0]),fx('4','now','B','A',null),fx('5','now','A','C',[5,1]),fx('6','old','B','C',[5,1])];
  assert.deepEqual(C.clubMeetings(rows,'c-A','c-B',seasonOf).map(f=>f.id),['3','2','1']);
  assert.deepEqual(C.clubMeetings(rows,'c-B','c-A',seasonOf,'3').map(f=>f.id),['2','1'],'The fixture on the page is left out');
  assert.deepEqual(C.clubMeetings(rows,'c-A','c-Z',seasonOf),[]);
  assert.deepEqual(C.clubMeetings(rows,'c-A','c-A',seasonOf),[]);
}
console.log('Fixture page logic passed.');

// Built data: the page for a played fixture, for fixtures waiting for a result and for ids that have no page,
// hosted (the meetings arrive after the page) and offline, and the links to it from team and league pages.
// Every fixture, team and league below is chosen from the built data by what its case needs, and every expected
// figure is counted here from the match list, so next week's results change the examples and not the outcome.
// A case the data holds no example of is skipped and named in the last line.
if(fs.existsSync('dist/data/fixtures.json.gz'))(async()=>{
  const archive=name=>JSON.parse(zlib.gunzipSync(fs.readFileSync('dist/'+name)));
  const embedded=name=>JSON.parse(fs.readFileSync('dist/'+name,'utf8').match(/<script type="application\/json" id="site-data">(.*?)<\/script>/s)[1]);
  const bootstrap=archive('data/bootstrap.json.gz'),fixtures=archive('data/fixtures.json.gz'),matches=archive('data/matches.json.gz');
  const hosted=embedded('index.html'),offline=embedded('offline.html');
  const eventOf=new Map(bootstrap.events.map(e=>[e.id,e])),clubName=new Map(bootstrap.clubs.map(c=>[c.id,c.name])),player=new Map(bootstrap.players.map(p=>[p.id,p]));
  const seasonOf=id=>eventOf.get(id)?.season,newest=C.newestFixtureSeason(fixtures,seasonOf);
  const general=bootstrap.snapshots.find(s=>s.region==='national'&&s.period===bootstrap.coverage.ranking_periods.at(-1)&&s.list==='ΓΕΝΙΚΟΣ');
  const rosters=new Map(),roster=club=>rosters.get(club)||rosters.set(club,general.rows.filter(r=>r[3]===club).map(r=>r[0])).get(club);
  const byPlayer=new Map(),matchById=new Map(matches.map(m=>[m.id,m]));
  for(const m of matches)for(const id of [m.p1,m.p2])byPlayer.has(id)?byPlayer.get(id).push(m):byPlayer.set(id,[m]);
  // Counted here match by match, apart from the page's own function.
  const pairsOf=f=>{
    const [home,away]=f.clubs.map(roster),pairs=new Map();
    for(const a of home)for(const m of byPlayer.get(a)||[]){
      const b=m.p1===a?m.p2:m.p1;
      if(!away.includes(b))continue;
      const pair=pairs.get(a+'|'+b)||[0,0];
      pair[(m.p1===a)===(m.score[0]>m.score[1])?0:1]++;
      pairs.set(a+'|'+b,pair);
    }
    return pairs;
  };
  // What the click handler does for a button, so a test can press Retry or turn a page.
  // done() closes the pages opened since it was last called, once nothing more is asked of them: see tests/lib/page.js.
  const opened=[],done=()=>{for(const close of opened.splice(0))close();};
  const render=async(manifest,route,{language='en',fail=()=>false,empty=()=>false}={})=>{
    const slot={innerHTML:null},listeners={},requests=[],errors=[],timers=waits();
    const app={innerHTML:'',addEventListener(type,handler){listeners[type]=handler;},focus(){},scrollIntoView(){},querySelector:selector=>selector==='#fixture-meetings-body'&&app.innerHTML.includes('id="fixture-meetings-body"')?slot:null};
    const context={Pofepa:C,PofepaEvidence:require('../src/evidence.js'),PofepaAthleteStats:require('../src/athlete-stats.js'),
      document:{getElementById:id=>id==='site-data'?{textContent:JSON.stringify(manifest)}:app,documentElement:{},querySelector:()=>({addEventListener(){}})},
      location:{hash:'#'+route},history:{state:null,replaceState(state,title,url){context.location.hash=url;}},
      window:{addEventListener(){},scrollTo(){}},localStorage:{getItem:()=>language},URLSearchParams,Intl,console:{error:error=>errors.push(error)},setTimeout:timers.setTimeout,clearTimeout:timers.clearTimeout,
      Blob,Response,DecompressionStream,Uint8Array,atob,fetch:async path=>{const file=path.split('?')[0];requests.push(file);return fail(file)?new Response('',{status:503}):new Response(empty(file)?zlib.gzipSync('{}'):fs.readFileSync('dist/'+file));}};
    vm.runInNewContext(fs.readFileSync('src/app.js','utf8'),context,require('./lib/source.js')('app.js',{timeout:60000}));
    opened.push(()=>{timers.clear();close(listeners);});
    await context.window.pofepaReady;
    const page={requests,errors,slot,get html(){return app.innerHTML;},title:()=>context.document.title,hash:()=>context.location.hash,
      press:async(id,dataset={})=>{const button={id,dataset,classList:{contains:()=>false}};listeners.click({target:{closest:selector=>selector==='button'?button:null}});await new Promise(done=>setTimeout(done,50));},
      filled:async()=>{for(let i=0;i<400&&slot.innerHTML===null;i++)await new Promise(done=>setTimeout(done,10));return slot.innerHTML;}};
    return page;
  };
  const section=(html,name)=>html.match(new RegExp(`<section class="${name}"[\\s\\S]*?</section>`))?.[0]||'';
  const meetingsBody=html=>html.match(/<div id="fixture-meetings-body">([\s\S]*?)<\/div><\/section><section class="fixture-history"/)?.[1];
  const clean=(html,what)=>{
    assert(!/undefined|NaN|Unable to load/.test(html),what+' leaks undefined, NaN or a load failure');
    // The page's own words: names, rounds and notes are the source's and may say anything.
    const own=html.replace(/<section class="fixture-rubbers"[\s\S]*?<\/section>/,'').replace(/<div class="athlete-chips">[\s\S]*?<\/div>|<h1>[^<]*<\/h1>|<th[^>]*>[^<]*<\/th>|<a [^>]*>[^<]*<\/a>|<span class="meta">[^<]*<\/span>/g,'');
    assert(!/nofficial|νεπίσημ|not confirmed|δεν έχουν επιβεβαιωθεί|line-?ups?|συνθέσεις|may differ|ενδέχεται/i.test(own),what+' carries no caveat notes');
  };
  const shards=requests=>requests.filter(file=>/^data\/players-\d+\.json\.gz$/.test(file));
  const roundOf=f=>String(f.round||'').replace(/\s+/g,' ').trim(),scored=f=>Array.isArray(f.score)&&f.score.length===2&&f.score.every(n=>Number.isInteger(n)&&n>=0);
  const skipped=[],skip=what=>{skipped.push(what);};

  // The examples. A fixture has a page when both sides are teams the archive knows and they differ.
  const opens=f=>clubName.has(f.clubs[0])&&clubName.has(f.clubs[1])&&f.clubs[0]!==f.clubs[1];
  const ranked=f=>f.clubs.every(club=>roster(club).length),haveMet=f=>ranked(f)&&pairsOf(f).size>0;
  const single=r=>r.kind==='singles'&&r.status!=='walkover'&&scored(r)&&r.score[0]!==r.score[1]&&r.players?.length===2&&r.players.every(id=>player.has(id));
  const archives=new Map(),files=club=>archives.get(club)||archives.set(club,[...new Set(roster(club).map(id=>player.get(id).archive))].sort()).get(club);
  const open=fixtures.filter(opens),sheets=open.filter(f=>scored(f)&&f.rubbers?.some(single));
  const awaited=open.filter(f=>C.fixtureAwaited(f)&&seasonOf(f.event)===newest);
  // The link a fixture's row carries in a list: its score when played, the preview while the newest season waits for it.
  const linkOf=f=>!opens(f)?null:f.score?'score':C.fixtureAwaited(f)&&seasonOf(f.event)===newest?'preview':null;
  const firstRounds=id=>C.fixtureRounds(fixtures.filter(f=>f.event===id)).slice(0,4).flatMap(g=>g.rows);
  const leagues=bootstrap.events.filter(e=>e.kind==='fixtures'&&e.competition_type!=='cup'&&e.season===newest).map(e=>({id:e.id,links:new Set(firstRounds(e.id).map(linkOf))}));
  const pick={
    played:sheets.find(haveMet)||sheets[0],                // played, with a match sheet read
    met:awaited.find(haveMet),                             // waiting for a result, with athletes who have met
    bare:awaited.find(f=>!ranked(f)),                      // waiting, one side without a ranked athlete
    anyMet:open.find(haveMet),                             // any fixture whose athletes have met
    even:open.find(f=>files(f.clubs[0]).length&&files(f.clubs[0]).length===files(f.clubs[1]).length&&String(files(f.clubs[0]))!==String(files(f.clubs[1]))),
    walkover:open.find(f=>f.rubbers?.some(r=>r.status==='walkover')),
    doubles:open.find(f=>f.rubbers?.some(r=>r.kind==='doubles'&&r.status!=='walkover')),
    bye:fixtures.find(f=>!f.clubs[0]||!f.clubs[1]),
    due:awaited[0],                                        // its home team has a fixture not yet reported
    league:(leagues.find(l=>l.links.has('score')&&l.links.has('preview'))||leagues.find(l=>l.links.has('score')||l.links.has('preview')))?.id,
    stale:open.find(f=>C.fixtureAwaited(f)&&seasonOf(f.event)<newest&&eventOf.get(f.event)?.competition_type!=='cup'),
    any:open[0],
  };

  // A played fixture with its match sheet.
  if(!pick.played)skip('a played fixture with a match sheet');
  else{
    const played=pick.played,expected=pairsOf(played),title=clubName.get(played.clubs[0])+' – '+clubName.get(played.clubs[1]);
    const first=played.rubbers.find(single),won=first.score[0]>first.score[1]?0:1;
    // A rubber of this fixture is itself a meeting, when the ranking lists both athletes with these clubs.
    for(const r of played.rubbers.filter(single)){
      const m=matchById.get(r.match);
      if(m&&[m.p1,m.p2].sort().join()===[...r.players].sort().join()&&roster(played.clubs[0]).includes(r.players[0])&&roster(played.clubs[1]).includes(r.players[1]))
        assert(expected.has(r.players.join('|')),'A rubber of this fixture is among the meetings');
    }
    for(const language of ['en','el']){
      // The offline edition unpacks the whole catalog for every page drawn, so it is drawn in one language; the hosted page covers both.
      const el=language==='el',a=await render(hosted,'fixture/'+played.id,{language}),b=el?null:await render(offline,'fixture/'+played.id,{language});
      if(b)assert.deepEqual(b.requests,[],'The offline edition downloads nothing');
      assert(a.requests.includes('data/fixtures.json.gz')&&!a.requests.includes('data/team-players.json.gz'),'The hosted page loads the fixtures, not the team summary');
      for(const [page,name] of [[a,'hosted'],[b,'offline']].filter(([page])=>page)){
        const html=page.html;clean(html,name+' played fixture '+played.id);
        assert.equal(page.title(),title+' · POFEPA Stats');
        assert(html.includes('class="profile-head athlete-hero"')&&html.includes(`<div class="eyebrow">${el?'Ομαδική συνάντηση':'Team fixture'}</div>`)&&html.includes(`<h1>${C.escape(title)}</h1>`),'The page opens with the dark header');
        assert(html.includes(`<a href="#event/${played.event}">`)&&html.includes(C.escape(roundOf(played))),'The header links the competition and names the round');
        const board=html.match(/<div class="panel fixture-score">[\s\S]*?<\/div><\/div><\/div>/)[0];
        assert(board.includes(`<strong>${played.score.join(' – ')}</strong>`)&&board.includes(`<a href="#team/${played.clubs[0]}">`)&&board.includes(`<a href="#team/${played.clubs[1]}">`),'The score sits between the two linked teams');
        const rubbers=section(html,'fixture-rubbers');
        assert.equal((rubbers.match(/<tr><td class="number rank-num">/g)||[]).length,played.rubbers.length,'One row per individual result');
        assert(rubbers.includes(`<td class="player-cell won"><a href="#player/${first.players[won]}">`)&&rubbers.includes(`<td class="player-cell"><a href="#player/${first.players[1-won]}">`)&&rubbers.includes(`>${first.score.join('–')}<`),'Individual results name both athletes and mark the winner');
        assert(html.indexOf('class="fixture-score"')<html.indexOf('class="fixture-rubbers"')&&html.indexOf('class="fixture-rubbers"')<html.indexOf('class="fixture-rosters"'),'Score and individual results come first');
        const lists=section(html,'fixture-rosters');
        assert(lists.includes(el?'Αθλητές στην κατάταξη · ':'Ranked players · '),'The lists are headed as on the team page');
        const sides=lists.split('<div class="fixture-side">').slice(1);
        assert.equal(sides.length,2);
        sides.forEach((side,i)=>{
          const ids=[...side.matchAll(/href="#player\/([^"]+)"/g)].map(m=>m[1]),points=ids.map(id=>general.rows.find(r=>r[0]===id)[2]);
          assert(side.startsWith(`<h3><a href="#team/${played.clubs[i]}">`),'Each list is headed by its linked team');
          assert.deepEqual([...ids].sort(),[...roster(played.clubs[i])].sort(),'Each list is the club’s athletes in the latest general ranking');
          assert(points.every((p,n)=>!n||p<=points[n-1]),'Most points first');
        });
        assert(section(html,'fixture-history').includes('id="fixture-history-title"'),'The other fixtures of the two clubs have their section');
      }
      // Hosted: the page is shown first, then the meetings fill their section; offline has them at once.
      const bothSides=ranked(played);
      if(bothSides)assert.equal(meetingsBody(a.html),`<p role="status">${el?'Φόρτωση αρχείου…':'Loading archive…'}</p>`,'The hosted page shows the meetings as loading');
      const filled=bothSides?await a.filled():meetingsBody(a.html);
      if(b)assert.equal(filled,meetingsBody(b.html),'The meetings read the same hosted and offline');
      if(b)assert.equal(a.html.replace(/<div id="fixture-meetings-body">[\s\S]*?<\/div><\/section><section class="fixture-history"/,'').split('<main')[1].split('</main>')[0],
        b.html.replace(/<div id="fixture-meetings-body">[\s\S]*?<\/div><\/section><section class="fixture-history"/,'').split('<main')[1].split('</main>')[0],'The rest of the page reads the same hosted and offline');
      const rows=[...filled.matchAll(/<tr><td class="player-cell"><a href="#player\/([^"]+)">[\s\S]*?<b>(\d+)–(\d+)<\/b><a href="#h2h\?p1=([^&"]+)&amp;p2=([^"]+)"[\s\S]*?<td class="player-cell"><a href="#player\/([^"]+)">/g)];
      assert.equal(rows.length,Math.min(15,expected.size),'One row per pair who have met');
      for(const [,home,wins,losses,p1,p2,away] of rows){
        assert.deepEqual([p1,p2],[home,away],'The comparison link names the same two athletes');
        assert.deepEqual([Number(wins),Number(losses)],expected.get(home+'|'+away),`Record of ${home} against ${away}`);
      }
      if(expected.size)assert(filled.includes(`${expected.size} ${el?'ζευγάρια αθλητών':'pairs of athletes'}`),'The pairs are counted');
      const [home,away]=played.clubs.map(files);
      assert.deepEqual(shards(a.requests).sort(),bothSides?(away.length<home.length?away:home):[],'Only the archives of the side that needs fewer files are read (the home side when equal)');
      // Drawn again (here by Retry): the meetings are already there.
      await a.press('retry');
      assert.equal(meetingsBody(a.html),filled,'A page drawn again shows the meetings at once');
      done();
    }
  }

  // The page's two lists turn their pages apart: the next athletes leave the earlier fixtures where they are, and the reverse.
  if(!pick.any)skip('a fixture between two teams');
  else{
    const at='#fixture/'+pick.any.id,page=await render(hosted,at.slice(1)+'?page=1');
    await page.press('',{page:'1',pageKey:'mpage'});
    assert.equal(page.hash(),at+'?page=1&mpage=1','Turning the athletes’ pages keeps the page of the fixtures');
    await page.press('',{page:'2',pageKey:'page'});
    assert.equal(page.hash(),at+'?page=2&mpage=1','Turning the fixtures’ pages keeps the page of the athletes');
    assert.deepEqual(page.errors,[]);
    done();
  }

  // When both sides need as many files, the home side's are read.
  if(!pick.even)skip('a fixture whose sides need as many athlete files');
  else{
    const page=await render(hosted,'fixture/'+pick.even.id);
    await page.filled();
    assert.deepEqual(shards(page.requests).sort(),files(pick.even.clubs[0]),'Equal file counts read the home side');
    done();
  }

  if(!pick.anyMet)skip('a fixture whose athletes have met');
  else{
    // A meetings download that fails says so and offers a retry; the rest of the page stays.
    let failing=true;
    const route='fixture/'+pick.anyMet.id,page=await render(hosted,route,{fail:file=>failing&&/^data\/players-/.test(file)});
    assert(page.html.includes('class="fixture-rosters"')&&page.html.includes('class="fixture-history"'),'The page is shown without the meetings');
    const notice=await page.filled();
    assert(notice.includes('role="alert"')&&notice.includes('id="retry"'),'A failed download is reported with a retry');
    failing=false;page.slot.innerHTML=null;
    await page.press('retry');
    assert.equal(await page.filled(),await (await render(hosted,route)).filled(),'Retry reads the meetings');
    // An archive that no longer holds the athlete (a newer build of the site) is a failed download too, not "never met".
    const other=await render(hosted,route,{empty:file=>/^data\/players-/.test(file)});
    assert((await other.filled()).includes('id="retry"'),'An archive without the athlete is reported');
    done();
  }

  // Fixtures of the newest season waiting for a result: one whose athletes have met, one with a side that has no ranked athlete.
  if(!pick.met)skip('a fixture waiting for its result whose athletes have met');
  if(!pick.bare)skip('a fixture waiting for its result with a side that has no ranked athlete');
  for(const f of [pick.met,pick.bare].filter(Boolean))for(const language of ['en','el']){
    const el=language==='el',a=await render(hosted,'fixture/'+f.id,{language}),b=el||f!==pick.met?null:await render(offline,'fixture/'+f.id,{language}),want=pairsOf(f);
    for(const [page,name] of [[a,'hosted'],[b,'offline']].filter(([page])=>page)){
      const html=page.html;clean(html,name+' unplayed fixture '+f.id);
      assert.equal(page.title(),clubName.get(f.clubs[0])+' – '+clubName.get(f.clubs[1])+' · POFEPA Stats');
      assert(html.includes(`<a href="#event/${f.event}">`)&&html.includes(C.escape(roundOf(f))),'Competition and round');
      assert(html.includes(el?'Δεν έχει δηλωθεί αποτέλεσμα':'Not yet reported')&&!html.includes('class="fixture-rubbers"'),'No score and no individual results yet');
      const sides=section(html,'fixture-rosters').split('<div class="fixture-side">').slice(1);
      assert.equal(sides.length,2);
      sides.forEach((side,i)=>{
        const ids=[...side.matchAll(/href="#player\/([^"]+)"/g)].map(m=>m[1]);
        assert.deepEqual(ids.sort(),[...roster(f.clubs[i])].sort(),'Each side lists its ranked athletes');
        assert.equal(side.includes(el?'Κανένας αθλητής στην κατάταξη.':'No ranked players.'),!ids.length,'A side with no ranked athlete says so');
      });
    }
    const body=ranked(f)?await a.filled():meetingsBody(a.html);
    if(b)assert.equal(body,meetingsBody(b.html),f.id+' meetings read the same hosted and offline');
    assert.equal((body.match(/<td class="fixture-record">/g)||[]).length,Math.min(15,want.size),f.id+' one row per pair');
    assert.equal(body.includes(el?'Δεν υπάρχουν μεταξύ τους αγώνες στο αρχείο.':'No meetings in the archive.'),!want.size,'No pair is an empty state');
    if(!ranked(f))assert.deepEqual(shards(a.requests),[],'With an empty side nothing more is downloaded');
    const others=fixtures.filter(g=>g.id!==f.id&&scored(g)&&g.clubs.includes(f.clubs[0])&&g.clubs.includes(f.clubs[1])),history=section(a.html,'fixture-history');
    assert.equal((history.match(/class="fixture-score-link"/g)||[]).length,Math.min(10,others.length),f.id+' lists the other fixtures of the two clubs with their scores');
    if(b)assert.equal(section(b.html,'fixture-history'),history,'The other fixtures read the same hosted and offline');
    done();
  }

  // Individual results that are not two identified athletes: a walkover line names the athlete present, a doubles rubber the two pairs.
  for(const [f,tag,is] of [[pick.walkover,'walkover',r=>r.status==='walkover'],[pick.doubles,'doubles',r=>r.kind==='doubles'&&r.status!=='walkover']]){
    if(!f){skip('a match sheet with a '+tag+' line');continue;}
    const odd=f.rubbers.filter(is),rubbers=section((await render(hosted,'fixture/'+f.id)).html,'fixture-rubbers');
    assert(!/undefined|NaN/.test(rubbers),f.id+' leaks undefined or NaN');
    assert.equal((rubbers.match(/<tr><td class="number rank-num">/g)||[]).length,f.rubbers.length,'Every line of the sheet is listed');
    assert.equal((rubbers.match(new RegExp(`<span class="meta">${tag}</span>`,'g'))||[]).length,odd.length,'Each '+tag+' line says so');
    for(const r of odd)for(const text of (tag==='walkover'?r.names:[r.home?.join(' / '),r.away?.join(' / ')])||[])if(text)assert(rubbers.includes(C.escape(text)),f.id+' names '+text);
    done();
  }

  // No page: an unknown id, and a bye (one side is not a team).
  if(!pick.bye)skip('a bye');
  for(const id of ['missing',pick.bye?.id].filter(Boolean)){
    const page=await render(hosted,'fixture/'+id);
    assert(page.html.includes('<h1>Page not found</h1>')&&page.title().startsWith('Page not found'),'fixture/'+id+' is not found');
    assert.deepEqual(page.errors,[]);
    done();
  }

  // Links: every row waiting for a result on the team page, and every row of a league's rounds.
  if(!pick.due)skip('a team with a fixture waiting for its result');
  if(!pick.league)skip('a league of the newest season with a played or a waiting fixture');
  for(const language of ['en','el']){
    const label=language==='el'?'Προεπισκόπηση':'Preview';
    if(pick.due){
      const club=pick.due.clubs[0],due=C.teamUnreported(fixtures,club,seasonOf),html=(await render(hosted,'team/'+club,{language})).html;
      // The section runs to the next one of the page; its competitions are sections of their own inside it.
      const from=html.indexOf('<section class="team-due"'),rest=html.slice(from+1),next=rest.search(/<section class="(?!team-due-competition")/);
      assert(from>=0&&next>0,'The team page lists the fixtures not yet reported before its other sections');
      const shown=due.competitions.flatMap(c=>c.rounds).slice(0,8).flatMap(r=>r.rows);
      assert(shown.includes(pick.due),'The chosen fixture is among those not yet reported');
      assert.deepEqual([...rest.slice(0,next).matchAll(/<a class="fixture-preview-link" href="#fixture\/([^"]+)"[^>]*>([^<]+)<\/a>/g)].map(m=>[m[1],m[2]]),shown.filter(opens).map(f=>[f.id,label]),'Each fixture not yet reported links to its preview');
    }
    if(pick.league){
      const league=(await render(hosted,'event/'+pick.league,{language})).html,rounds=league.slice(league.indexOf('class="fixture-round"'));
      assert.deepEqual([...rounds.matchAll(/<td class="score"><a class="fixture-(preview|score)-link" href="#fixture\/([^"]+)"/g)].map(m=>[m[2],m[1]]),
        firstRounds(pick.league).filter(linkOf).map(f=>[f.id,linkOf(f)]),'A league’s rounds link each fixture: the score when played, the preview when not');
    }
    done();
  }
  // A finished season offers no preview for a fixture that was never reported.
  if(!pick.stale)skip('an unreported fixture of a finished season');
  else{
    const stale=pick.stale,at=C.fixtureRounds(fixtures.filter(f=>f.event===stale.event)).findIndex(g=>g.rows.includes(stale));
    const old=(await render(hosted,'event/'+stale.event+'?page='+Math.floor(at/4))).html;
    assert(old.includes(C.escape(roundOf(stale)))&&!old.includes('fixture-preview-link'),'Only the newest season offers previews');
    done();
  }
  console.log('Fixture pages passed (hosted and offline).'+(skipped.length?' No example in the data, so not checked: '+skipped.join('; ')+'.':''));
})().catch(error=>{console.error(error);process.exitCode=1;});
