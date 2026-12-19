/* The "report a problem" link, against the built page.
 * Run after build: node tests/report.js. No browser or network is used and no issue is
 * opened: the link is read from the page as drawn.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {waits, close} = require('./lib/page.js');
const root = path.resolve(__dirname,'..');
const Pofepa = require('../src/core.js');
const PofepaEvidence = require('../src/evidence.js');
const PofepaAthleteStats = require('../src/athlete-stats.js');
const code = fs.readFileSync(path.join(root,'src/app.js'),'utf8');
const embedded = name => JSON.parse(fs.readFileSync(path.join(root,'dist',name),'utf8').match(/<script type="application\/json" id="site-data">(.*?)<\/script>/s)[1]);
const hosted = embedded('index.html');
const version = fs.readFileSync(path.join(root,'VERSION'),'utf8').trim();
const ISSUES = 'https://github.com/thanospolimeridis/pofepa-stats/issues/new';

// A copy of the site somewhere on the web, and a copy opened from a file.
const WEB = {protocol:'https:',origin:'https://archive.example.org',pathname:'/copy/',hostname:'archive.example.org'};
const FILE = {protocol:'file:',origin:'null',pathname:'/Users/someone/Downloads/pofepa-stats.html',hostname:''};

/* One page load. */
function open({route = 'home',lang = 'en',place = WEB,payload = hosted} = {}) {
  const errors = [],handlers = {},windowHandlers = {},timers = waits();
  let html = '',waiting;
  const app = {
    addEventListener:(type,callback) => {handlers[type]=callback;},
    get innerHTML(){return html;},
    set innerHTML(value){
      html=value;
      if(waiting && value.includes('<footer')) {const done=waiting;waiting=undefined;done();}
    }
  };
  const location = {...place,hash:route?'#'+route:''};   // a browser gives '' when the address has no route
  const document = {documentElement:{},querySelector:() => ({addEventListener(){}}),
    getElementById:id => id==='site-data'?{textContent:JSON.stringify(payload)}:id==='visit-total'?null:app};
  const context = {
    Pofepa,PofepaEvidence,PofepaAthleteStats,Blob,Response,DecompressionStream,Uint8Array,atob,URL,URLSearchParams,Intl,
    document,location,navigator:{},
    window:{addEventListener:(type,callback) => {windowHandlers[type]=callback;},scrollTo(){}},
    localStorage:{getItem:() => lang,setItem(){}},console:{error:error => errors.push(error)},
    setTimeout:timers.setTimeout,clearTimeout:timers.clearTimeout,
    fetch:async url => new Response(fs.readFileSync(path.join(root,'dist',url.split('?')[0])))
  };
  vm.runInNewContext(code,context,require('./lib/source.js')('app.js',{timeout:10000}));
  // Resolves when the page is next drawn with its footer.
  function drawn(action) {
    let timer;
    const next = new Promise(resolve => {waiting=resolve;});
    const late = new Promise((_,reject) => {timer=setTimeout(() => reject(new Error('The page was not drawn')),10000);});
    action();
    return Promise.race([next,late]).finally(() => {clearTimeout(timer);waiting=undefined;});
  }
  return {
    errors,ready:context.window.pofepaReady,
    get html(){return html;},
    get title(){return document.title.replace(/ · POFEPA Stats$/,'');},
    navigate:to => drawn(() => {location.hash='#'+to;windowHandlers.hashchange();}),
    switchLanguage:() => drawn(() => handlers.click({target:{closest:() => ({id:'lang',dataset:{}})}})),
    close(){timers.clear();close(handlers,windowHandlers);}
  };
}
async function loaded(options) {
  const page = open(options);
  await page.ready;
  await new Promise(resolve => setTimeout(resolve,0));
  assert(page.html.includes('<footer'),'The page must be drawn');
  assert.deepEqual(page.errors,[],'The page must log no errors');
  return page;
}
const unescaped = text => text.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&amp;/g,'&');
/* The report links of the page as drawn: the footer's first, then any in the page itself.
 * Each is its text and what the issue would open with.
 */
