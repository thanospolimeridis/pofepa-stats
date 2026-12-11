/* Records page: the built file against the catalog and the athlete pages, and the page itself. Run after scripts/build.py. */
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),zlib=require('node:zlib');
const C=require('../src/core.js'),Evidence=require('../src/evidence.js'),AthleteStats=require('../src/athlete-stats.js');
const read=name=>JSON.parse(zlib.gunzipSync(fs.readFileSync('dist/'+name)));
const embedded=name=>JSON.parse(fs.readFileSync('dist/'+name,'utf8').match(/<script type="application\/json" id="site-data">(.*?)<\/script>/s)[1]);
const manifest=embedded('index.html'),bootstrap=read(manifest.bootstrap),full=read('data/catalog.json.gz');
const RECORDS='data/records.json.gz',records=read(RECORDS);

// One file for both editions; the bootstrap does not carry it or name it.
assert.deepEqual(records,full.records,'hosted and offline records must match');
assert(!Object.hasOwn(bootstrap,'records')&&!Object.values(bootstrap.archives).includes(RECORDS),'records stay out of the bootstrap');
assert.match(fs.readFileSync('src/app.js','utf8'),/const RECORDS='data\/records\.json\.gz'/,'app.js names the file build.py writes');

// Every holder's figures are the ones their athlete page shows (career() and the shard's player stats).
const players=new Map(bootstrap.players.map(p=>[p.id,p])),shards=new Map(),own=new Map();
const shard=id=>{const path=players.get(id).archive;if(!shards.has(path))shards.set(path,read(path));return shards.get(path)[id];};
for(const m of full.matches)for(const id of [m.p1,m.p2]){if(!own.has(id))own.set(id,[]);own.get(id).push(m);}
const season=new Map(full.events.map(e=>[e.id,e.season]));
const all=records.scopes.all.lists;
for(const [key,list] of Object.entries(records.scopes.all.lists))for(const row of list.rows){
  const id=key==='upsets'?row.winner:row.player;
  assert(!id.startsWith('u-'),'a placeholder holds '+key);
  if(key==='upsets')continue;
  const stats=players.get(id).stats,career=AthleteStats.career(shard(id).matches,id,full.events);
  assert.equal(shard(id).matches.length,own.get(id).length,id);
  if('played' in row)assert.equal(row.played,stats.played,key+' '+id);
  if(key==='played'||key==='wins'||key==='win_rate')assert.equal(row.wins,stats.wins,key+' '+id);
  if(key==='deciding_wins'||key==='deciding_rate')assert.deepEqual([row.wins,row.deciding],[stats.decidingWins,stats.deciding],key+' '+id);
  if(key==='streak')assert.deepEqual([row.min,row.max],[career.longestWin.min,career.longestWin.max],key+' '+id);
  if(key==='span')assert.deepEqual([row.first,row.last],[career.first,career.last],key+' '+id);
  if(key==='seasons')assert.equal(row.seasons,career.seasons,key+' '+id);
}
// Veterans and independents: the same lists among one division's athletes, with the same whole-career figures.
const LATIN={'Α':'A','Β':'B','Ε':'E','Ν':'N','Τ':'T'};
const divisionOf=id=>{const words=(players.get(id)?.category||'').replace(/[ΑΒΕΝΤ]/g,c=>LATIN[c]).split(' ');return ['BET','ANE'].find(d=>words.includes(d));};
assert.deepEqual(Object.keys(records.divisions),['BET','ANE']);
for(const [division,scopes] of Object.entries(records.divisions)){
  assert.deepEqual(Object.keys(scopes),Object.keys(records.scopes),division+' has every scope');
  for(const [name,scope] of Object.entries(scopes)){
    assert.equal(scope.matches,records.scopes[name].matches,division+' '+name+' counts every match');
    assert.deepEqual(Object.keys(scope.lists),Object.keys(records.scopes[name].lists),division+' '+name+' has every list');
    for(const [key,list] of Object.entries(scope.lists)){
      assert(list.rows.length<=records.top,division+' '+key);
      for(const row of list.rows){
        const id=key==='upsets'?row.winner:row.player;
        assert.equal(divisionOf(id),division,`${division} ${name} ${key}: ${id} is in another division`);
        if(name==='all'&&key!=='upsets'&&'played' in row)assert.equal(row.played,players.get(id).stats.played,division+' '+key+' '+id);
      }
    }
    // The overall list's holders of this division keep their figures here.
    for(const [key,list] of Object.entries(records.scopes[name].lists)){if(key==='upsets')continue;
      const here=new Map(scope.lists[key].rows.map(r=>[r.player,r]));
      for(const row of list.rows)if(divisionOf(row.player)===division){
        assert(here.has(row.player),`${division} ${name} ${key} misses ${row.player}`);
        const {rank,...figures}=row,{rank:_,...mine}=here.get(row.player);assert.deepEqual(mine,figures,key+' '+row.player);
      }
    }
  }
}
// Nobody outside a list beats its last row (checked on the plain counts over every athlete).
for(const [key,field] of [['played','played'],['wins','wins'],['deciding_wins','decidingWins']]){
  const last=all[key].rows.at(-1)[key==='deciding_wins'?'wins':key];
  const listed=new Set(all[key].rows.map(r=>r.player));
  const better=bootstrap.players.filter(p=>!p.id.startsWith('u-')&&!listed.has(p.id)&&p.stats[field]>last);
  assert.deepEqual(better,[],key+' leaves out a better athlete');
}
// Upsets rest on the athlete pages' own comparison: a win over a better-ranked opponent.
for(const scope of Object.values(records.scopes)){
  let previous=Infinity;
  for(const u of scope.lists.upsets.rows){
    const m=full.matches.find(x=>x.id===u.match),s=AthleteStats.summarize([m],u.winner,[],full.match_rankings);
    assert.equal(s.vsRanking.higher[0],1,u.match);
    assert.equal(s.bestWins[0].rank,u.ranks[1],u.match);
    const gap=u.ranks[0]-u.ranks[1];assert(gap>0&&gap<=previous,'upsets are ranked by gap');previous=gap;
  }
}
// The season scope holds only that season's matches.
assert.equal(records.scopes.season.matches,full.matches.filter(m=>season.get(m.event)===records.season).length);
assert.equal(records.coverage.first,full.coverage.match_date_min);
assert.equal(records.coverage.last,full.coverage.match_date_max);
console.log(`Records data checked: ${Object.keys(all).length} all-time lists, ${records.scopes.season.matches} matches in ${records.season}.`);

