/* Individual records on league pages: node tests/league-individuals.js (after scripts/build.py for the built-data checks). */
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),zlib=require('node:zlib');
const C=require('../src/core.js');

// Wins and losses from singles rubbers only: most wins, then fewer losses, then name; equal records share a position.
{
  const single=(a,b,score)=>({kind:'singles',players:[a,b],score});
  const fixtures=[
    {status:'reported',score:[5,2],clubs:['c-A','c-B'],rubbers:[single('a1','b1',[3,0]),single('a2','b2',[1,3]),single('a1','b2',[3,2]),
      {kind:'singles',status:'walkover',names:['ΑΛΦΑ','Κενή θέση / απών αθλητής'],score:[3,0]},{kind:'doubles',home:['Χ','Ψ'],away:['Ω','Φ'],score:[3,1]}]},
    {status:'reported',score:[4,5],clubs:['c-C','c-A'],rubbers:[single('c1','a1',[0,3]),single('c1','a2',[3,1]),single('c2','a3',[3,0]),single('c2','a2',[2,2])]},
    {status:'reported',score:[5,0],clubs:['c-B','c-C']},
    {status:'scheduled',score:null,clubs:['c-B','c-A']},
    {status:'reported',score:[5,3],clubs:['c-B','c-D'],rubbers:[single('b2','a3',[3,0])]},
  ];
  const names={a1:'Ωμέγα',a2:'ΒΗΤΑ',a3:'Γάμα',b1:'ΔΕΛΤΑ',b2:'ΑΛΦΑ',c1:'Ζήτα',c2:'Έψιλον'};
  const table=C.leagueIndividuals(fixtures,{name:id=>names[id]});
  assert.deepEqual([table.sheets,table.reported],[3,4],'Fixtures with a match sheet, of the fixtures with a result');
  assert.deepEqual(table.rows.map(r=>[r.position,r.id,r.wins,r.losses,r.played,r.club]),[
    [1,'a1',3,0,3,'c-A'],[2,'b2',2,1,3,'c-B'],[3,'c2',1,0,1,'c-C'],[4,'c1',1,1,2,'c-C'],[5,'b1',0,1,1,'c-B'],[6,'a2',0,2,2,'c-A'],[6,'a3',0,2,2,'c-A'],
  ],'Walkovers, doubles and a drawn line are not counted; a3 keeps the team of the first sheet when two teams tie');
  assert.deepEqual(C.leagueIndividuals(fixtures.filter(f=>!f.rubbers)),{rows:[],sheets:0,reported:1},'No match sheet, no table');
  assert.deepEqual(C.leagueIndividuals([]),{rows:[],sheets:0,reported:0});
  // A fixture the catalog holds with one club on both sides is a result whose sheet is not read.
  const mirror={status:'reported',score:[5,0],clubs:['c-A','c-A'],rubbers:[single('a1','a2',[3,0]),single('z1','z2',[3,0])]};
  const both=C.leagueIndividuals([...fixtures,mirror],{name:id=>names[id]});
  assert.deepEqual([both.sheets,both.reported],[3,5],'It counts among the results, not among the sheets');
  assert.deepEqual(both.rows,table.rows,'Its rubbers reach no athlete');
  assert.deepEqual(C.leagueIndividuals([mirror]),{rows:[],sheets:0,reported:1});
  assert.equal(C.leagueIndividuals([{...mirror,clubs:['','']}]).rows.length,4,'Two sides without a club id are not one club');
  // Sheets that hold only walkovers and doubles name no athlete.
  const empty=C.leagueIndividuals([{status:'reported',score:[5,0],clubs:['c-A','c-B'],rubbers:fixtures[0].rubbers.slice(3)}]);
  assert.deepEqual(empty,{rows:[],sheets:1,reported:1});
}
console.log('League individual records logic passed.');

