/* The feedback form (#feedback), against the built page.
 * Run after build: node tests/feedback.js. No browser or network is used and nothing is sent:
 * the page's requests are answered here. The form is switched on by an access key
 * (FEEDBACK_KEY in src/app.js). A check that needs the form on uses the key as written, or one
 * of its own while none is set; a check that needs it off blanks the key.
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
const SETTING = /const FEEDBACK_KEY='([^']*)';/g;
assert.equal(code.match(SETTING)?.length,1,'src/app.js must set FEEDBACK_KEY once, as quoted text');
const KEY = [...code.matchAll(SETTING)][0][1] || 'test-key';
const withKey = key => code.replace(SETTING,() => `const FEEDBACK_KEY='${key}';`);
const SERVICE = 'https://api.web3forms.com/submit';
const WEB = {protocol:'https:',origin:'https://archive.example.org',pathname:'/copy/',hostname:'archive.example.org'};
const FILE = {protocol:'file:',origin:'null',pathname:'/Users/someone/Downloads/pofepa-stats.html',hostname:''};
const tick = () => new Promise(resolve => setTimeout(resolve,0));
const settled = async () => {for(let i=0;i<12;i++) await tick();};

/* One page load. `answer` stands in for the form service: it is given each request made to it. */
function open({key = KEY,route = 'home',lang = 'en',place = WEB,payload = hosted,answer = async () => ({ok:true,json:async () => ({success:true})})} = {}) {
  const errors = [],handlers = {},windowHandlers = {},timers = waits(),sent = [],other = [];
  let html = '';
  const app = {
    addEventListener:(type,callback) => {(handlers[type] ||= []).push(callback);},
    get innerHTML(){return html;},
    set innerHTML(value){html=value;}
  };
  const location = {...place,hash:route?'#'+route:''};
  const document = {documentElement:{},querySelector:() => ({addEventListener(){}}),
    getElementById:id => id==='site-data'?{textContent:JSON.stringify(payload)}:id==='visit-total'?null:app};
  const context = {
    Pofepa,PofepaEvidence,PofepaAthleteStats,Blob,Response,DecompressionStream,Uint8Array,atob,URL,URLSearchParams,Intl,
    document,location,navigator:{},
    window:{addEventListener:(type,callback) => {windowHandlers[type]=callback;},scrollTo(){}},
    localStorage:{getItem:() => lang,setItem(){}},console:{error:error => errors.push(error)},
    setTimeout:timers.setTimeout,clearTimeout:timers.clearTimeout,
    fetch:async (url,options) => {
      if(url===SERVICE) {sent.push({url,options});return answer({url,options});}
      // Anything else must be one of the site's own data files; a request to another place fails here.
      if(/^https?:/.test(url)) {other.push(url);throw new Error('Unexpected request: '+url);}
      return new Response(fs.readFileSync(path.join(root,'dist',url.split('?')[0])));
    }
  };
  // Only the script as written is named: a changed copy must not count towards its test coverage.
  const source = withKey(key);
  vm.runInNewContext(source,context,source===code?require('./lib/source.js')('app.js',{timeout:10000}):{timeout:10000});
  // What an element of the page looks like to the page's own listeners.
  const element = (id,more = {}) => ({id,dataset:{},matches:() => false,closest:selector => selector==='button' && more.button?element(id):null,...more});
  const fire = (type,target) => {
    const event = {target,stopped:false,preventDefault(){this.stopped=true;}};
    for(const handler of handlers[type]) handler(event);
    return event;
  };
  return {
    errors,sent,other,ready:context.window.pofepaReady,
    get html(){return html;},
    get title(){return document.title.replace(/ · POFEPA Stats$/,'');},
    navigate:async to => {location.hash=to?'#'+to:'';windowHandlers.hashchange();await settled();},
    switchLanguage:async () => {fire('click',element('lang',{button:true}));await settled();},
    type:(id,value) => {fire('input',element(id,{value}));},
    choose:(id,value) => {fire('change',element(id,{value}));},
    press:async id => {fire('click',element(id,{button:true}));await settled();},
    submit:async () => {const event=fire('submit',element('feedback-form'));await settled();return event.stopped;},
    close(){timers.clear();close(handlers,windowHandlers);}
  };
}
async function loaded(options) {
  const page = open(options);
  await page.ready;
  await settled();
  assert(page.html.includes('<footer'),'The page must be drawn');
  assert.deepEqual(page.errors,[],'The page must log no errors');
  return page;
}
const footer = page => page.html.match(/<footer[^]*<\/footer>/)?.[0] || '';
const posted = request => JSON.parse(request.options.body);

