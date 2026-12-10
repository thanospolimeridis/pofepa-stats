/* What's new page: built data against the catalog, and the page in its states. Run after scripts/build.py. */
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),zlib=require('node:zlib');
const C=require('../src/core.js'),Evidence=require('../src/evidence.js'),AthleteStats=require('../src/athlete-stats.js');
const read=name=>JSON.parse(zlib.gunzipSync(fs.readFileSync('dist/'+name)));
const manifest=JSON.parse(fs.readFileSync('dist/index.html','utf8').match(/<script type="application\/json" id="site-data">(.*?)<\/script>/s)[1]);
const bootstrap=read(manifest.bootstrap),latest=read(bootstrap.archives.latest),full=read('data/catalog.json.gz');

// The teaser in the bootstrap summarises the page's own data.
const update=latest.update;
if(update)assert.deepEqual(bootstrap.latest_update,{as_of:update.as_of,current:update.current,fixtures:update.fixtures.length,
  matches:update.singles?.matches||0,ranking_periods:update.ranking_periods});
// Every listed team result is a reported fixture of the catalog, as published.
const fixtures=new Map(full.fixtures.map(f=>[f.id,f]));
for(const f of update?.fixtures||[]){
  const source=fixtures.get(f.id);
  assert(source?.score,'listed team results are reported fixtures: '+f.id);
  assert.deepEqual([f.event,f.home,f.away,f.score],[source.event,source.home,source.away,source.score],f.id);
}

// Upsets are exactly the wins the athlete pages count against a better-ranked opponent, from the same comparison.
function checkUpsets(matches,h,label){
  let total=0;
  for(const m of matches){
    const winner=m.score[0]>m.score[1]?m.p1:m.p2,s=AthleteStats.summarize([m],winner,[],full.match_rankings);
    total+=s.vsRanking.higher[0];
  }
  assert.equal(h.upsets_total,total,label+': upsets match the athlete pages’ "higher" wins');
  const byId=new Map(matches.map(m=>[m.id,m]));
  let previousGap=Infinity;
  for(const u of h.upsets){
    const m=byId.get(u.match),s=AthleteStats.summarize([m],u.winner,[],full.match_rankings);
    assert.equal(s.vsRanking.higher[0],1,u.match);
    assert.equal(s.bestWins[0].rank,u.ranks[1],'the loser’s quoted position is the athlete pages’ one');
    const gap=u.ranks[0]-u.ranks[1];
    assert(gap>0&&gap<=previousGap,'upsets are ranked by gap');previousGap=gap;
  }
}
const workbook=latest.workbook;
if(workbook){
  const sources=new Set(workbook.files.map(f=>f.source));
  const matches=full.matches.filter(m=>sources.has(m.source));
  assert.equal(workbook.matches,matches.length);
  checkUpsets(matches,workbook,'workbook');
  // A first appearance has no archived match before it.
  const first=new Map();
  for(const m of full.matches)for(const p of [m.p1,m.p2]){const k=m.date+' '+m.id;if(!first.has(p)||k<first.get(p))first.set(p,k);}
  for(const d of workbook.debuts)assert.equal(first.get(d.player),d.date+' '+d.match,d.player);
}
if(update?.singles){
  const added=new Set(full.latest.update.singles?update.singles.upsets.map(u=>u.match):[]);
  for(const id of added)assert(full.match_rankings[id],'an update upset rests on a recorded comparison: '+id);
}
console.log(`What’s new data checked: ${update?update.fixtures.length:0} team results, ${workbook?.upsets_total??0} workbook upsets.`);

