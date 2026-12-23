/* Installing the hosted site and opening it without a connection: the service worker
 * (src/sw.js), its switch-off (src/sw-off.js), the page's registration, and what the build
 * publishes for them. Run after build: node tests/worker.js. No browser or network is used:
 * the browser's side of a service worker (its events and Cache Storage) and the web host are
 * made up here, and the worker's own text runs against them.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const root = path.resolve(__dirname,'..');
const Pofepa = require('../src/core.js');
const PofepaEvidence = require('../src/evidence.js');
const PofepaAthleteStats = require('../src/athlete-stats.js');
const named = require('./lib/source.js');
const appCode = fs.readFileSync(path.join(root,'src/app.js'),'utf8');
const workerCode = fs.readFileSync(path.join(root,'src/sw.js'),'utf8');
const offCode = fs.readFileSync(path.join(root,'src/sw-off.js'),'utf8');
const built = name => fs.readFileSync(path.join(root,'dist',name));
// The built site as a web host publishes it: the folder's address is its index.html, and a
// name that is no file is not found.
const published = name => {
  const file = path.join(root,'dist',name||'index.html');
  return fs.statSync(file,{throwIfNoEntry:false})?.isFile()?fs.readFileSync(file):undefined;
};
const payloadOf = html => JSON.parse(html.match(/<script type="application\/json" id="site-data">(.*?)<\/script>/s)[1]);
const hostedHtml = built('index.html').toString();
const hosted = payloadOf(hostedHtml);
// The page as a build with the worker switched on, and switched off, starts it. These checks
// must pass either way the build's switch is set: the switch-off is a release like any other.
const withWorker = {bootstrap:hosted.bootstrap,revision:hosted.revision,worker:'sw.js'};
const withoutWorker = {bootstrap:hosted.bootstrap,revision:hosted.revision};
const pageWith = payload => hostedHtml.replace(/(<script type="application\/json" id="site-data">).*?(<\/script>)/s,(_,open,close) => open+JSON.stringify(payload)+close);

const ORIGIN = 'https://example.test';
const SCOPE = ORIGIN+'/pofepa-stats/';
const PREFIX = 'pofepa-stats:/pofepa-stats/:';
const COUNT = 'https://pofepa-stats.goatcounter.com/count?p=/&rnd=abc123';
const TOTAL = 'https://pofepa-stats.goatcounter.com/counter/%2F.json?start=2026-12-05';
const R1 = '1111111111111111',R2 = '2222222222222222';
const gz = value => zlib.gzipSync(JSON.stringify(value));
const unzip = async response => JSON.parse(zlib.gunzipSync(Buffer.from(await response.arrayBuffer())));
const pageOf = (revision,note = '') => `<!doctype html>\n<html lang="el"><head><title>POFEPA Stats</title></head><body>${note}<script type="application/json" id="site-data">${
  JSON.stringify({bootstrap:'data/bootstrap.json.gz',revision,worker:'sw.js'})}</script></body>\n</html>\n`;

/* One browser profile holding one web host. `site` is what the host publishes, by path under
 * the scope ('' is the page); like GitHub Pages it ignores the query, so a data address of an
 * earlier revision is answered with today's file. `files`, when given, publishes everything
 * `site` does not name. `stores` is Cache Storage, shared by every site of the origin.
 */