function reports(page) {
  const footerAt = page.html.indexOf('<footer');
  const links = [...page.html.matchAll(/<a class="source-link" href="([^"]*\/issues\/new[^"]*)" target="_blank" rel="noopener noreferrer">([^<]*)<\/a>/g)];
  assert.equal(page.html.split('/issues/new').length-1,links.length,'Every link to a new issue is drawn the same way, in a new tab');
  const read = link => ({text:link[2],...issue(unescaped(link[1]))});
  return {footer:links.filter(link => link.index>footerAt).map(read),body:links.filter(link => link.index<footerAt).map(read)};
}
function report(page) {
  const {footer,body} = reports(page);
  assert.equal(footer.length,1,'The footer has one report link');
  assert.deepEqual(body,page.title==='Coverage & sources' || page.title==='Κάλυψη & πηγές'?footer:[],'Only Coverage & sources repeats the link, and it opens the same issue');
  return footer[0];
}
function issue(href) {
  const [base,query] = href.split('?');
  assert.equal(base,ISSUES,'Reports go to this project\'s issues');
  assert(!/[\s+#]/.test(query),'Spaces are written as %20 and the page address is encoded whole: '+query);
  const fields = Object.fromEntries(query.split('&').map(field => {const at=field.indexOf('=');return [field.slice(0,at),decodeURIComponent(field.slice(at+1))];}));
  assert.deepEqual(Object.keys(fields),['title','body'],'The issue has a title and a text, and nothing else');
  return {title:fields.title,lines:fields.body.split('\n')};
}

// A page that never finishes loading leaves this script with nothing to wait for, and Node
// would then exit as if every check had passed.
let finished = false;
process.on('exit',() => {
  if(!finished && !process.exitCode) {console.error('The report link checks stopped before the end');process.exitCode=1;}
});

(async () => {
  // Every page's footer offers the link, and the issue names the page it was opened from: its
  // route in the title, then its address, the release and the day of its data.
  {
    const page = await loaded({route:'player/p-859?region=north'});
    const stamp = new RegExp('^Version v'+version.replace(/\./g,'\\.')+' · sources checked \\d{4}-\\d\\d-\\d\\d$');
    let link = report(page);
    assert(page.title && page.title!=='Page not found','The athlete page must open');
    assert.equal(link.text,'Report a problem');
    assert.equal(link.title,'Problem report · player/p-859','The title names the page by its route, without its filters');
    assert(!JSON.stringify(link).includes(page.title),'Issues are public: the athlete is not named in what is written for the visitor');
    assert.equal(link.lines.length,5);
    assert.equal(link.lines[0],'Page: https://archive.example.org/copy/#player/p-859?region=north');
    assert.match(link.lines[1],stamp);
    assert.deepEqual(link.lines.slice(2),['','What is wrong:','']);

    await page.navigate('rankings');
    link = report(page);
    assert.equal(link.title,'Problem report · rankings');
    assert.equal(link.lines[0],'Page: https://archive.example.org/copy/#rankings','The link follows the page');

    await page.navigate('nonexistent/route');
    link = report(page);
    assert.equal(link.title,'Problem report · nonexistent/route');
    assert.equal(link.lines[0],'Page: https://archive.example.org/copy/#nonexistent/route','A page that was not found is named as it was asked for');

    // Coverage & sources says how to send a correction and that reports are public.
    await page.navigate('about');
    assert(page.html.includes('<h2>Corrections</h2>') && page.html.includes('Reports are public on GitHub'),'Coverage & sources explains corrections');
    assert.equal(report(page).title,'Problem report · about');
    await page.switchLanguage();
    link = report(page);
    assert(page.html.includes('<h2>Διορθώσεις</h2>') && page.html.includes('Η αναφορά είναι δημόσια στο GitHub'),'And in Greek');
    assert.equal(link.text,'Αναφορά προβλήματος');
    assert.equal(link.title,'Αναφορά προβλήματος · about');
    assert.equal(link.lines[0],'Σελίδα: https://archive.example.org/copy/#about');
    assert.match(link.lines[1],new RegExp('^Έκδοση v'+version.replace(/\./g,'\\.')+' · έλεγχος πηγών \\d{4}-\\d\\d-\\d\\d$'));
    assert.deepEqual(link.lines.slice(2),['','Τι είναι λάθος:','']);
    assert.deepEqual(page.errors,[]);
    page.close();
  }

  // The first page of a visit, opened with no route in its address.
  {
    const page = await loaded({route:''});
    const link = report(page);
    assert.equal(link.title,'Problem report');
    assert.equal(link.lines[0],'Page: https://archive.example.org/copy/');
    page.close();
  }

  // A copy opened from a file names the page on the public site, never where the file is kept.
  // The offline edition, which is such a file, offers the link as the hosted page does.
  for(const payload of [hosted,embedded('offline.html')]) {
    const page = await loaded({route:'team/c-5693d9e79629555f',place:FILE,payload});
    const link = report(page);
    assert.equal(link.text,'Report a problem');
    assert.equal(link.title,'Problem report · team/c-5693d9e79629555f');
    assert.equal(link.lines[0],'Page: https://thanospolimeridis.github.io/pofepa-stats/#team/c-5693d9e79629555f');
    assert(!/someone|Downloads|file:/.test(page.html.match(/<footer[^]*<\/footer>/)[0]),'The footer must not carry the place of the file');
    page.close();
  }

  finished = true;
  console.log('The report link checks passed');
})().catch(error => {console.error(error);process.exitCode=1;});
