/* Visit counting and the footer's visit count (GoatCounter), against the built pages.
 * Run after build: node tests/visits.js. No browser or network is used: the page's
 * requests to GoatCounter are captured here, and its replies are made up.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname,'..');
const Pofepa = require('../src/core.js');
const PofepaEvidence = require('../src/evidence.js');
const PofepaAthleteStats = require('../src/athlete-stats.js');
const code = fs.readFileSync(path.join(root,'src/app.js'),'utf8');
const embedded = name => JSON.parse(fs.readFileSync(path.join(root,'dist',name),'utf8').match(/<script type="application\/json" id="site-data">(.*?)<\/script>/s)[1]);
const hosted = embedded('index.html');
const HOST = 'thanospolimeridis.github.io';
const COUNT = 'https://pofepa-stats.goatcounter.com/count?p=/';
const SECTION = name => 'https://pofepa-stats.goatcounter.com/count?p=/section/'+name;
const TOTAL = 'https://pofepa-stats.goatcounter.com/counter/%2F.json?start=2026-12-05';
const NOTE = '<h2>Visit counting</h2>';
const counted = count => ({ok:true,status:200,json:async () => ({count,count_unique:count})});
const tag = text => ` · <span class="footer-visits">${text}</span>`;
const settle = () => new Promise(resolve => setTimeout(resolve,0));
const deferred = () => {let release;const promise = new Promise(resolve => {release=resolve;});return {promise,release};};
async function until(condition,what) {
  for(let waited=0;!condition();waited+=5) {
    assert(waited<10000,'Timed out waiting for '+what);
    await new Promise(resolve => setTimeout(resolve,5));
  }
}
// Every count request ends in a random suffix against caching. It is checked and removed
// before the address is compared, so no check depends on what the suffix happens to be.
const RANDOM = /&rnd=[a-z0-9]*$/;
function named(url) {
  assert.match(url,RANDOM,'A count request must end in its random suffix');
  return url.replace(RANDOM,'');
}

/* One page load. `reply` answers the page's requests to GoatCounter, `hold` delays the
 * data the route loads after the bootstrap, and `without` names browser features to leave out. */
function open({payload = hosted,route = 'home',host = HOST,lang = 'en',referrer = '',browser = {},reply = () => counted('0'),source = code,hold,without = [],Picture} = {}) {
  const hits = [],reads = [],errors = [],handlers = {},windowHandlers = {};
  let html = '',draws = 0,waiting;
  const app = {
    addEventListener:(type,callback) => {handlers[type]=callback;},
    get innerHTML(){return html;},
    set innerHTML(value){
      html=value;draws++;
      if(waiting && value.includes('<footer')) {const done=waiting;waiting=undefined;done();}
    }
  };
  // The footer's count slot: it exists only while a footer is drawn, and a write to it changes
  // that span and nothing else. (The other suites hand out `app` for every id, which would
  // turn the page's in-place write into a redraw of the whole page.)
  const slot = {set innerHTML(value){html=html.replace(/(<span id="visit-total">)[^]*?(<\/span>)(?=<br>)/,(_,start,end) => start+value+end);}};
  const location = {hash:'#'+route,hostname:host};
  const context = {
    Pofepa,PofepaEvidence,PofepaAthleteStats,Blob,Response,DecompressionStream,Uint8Array,atob,URL,URLSearchParams,Intl,
    document:{referrer,documentElement:{},querySelector:() => ({addEventListener(){}}),
      getElementById:id => id==='site-data'?{textContent:JSON.stringify(payload)}:id==='visit-total'?(html.includes('id="visit-total"')?slot:null):app},
    location,navigator:browser,
    Image:Picture || class {set src(url){hits.push(url);}},
    window:{addEventListener:(type,callback) => {windowHandlers[type]=callback;},scrollTo(){}},
    localStorage:{getItem:() => lang,setItem(){}},console:{error:error => errors.push(error)},setTimeout,clearTimeout,
    fetch:async url => {
      if(/^https?:/.test(url)) {reads.push(url);return reply(url);}
      const file=url.split('?')[0];
      if(hold && file!==payload.bootstrap) await hold;
      return new Response(fs.readFileSync(path.join(root,'dist',file)));
    }
  };
  for(const feature of without) {
    if(feature==='hostname') delete location.hostname;
    else if(feature==='referrer') delete context.document.referrer;
    else delete context[feature];
  }
  // Only the script as written is named: a changed copy must not count towards its test coverage.
  vm.runInNewContext(source,context,source===code?require('./lib/source.js')('app.js',{timeout:10000}):{timeout:10000});
  // Resolves when the page is next drawn with its footer.
  function drawn(action) {
    let timer;
    const next = new Promise(resolve => {waiting=resolve;});
    const late = new Promise((_,reject) => {timer=setTimeout(() => reject(new Error('The page was not drawn')),10000);});
    action();
    return Promise.race([next,late]).finally(() => {clearTimeout(timer);waiting=undefined;});
  }
  return {
    hits,reads,errors,ready:context.window.pofepaReady,
    get html(){return html;},
    get draws(){return draws;},
    // What the footer's count slot holds; undefined while no footer is drawn.
    slot:() => html.match(/<span id="visit-total">([^]*?)<\/span>(?=<br>)/)?.[1],
    navigate:to => drawn(() => {location.hash='#'+to;windowHandlers.hashchange();}),
    switchLanguage:() => drawn(() => handlers.click({target:{closest:() => ({id:'lang',dataset:{}})}}))
  };
}
// A page that has loaded and received whatever GoatCounter answered.
async function loaded(options) {
  const page = open(options);
  await page.ready;
  await settle();
  assert(page.html.includes('<footer'),'The page must be drawn');
  assert.deepEqual(page.errors,[],'Counting must not log errors');
  return page;
}