function browser({source = workerCode,name = 'sw.js',files} = {}) {
  const site = new Map(),stores = new Map(),listeners = {},hits = [],calls = [];
  const state = {online:true,storage:'works'};
  const short = href => href.startsWith(SCOPE)?href.slice(SCOPE.length):href;
  async function network(target) {
    const url = new URL(typeof target==='string'?target:target.url,SCOPE);
    hits.push(short(url.href));
    if(!state.online) throw new TypeError('Failed to fetch');
    const file = url.href.startsWith(SCOPE)?url.pathname.slice(new URL(SCOPE).pathname.length):null;
    const found = file===null?undefined:site.has(file)?site.get(file):files?.(file);
    const response = found===undefined?new Response('Not found',{status:404})
      :found.status?new Response(found.body,{status:found.status}):new Response(found);
    // What a page's own host answers; a response made in Node would otherwise say "default".
    Object.defineProperty(response,'type',{value:'basic'});
    return response;
  }
  function store() {
    const entries = new Map();
    return {
      entries,
      async match(url,options) {
        // The whole address is the key: an option such as ignoreSearch would mix revisions.
        assert.equal(options,undefined,'Kept files are matched by their whole address');
        if(state.storage==='unreadable') throw new Error('The cache cannot be read');
        const entry = entries.get(url);
        return entry && new Response(entry.body,{headers:entry.headers});
      },
      async put(url,response) {
        const body = Buffer.from(await response.arrayBuffer());
        if(state.storage==='full') throw new Error('QuotaExceededError');
        entries.set(url,{body,headers:[...response.headers]});
      },
      async delete(url) {return entries.delete(url);},
      async keys() {return [...entries.keys()].map(url => ({url}));}
    };
  }
  const caches = {
    async open(cacheName) {
      if(state.storage==='closed') throw new Error('SecurityError');
      if(!stores.has(cacheName)) stores.set(cacheName,store());
      return stores.get(cacheName);
    },
    async keys() {
      if(state.storage==='closed') throw new Error('SecurityError');
      return [...stores.keys()];
    },
    async delete(cacheName) {return stores.delete(cacheName);}
  };
  const self = {
    registration:{scope:SCOPE,unregister:async () => {calls.push('unregister');return true;}},
    clients:{claim:async () => {calls.push('claim');}},
    skipWaiting:async () => {calls.push('skipWaiting');},
    addEventListener:(type,listener) => {listeners[type]=listener;}
  };
  vm.runInNewContext(source,{self,caches,fetch:network,URL,Response,DecompressionStream,crypto:require('node:crypto').webcrypto},named(name,{timeout:10000}));
  // An install or activate event, finished when everything the worker asked to wait for is.
  // Until it is activated a worker sees no request: a first visit loads with no worker at all.
  let active = false;
  async function lifecycle(type) {
    const waits = [];
    listeners[type]({waitUntil:promise => waits.push(promise)});
    if(type==='activate') active=true;
    await Promise.all(waits);
  }
  /* One request a page makes. Resolves with the worker's answer once the worker has also
   * finished what it does afterwards, or with undefined when the worker left the request to
   * the browser, which is how every request goes when there is no worker. */
  async function ask(target,{mode = 'cors',method = 'GET'} = {}) {
    const waits = [];
    let answer;
    if(active) listeners.fetch?.({request:{url:new URL(target,SCOPE).href,mode,method},respondWith:promise => {answer=promise;},waitUntil:promise => waits.push(promise)});
    if(answer===undefined) return undefined;
    try {return await answer;} finally {await Promise.all(waits);}
  }
  // The same request as the page sees it end: answered by the worker, or else by the network.
  const loading = new Set();
  const load = (target,options) => {
    const task = ask(target,options).then(response => response ?? network(new URL(target,SCOPE).href));
    loading.add(task);
    const done = () => loading.delete(task);
    task.then(done,done);
    return task;
  };
  // {cache name: the addresses it holds}, with this site's prefix and scope left out.
  const kept = () => Object.fromEntries([...stores].map(([cacheName,cache]) => [cacheName.replace(PREFIX,''),[...cache.entries.keys()].map(short)]));
  return {site,stores,listeners,hits,calls,state,caches,lifecycle,ask,load,kept, idle:()=>Promise.all(loading),
    async start() {await lifecycle('install');await lifecycle('activate');}};
}
// A whole deployment of the made-up site: every file names the revision it was published with.
const bootstrap = revision => ({file:'bootstrap',revision,lazy:true,players:[],snapshots:[]});
function deploy(world,revision) {
  world.site.clear();
  for(const page of ['','index.html']) world.site.set(page,pageOf(revision));
  for(const file of ['bootstrap','players-001','players-002','catalog']) world.site.set(`data/${file}.json.gz`,gz({file,revision}));
  world.site.set('data/bootstrap.json.gz',gz(bootstrap(revision)));
  world.site.set('offline.html','<!doctype html><html><body>offline edition</body></html>');
  world.site.set('manifest.webmanifest','{}');
}
const navigate = {mode:'navigate'};
const revisionIn = async response => payloadOf(await response.text()).revision;

/* The real page (src/app.js) with its requests sent through a made-up browser. `workers` is
 * navigator.serviceWorker, or nothing for a browser without service workers. */
function open(world,payload,route,{protocol = 'https:',workers,navigator} = {}) {
  const handlers = {},windowHandlers = {},errors = [],requests = [];
  let html = '',observer,reloads = 0;
  const app = {
    addEventListener:(type,callback) => {handlers[type]=callback;},
    get innerHTML(){return html;},
    set innerHTML(value){
      html=value;
      if(observer && (value.includes('<footer') || /id="(?:retry|reload)"/.test(value))) {const done=observer;observer=undefined;done(value);}
    }
  };
  const location = {hash:'#'+route,protocol,reload:() => {reloads++;}};
  const context = {
    Pofepa,PofepaEvidence,PofepaAthleteStats,Blob,Response,DecompressionStream,Uint8Array,atob,URLSearchParams,Intl,
    document:{getElementById:id => id==='site-data'?{textContent:JSON.stringify(payload)}:app,documentElement:{},querySelector:() => ({addEventListener(){}})},
    location,window:{addEventListener:(type,callback) => {windowHandlers[type]=callback;},scrollTo(){}},
    localStorage:{getItem:() => 'en'},console:{error:error => errors.push(error)},setTimeout,clearTimeout,
    fetch:(target,options) => {requests.push(target);return world.load(target,options);}
  };
  if(navigator!==null) context.navigator = navigator || (workers?{serviceWorker:workers}:{});
  vm.runInNewContext(appCode,context,named('app.js',{timeout:10000}));
  function drawn(action) {
    let timer;
    const next = new Promise(resolve => {observer=resolve;});
    const late = new Promise((_,reject) => {timer=setTimeout(() => reject(new Error('The page was not drawn')),10000);});
    action();
    return Promise.race([next,late]).finally(() => {clearTimeout(timer);observer=undefined;});
  }
  const press = id => handlers.click({target:{closest:() => ({id,dataset:{}})}});
  return {
    errors,requests,ready:context.window.pofepaReady,
    get html(){return html;},
    get reloads(){return reloads;},
    navigate:to => drawn(() => {location.hash='#'+to;windowHandlers.hashchange();}),
    retry:() => drawn(() => press('retry')),
    press
  };
}
// navigator.serviceWorker as the page uses it. `controller` is the worker already in charge.
function container({controller = null,refuse} = {}) {
  const registered = [],listeners = {};
  return {controller,registered,listeners,
    register(script) {
      registered.push(script);
      if(refuse==='throw') throw new Error('SecurityError');
      return refuse?Promise.reject(new Error('The worker could not be installed')):Promise.resolve({});
    },
    addEventListener:(type,listener,options) => {listeners[type]={listener,options};}};
}
const settle = () => new Promise(resolve => setTimeout(resolve,0));