// The page, hosted (lazy) and offline.
async function render(route,language,file='index.html'){
  const app={innerHTML:'',addEventListener(){}},errors=[],requests=[];
  const context={Pofepa:C,PofepaEvidence:Evidence,PofepaAthleteStats:AthleteStats,
    document:{getElementById:id=>id==='site-data'?{textContent:JSON.stringify(embedded(file))}:app,documentElement:{},querySelector:()=>({addEventListener(){}})},
    location:{hash:'#'+route},window:{addEventListener(){},scrollTo(){}},localStorage:{getItem:()=>language},URLSearchParams,Intl,
    console:{error:error=>errors.push(error)},setTimeout,clearTimeout,Blob,Response,DecompressionStream,Uint8Array,atob,
    fetch:async path=>{path=path.split('?')[0];requests.push(path);return new Response(fs.readFileSync('dist/'+path));}};
  vm.runInNewContext(fs.readFileSync('src/app.js','utf8'),context,require('./lib/source.js')('app.js',{timeout:20000}));
  await context.window.pofepaReady;
  assert.equal(errors.length,0,errors.map(String).join('\n'));
  const html=app.innerHTML;
  for(const bad of ['undefined','NaN','Unable to load'])assert(!html.includes(bad),route+' '+language+' shows '+bad);
  return {html,requests};
}
const count=(html,pattern)=>(html.match(pattern)||[]).length;
(async()=>{
  for(const language of ['el','en']){
    const {html,requests}=await render('records',language);
    assert(html.includes('href="#records" class="active" aria-current="page"'),'the menu marks Records');
    assert(requests.includes(RECORDS)&&!requests.includes('data/fixtures.json.gz')&&!requests.includes('data/matches.json.gz'),'the page loads only its own file');
    assert.equal(count(html,/class="panel tile records-tile"/g),8,'eight all-time lists');
    assert(html.includes('id="records-upsets"'));
    assert(!(language==='el'?/νεπίσημ/:/nofficial/).test(html)&&!html.includes('class="notice"'),'no “unofficial” caveats');
    assert(html.includes(language==='el'?'Κάλυψη ανά περιοχή πηγής και έτος':'Coverage by source region and year'),'states the coverage');
    for(const row of all.played.rows)assert(html.includes(`href="#player/${row.player}"`),'links each holder');
    for(const u of all.upsets.rows)if(full.events.some(e=>e.id===u.event))assert(html.includes(`href="#event/${u.event}"`),'links the competition');
    const seasonHtml=(await render('records?scope=season',language)).html;
    assert.equal(count(seasonHtml,/class="panel tile records-tile"/g),6,'careers are all-time only');
    assert(seasonHtml.includes('aria-current="page">'+(language==='el'?'Περίοδος ':'Season ')),'the season chip is current');
    for(const division of ['BET','ANE'])for(const scope of ['','scope=season&']){
      const route='records?'+scope+'division='+division,page=(await render(route,language)).html;
      const lists=records.divisions[division][scope?'season':'all'].lists;
      assert(page.includes('aria-current="page">'+(division==='BET'?(language==='el'?'Βετεράνοι':'Veterans'):(language==='el'?'Ανεξάρτητοι':'Independent'))),route+' marks its division');
      for(const row of lists.played.rows)assert(page.includes(`href="#player/${row.player}"`),route+' links each holder');
      assert(page.includes(`href="#records?${scope.replace('&','&amp;')}division=${division==='BET'?'ANE':'BET'}"`),route+' keeps the scope when switching division');
      assert.equal((await render(route,language,'offline.html')).html.replace(/<p class="side-note">.*?<\/p>/s,''),page.replace(/<p class="side-note">.*?<\/p>/s,''),route+' offline and hosted match');
    }
    const offline=await render('records',language,'offline.html');
    assert.deepEqual(offline.requests,[],'the offline edition needs no download');
    assert.equal(offline.html.replace(/<p class="side-note">.*?<\/p>/s,''),html.replace(/<p class="side-note">.*?<\/p>/s,''),'offline and hosted pages match');
  }
  console.log('Passed Records page renders: all time and this season, hosted and offline, in both languages.');
})().catch(error=>{console.error(error);process.exitCode=1;});