// A page that never finishes loading leaves this script with nothing to wait for, and Node
// would then exit as if every check had passed.
let finished = false;
process.on('exit',() => {
  if(!finished && !process.exitCode) {console.error('The feedback form checks stopped before the end');process.exitCode=1;}
});

(async () => {
  // Without a key there is no form: no link, no paragraph on Coverage & sources, no page.
  for(const lang of ['el','en']) {
    const page = await loaded({key:'',route:'player/p-859',lang});
    assert(!page.html.includes('#feedback'),'No key, no link to the form');
    await page.navigate('about');
    assert(!page.html.includes('#feedback') && !page.html.includes('Web3Forms'),'No key: Coverage & sources does not mention the form');
    await page.navigate('feedback');
    assert.equal(page.title,lang==='el'?'Η σελίδα δεν βρέθηκε':'Page not found','No key: the form has no page');
    assert(!page.html.includes('feedback-form'));
    assert.deepEqual(page.sent,[]);
    page.close();
  }

  // With a key every page's footer links to the form, and Coverage & sources says what it sends.
  {
    const page = await loaded({route:'player/p-859?region=north'});
    assert(footer(page).includes('<a href="#feedback">Feedback</a>'),'The footer links to the form');
    await page.navigate('about');
    for(const text of ['<h2>Feedback</h2>','<a href="#feedback">Send feedback</a>','Using the form is optional.',
      'your email address if you give one, the page you came from, the site version and the language',
      "site owner's inbox",'receives your IP address','spam filters','operates from India','up to three years',
      'href="https://web3forms.com/privacy" target="_blank" rel="noopener noreferrer">Web3Forms privacy policy</a>'])
      assert(page.html.includes(text),'Coverage & sources: '+text);
    await page.switchLanguage();
    for(const text of ['<h2>Σχόλια</h2>','<a href="#feedback">Στείλτε σχόλια</a>','Η χρήση της φόρμας είναι προαιρετική.','Web3Forms','διεύθυνση IP','έως τρία χρόνια','Πολιτική απορρήτου της Web3Forms'])
      assert(page.html.includes(text),'Κάλυψη & πηγές: '+text);
    assert(footer(page).includes('<a href="#feedback">Σχόλια</a>'));
    assert.deepEqual(page.errors,[]);
    page.close();
  }

  // The form: what it shows, what it refuses, what it sends, and what it says afterwards.
  {
    let reply;                                   // set to hold the service's answer back
    const page = await loaded({route:'player/p-859?region=north',answer:() => reply || {ok:true,json:async () => ({success:true})}});
    await page.navigate('feedback');
    assert.equal(page.title,'Feedback');
    for(const text of ['<h1>How can the archive be better?</h1>','<form class="panel panel-pad feedback" id="feedback-form" novalidate>',
      '<select id="fb-topic"><option value="idea" selected>Idea or suggestion</option><option value="broken">Something does not work</option>',
      '<textarea id="fb-message" rows="7" maxlength="4000" required></textarea>','<input type="email" id="fb-email" autocomplete="email" maxlength="200" value=""',
      'the page you came from (#player/p-859?region=north), the site version and the language','delivered by email through the Web3Forms service',
      '<button class="primary" id="fb-send" type="submit">Send feedback</button>'])
      assert(page.html.includes(text),'The form: '+text);
    assert(!/data-filter/.test(page.html.match(/<form[^]*<\/form>/)[0]),'No field of the form is a page filter');
    // For a wrong result the form points to the report link, which names the page the visitor came from.
    const reportHref = page.html.match(/For a wrong result: <a class="source-link" href="([^"]*)"/)[1].replace(/&amp;/g,'&');
    assert.equal(new URL(reportHref).searchParams.get('title'),'Problem report · player/p-859');
    assert.equal(new URL(reportHref).searchParams.get('body').split('\n')[0],'Page: https://archive.example.org/copy/#player/p-859?region=north');

    // An empty message, then an address that is not one: each is refused in words and nothing is sent.
    assert.equal(await page.submit(),true,'The browser must not send the form itself');
    assert(page.html.includes('<p class="form-error" role="alert">Write a message before sending.</p>'));
    page.type('fb-message','   ');
    await page.submit();
    assert(page.html.includes('Write a message before sending.'),'Spaces are not a message');
    page.type('fb-message','  Add <club> logos & "more"  ');page.type('fb-email','not-an-address');
    await page.submit();
    assert(page.html.includes('<p class="form-error" role="alert">The email address does not look right. Correct it or leave the field empty.</p>'));
    assert(page.html.includes('>  Add &lt;club&gt; logos &amp; &quot;more&quot;  </textarea>') && page.html.includes('value="not-an-address"'),'What was typed is still in the form, written safely');
    assert.deepEqual(page.sent,[],'Nothing is sent while the form is refused');

    // A language switch keeps what was typed.
    page.choose('fb-topic','nonsense');page.choose('fb-topic','broken');
    await page.switchLanguage();
    assert.equal(page.title,'Σχόλια');
    for(const text of ['<h1>Πώς να γίνει καλύτερο το αρχείο;</h1>','<option value="broken" selected>Κάτι δεν λειτουργεί</option>','Add &lt;club&gt; logos','value="not-an-address"',
      'Η διεύθυνση email δεν φαίνεται σωστή.','η σελίδα από την οποία ήρθατε (#player/p-859?region=north)','>Αποστολή</button>','Για λάθος αποτέλεσμα:'])
      assert(page.html.includes(text),'Η φόρμα: '+text);
    await page.switchLanguage();

    // Sending: the button waits, a second press sends nothing more, and the request is as documented.
    page.type('fb-email',' reader@example.org ');
    let release;
    reply = new Promise(resolve => {release=resolve;});
    await page.submit();
    assert(page.html.includes('<button class="primary" id="fb-send" type="submit" disabled>Sending…</button>') && !page.html.includes('form-error'),'While sending the button waits');
    await page.submit();
    assert.equal(page.sent.length,1,'A second press while sending sends nothing more');
    const request = page.sent[0];
    assert.equal(request.url,SERVICE);
    assert.equal(request.options.method,'POST');
    assert.deepEqual({...request.options.headers},{'Content-Type':'application/json',Accept:'application/json'});
    assert.deepEqual(posted(request),{access_key:KEY,subject:'POFEPA Stats feedback: Something does not work',from_name:'POFEPA Stats',topic:'Something does not work',
      message:'Add <club> logos & "more"',page:'#player/p-859?region=north',version,language:'en',email:'reader@example.org'},'The request carries the message and where it came from, and nothing else');
    release({ok:true,json:async () => ({success:true})});
    await settled();
    for(const text of ['role="status"><h2>Thank you, your message was sent.</h2>','If you left an email address, the reply will come there.',
      '<button class="button secondary" id="feedback-again" type="button">Send another</button>','<a class="button secondary" href="#player/p-859?region=north">Go back</a>'])
      assert(page.html.includes(text),'After sending: '+text);
    assert(!page.html.includes('feedback-form'),'A sent message is confirmed in place of the form');

    // Another message starts from an empty text and keeps the address for the reply.
    reply = undefined;
    await page.press('feedback-again');
    assert(page.html.includes('<textarea id="fb-message" rows="7" maxlength="4000" required></textarea>') && page.html.includes('value=" reader@example.org "'));
    assert.deepEqual(page.errors,[]);
    assert.deepEqual(page.other,[]);
    page.close();
  }

  // A send that fails says so and keeps the text: no connection, a refusal, an answer that is not JSON.
  for(const [name,answer] of [
    ['a lost connection',async () => {throw new TypeError('Failed to fetch');}],
    ['a refusal',async () => ({ok:false,json:async () => ({success:false,message:'Invalid access key'})})],
    ['an answer that does not say it worked',async () => ({ok:true,json:async () => ({})})],
    ['an answer that is not JSON',async () => ({ok:true,json:async () => {throw new SyntaxError('Unexpected token <');}})]]) {
    const page = await loaded({route:'feedback',answer});
    page.type('fb-message','Still here');
    await page.submit();
    assert.equal(page.sent.length,1);
    assert(page.html.includes('<p class="form-error" role="alert">The message was not sent. Check your connection and try again; your text is still here.</p>'),'After '+name+' the form says so');
    assert(page.html.includes('>Still here</textarea>') && page.html.includes('type="submit">Send feedback</button>'),'After '+name+' the text is kept and can be sent again');
    assert.deepEqual(page.errors,[]);
    page.close();
  }

  // Opened directly, the form has no page to name. Without an address for a reply none is sent.
  {
    const page = await loaded({route:'feedback',lang:'el'});
    assert(page.html.includes('Μαζί με το μήνυμα στέλνονται η έκδοση του ιστότοπου και η γλώσσα.') && !page.html.includes('από την οποία ήρθατε'));
    page.type('fb-message','Γεια');
    await page.submit();
    assert.deepEqual(posted(page.sent[0]),{access_key:KEY,subject:'POFEPA Stats feedback: Idea or suggestion',from_name:'POFEPA Stats',topic:'Idea or suggestion',
      message:'Γεια',page:'(opened directly)',version,language:'el'},'The topic reaches the inbox in English whatever the page language');
    assert(page.html.includes('Ευχαριστούμε, το μήνυμα στάλθηκε.') && page.html.includes('<a class="button secondary" href="#home">Επιστροφή</a>'));
    // Leaving and coming back shows an empty form again, and the page left is the one named.
    await page.navigate('rankings');
    await page.navigate('feedback');
    assert(page.html.includes('id="feedback-form"') && !page.html.includes('Γεια') && page.html.includes('από την οποία ήρθατε (#rankings)'));
    page.close();
  }

  // Only a script fills the field people never see: it is thanked and nothing is sent.
  {
    const page = await loaded({route:'feedback'});
    assert(/<div hidden><label for="fb-website">Website<\/label><input id="fb-website" tabindex="-1" autocomplete="off" value=""><\/div>/.test(page.html));
    page.type('fb-message','Buy now');page.type('fb-website','https://spam.example');
    await page.submit();
    assert(page.html.includes('Thank you, your message was sent.'));
    assert.deepEqual(page.sent,[],'A filled trap field sends nothing');
    page.close();
  }

  // A message that arrives after the visitor has left the form does not draw over the page they went to.
  {
    let release;
    const page = await loaded({route:'feedback',answer:() => new Promise(resolve => {release=resolve;})});
    page.type('fb-message','Bye');
    await page.submit();
    await page.navigate('rankings');
    release({ok:true,json:async () => ({success:true})});
    await settled();
    assert.equal(page.title,'Rankings');
    assert(!page.html.includes('Thank you'),'The thanks belong to the form page');
    page.close();
  }

  // The offline edition, a file, offers the same form and sends the same request.
  {
    const page = await loaded({route:'team/c-5693d9e79629555f',place:FILE,payload:embedded('offline.html')});
    assert(footer(page).includes('<a href="#feedback">Feedback</a>'));
    await page.navigate('feedback');
    page.type('fb-message','From a file');
    await page.submit();
    assert.equal(posted(page.sent[0]).page,'#team/c-5693d9e79629555f');
    assert(!/someone|Downloads|file:/.test(page.sent[0].options.body),'The request must not carry the place of the file');
    assert(page.html.includes('Thank you, your message was sent.'));
    page.close();
  }

  finished = true;
  console.log('The feedback form checks passed');
})().catch(error => {console.error(error);process.exitCode=1;});