// A page that never finishes loading leaves this script with nothing to wait for, and Node
// would then exit as if every check had passed.
let finished = false;
process.on('exit',() => {
  if(!finished && !process.exitCode) {console.error('The service worker checks stopped before the end');process.exitCode=1;}
});

(async () => {
  // What the build publishes: the worker's text as written, a manifest with its icons, and
  // their links in the hosted page only.
  {
    assert.equal(hosted.bootstrap,'data/bootstrap.json.gz');
    if(hosted.worker) {
      assert(built('sw.js').equals(Buffer.from(workerCode)),'sw.js is src/sw.js, byte for byte');
      assert.deepEqual(hosted,withWorker,'The hosted page names its worker');
    } else {
      // OFFLINE_WORKER is False: the same address carries the worker that removes the earlier one.
      assert(built('sw.js').equals(Buffer.from(offCode)),'Switched off, sw.js is src/sw-off.js, byte for byte');
      assert.deepEqual(hosted,withoutWorker,'and the hosted page names no worker');
    }
    for(const text of [workerCode,offCode]) assert(!text.includes(hosted.revision),'Neither worker names a data revision, so a data release leaves sw.js as it was');
    assert.match(hosted.revision,/^[0-9a-f]{16}$/);
    assert(hostedHtml.includes('<link rel="manifest" href="manifest.webmanifest">'),'The hosted page links the manifest');
    assert(hostedHtml.includes('<link rel="apple-touch-icon" href="icons/apple-touch-icon.png">'),'The hosted page links the icon iOS uses');
    const offlineHtml = built('offline.html').toString(),offline = payloadOf(offlineHtml);
    assert.deepEqual(Object.keys(offline),['compressed'],'The offline edition names no worker');
    for(const text of ['rel="manifest"','apple-touch-icon','<!--HOSTED-->']) {
      assert(!offlineHtml.includes(text),'The offline edition stays one file: no '+text);
    }
    assert(!hostedHtml.includes('<!--HOSTED-->'),'The template marker is filled');

    const manifest = JSON.parse(built('manifest.webmanifest'));
    assert.equal(manifest.name,'POFEPA Stats');
    assert.deepEqual([manifest.start_url,manifest.scope],['./','./'],'Relative, so the same file serves /pofepa-stats/ and a local preview');
    assert(!('id' in manifest),'An id would be resolved against the host, not the folder');
    assert.equal(manifest.display,'standalone');
    assert.equal(manifest.lang,'el');
    assert.match(manifest.description,/[Α-Ωα-ω]/,'The description is in Greek');
    const themes = [...hostedHtml.matchAll(/<meta name="theme-color" content="(#[0-9a-f]{6})"/g)].map(match => match[1]);
    assert.equal(themes.length,2);
    assert.equal(manifest.theme_color,themes[0],'The light theme colour of the page');
    assert(themes.includes(manifest.background_color));
    // Each icon is a PNG of the size the manifest states (width and height sit at bytes 16 to 24).
    const size = file => {
      const image = built(file);
      assert.equal(image.subarray(0,8).toString('latin1'),'\x89PNG\r\n\x1a\n',file+' is a PNG');
      return [image.readUInt32BE(16),image.readUInt32BE(20),image[25]];
    };
    assert.deepEqual(manifest.icons.map(icon => icon.purpose),['any','any','maskable']);
    for(const icon of manifest.icons) {
      assert.equal(icon.type,'image/png');
      assert(!/^[/.]|:/.test(icon.src),'Icon addresses are relative: '+icon.src);
      assert.equal(size(icon.src).slice(0,2).join('x'),icon.sizes,icon.src);
    }
    assert.deepEqual(manifest.icons.map(icon => icon.sizes),['192x192','512x512','512x512']);
    // Colour type 2 is RGB with no alpha: iOS paints black behind a see-through icon.
    assert.deepEqual(size('icons/apple-touch-icon.png'),[180,180,2],'The iOS icon is 180 pixels and opaque');
    assert.equal(size('icons/icon-maskable-512.png')[2],2,'The maskable icon is a full square');
    assert.deepEqual(fs.readdirSync(path.join(root,'dist/icons')).sort(),fs.readdirSync(path.join(root,'src/icons')).sort());
    console.log('Passed manifest, icon and published file checks.');
  }

  // Requests the worker never answers: the browser handles them as if there were no worker.
  {
    const world = browser();
    deploy(world,R1);
    await world.start();
    assert.deepEqual(world.calls,['skipWaiting','claim'],'A new worker takes over at once');
    world.hits.length=0;
    const before = JSON.stringify(world.kept());
    const left = [
      [COUNT,{mode:'no-cors'}],[TOTAL],                                         // the visit counter
      ['https://other.example/pofepa-stats/data/bootstrap.json.gz?data='+R1],   // another host
      [`data/bootstrap.json.gz?data=${R1}`,{method:'POST'}],
      ['manifest.webmanifest'],['icons/icon-192.png'],['sw.js'],['coverage.json'],['',{}],['index.html',{}],
      ['offline.html',navigate],['data/',navigate],[ORIGIN+'/',navigate],[ORIGIN+'/another-site/',navigate],
      [`data/catalog.json.gz?data=${R1}`,navigate],[`data/catalog.json.gz?data=${R1}`],   // the 27 MB download
      [`data/bootstrap.json.gz?data=${R1}`,navigate],
      ['data/bootstrap.json.gz'],['data/bootstrap.json.gz?data=latest'],[`data/bootstrap.json.gz?data=${R1}0`],
      [`data/notes.txt?data=${R1}`],[`other/bootstrap.json.gz?data=${R1}`],[ORIGIN+`/data/bootstrap.json.gz?data=${R1}`]
    ];
    for(const [target,options] of left) assert.equal(await world.ask(target,options),undefined,'Left to the browser: '+target);
    assert.deepEqual(world.hits,[],'The worker asks the network for none of them');
    assert.equal(JSON.stringify(world.kept()),before,'and keeps none of them');
    // Without a connection the counter's requests fail in the browser, where the page ignores them.
    world.state.online=false;
    for(const target of [COUNT,TOTAL]) {
      assert.equal(await world.ask(target),undefined);
      await assert.rejects(world.load(target),/Failed to fetch/);
    }
    assert.equal(JSON.stringify(world.kept()),before);
    console.log('Passed requests left to the browser.');
  }

  // The page: network first, the kept copy only when the network cannot be reached.
  {
    const world = browser();
    deploy(world,R1);
    await world.start();
    assert.deepEqual(world.kept(),{[R1]:['']},'Installing keeps the page that registered the worker');
    assert.deepEqual(world.hits,[''],'by fetching it once more');
    for(const address of ['','index.html','?utm_source=share','index.html?x=1']) {
      world.site.set('',pageOf(R1,'edited '+address));world.site.set('index.html',pageOf(R1,'edited '+address));
      world.hits.length=0;
      const response = await world.ask(address,navigate);
      assert.deepEqual(world.hits,[address],'The network is asked every time: '+address);
      assert((await response.text()).includes('edited '+address),'and its answer is what opens');
    }
    assert.deepEqual(world.kept(),{[R1]:['']},'One copy is kept, whichever address opened the page');
    world.state.online=false;
    for(const address of ['','index.html']) {
      const response = await world.ask(address,navigate);
      assert((await response.text()).includes('edited index.html?x=1'),'Without a connection the last page fetched opens');
      assert.equal(response.headers.get('Content-Type'),'text/html; charset=utf-8');
    }
    // An answer the host gave is passed on as it is, whatever it says.
    world.state.online=true;
    for(const status of [404,503]) {
      world.site.set('',{status,body:'Sorry'});
      const response = await world.ask('',navigate);
      assert.equal(response.status,status,'An error answer is not replaced by the kept page');
    }
    // A network that answers every address with its own sign-in page, or half a page.
    for(const body of ['<html><body>Sign in to the hotel network</body></html>',pageOf(R1).slice(0,-10),
      pageOf('not-a-revision'),pageOf(R1).replace('"bootstrap":"data/bootstrap.json.gz",',''),'<script type="application/json" id="site-data">{</script></html>']) {
      world.site.set('',body);
      assert.equal(await (await world.ask('',navigate)).text(),body,'The answer still reaches the visitor');
    }
    world.state.online=false;
    assert((await (await world.ask('',navigate)).text()).includes('edited index.html?x=1'),'None of those replaced the kept page');
    assert.deepEqual(world.kept(),{[R1]:['']});

    // Nothing kept and no connection: the browser shows its own error.
    const empty = browser();
    empty.state.online=false;
    await empty.start();
    assert.deepEqual(empty.kept(),{},'An install without a connection still completes');
    await assert.rejects(empty.ask('',navigate),/Failed to fetch/);
    console.log('Passed page checks: network first, kept copy on failure.');
  }

  // Data: kept copy first, one cache per revision, the address matched whole.
  {
    const world = browser();
    deploy(world,R1);
    await world.start();
    const address = `data/players-001.json.gz?data=${R1}`;
    world.hits.length=0;
    assert.deepEqual(await unzip(await world.ask(address)),{file:'players-001',revision:R1});
    assert.deepEqual(world.hits,[address],'A file not kept yet comes from the network');
    assert.deepEqual(world.kept(),{[R1]:['',address]},'and is kept under its revision');
    world.site.set('data/players-001.json.gz',gz({file:'players-001',revision:'changed on the host'}));
    world.hits.length=0;
    assert.deepEqual(await unzip(await world.ask(address)),{file:'players-001',revision:R1},'A kept file is answered as it was kept');
    world.state.online=false;
    assert.deepEqual(await unzip(await world.ask(address)),{file:'players-001',revision:R1},'with or without a connection');
    assert.deepEqual(world.hits,[],'and the network is not asked');
    await assert.rejects(world.ask(`data/players-002.json.gz?data=${R1}`),/Failed to fetch/,'A file never fetched fails as it does without a worker');
    await assert.rejects(world.ask(address+'&x=1'),/Failed to fetch/,'Another address is another file');
    world.state.online=true;

    // Answers that are not the file are passed on and never kept: a kept file is not asked for again.
    const other = `data/players-002.json.gz?data=${R1}`;
    for(const bad of [{status:503,body:'Unavailable'},{status:404,body:'Not found'},{status:503,body:gz({file:'players-002',revision:R1})},'<html>Sign in to the hotel network</html>','',Buffer.from([0x1f]),gz({}).subarray(0,-1),zlib.gzipSync('{'),gz(null)]) {
      world.site.set('data/players-002.json.gz',bad);
      const response = await world.ask(other);
      assert.equal(response.status,bad.status||200);
      assert.equal(Buffer.from(await response.arrayBuffer()).toString(),Buffer.from(bad.body??bad).toString(),'The answer reaches the page as it came');
      assert.deepEqual(world.kept(),{[R1]:['',address]},'and is not kept');
    }
    world.site.set('data/players-002.json.gz',gz({file:'players-002',revision:R1}));
    assert.deepEqual(await unzip(await world.ask(other)),{file:'players-002',revision:R1},'so a retry reaches the host');
    assert.deepEqual(world.kept(),{[R1]:['',address,other]});
    assert.equal((await (await world.caches.open(PREFIX+R1)).match(SCOPE+other)).headers.get('Content-Type'),'application/gzip');
    const saved=world.stores.get(PREFIX+R1).entries;
    for(const headers of [[],saved.get(SCOPE+other).headers]){
      saved.set(SCOPE+other,{body:gz({}).subarray(0,-2),headers});
      assert.deepEqual(await unzip(await world.ask(other)),{file:'players-002',revision:R1},'Damaged entries refetch');
    }
    const style='data/play.json.gz';
    world.site.set(style,gz('body{color:inherit}'));
    await world.ask(style+'?data='+R1);
    world.state.online=false;
    assert.equal(await unzip(await world.ask(style+'?data='+R1)),'body{color:inherit}');
    console.log('Passed data checks: kept copy first, per revision.');
  }

  // Storage that fails must never keep a page or a file from the visitor.
  {
    const world = browser();
    deploy(world,R1);
    const address = `data/players-001.json.gz?data=${R1}`;
    for(const storage of ['closed','full']) {
      world.state.storage=storage;
      await world.start();
      assert.equal(await revisionIn(await world.ask('',navigate)),R1,storage+' storage: the page opens');
      assert.deepEqual(await unzip(await world.ask(address)),{file:'players-001',revision:R1},storage+' storage: data arrive');
      world.state.online=false;
      await assert.rejects(world.ask('',navigate),/Failed to fetch/,storage+' storage: the network failure is what the browser reports');
      world.state.online=true;
    }
    assert.deepEqual(world.kept(),{[R1]:[]},'Nothing could be kept');
    world.state.storage='works';
    await world.ask('',navigate);await world.ask(address);
    world.state.storage='unreadable';
    world.hits.length=0;
    assert.deepEqual(await unzip(await world.ask(address)),{file:'players-001',revision:R1},'A cache that cannot be read sends the request to the network');
    assert.deepEqual(world.hits,[address]);
    console.log('Passed failing storage checks.');
  }

  // The update path: a new deployment takes over on the next visit, and the old cache goes.
  {
    const world = browser();
    deploy(world,R1);
    await world.start();
    const file = (name,revision) => `data/${name}.json.gz?data=${revision}`;
    await world.ask(file('bootstrap',R1));await world.ask(file('players-001',R1));
    // Other sites of the same host keep their caches whatever happens here.
    for(const foreign of ['greek-tt-archive-v3','pofepa-stats:/pofepa-stats-staging/:'+R1,'pofepa-stats']) await world.caches.open(foreign);
    const foreign = {'greek-tt-archive-v3':[],['pofepa-stats:/pofepa-stats-staging/:'+R1]:[],'pofepa-stats':[]};
    const first = {[R1]:['',file('bootstrap',R1),file('players-001',R1)],...foreign};
    assert.deepEqual(world.kept(),first);

    deploy(world,R2);
    // A tab opened before the deployment asks with the old revision. What it has, it keeps
    // getting; what it lacks comes from the host, which now publishes the new files, exactly
    // as without a worker. That mismatch is what the page's stale-deployment check catches.
    assert.deepEqual(await unzip(await world.ask(file('players-001',R1))),{file:'players-001',revision:R1});
    assert.deepEqual(await unzip(await world.ask(file('players-002',R1))),{file:'players-002',revision:R2},'An old tab is not kept from the new files');

    // The next visit, or the reload the page offers: the new page, straight from the network.
    assert.equal(await revisionIn(await world.ask('',navigate)),R2,'The visitor gets the new page, never the kept one');
    assert.deepEqual(Object.keys(world.kept()).filter(cacheName => !(cacheName in foreign)),[R1,R2]);
    assert.deepEqual(world.kept()[R2],[''],'The new page is kept beside the old cache until its data arrive');
    // Should the connection drop right here, the copy that still opens is the old one, whole.
    world.state.online=false;
    assert.equal(await revisionIn(await world.ask('',navigate)),R1,'A page kept with its data comes before one kept alone');
    assert.deepEqual(await unzip(await world.ask(file('bootstrap',R1))),bootstrap(R1));
    world.state.online=true;

    await world.ask(file('players-002',R2));
    world.site.set('data/bootstrap.json.gz',gz({}));
    await world.ask(file('bootstrap',R2));
    world.state.online=false;
    assert.equal(await revisionIn(await world.ask('',navigate)),R1,'A shard and invalid bootstrap do not replace the offline site');
    world.state.online=true;
    deploy(world,R2);
    // A verified bootstrap allows the new page to take over.
    assert.equal(await revisionIn(await world.ask('',navigate)),R2);
    world.hits.length=0;
    assert.deepEqual(await unzip(await world.ask(file('bootstrap',R2))),bootstrap(R2));
    assert.deepEqual(world.hits,[file('bootstrap',R2)],'New data are fetched, not read from the old cache');
    assert.deepEqual(world.kept(),{[R2]:['',file('players-002',R2),file('bootstrap',R2)],...foreign},'The old revision is deleted, other sites untouched');
    world.state.online=false;
    assert.equal(await revisionIn(await world.ask('',navigate)),R2,'Without a connection the new page opens');
    assert.deepEqual(await unzip(await world.ask(file('bootstrap',R2))),bootstrap(R2),'with its own data');
    world.state.online=true;

    // The old tab, still open, goes on as without a worker. What it fetches now is kept apart
    // under its own revision, where the new page never reads, and goes at the next visit.
    assert.deepEqual(await unzip(await world.ask(file('players-001',R1))),{file:'players-001',revision:R2});
    assert.deepEqual(world.kept(),{[R2]:['',file('players-002',R2),file('bootstrap',R2)],...foreign,[R1]:[file('players-001',R1)]});
    world.state.online=false;
    assert.equal(await revisionIn(await world.ask('',navigate)),R2,'A cache without its page is never opened from');
    world.state.online=true;
    assert.equal(await revisionIn(await world.ask('',navigate)),R2);
    assert.deepEqual(world.kept(),{[R2]:['',file('players-002',R2),file('bootstrap',R2)],...foreign},'The next visit clears it');

    // An earlier release put back on the site (README, "Releases and versions") takes over the same way.
    deploy(world,R1);
    assert.equal(await revisionIn(await world.ask('index.html',navigate)),R1);
    await world.ask(file('bootstrap',R1));
    assert.deepEqual(world.kept(),{...foreign,[R1]:['',file('bootstrap',R1)]});

    // A new version of the worker itself starts with what the earlier one kept.
    const next = browser();
    deploy(next,R1);
    for(const [cacheName,cache] of world.stores) next.stores.set(cacheName,cache);
    await next.start();
    assert.deepEqual(next.kept(),world.kept(),'Installing again keeps the cache');
    next.state.online=false;
    assert.equal(await revisionIn(await next.ask('',navigate)),R1);
    console.log('Passed update path: the new page takes over and the old cache is deleted.');
  }

  // The switch-off: sw.js replaced by a worker that removes itself and this site's caches.
  {
    const world = browser();
    deploy(world,R1);
    await world.start();
    await world.ask(`data/bootstrap.json.gz?data=${R1}`);
    await world.caches.open(PREFIX+R2);
    for(const foreign of ['greek-tt-archive-v3','pofepa-stats:/pofepa-stats-staging/:'+R1]) await world.caches.open(foreign);
    assert.deepEqual(Object.keys(world.kept()),[R1,R2,'greek-tt-archive-v3','pofepa-stats:/pofepa-stats-staging/:'+R1]);
    // The browser fetches sw.js on the next visit, finds other text and runs it over the same storage.
    const off = browser({source:offCode,name:'sw-off.js'});
    for(const [cacheName,cache] of world.stores) off.stores.set(cacheName,cache);
    deploy(off,R1);
    await off.lifecycle('install');
    assert.deepEqual(off.calls,['skipWaiting'],'It does not wait for open pages to close');
    await off.lifecycle('activate');
    assert.deepEqual(off.calls,['skipWaiting','unregister'],'It removes its own registration');
    assert.deepEqual(off.kept(),{'greek-tt-archive-v3':[],['pofepa-stats:/pofepa-stats-staging/:'+R1]:[]},'Every cache of this site is deleted, and no other');
    assert.deepEqual(Object.keys(off.listeners).sort(),['activate','install'],'It answers no request');
    for(const [target,options] of [['',navigate],[`data/bootstrap.json.gz?data=${R1}`],[COUNT]]) assert.equal(await off.ask(target,options),undefined);
    assert.deepEqual(off.hits,[],'and asks the network for nothing');
    assert.equal(await revisionIn(await off.load('',navigate)),R1,'Pages still open get everything from the network');

    // Storage that cannot be listed must not keep the worker installed.
    const stuck = browser({source:offCode,name:'sw-off.js'});
    stuck.state.storage='closed';
    await stuck.lifecycle('install');
    await assert.rejects(stuck.lifecycle('activate'),/SecurityError/);
    assert.deepEqual(stuck.calls,['skipWaiting','unregister']);

    // The build's side of the switch: OFFLINE_WORKER False publishes that text as sw.js and a
    // page that names no worker (tests/test_install.py, and the first block here when the
    // switch is off). Such a page registers nothing.
    const none = container(),page = open(browser({files:published}),withoutWorker,'h2h',{workers:none});
    await page.ready;
    assert(page.html.includes('<footer'));
    assert.deepEqual([none.registered,Object.keys(none.listeners)],[[],[]]);
    console.log('Passed switch-off checks.');
  }

  // Registration: only the hosted page, only over http(s), and never in the way of the page.
  {
    const world = browser({files:published});
    const registers = async (options,payload = withWorker) => {
      const workers = container(options.container);
      const page = open(world,payload,'h2h',{workers,...options});
      await page.ready;await settle();
      assert(page.html.includes('<footer'),'The page is drawn');
      assert.deepEqual(page.errors,[],'Registration logs no error');
      return workers;
    };
    for(const protocol of ['https:','http:']) {
      const workers = await registers({protocol});
      assert.deepEqual(workers.registered,['sw.js'],protocol+' registers the worker the build names');
    }
    for(const protocol of ['file:','about:','blob:','',null]) {
      assert.deepEqual((await registers({protocol})).registered,[],protocol+' registers nothing');
    }
    assert.deepEqual((await registers({},withoutWorker)).registered,[],'A page that names no worker registers none');
    assert.deepEqual((await registers({},payloadOf(built('offline.html').toString()))).registered,[],'The offline edition registers nothing');
    // Browsers without service workers, and scripts with no navigator at all.
    for(const navigator of [null,{},{serviceWorker:undefined}]) {
      const page = open(world,withWorker,'h2h',{navigator});
      await page.ready;
      assert(page.html.includes('<footer'));
      assert.deepEqual(page.errors,[]);
    }
    // A worker that cannot be installed leaves the page as it is.
    for(const refuse of [true,'throw']) assert.deepEqual((await registers({container:{refuse}})).registered,['sw.js']);

    // A first visit: the worker starts after the page has its data, so the page asks for the
    // same files once more when the worker takes over, and the worker keeps them.
    const fresh = container(),visit = open(world,withWorker,'player/p-1912',{workers:fresh});
    await visit.ready;
    assert.equal(fresh.listeners.controllerchange.options.once,true);
    const asked = [...visit.requests];
    assert(asked.length>=2 && asked.every(address => address.endsWith('?data='+hosted.revision)),'The athlete page loaded its files');
    visit.requests.length=0;
    fresh.listeners.controllerchange.listener();
    assert.deepEqual(visit.requests,asked,'Every file is asked for again, at the same address');
    await settle();
    // A page the worker already controls has nothing to hand over.
    const returning = container({controller:{}});
    await registers({container:{controller:{}}});
    const again = open(world,withWorker,'h2h',{workers:returning});
    await again.ready;
    assert.deepEqual([returning.registered,Object.keys(returning.listeners)],[['sw.js'],[]]);
    // The second request must not fail the page when it cannot be answered.
    const dropped = container(),alone = open(world,withWorker,'h2h',{workers:dropped});
    await alone.ready;
    world.state.online=false;
    dropped.listeners.controllerchange.listener();
    await settle();
    world.state.online=true;
    assert.deepEqual(alone.errors,[]);
    console.log('Passed registration checks.');
  }

  // The real page and the real built files, through the worker: a first visit, a deployment
  // met by a tab that is still open, and a visit without a connection.
  {
    const OLD = '0123456789abcdef';
    assert.notEqual(OLD,hosted.revision);
    const athlete = 'p-1912';
    const current = JSON.parse(zlib.gunzipSync(built(hosted.bootstrap)));
    const player = current.players.find(candidate => candidate.id===athlete);
    const elsewhere = current.players.find(candidate => candidate.archive!==player.archive && candidate.stats.played>20);
    // Last week's deployment: the page under another revision, and an index that lacks an
    // event the athlete has since played in.
    const record = JSON.parse(zlib.gunzipSync(built(player.archive)))[athlete];
    const added = record.matches.map(match => match.event).find(id => !current.matches.some(match => match.event===id));
    const earlier = {...current,events:current.events.filter(event => event.id!==added)};
    const world = browser({files:published});
    for(const address of ['','index.html']) world.site.set(address,pageWith({...withWorker,revision:OLD}));
    world.site.set(hosted.bootstrap,zlib.gzipSync(JSON.stringify(earlier)));

    // First visit, before any worker: the page loads, registers, and hands over what it loaded.
    const workers = container();
    const tab = open(world,payloadOf(await (await world.load('',navigate)).text()),'home',{workers});
    await tab.ready;
    assert(tab.html.includes('<footer') && !tab.errors.length,'Last week\'s page opens');
    assert.deepEqual(workers.registered,['sw.js']);
    assert.deepEqual(world.kept(),{},'Nothing is kept before the worker exists');
    await world.start();
    assert.deepEqual(world.kept(),{[OLD]:['']},'The worker reads the revision from the real page');
    workers.listeners.controllerchange.listener();
    await world.idle();
    const firstView = tab.requests.filter((address,index,all) => all.indexOf(address)===index);
    assert.deepEqual(world.kept()[OLD].sort(),['',...firstView].sort(),'After one visit the page and all it loaded are kept');
    assert(firstView.includes(`${hosted.bootstrap}?data=${OLD}`));

    // The deployment. The open tab then opens an athlete it has not loaded: the file comes from
    // the host, names an event the tab's index lacks, and the page offers a full reload.
    world.site.clear();
    for(const address of ['','index.html']) world.site.set(address,pageWith(withWorker));
    await tab.navigate('player/'+athlete);
    assert.equal(tab.errors.length,1,'The stale index meets the new athlete file');
    assert(tab.html.includes('id="reload"'),'Stale data must offer a full page reload');
    tab.press('reload');
    assert.equal(tab.reloads,1);
    // The reload is a navigation: it has to bring the new page, not the kept one.
    const reloaded = payloadOf(await (await world.load('',navigate)).text());
    assert.equal(reloaded.revision,hosted.revision,'Reloading reaches the new deployment');
    const fresh = open(world,reloaded,'player/'+athlete,{workers:container({controller:{}})});
    await fresh.ready;
    assert.deepEqual(fresh.errors,[]);
    assert(fresh.html.includes(Pofepa.escape(player.name)) && fresh.html.includes('<footer'),'The new page shows the athlete');
    const cacheNames = Object.keys(world.kept());
    assert.deepEqual(cacheNames,[hosted.revision],'Only the new revision is kept');
    const now = world.kept()[hosted.revision];
    assert(['',`${hosted.bootstrap}?data=${hosted.revision}`,`${player.archive}?data=${hosted.revision}`].every(address => now.includes(address)));
    console.log('Passed stale deployment recovery through the worker.');

    // No connection. The page opens from what is kept, the athlete seen before is there, and
    // one never opened shows the page's own retry notice until the connection is back.
    world.state.online=false;
    const offlinePayload = payloadOf(await (await world.load('index.html',navigate)).text());
    assert.deepEqual(offlinePayload,withWorker,'Without a connection the kept page opens');
    world.hits.length=0;
    const away = open(world,offlinePayload,'player/'+athlete,{workers:container({controller:{}})});
    await away.ready;
    assert.deepEqual([away.errors,world.hits],[[],[]],'The athlete opens with no request to the network');
    assert(away.html.includes(Pofepa.escape(player.name)) && away.html.includes('<footer'));
    const missing = await away.navigate('player/'+elsewhere.id);
    assert(missing.includes('id="retry"') && missing.includes('Unable to load data'),'An athlete never opened shows the retry notice');
    assert(!missing.includes('id="reload"'));
    assert.deepEqual((await away.retry()).includes('id="retry"'),true,'Retrying without a connection stays there');
    world.state.online=true;
    const back = await away.retry();
    assert(back.includes(Pofepa.escape(elsewhere.name)) && back.includes('<footer'),'With the connection back, the retry loads the athlete');
    assert(world.kept()[hosted.revision].includes(`${elsewhere.archive}?data=${hosted.revision}`),'and it is kept from then on');
    console.log('Passed visit without a connection.');
  }

  finished=true;
})().catch(error => {console.error(error);process.exitCode=1;});