// The page, rendered against the built site with chosen page data.
async function render(route,language,{page=latest,teaser=bootstrap.latest_update}={}){
  const app={innerHTML:'',addEventListener(){}},errors=[],requests=[];
  const context={Pofepa:C,PofepaEvidence:Evidence,PofepaAthleteStats:AthleteStats,
    document:{getElementById:id=>id==='site-data'?{textContent:JSON.stringify(manifest)}:app,documentElement:{},querySelector:()=>({addEventListener(){}})},
    location:{hash:'#'+route},window:{addEventListener(){},scrollTo(){}},localStorage:{getItem:()=>language},URLSearchParams,Intl,
    console:{error:error=>errors.push(error)},setTimeout,clearTimeout,Blob,Response,DecompressionStream,Uint8Array,atob,
    fetch:async path=>{path=path.split('?')[0];requests.push(path);
      if(path===manifest.bootstrap)return new Response(zlib.gzipSync(JSON.stringify({...bootstrap,latest_update:teaser})));
      if(path===bootstrap.archives.latest)return new Response(zlib.gzipSync(JSON.stringify(page)));
      return new Response(fs.readFileSync('dist/'+path));}};
  vm.runInNewContext(fs.readFileSync('src/app.js','utf8'),context,require('./lib/source.js')('app.js',{timeout:10000}));
  await context.window.pofepaReady;
  assert.equal(errors.length,0,errors.map(String).join('\n'));
  const html=app.innerHTML;
  for(const bad of ['undefined','NaN','Unable to load'])assert(!html.includes(bad),route+' '+language+' shows '+bad);
  return {html,requests};
}
const count=(html,pattern)=>(html.match(pattern)||[]).length;
(async()=>{
  for(const language of ['el','en']){
    const {html,requests}=await render('latest',language);
    assert(html.includes('href="#latest" class="active" aria-current="page"'),'the nav marks What’s new');
    assert(requests.includes(bootstrap.archives.latest)&&!requests.includes(bootstrap.archives.fixtures),'the page loads its own file, not every fixture');
    if(update){
      assert(html.includes('id="latest-update"'));
      assert.equal(count(html,/<td class="score">\d+ – \d+<\/td>/g),update.fixtures.length,'every new team result is listed');
    }
    if(workbook){
      assert(html.includes('id="latest-workbook"'));
      assert.equal(count(html,/id="latest-workbook-upsets"/g),workbook.upsets.length?1:0);
    }
    if(latest.ranking)assert(html.includes('id="latest-ranking"')&&html.includes('id="latest-entries"')&&html.includes('id="latest-exits"'));
    assert(html.includes(language==='el'?'Ανεπίσημη σύγκριση του αρχείου':'An unofficial comparison by this archive'),'upsets are labelled unofficial');

    // An update that brought the newest workbook, made stale by a later change outside the weekly update.
    const singles={...workbook};delete singles.files;delete singles.period;delete singles.in_update;
    const stale={...latest,as_of:'2099-01-01',workbook:{...workbook,in_update:true},
      update:{...update,current:false,unmatched:2,ranking_periods:[workbook.period],fixtures:[],singles}};
    const staleHtml=(await render('latest',language,{page:stale})).html;
    assert(staleHtml.includes(language==='el'?'Το αρχείο άλλαξε μετά από αυτή την ενημέρωση':'The archive changed after this update'),'a stale record says so');
    assert(staleHtml.includes(language==='el'?'διορθώθηκαν έκτοτε':'were corrected since'));
    assert(staleHtml.includes(language==='el'?'δεν έφερε νέα ομαδικά αποτελέσματα':'brought no new team results'));
    assert(!staleHtml.includes('id="latest-update-upsets"')&&staleHtml.includes('id="latest-workbook-upsets"'),'a workbook that came with the update is shown once');
    assert(staleHtml.includes(language==='el'?'Η ενημέρωση έφερε τη μηνιαία λίστα':'This update brought the monthly ranking workbook'));
    // New singles from elsewhere (a workbook already archived) get their own highlights beside the workbook's.
    const other=(await render('latest',language,{page:{...stale,workbook}})).html;
    assert(other.includes('id="latest-update-upsets"')&&other.includes('id="latest-workbook-upsets"'));
    for(const page of [html,staleHtml])assert(page.includes(language==='el'?'(ανεπίσημη μέτρηση)':'(an unofficial count)'),'first appearances and milestones are labelled unofficial');

    // No record yet: the page says so and home has no tile.
    const none=(await render('latest',language,{page:{...latest,update:null},teaser:null})).html;
    assert(none.includes(language==='el'?'Δεν έχει καταγραφεί ακόμη ενημέρωση':'No update has been recorded yet'));
    const home=(await render('home',language,{teaser:null})).html;
    assert(!home.includes('id="home-latest"'),'no teaser without a record');
    if(bootstrap.latest_update){
      const teaserHome=(await render('home',language)).html;
      assert(teaserHome.includes('id="home-latest"')&&teaserHome.includes('href="#latest"'));
    }
  }
  console.log('Passed What’s new page renders: current, stale with singles, and without a record, in both languages.');
})().catch(error=>{console.error(error);process.exitCode=1;});