// Built data: the team competition with the most athletes on its match sheets, against a count made here rubber by
// rubber; a league without a sheet, one whose sheets name nobody and a cup, which show no table; and an equal hosted
// and offline page. The competitions are chosen from the data as it is today and every figure is counted here, so
// next week's results change the examples and not the outcome. A case with no example is skipped and named.
if(fs.existsSync('dist/data/fixtures.json.gz'))(async()=>{
  const archive=name=>JSON.parse(zlib.gunzipSync(fs.readFileSync('dist/'+name)));
  const embedded=name=>JSON.parse(fs.readFileSync('dist/'+name,'utf8').match(/<script type="application\/json" id="site-data">(.*?)<\/script>/s)[1]);
  const bootstrap=archive('data/bootstrap.json.gz'),fixtures=archive('data/fixtures.json.gz');
  const hosted=embedded('index.html'),offline=embedded('offline.html');
  const names=new Map(bootstrap.players.map(p=>[p.id,p.name])),clubName=new Map(bootstrap.clubs.map(c=>[c.id,c.name]));
  // `patch` stands in for the fixtures file, to draw a page for data the archive does not hold today.
  const render=async(manifest,route,{language='en',patch=null}={})=>{
    const listeners={},errors=[],app={innerHTML:'',addEventListener(type,handler){listeners[type]=handler;},focus(){},scrollIntoView(){}};
    const context={Pofepa:C,PofepaEvidence:require('../src/evidence.js'),PofepaAthleteStats:require('../src/athlete-stats.js'),
      document:{getElementById:id=>id==='site-data'?{textContent:JSON.stringify(manifest)}:app,documentElement:{},querySelector:()=>({addEventListener(){}})},
      location:{hash:'#'+route},history:{state:null,replaceState(state,title,url){context.location.hash=url;}},
      window:{addEventListener(){},scrollTo(){}},localStorage:{getItem:()=>language},URLSearchParams,Intl,console:{error:error=>errors.push(error)},setTimeout,clearTimeout,
      Blob,Response,DecompressionStream,Uint8Array,atob,fetch:async path=>{const file=path.split('?')[0];
        return new Response(patch&&file==='data/fixtures.json.gz'?zlib.gzipSync(JSON.stringify(patch)):fs.readFileSync('dist/'+file));}};
    vm.runInNewContext(fs.readFileSync('src/app.js','utf8'),context,require('./lib/source.js')('app.js',{timeout:60000}));
    await context.window.pofepaReady;
    return {errors,get html(){return app.innerHTML;},hash:()=>context.location.hash,
      press:async dataset=>{const button={id:'',dataset,classList:{contains:()=>false}};listeners.click({target:{closest:selector=>selector==='button'?button:null}});await new Promise(done=>setTimeout(done,50));}};
  };
  const section=html=>html.match(/<section class="league-individuals"[\s\S]*?<\/section>/)?.[0]||'';
  const rowsOf=html=>[...section(html).matchAll(/<tr><td class="number rank-num">([^<]+)<\/td><td class="player-cell"><a href="#player\/([^"]+)">[^<]*<\/a><span class="meta">(.*?)<\/span><\/td><td class="team-cell">(.*?)<\/td><td class="number"><strong>(\d+)<\/strong><\/td><td class="number">(\d+)<\/td><td class="number">([^<]+)<\/td><\/tr>/g)]
    .map(m=>({position:Number(m[1]),id:m[2],meta:m[3],team:m[4],wins:Number(m[5]),losses:Number(m[6]),rate:m[7]}));
  const skipped=[],skip=what=>{skipped.push(what);};

  // Counted here rubber by rubber, apart from the page's own function: a singles line with two different whole scores
  // counts for each side that names an athlete; a fixture with one club on both sides is a result and not a sheet.
  const whole=n=>Number.isInteger(n)&&n>=0;
  const count=rows=>{
    const tally=new Map();let sheets=0,reported=0;
    for(const f of rows){
      const sheet=Array.isArray(f.rubbers)&&f.rubbers.length>0;
      if(sheet||f.status==='reported')reported++;
      if(!sheet||(f.clubs[0]!==''&&f.clubs[0]===f.clubs[1]))continue;
      sheets++;
      for(const r of f.rubbers){
        if(r.kind!=='singles'||r.status==='walkover'||!Array.isArray(r.score)||r.score.length!==2||!r.score.every(whole)||r.score[0]===r.score[1])continue;
        (r.players||[]).forEach((id,side)=>{
          if(!id)return;
          const t=tally.get(id)||{wins:0,losses:0,clubs:new Map()};
          t[r.score[side]>r.score[1-side]?'wins':'losses']++;
          t.clubs.set(f.clubs[side],(t.clubs.get(f.clubs[side])||0)+1);
          tally.set(id,t);
        });
      }
    }
    // The team an athlete played most lines for; the one seen first when two are level.
    for(const t of tally.values())t.club=[...t.clubs].reduce((best,next)=>next[1]>best[1]?next:best)[0];
    return {tally,sheets,reported};
  };
  const byEvent=new Map();
  for(const f of fixtures)byEvent.has(f.event)?byEvent.get(f.event).push(f):byEvent.set(f.event,[f]);
  const competitions=bootstrap.events.filter(e=>e.kind==='fixtures'&&byEvent.has(e.id)).map(e=>({event:e,rows:byEvent.get(e.id),...count(byEvent.get(e.id))}));
  const leagues=competitions.filter(c=>c.event.competition_type!=='cup'),most=list=>list.reduce((best,next)=>!best||next.tally.size>best.tally.size?next:best,null);
  const pick={
    full:most(leagues.filter(c=>c.tally.size>0)),                                  // the most athletes: more than one page when any league has that many
    short:leagues.find(c=>c.tally.size>0&&c.tally.size<=20),                       // all on one page
    bare:leagues.find(c=>c.sheets===0&&c.reported>0),                              // results and no match sheet
    silent:leagues.find(c=>c.sheets>0&&c.tally.size===0),                          // sheets that name no athlete
    cup:competitions.find(c=>c.event.competition_type==='cup'&&c.tally.size>0),
  };

  // The table of one league against the count: every row, the order, the positions, the counts above it and its pages.
  const checkLeague=async(league,languages,editions)=>{
    const id=league.event.id,{tally,sheets,reported}=league,pages=Math.ceil(tally.size/20);
    const model=C.leagueIndividuals(league.rows,{name:id=>names.get(id)||id});
    assert.deepEqual([model.sheets,model.reported,model.rows.length],[sheets,reported,tally.size],league.event.name+' sheets, results and athletes');
    for(const r of model.rows)assert.deepEqual([r.wins,r.losses,r.played,r.club],[tally.get(r.id).wins,tally.get(r.id).losses,tally.get(r.id).wins+tally.get(r.id).losses,tally.get(r.id).club],(names.get(r.id)||r.id)+' record and team');
    model.rows.forEach((r,i)=>{const above=model.rows[i-1];if(!above)return assert.equal(r.position,1);
      assert(above.wins>r.wins||(above.wins===r.wins&&above.losses<=r.losses),'Most wins first, then fewer losses');
      if(above.wins===r.wins&&above.losses===r.losses){assert.equal(r.position,above.position);assert(C.fold(names.get(above.id)||above.id).localeCompare(C.fold(names.get(r.id)||r.id),'el')<=0,'Equal records go by name');}
      else assert.equal(r.position,i+1);});
    for(const language of languages){
      const el=language==='el',a=(await render(hosted,'event/'+id,{language})).html,html=section(a);
      assert(html,league.event.name+' shows the table');
      // The offline edition unpacks the whole catalog for every page drawn, so it is drawn once; the hosted page covers the rest.
      if(editions.includes('offline')&&!el)assert.equal(section((await render(offline,'event/'+id,{language})).html),html,'The table reads the same hosted and offline');
      assert(!/undefined|NaN/.test(html));
      assert(html.includes(`<h2 id="league-individuals-title" tabindex="-1">${el?'Ατομικές επιδόσεις':'Individual records'}</h2>`));
      const text=html.replace(/<[^>]+>/g,'\n').split('\n').map(line=>line.trim()).filter(Boolean);
      assert.equal(text[1],`${sheets} ${el?'από':'of'} ${reported} ${reported===1?(el?'συνάντηση':'fixture'):(el?'συναντήσεις':'fixtures')}`,'The fixtures covered, as a count');
      assert.equal(text[2],`${tally.size} ${el?'αθλητές':'athletes'}`);
      assert.equal((html.match(/class="chart-note"/g)||[]).length,1,'One count line and no other note');
      // The section's own words: names of athletes and teams are the source's.
      assert(!/nofficial|νεπίσημ|not count|δεν μετρ|doubles|διπλ|walkover|άνευ/i.test(html.replace(/<a [^>]*>[^<]*<\/a>/g,'')),'No caveat or method note');
      assert(a.indexOf('class="league-individuals"')<a.indexOf('class="fixture-round"'),'Before the rounds');
      if(a.includes('class="league-standings"'))assert(a.indexOf('class="league-standings"')<a.indexOf('class="league-individuals"'),'After the standings');
      const shown=rowsOf(a);
      assert.equal(shown.length,Math.min(20,tally.size),'Twenty athletes to a page');
      shown.forEach((row,i)=>{
        const want=model.rows[i],team=clubName.has(want.club)?`<a href="#team/${want.club}">${C.escape(clubName.get(want.club))}</a>`:'—';
        assert.deepEqual([row.position,row.id,row.wins,row.losses],[want.position,want.id,want.wins,want.losses],'Row '+(i+1));
        assert.deepEqual([row.meta,row.team],[team,team],'The team is linked');
        assert.equal(Number(row.rate.replace('%','').replace(',','.')),Math.round(want.wins/want.played*1000)/10,'Win rate');
      });
      assert.equal(html.includes('data-page="1" data-page-key="ipage"'),pages>1,'Later pages only when there are more than twenty');
      if(pages>1){
        const later=rowsOf((await render(hosted,`event/${id}?ipage=${pages-1}`,{language})).html);
        assert.deepEqual(later.map(r=>r.id),model.rows.slice((pages-1)*20).map(r=>r.id),'The last page holds the remaining athletes');
        assert.deepEqual(later.map(r=>r.position),model.rows.slice((pages-1)*20).map(r=>r.position),'Positions continue across pages');
      }
    }
  };
  if(!pick.full)skip('a league with athletes on its match sheets');
  else{
    await checkLeague(pick.full,['en','el'],['hosted','offline']);
    if(pick.full.tally.size<=20)skip('a league with more than twenty athletes on its match sheets');
    // The table and the rounds turn their pages apart.
    const at='#event/'+pick.full.event.id,page=await render(hosted,at.slice(1)+'?page=1');
    await page.press({page:'1',pageKey:'ipage'});
    assert.equal(page.hash(),at+'?page=1&ipage=1','Turning the athletes’ pages keeps the page of the rounds');
    await page.press({page:'2',pageKey:'page'});
    assert.equal(page.hash(),at+'?page=2&ipage=1','Turning the rounds’ pages keeps the page of the athletes');
    assert.deepEqual(page.errors,[]);
    // The same league with every singles line turned into a walkover, and with every fixture given one club on both
    // sides: its sheets then name no athlete, and the page has no section at all.
    const rest=fixtures.filter(f=>f.event!==pick.full.event.id);
    const walkovers=pick.full.rows.map(f=>f.rubbers?{...f,rubbers:f.rubbers.map(r=>r.kind==='singles'?{kind:'singles',row:r.row,status:'walkover',names:['Α','Κενή θέση / απών αθλητής'],score:r.score}:r)}:f);
    const mirrored=pick.full.rows.map(f=>({...f,clubs:[f.clubs[0],f.clubs[0]]}));
    for(const [patch,what] of [[walkovers,'only walkovers'],[mirrored,'one club on both sides']]){
      const page=await render(hosted,at.slice(1),{patch:[...rest,...patch]});
      assert(page.html.includes('class="fixture-round"')&&!page.html.includes('league-individuals'),'Sheets with '+what+' show no table and no heading');
      assert.deepEqual(page.errors,[]);
    }
  }
  if(!pick.short)skip('a league with twenty athletes or fewer on its match sheets');
  else if(pick.short!==pick.full)await checkLeague(pick.short,['en'],['hosted']);

  // A league with results and no match sheet, one whose sheets name nobody, and a cup with a match sheet, show no table.
  for(const [league,what] of [[pick.bare,'a league with results and no match sheet'],[pick.silent,'a league whose match sheets name no athlete'],[pick.cup,'a cup with athletes on its match sheets']]){
    if(!league){skip(what);continue;}
    const page=(await render(hosted,'event/'+league.event.id)).html;
    assert(page.includes('<main')&&!page.includes('league-individuals'),league.event.name+' ('+what+') has no table');
    if(league!==pick.cup)assert(page.includes('class="fixture-round"'),league.event.name+' keeps its rounds');
  }
  console.log('League individual records pages passed (hosted and offline).'+(skipped.length?' No example in the data, so not checked: '+skipped.join('; ')+'.':''));
})().catch(error=>{console.error(error);process.exitCode=1;});