// A page that never finishes loading leaves this script with nothing to wait for, and Node
// would then exit as if every check had passed.
let finished = false;
process.on('exit',() => {
  if(!finished && !process.exitCode) {console.error('The visit counting checks stopped before the end');process.exitCode=1;}
});

(async () => {
  // The published page reports one visit per load, as the path "/", and each kind of page
  // once per load, by its name alone: never the athlete, the team or the filters.
  {
    const page = await loaded({route:'player/p-859?region=north',reply:() => counted('12 345')});
    assert.deepEqual(page.hits.map(named),[COUNT,SECTION('player')],'A load reports the site and the kind of page, never the route');
    assert.deepEqual(page.reads,[TOTAL],'The count is read once, from the root path');
    await page.navigate('players');
    await page.navigate('player/p-82');
    await page.navigate('about');
    await page.navigate('players?q=polymeridis&sort=name');
    await page.switchLanguage();
    await page.navigate('team/c-5693d9e79629555f');
    await page.navigate('nonexistent');
    await page.navigate('fixture/anything');
    await page.navigate('search/anything');
    assert.deepEqual(page.hits.map(named),[COUNT,SECTION('player'),SECTION('players'),SECTION('about'),SECTION('team'),SECTION('fixture')],'Each kind of page is reported once per load, and an unknown route never');
    for(const hit of page.hits) assert(!/p-859|p-82|c-5693|anything|polymeridis|north|sort|%2F|&r=/.test(hit),'A request must carry no id, filter, search text or referrer: '+hit);
    assert.equal(page.reads.length,1,'Moving through the site reads nothing more');
  }

  // The referring page is passed on only when it is another site, without query or fragment.
  for(const [referrer,sent] of [
    ['https://www.google.com/search?q=polymeridis#top','&r='+encodeURIComponent('https://www.google.com/search')],
    ['http://forum.example.gr/thread/42?page=3','&r='+encodeURIComponent('http://forum.example.gr/thread/42')],
    ['https://thanospolimeridis.github.io/greek-tt-stats/',''],
    ['android-app://com.google.android.gm/',''],
    ['not an address',''],
    ['','']
  ]) {
    const page = await loaded({referrer});
    assert.equal(named(page.hits[0]),COUNT+sent,'Referrer '+JSON.stringify(referrer));
  }
  assert.equal(named((await loaded({without:['referrer']})).hits[0]),COUNT,'A missing referrer sends none');

  // Nothing is sent from other hosts or to browsers that ask not to be tracked.
  for(const host of ['localhost','127.0.0.1','someone.github.io','thanospolimeridis.github.io.example.com']) {
    const page = await loaded({host,route:'about',reply:() => counted('5')});
    assert.deepEqual([page.hits,page.reads],[[],[]],'Nothing is sent from '+host);
    assert.equal(page.slot(),'','No count is shown on '+host);
    assert(page.html.includes(NOTE),'A hosted copy still explains the published site\'s counter');
  }
  {
    // What the other suites provide: no host name, no navigator, no Image.
    const page = await loaded({without:['hostname','navigator','Image']});
    assert.deepEqual([page.hits,page.reads],[[],[]],'Nothing is sent without a host name');
  }
  for(const browser of [{doNotTrack:'1'},{globalPrivacyControl:true},{doNotTrack:'1',globalPrivacyControl:true}]) {
    const page = await loaded({browser,reply:() => counted('5')});
    assert.deepEqual([page.hits,page.reads],[[],[]],'Nothing is sent for '+JSON.stringify(browser));
    assert.equal(page.slot(),'','No count is shown for '+JSON.stringify(browser));
  }
  for(const browser of [{doNotTrack:'0',globalPrivacyControl:false},{doNotTrack:null},{}]) {
    const page = await loaded({browser});
    assert.deepEqual([page.hits.map(named),page.reads.length],[[COUNT,SECTION('home')],1],'A visit is counted for '+JSON.stringify(browser));
  }
  {
    const page = await loaded({without:['navigator']});
    assert.deepEqual([page.hits.length,page.reads.length],[2,1],'A browser without navigator is counted');
  }

  // The footer shows the number in the page's language, and keeps it through navigation.
  {
    const page = await loaded({reply:() => counted('12 345')});
    assert.equal(page.slot(),tag('12,345 visits since 5 Dec 2026'));
    assert.match(page.html,/<b>POFEPA STATS<\/b> · <a class="source-link version-link"[^>]*>v[\d.]+<\/a><span id="visit-total"> · <span class="footer-visits">12,345 visits since 5 Dec 2026<\/span><\/span><br>/,'The count follows the version in the footer');
    await page.navigate('players');
    assert.equal(page.slot(),tag('12,345 visits since 5 Dec 2026'),'The count stays after navigation');
    await page.switchLanguage();
    assert.equal(page.slot(),tag('12.345 επισκέψεις από 5 Δεκ 2026'),'The count follows the language');
  }
  for(const [count,english,greek] of [
    ['1','1 visit since 5 Dec 2026','1 επίσκεψη από 5 Δεκ 2026'],
    ['2','2 visits since 5 Dec 2026','2 επισκέψεις από 5 Δεκ 2026'],
    ['12 345','12,345 visits since 5 Dec 2026','12.345 επισκέψεις από 5 Δεκ 2026'],
    ['12 345','12,345 visits since 5 Dec 2026','12.345 επισκέψεις από 5 Δεκ 2026'],
    ['1,234,567','1,234,567 visits since 5 Dec 2026','1.234.567 επισκέψεις από 5 Δεκ 2026'],
    ['1.234.567','1,234,567 visits since 5 Dec 2026','1.234.567 επισκέψεις από 5 Δεκ 2026'],
    [987,'987 visits since 5 Dec 2026','987 επισκέψεις από 5 Δεκ 2026']
  ]) {
    assert.equal((await loaded({reply:() => counted(count)})).slot(),tag(english),'English count for '+JSON.stringify(count));
    assert.equal((await loaded({lang:'el',reply:() => counted(count)})).slot(),tag(greek),'Greek count for '+JSON.stringify(count));
  }

  // Without a usable number the footer shows no count, and the page is unaffected.
  for(const [what,reply] of [
    ['no views yet (404)',() => ({ok:false,status:404,json:async () => ({count:'0'})})],
    ['the counter setting off (403)',() => ({ok:false,status:403,json:async () => ({count:'5'})})],
    ['a count of zero',() => counted('0')],
    ['a count that is not a number',() => counted('many')],
    ['a negative count',() => counted('-5')],
    ['a count with markup',() => counted('<b>3</b>')],
    ['an implausibly long count',() => counted('12 345 678 901 234 567')],
    ['no count',() => counted(undefined)],
    ['a reply that is not JSON',() => ({ok:true,status:200,json:async () => {throw new SyntaxError('Unexpected token');}})],
    ['an empty reply',() => undefined],
    ['a failed request',() => {throw new TypeError('Failed to fetch');}]
  ]) {
    const page = await loaded({reply});
    assert.equal(page.slot(),'','No count is shown for '+what);
    assert.deepEqual([page.hits.length,page.reads.length],[2,1],'The visit is still counted for '+what);
    await page.navigate('about');
    assert.equal(page.slot(),'','No count appears later for '+what);
  }

  // A number that arrives after the page is drawn is written into the footer in place.
  {
    const answer = deferred();
    const page = await loaded({reply:async () => {await answer.promise;return counted('321');}});
    assert.equal(page.slot(),'','The footer is drawn without waiting for the count');
    const {draws,html} = page;
    answer.release();
    await settle();
    assert.equal(page.slot(),tag('321 visits since 5 Dec 2026'));
    assert.equal(page.draws,draws,'A late count must not redraw the page');
    assert.equal(page.html,html.replace('<span id="visit-total"></span>','<span id="visit-total">'+tag('321 visits since 5 Dec 2026')+'</span>'),'Only the footer slot changes');
  }
  // A number that arrives while the page is still loading waits for the footer.
  {
    const shards = deferred();
    const page = open({route:'about',hold:shards.promise,reply:() => counted('7')});
    await until(() => page.reads.length===1,'the count to be read');
    await settle();
    assert(page.html.includes('Loading archive') && !page.html.includes('<footer'),'The page is still loading');
    assert.equal(page.slot(),undefined);
    const {draws,html} = page;
    await settle();
    assert.deepEqual([page.draws,page.html],[draws,html],'An early count must not touch the loading page');
    shards.release();
    await page.ready;
    assert.equal(page.slot(),tag('7 visits since 5 Dec 2026'),'The first footer carries the count');
    assert.deepEqual(page.errors,[]);
  }

  // Counting can never keep the archive from opening.
  {
    const page = await loaded({Picture:class {set src(url){throw new Error('Images are blocked');}},reply:() => counted('4')});
    assert.equal(page.slot(),tag('4 visits since 5 Dec 2026'),'A blocked count request leaves the page and its count intact');
  }
  {
    const page = await loaded({without:['Image'],reply:() => counted('4')});
    assert.deepEqual(page.hits,[],'Without Image no count request is made');
    assert(page.html.includes('<footer'));
  }

  // The About page says what is sent, in both languages.
  {
    const english = (await loaded({route:'about'})).html,greek = (await loaded({route:'about',lang:'el'})).html;
    for(const text of [NOTE,'notifies GoatCounter, a visitor-statistics service, once each time it is opened and once for each kind of page you open','says only that the site or that kind of page was opened','it does not say which athlete, team or competition you look at','GoatCounter sets no cookies and stores nothing in your browser','it receives your IP address and your browser\'s details','The page also reads from GoatCounter the number of visits counted so far','GDPR Article 6(1)(f)','Do Not Track or Global Privacy Control','<a class="source-link" href="https://www.goatcounter.com/help/privacy" target="_blank" rel="noopener noreferrer">GoatCounter privacy policy</a>'])
      assert(english.includes(text),'The English note must say: '+text);
    for(const text of ['<h2>Μέτρηση επισκέψεων</h2>','μία φορά για κάθε είδος σελίδας που ανοίγετε','δηλώνει μόνο ότι ανοίχτηκε ο ιστότοπος ή αυτό το είδος σελίδας','δεν δηλώνει ποιον αθλητή, ποια ομάδα ή ποια διοργάνωση βλέπετε','δεν χρησιμοποιεί cookies','Η σελίδα διαβάζει επίσης από την GoatCounter τον αριθμό των επισκέψεων','άρθρο 6 παρ. 1 στοιχ. στ΄ ΓΚΠΔ','Do Not Track ή Global Privacy Control','>Πολιτική απορρήτου της GoatCounter</a>'])
      assert(greek.includes(text),'The Greek note must say: '+text);
    assert(english.indexOf('Coverage limitations')<english.indexOf(NOTE) && english.indexOf(NOTE)<english.indexOf('data-export="data"'),'The note belongs to the About text, before its links');
  }

  // The offline edition sends nothing and says nothing about counting.
  {
    const page = await loaded({payload:embedded('offline.html'),route:'about',reply:() => counted('5')});
    assert.deepEqual([page.hits,page.reads],[[],[]],'The offline edition contacts nobody');
    assert.equal(page.slot(),'','The offline edition shows no count');
    assert(!page.html.includes(NOTE) && !page.html.includes('GoatCounter'),'The offline edition has no counting note');
  }

  // Empty settings switch the counter, or only the footer count, off.
  {
    const off = code.replace("const VISITS_CODE='pofepa-stats';","const VISITS_CODE='';");
    assert.notEqual(off,code,'The site code must be set as this test expects');
    const page = await loaded({source:off,route:'about',reply:() => counted('5')});
    assert.deepEqual([page.hits,page.reads],[[],[]],'An empty site code sends nothing');
    assert.equal(page.slot(),'');
    assert(!page.html.includes('GoatCounter'),'An empty site code leaves no note');
  }
  {
    const unshown = code.replace("const VISITS_SINCE='2026-12-05';","const VISITS_SINCE='';");
    assert.notEqual(unshown,code,'The first day must be set as this test expects');
    const page = await loaded({source:unshown,route:'about',reply:() => counted('5')});
    assert.equal(named(page.hits[0]),COUNT,'Without a first day visits are still counted');
    assert.deepEqual(page.reads,[],'Without a first day the count is not read');
    assert.equal(page.slot(),'');
    assert(page.html.includes(NOTE) && !page.html.includes('The page also reads from GoatCounter'),'The note then leaves out the footer count');
  }
  finished=true;
  console.log('Passed visit counting: one request per load to the root path, one per kind of page by name alone, referrer trimming, host and do-not-track gates, footer count and About note.');
})().catch(error => {console.error(error);process.exitCode=1;});
