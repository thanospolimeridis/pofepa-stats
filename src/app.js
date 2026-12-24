window.pofepaReady = (async () => {
  'use strict';
  const payload=JSON.parse(document.getElementById('site-data').textContent);
  const downloads=new Map();
  async function unpack(bytes){return JSON.parse(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text());}
  // Base64 to bytes without a per-character callback (the offline archive is ~27 MB).
  function decodeBase64(text){
    const binary=atob(text),bytes=new Uint8Array(binary.length);
    for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
    return bytes;
  }
  function fetchData(path){
    if(!downloads.has(path))downloads.set(path,(async()=>{
      const requestPath=payload.revision?path+(path.includes('?')?'&':'?')+'data='+payload.revision:path;
      const response=await fetch(requestPath,{cache:'no-cache'});
      if(!response.ok)throw new Error('Data download failed: '+response.status);
      return unpack(await response.arrayBuffer());
    })().catch(error=>{downloads.delete(path);throw error;}));
    return downloads.get(path);
  }
  const db=payload.bootstrap?await fetchData(payload.bootstrap):payload.compressed?await unpack(decodeBase64(payload.compressed)):payload;
  const playerHistories=new Map();
  const playerRankComparisons=new Map();

  const {escape:E,search,pairSearch,stats,h2h}=Pofepa;
  const Evidence=PofepaEvidence;
  const app=document.getElementById('app');
  const map=rows=>new Map(rows.map(r=>[r.id,r]));
  const players=map(db.players), clubs=map(db.clubs), events=map(db.events), sources=map(db.sources);
  const statsByPlayer=new Map(db.players.map(p=>[p.id,p.stats||stats([],p.id)]));
  function indexSingles(matches){
    const index=new Map();
    for(const m of matches)for(const id of [m.p1,m.p2]){
      if(!index.has(id))index.set(id,[]);
      index.get(id).push(m);
    }
    return index;
  }
  const matchesByPlayer=indexSingles(db.matches);
  // Doubles are kept apart from singles: by athlete, and all of them only where a page lists them.
  const doublesByPlayer=new Map();
  if(!db.lazy)for(const g of db.doubles||[])for(const id of g.players.flat())if(id)doublesByPlayer.set(id,[...(doublesByPlayer.get(id)||[]),g]);
  if(!db.lazy)for(const [id,rows] of matchesByPlayer)statsByPlayer.set(id,stats(rows,id));
  const latestPeriod=db.coverage.ranking_periods.at(-1);
  const latestGeneral=db.snapshots.find(s=>s.region==='national'&&s.period===latestPeriod&&s.list==='ΓΕΝΙΚΟΣ');
  const latestRows=new Map((latestGeneral?.rows||[]).map(r=>[r[0],r]));
  const rosterSnapshot=category=>db.snapshots.find(s=>s.region==='national'&&s.period===latestPeriod&&s.list===(category?category.startsWith('ΓΥΝ')?'ΓΥΝΑΙΚΩΝ':category:'ΓΕΝΙΚΟΣ'));
  let lang='el';try{lang=localStorage.getItem('pofepa-lang')==='en'?'en':'el';}catch{}
  const L=(el,en)=>lang==='el'?el:en;
  const num=(v,digits=0)=>v==null?'—':new Intl.NumberFormat(lang==='el'?'el-GR':'en-GB',{maximumFractionDigits:digits}).format(v);
  const percent=v=>v==null?'—':num(v*100,1)+'%';
  const datefmt=value=>value?new Intl.DateTimeFormat(lang==='el'?'el-GR':'en-GB',{
    day:'numeric',month:'short',year:'numeric',timeZone:'UTC'
  }).format(new Date(value+'T12:00:00Z')):'—';
  const month=value=>new Intl.DateTimeFormat(lang==='el'?'el-GR':'en-GB',{month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(value+'-01T12:00:00Z'));
  const regionName=r=>({
    national:L('Πανελλαδικά','Nationwide'),south:L('Αττική & Νότια Ελλάδα','Attica & South Greece'),north:L('Βόρεια Ελλάδα','North Greece'),multi:L('Πολλαπλές περιφερειακές πηγές','Multiple regional sources')
  }[r]||'');
  const competitionRegions=[...(db.competition_regions||[]),{id:'unspecified',el:'Χωρίς καθορισμένη περιφέρεια',en:'Region not specified'}];
  const competitionRegionName=id=>{const region=competitionRegions.find(r=>r.id===id);return region?L(region.el,region.en):'';};
  // Where a competition is played, from the results-site grouping. Ranking-source
  // regions describe which workbook a row came from, so they are only a fallback.
  const eventPlace=(e,fallback)=>{
    const r=e?.competition_region;
    return r&&r!=='unspecified'?(r==='nationwide'?regionName('national'):competitionRegionName(r)):fallback;
  };
  function eventTitle(e){
    // The federation's western Crete heading repeats last year's dates.
    // Keep the original in the catalog and use the reviewed season for display.
    if(e.id==='e-66dcedb84af0e353'&&e.season==='2026-2027')return e.name.replace(/2025-2026$/,e.season);
    return e.competition_type==='cup'&&!search(e.name,'κυπελλ')?L('Κύπελλο · ','Cup · ')+e.name:e.name;
  }
  const allAges={BET_ALL:'ΣΥΓΚΕΝΤΡΩΤΙΚΟΣ ΒΕΤΕΡΑΝΩΝ',ANE_ALL:'ΣΥΓΚΕΝΤΡΩΤΙΚΟΣ ΑΝΕΞΑΡΤΗΤΩΝ'};
  const rankingList=(kind,age)=>Object.hasOwn(allAges,kind)?allAges[kind]:kind==='WOMEN'?'ΓΥΝΑΙΚΩΝ':kind==='GENERAL'?'ΓΕΝΙΚΟΣ':kind+' '+age;
  const typeName=t=>Object.hasOwn(allAges,t)?typeName(t.slice(0,3))+L(' · όλες οι ηλικίες',' · all ages'):t==='BET'?L('Βετεράνοι','Veterans'):t==='ANE'?L('Ανεξάρτητοι','Independent'):t==='WOMEN'?L('Γυναίκες','Women'):L('Γενικός πίνακας','Overall ranking');
  const listName=s=>Object.values(allAges).includes(s)?typeName(Object.keys(allAges).find(k=>allAges[k]===s)):/^BET |^ANE /.test(s)?typeName(s.split(' ')[0])+' · '+s.slice(4):s==='ΓΥΝΑΙΚΩΝ'?L('Γυναίκες · όλες οι ηλικίες','Women · all ages'):s==='ΓΕΝΙΚΟΣ'?L('Γενικός πίνακας','Overall ranking'):s;
  const navItems=[['home','Αρχική','Overview'],['latest','Νέα','What’s new'],['matches','Αγώνες','Matches'],['players','Αθλητές','Players'],['rankings','Κατατάξεις','Rankings'],['events','Διοργανώσεις','Events'],['h2h','Σύγκριση','Head to head'],['records','Ρεκόρ','Records'],['play','Εξερεύνηση','Explore']];
  // "This is me": the athlete a visitor marked as themselves, kept only in this
  // browser (localStorage) beside the follow list and read whenever it is needed,
  // so a mark made in another tab counts here too.
  const ME_KEY='pofepa-me';
  function myId(){
    try{const id=Pofepa.readMe(localStorage.getItem(ME_KEY)||'',db.player_redirects||{});return players.has(id)?id:'';}catch{return '';}
  }
  function route(){
    const [path,query='']=(location.hash.slice(1)||'home').split('?');
    const [requestedName,rawId]=path.split('/');
    const name=requestedName==='teams'?'events':requestedName;
    const params=new URLSearchParams(query),redirect=id=>db.player_redirects?.[id]||id;
    const id=name==='player'?redirect(rawId):rawId;
    for(const k of ['p1','p2','formId'])if(params.has(k))params.set(k,redirect(params.get(k)));
    // Head to head opened without a first athlete starts with "me"; `mine` says the page, not the address, named me.
    let mine=false;
    if(name==='h2h'&&!params.has('p1')){const me=myId();if(me&&params.get('p2')!==me){params.set('p1',me);mine=true;}}
    return {name,id,params,mine};
  }
  let current=route();
  const param=(name,fallback='')=>current.params.get(name)||fallback;
  const href=(path,params={})=>'#'+path+(Object.keys(params).length?'?'+new URLSearchParams(params):'');
  // Following: athletes and teams kept only in this browser (localStorage), read
  // once per page load. `followSeen` is that copy and stays fixed until the page
  // is reloaded, so every render in one visit marks the same results new;
  // `follows` is what gets saved. Results are recognised by content (core.js).
  const FOLLOW_KEY='pofepa-follow';
  function readStoredFollows(){
    const state=Pofepa.readFollows(localStorage.getItem(FOLLOW_KEY)||'',db.player_redirects||{});
    for(const id of Object.keys(state.players))if(!players.has(id))delete state.players[id];
    for(const id of Object.keys(state.clubs))if(!clubs.has(id))delete state.clubs[id];
    return state;
  }
  let follows={players:{},clubs:{}};try{follows=readStoredFollows();}catch{}
  const followSeen={players:{...follows.players},clubs:{...follows.clubs}};
  const followCount=()=>Object.keys(follows.players).length+Object.keys(follows.clubs).length;
  // Another tab may have changed the list since this one loaded: re-read it, apply
  // only this change and adopt the result. False when the browser refuses storage.
  function saveFollows(change){
    let fresh;
    try{fresh=readStoredFollows();change(fresh);localStorage.setItem(FOLLOW_KEY,Pofepa.writeFollows(fresh));}catch{return false;}
    for(const kind of ['players','clubs'])for(const [id,entry] of Object.entries(fresh[kind]))if(!followSeen[kind][id])followSeen[kind][id]=entry;
    follows=fresh;return true;
  }
  const newestFirst=rows=>[...rows].sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id));
  const teamResults=id=>(db.fixtures||[]).filter(f=>f.score&&f.clubs.includes(id));
  // What the archive holds now for a followed athlete or team; null while its data is not loaded.
  function followNow(kind,id){
    if(kind==='players'){
      if(db.lazy&&!playerHistories.has(id))return null;
      return {seen:(matchesByPlayer.get(id)||[]).map(m=>Pofepa.followMatchKey(m,id)),played:statsByPlayer.get(id)?.played??null,points:latestRows.get(id)?.[2]??null};
    }
    return db.fixtures?{seen:teamResults(id).map(Pofepa.followFixtureKey),played:null,points:null}:null;
  }
  const link=(path,text,params={})=>`<a href="${E(href(path,params))}">${E(text)}</a>`;
  const pLink=id=>link('player/'+id,players.get(id)?.name||id);
  const cLink=id=>clubs.has(id)?link('team/'+id,clubs.get(id).name):'—';
  function external(url,text,cls='source-link'){
    return /^https?:\/\//.test(url||'')?`<a class="${cls}" href="${E(url)}" target="_blank" rel="noopener noreferrer">${
      E(text)}</a>`:'—';
  }
  // The row number is its own span, so a phone's match card can keep it for screen readers only.
  const sourceLink=(id,row,page)=>{const url=sources.get(id)?.url;
    return /^https?:\/\//.test(url||'')?`<a class="source-link" href="${E(url)}${page?'#page='+Number(page):''}" target="_blank" rel="noopener noreferrer">${
      L('Πηγή','Source')}${row||page?`<span class="source-row"> · ${row?L('γραμμή','row'):L('σελίδα','page')} ${E(row||page)}</span>`:''}</a>`:'—';};
  // The release this page was built from (VERSION, changed only by scripts/release.py),
  // linked to what each release changed. A copy built without the file names none.
  const CHANGELOG_URL='https://github.com/thanospolimeridis/pofepa-stats/blob/main/CHANGELOG.md';
  const versionTag=()=>db.version?' · '+external(CHANGELOG_URL,'v'+db.version,'source-link version-link'):'';
  // Where "report a problem" opens a new issue (README, "Reporting a problem").
  const REPORT_URL='https://github.com/thanospolimeridis/pofepa-stats/issues/new';
  // Visit counting through GoatCounter (README, "Visit counter"). The hosted page tells
  // https://VISITS_CODE.goatcounter.com once per load that the site was opened, as the path "/",
  // and once per load for each kind of page opened, as "/section/NAME" with a name from
  // VISIT_SECTIONS. The route's id and filters are never sent, so the counter cannot tell which
  // athlete or team was viewed.
  // An empty VISITS_CODE switches counting off. Nothing is sent from the offline edition, from
  // a copy served anywhere but VISITS_HOST, or from a browser that asks not to be tracked.
  const VISITS_CODE='pofepa-stats';
  const VISITS_HOST='thanospolimeridis.github.io';
  const VISITS_PRIVACY_URL='https://www.goatcounter.com/help/privacy';
  // The day counting began, shown beside the count in the footer. Empty leaves the count out.
  const VISITS_SINCE='2026-12-05';
  const visitsOn=()=>/^[a-z0-9][a-z0-9-]*$/i.test(VISITS_CODE)&&!!payload.bootstrap;
  const visitsShown=()=>visitsOn()&&/^\d{4}-\d\d-\d\d$/.test(VISITS_SINCE);
  // Whether this copy, in this browser, may contact GoatCounter at all.
  function visitsHere(){
    if(!visitsOn()||location.hostname!==VISITS_HOST)return false;
    const browser=typeof navigator==='object'&&navigator||{};
    return browser.doNotTrack!=='1'&&browser.globalPrivacyControl!==true;
  }
  function countVisit(){
    try{
      if(!visitsHere()||typeof Image!=='function')return;
      // The referring page is named without its query or fragment, and only if it is another site.
      let from='';
      try{const page=new URL(document.referrer);if(/^https?:$/.test(page.protocol)&&page.hostname!==location.hostname)from=page.origin+page.pathname;}catch{/* No referring page. */}
      new Image().src=`https://${VISITS_CODE}.goatcounter.com/count?p=/${from?'&r='+encodeURIComponent(from):''}&rnd=${Math.random().toString(36).slice(2,8)}`;
    }catch{/* Counting must never keep the archive from opening. */}
  }
  // The kinds of page counted, by route name. A route that is not listed here is not reported.
  const VISIT_SECTIONS=new Set(['home','latest','matches','players','player','rankings','events','event','fixture','team','h2h','records','following','about']);
  const sectionsCounted=new Set();
  function countSection(name){
    try{
      if(!VISIT_SECTIONS.has(name)||sectionsCounted.has(name)||!visitsHere()||typeof Image!=='function')return;
      sectionsCounted.add(name);
      new Image().src=`https://${VISITS_CODE}.goatcounter.com/count?p=/section/${name}&rnd=${Math.random().toString(36).slice(2,8)}`;
    }catch{/* Counting must never keep a page from opening. */}
  }
  let visitTotal=0;
  function visitsTag(){
    if(!visitTotal)return '';
    // Kept on one line, so a narrow footer wraps before the count and not inside its date.
    return ` · <span class="footer-visits">${num(visitTotal)} ${visitTotal===1?L('επίσκεψη','visit'):L('επισκέψεις','visits')} ${
      L('από','since')} ${datefmt(VISITS_SINCE)}</span>`;
  }
  async function loadVisitTotal(){
    try{
      if(!visitsShown()||!visitsHere()||typeof fetch!=='function')return;
      // Asked for the count since VISITS_SINCE, the day the footer names. The bare address
      // kept answering 0 for hours after the first visits: GoatCounter went on serving the
      // answer it cached before anyone had visited.
      const response=await fetch(`https://${VISITS_CODE}.goatcounter.com/counter/${encodeURIComponent('/')}.json?start=${VISITS_SINCE}`);
      if(!response.ok)return;
      // The count arrives as text with thousands separators, such as "12 345".
      const digits=String((await response.json()).count).replace(/[\s.,'’]/g,'');
      if(!/^[1-9]\d{0,14}$/.test(digits))return;
      visitTotal=Number(digits);
      // Written into the footer in place: a number that arrives late must not redraw the page
      // under the visitor. A page still loading has no footer yet; every later render draws the
      // number with it.
      const slot=document.getElementById('visit-total');
      if(slot)slot.innerHTML=visitsTag();
    }catch{/* Without the number the footer shows no count. */}
  }
  // What the About page says about the counter. The offline edition sends nothing and omits it.
  function visitsNote(){
    if(!visitsOn())return '';
    return `<h2>${L('Μέτρηση επισκέψεων','Visit counting')}</h2><p>${
      L('Για να φαίνεται πόσο χρησιμοποιείται το αρχείο, η σελίδα ειδοποιεί την υπηρεσία στατιστικών επισκεψιμότητας GoatCounter μία φορά σε κάθε άνοιγμά της και μία φορά για κάθε είδος σελίδας που ανοίγετε (όπως οι Κατατάξεις ή η σελίδα ενός αθλητή). Το αίτημα δηλώνει μόνο ότι ανοίχτηκε ο ιστότοπος ή αυτό το είδος σελίδας και, αν ήρθατε από σύνδεσμο σε άλλον ιστότοπο, τη διεύθυνση εκείνης της σελίδας· δεν δηλώνει ποιον αθλητή, ποια ομάδα ή ποια διοργάνωση βλέπετε. Η GoatCounter δεν χρησιμοποιεί cookies και δεν αποθηκεύει τίποτα στον browser σας. Μαζί με το αίτημα λαμβάνει τη διεύθυνση IP σας και στοιχεία του browser σας, και από αυτά καταγράφει μια τοποθεσία (όπως τη χώρα), τον browser, το λειτουργικό σύστημα και τη γλώσσα. Σύμφωνα με την πολιτική απορρήτου της, η διεύθυνση IP δεν γράφεται ποτέ σε δίσκο: κρατείται στη μνήμη έως οκτώ ώρες, ώστε η ίδια επίσκεψη να μη μετριέται δύο φορές. Τα στοιχεία τηρούνται ως σύνολα, σε διακομιστές στη Φινλανδία και τη Γερμανία.',"To show how much the archive is used, the page notifies GoatCounter, a visitor-statistics service, once each time it is opened and once for each kind of page you open (such as Rankings or an athlete's page). The request says only that the site or that kind of page was opened and, if you followed a link from another site, the address of that page; it does not say which athlete, team or competition you look at. GoatCounter sets no cookies and stores nothing in your browser. With the request it receives your IP address and your browser's details, and from them it records a location (such as the country), the browser, the operating system and the language. Its privacy policy says that the IP address is never written to disk: it is held in memory for up to eight hours so that the same visit is not counted twice. The figures are kept as totals, on servers in Finland and Germany.")}${
      visitsShown()?' '+L('Η σελίδα διαβάζει επίσης από την GoatCounter τον αριθμό των επισκέψεων που έχουν μετρηθεί, για να τον δείχνει στο κάτω μέρος της· με το αίτημα αυτό η GoatCounter λαμβάνει ξανά τη διεύθυνση IP σας και στοιχεία του browser σας.',"The page also reads from GoatCounter the number of visits counted so far, to show it at the foot of the page; with that request GoatCounter again receives your IP address and your browser's details."):''} ${
      L('Νομική βάση είναι το έννομο συμφέρον να είναι γνωστό πόσο χρησιμοποιείται το αρχείο (άρθρο 6 παρ. 1 στοιχ. στ΄ ΓΚΠΔ). Δεν στέλνεται τίποτα αν ο browser σας ζητά να μην παρακολουθείται (Do Not Track ή Global Privacy Control).','The legal basis is the legitimate interest in knowing how much the archive is used (GDPR Article 6(1)(f)). Nothing is sent if your browser asks not to be tracked (Do Not Track or Global Privacy Control).')} ${
      external(VISITS_PRIVACY_URL,L('Πολιτική απορρήτου της GoatCounter','GoatCounter privacy policy'))}</p>`;
  }
  const empty=text=>`<div class="empty">${E(text||L('Δεν βρέθηκαν εγγραφές για αυτά τα φίλτρα.','No records match these filters.'))}</div>`;
  const table=(heads,body,cls='')=>`<div class="table-wrap"><table${cls?` class="${cls}"`:''}><thead><tr>${
    heads.map(h=>`<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
  const field=(name,label,value,placeholder='')=>`<div class="field grow"><label for="filter-${name}">${
    E(label)}</label><input id="filter-${name}" data-filter="${name}" type="search" value="${E(value)}" placeholder="${
    E(placeholder)}" autocomplete="off"></div>`;
  function select(name,label,options,value){
    return `<div class="field"><label for="filter-${name}">${E(label)}</label><select id="filter-${name}" data-filter="${
      name}">${
      options.map(([v,t])=>`<option value="${E(v)}" ${v===value?'selected':''}>${E(t)}</option>`).join('')}</select></div>`;
  }
  const all=L('Όλα','All');
  function pageHead(title,description='',actions=''){
    return `<div class="page-head"><div><h1>${E(title)}</h1>${
      description?`<p>${E(description)}</p>`:''}</div>${actions}</div>`;
  }
  // The way back: each crumb is [label, path, params]; the page's own title is the heading below.
  function breadcrumb(...crumbs){return `<nav class="breadcrumb" aria-label="${L('Διαδρομή','Breadcrumb')}"><span aria-hidden="true">‹</span>${
    crumbs.map(([label,path,params])=>link(path,label,params)).join('<span aria-hidden="true">/</span>')}</nav>`;}
  function paged(rows,render,pageKey="page",pageSize=40,countLabel=L('εγγραφές','records')){
    const page=Math.min(Math.max(0,Number(param(pageKey))||0),Math.max(0,Math.ceil(rows.length/pageSize)-1));
    const start=page*pageSize;
    return `<div class="count" role="status">${num(rows.length)} ${E(countLabel)}</div><div class="panel">${
      rows.length?render(rows.slice(start,start+pageSize)):empty()}${
      rows.length>pageSize?`<div class="pager"><span>${num(start+1)}–${num(Math.min(start+pageSize,rows.length))} / ${
        num(rows.length)}</span><div><button data-page="${page-1}" data-page-key="${pageKey}" ${page===0?'disabled':''}>${
        L('Προηγούμενα','Previous')}</button><button data-page="${page+1}" data-page-key="${pageKey}" ${
        start+pageSize>=rows.length?'disabled':''}>${L('Επόμενα','Next')}</button></div></div>`:''}</div>`;
  }
  const initials=name=>name.split(/\s+/).slice(0,2).map(n=>n[0]||'').join('');
  // The dark header athlete pages open with, for team and competition pages too.
  // Chips and actions are HTML; the title, eyebrow and avatar are text.
  function hero({avatar='',eyebrow='',title,chips=[],actions=''}){
    return `<div class="profile-head athlete-hero"><div class="profile-identity${avatar?' has-avatar':''}">${
      avatar?`<div class="avatar" aria-hidden="true">${E(avatar)}</div>`:''}<div>${eyebrow?`<div class="eyebrow">${E(eyebrow)}</div>`:''}<h1>${
      E(title)}</h1>${chips.length?`<div class="athlete-chips">${chips.map(c=>`<span>${c}</span>`).join('')}</div>`:''}</div></div>${
      actions?`<div class="profile-actions">${actions}</div>`:''}</div>`;
  }
  function metric(value,label,cls=''){return `<div class="metric ${cls}"><strong>${value}</strong><span>${E(label)}</span></div>`;}
  function statCards(s){
    return `<div class="metric-grid">${metric(num(s.played),L('Αγώνες','Matches'))}${
      metric(num(s.wins),L('Νίκες','Wins'),'win')}${metric(num(s.losses),L('Ήττες','Losses'),'loss')}${
      metric(percent(s.winRate),L('Ποσοστό νικών','Win rate'))}</div>`;
  }
  // Each player's games sit beside the name in one row, so they stay aligned when a long name wraps.
  function matchTable(rows,player=''){
    return '<div class="match-table">'+table([L('Ημερομηνία','Date'),L('Αθλητές','Players')+' · '+L('Σετ','Games'),L('Διοργάνωση','Competition'),L('Τεκμηρίωση','Evidence')],rows.map(m=>{
    const ids=player&&m.p2===player?[m.p2,m.p1]:[m.p1,m.p2];const scores=ids[0]===m.p1?m.score:[...m.score].reverse();
    const event=events.get(m.event);
    const proof=[...(m.evidence||[{source:m.source,row:m.row}]),...(m.document_evidence||[])];
    const notes=Evidence.render(m,{lang,escape:E,playerName:id=>players.get(id)?.name||id,sourceLink,datefmt});
    return `<tr><td>${datefmt(m.date)}<span class="meta">${
      E(eventPlace(event,(m.regions||[m.region]).map(regionName).join(" · ")))}</span></td><td class="match-players">${
      ids.map((id,i)=>`<a class="${scores[i]>scores[1-i]?'winner':''}" href="#player/${E(id)}"><span>${
        E(players.get(id)?.name||id)}</span><span class="set-score">${scores[i]}</span></a>`).join('')}</td><td>${
      link('event/'+m.event,event.name)}<span class="meta${String(event.name).includes(event.season)?' repeat':''}">${event.season}</span></td><td class="match-source${
      proof.length===1&&!notes?' single':''}">${proof.map(e=>sourceLink(e.source,e.row)).join("<br>")}${notes}</td></tr>`;
  }).join(''))+'</div>';
  }
  // The categories and rounds of a doubles tournament, in the order its page shows them.
  const doublesCategories=[['men','Άνδρες','Men'],['women','Γυναίκες','Women'],['mixed','Μεικτά','Mixed'],
    ['random','Με κλήρωση συμπαίκτη','Drawn partners'],['open','Με επιλογή συμπαίκτη','Chosen partners']];
  const doublesRounds=[['final','Τελικός','Final'],['semi','Ημιτελικοί','Semi-finals'],['quarter','Προημιτελικοί','Quarter-finals'],
    ['last16','Φάση των 16','Round of 16'],['last32','Φάση των 32','Round of 32'],['preliminary','Προκριματικοί','Preliminary round']];
  const doublesLabel=(list,id)=>{const found=list.find(x=>x[0]===id);return found?L(found[1],found[2]):'';};
  const doublesGroup=letter=>`${L('Όμιλος','Group')} ${letter}`;
  // Both pairs of a game, a line each: every athlete a link where the archive knows them. A result
  // without a printed score shows who won, and a game not played says so beside the pair that got it.
  function doublesPairs(g,order=[0,1]){
    const won=Pofepa.doublesWinner(g);
    return order.map(i=>`<div class="pair${i===won?' winner':''}"><span>${
      g.names[i].map((name,n)=>g.players[i][n]?pLink(g.players[i][n]):E(name)).join(' / ')}</span><span class="set-score">${
      g.score?g.score[i]:g.status==='walkover'?(i===won?L('άνευ αγώνα','walkover'):''):i===won?L('Νίκη','Won'):''}</span></div>`).join('');
  }
  // Doubles in the look of matchTable: a line per pair, each athlete a link where the archive knows them.
  function doublesTable(rows,player=''){
    return '<div class="match-table doubles-table">'+table([L('Ημερομηνία','Date'),L('Ζευγάρια','Pairs')+' · '+L('Σετ','Games'),L('Διοργάνωση','Competition'),L('Τεκμηρίωση','Evidence')],rows.map(g=>{
      const order=player&&g.players[1].includes(player)?[1,0]:[0,1],event=events.get(g.event),proof=g.evidence;
      const teams=order.map(i=>g.clubs?.[i]).filter(Boolean);
      return `<tr><td>${datefmt(g.date)}</td><td class="match-players">${
        doublesPairs(g,order)}</td><td>${
        link('event/'+g.event,event.name)}<span class="meta${String(event.name).includes(event.season)?' repeat':''}">${event.season}</span>${
        teams.length===2?`<span class="meta pair-teams">${teams.map(cLink).join(' – ')}</span>`:
          g.category?`<span class="meta pair-teams">${E(doublesLabel(doublesCategories,g.category))} · ${E(g.group?doublesGroup(g.group):doublesLabel(doublesRounds,g.stage))}</span>`:''}</td><td class="match-source${proof.length===1?' single':''}">${
        proof.map(e=>sourceLink(e.source,e.row,e.page)).join('<br>')}</td></tr>`;
    }).join(''))+'</div>';
  }
  function athleteDoubles(id){
    const rows=[...(doublesByPlayer.get(id)||[])].sort((a,b)=>b.date.localeCompare(a.date)||(b.order||0)-(a.order||0)||a.id.localeCompare(b.id));
    if(!rows.length)return '';
    const s=Pofepa.doublesRecord(rows,id,{name:p=>players.get(p)?.name||p});
    return `<section class="athlete-doubles" aria-labelledby="athlete-doubles"><div class="section-title"><h2 id="athlete-doubles" tabindex="-1">${
      L('Διπλά','Doubles')}</h2></div><div class="athlete-results">${metric(num(s.wins),L('Νίκες','Wins'),'win')}${metric(num(s.losses),L('Ήττες','Losses'),'loss')}${
      metric(percent(s.played?s.wins/s.played:null),L('Ποσοστό νικών','Win rate'))}</div>${
      paged(s.partners,items=>table([L('Συμπαίκτης','Partner'),L('Ν–Η','W–L')],items.map(p=>`<tr><td class="player-cell">${
        p.id?pLink(p.id):E(p.name)}</td><td class="number">${num(p.wins)}–${num(p.losses)}</td></tr>`).join(''),'doubles-partners'),'ppage',5,L('συμπαίκτες','partners'))}${
      paged(rows,r=>doublesTable(r,id),'dpage',10,L('αγώνες διπλών','doubles games'))}</section>`;
  }
  // The walkover or zeroing note the source prints beside a score ("α.α.", "μηδενισμός …"), without the score.
  const resultNote=f=>{
    // The decision is about the side whose printed name the source marked.
    const marked=f.source_text?.home?f.home:f.away;
    if(f.status==='void')return (f.administrative_status==='withdrawn'
      ?L(`Απόσυρση ${marked} · εκτός βαθμολογίας`,`${marked} withdrew · excluded from standings`)
      :L(`Αποβολή ${marked} · εκτός βαθμολογίας (άρθρο 11.1)`,`${marked} expelled · excluded from standings (Article 11.1)`))+
      (f.original_result?' · '+L('Αρχικό σκορ ','Original score ')+f.original_result.score.join('–'):'');
    if(f.administrative_status==='short_lineup')return L('BASEMENT SHOGUNS · δύο αθλητές','BASEMENT SHOGUNS · two players');
    const note=String(f.score_text||'').replace(/^\s*\d+\s*[-–:]\s*\d+\s*/,'').trim();
    return /α\s*[./]\s*α|μηδ|αντικανονικ/i.test(Pofepa.fold(note))?note:'';};
  function fixtureTable(rows,{showRound=true}={}){
    return table([...(showRound?[L('Αγωνιστική','Round')]:[]),L('Γηπεδούχος','Home team'),L('Σκορ','Score'),L('Φιλοξενούμενος','Away team'),L('Ημερομηνία / ορισμός','Date / deadline'),L('Πηγή','Source')],rows.map(f=>`<tr>${
      showRound?`<td>${E(f.round)}</td>`:''}<td class="player-cell">${cLink(f.clubs[0])}</td><td class="score">${
      fixtureScore(f)}${resultNote(f)?`<span class="meta">${E(resultNote(f))}</span>`:''}</td><td class="player-cell">${cLink(f.clubs[1])}</td><td>${
      f.date?datefmt(f.date):E(f.deadline)||'—'}<span class="meta">${E(f.schedule_note)}</span></td><td>${
      f.sheet_url?external(f.sheet_url,L('Φύλλο αγώνα','Match sheet')):sourceLink(f.source)}${
      f.page?'<span class="meta">'+(/\.pdf$/i.test(sources.get(f.source)?.url)?'PDF · '+f.page:L('Εικόνα','Image'))+'</span>':''}${
      f.rubbers?rubberDetails(f.rubbers):''}</td></tr>`).join(''));
  }
  function fixturesByRound(rows){
    const groups=Pofepa.fixtureRounds(rows);
    return `<p class="chart-note">${num(rows.length)} ${
      L('ομαδικές συναντήσεις · Ομαδοποίηση ανά αγωνιστική, με τη σειρά της πηγής.','team fixtures · Grouped by round, in source order.')}</p>`+
      paged(groups,items=>items.map((group,index)=>{
        const label=!group.label?L('Δεν αναφέρεται αγωνιστική','Round not specified'):/^PDF\b/i.test(group.label)?L('Δεν αναφέρεται αγωνιστική','Round not specified')+' · '+group.label:group.label;
        return `<section class="fixture-round" aria-labelledby="fixture-round-${
          index}"><div class="round-heading"><h2 id="fixture-round-${index}" tabindex="-1">${E(label)}</h2><span>${
          num(group.rows.length)} ${L('συναντήσεις','fixtures')}</span></div>${
          fixtureTable(group.rows,{showRound:false})}</section>`;
      }).join(''),'page',4,L('αγωνιστικές / φάσεις','rounds / stages'));
  }
  // Standings above a league's rounds (Pofepa.leagueStandings). Nothing is shown before a result.
  function leagueTable(s){
    if(s.kind!=='table')return '';
    const draws=s.counts.draws>0;
    const count=(n,el1,elN,en1,enN)=>num(n)+' '+(n===1?L(el1,en1):L(elN,enN));
    const signed=n=>(n>0?'+':n<0?'−':'')+num(Math.abs(n));
    const head=(el,en,title,cls='number')=>`<th scope="col" class="${cls}">${title?`<abbr title="${E(title)}">${E(L(el,en))}</abbr>`:E(L(el,en))}</th>`;
    const heads=head('Θέση','Pos.','','number')+head('Ομάδα','Team','','team-name')+
      head('Αγ.','P',L('Αγώνες','Played'))+head('Ν','W',L('Νίκες','Won'))+(draws?head('Ι','D',L('Ισοπαλίες','Drawn')):'')+head('Η','L',L('Ήττες','Lost'))+
      head('Π+','R+',L('Παιχνίδια υπέρ (ατομικοί αγώνες που κέρδισε η ομάδα)','Rubbers for (individual matches the team won)'),'number rubbers')+
      head('Π−','R−',L('Παιχνίδια κατά','Rubbers against'),'number rubbers')+head('Διαφ.','Diff.',L('Διαφορά παιχνιδιών','Rubber difference'))+
      (s.points?head('Βαθμ.','Pts',L('Βαθμοί','Points')):'');
    const body=group=>group.map(t=>`<tr><td class="number rank-num">${num(t.position)}</td><td class="team-name">${
      clubs.has(t.club)?link('team/'+t.club,t.name):E(t.name)}${
      t.forfeits?`<span class="meta">${count(t.forfeits,'ήττα με 0 βαθμούς','ήττες με 0 βαθμούς','0-point loss','0-point losses')}</span>`:''}</td><td class="number">${
      num(t.played)}</td><td class="number">${num(t.won)}</td>${draws?`<td class="number">${num(t.drawn)}</td>`:''}<td class="number">${
      num(t.lost)}</td><td class="number rubbers">${num(t.for)}</td><td class="number rubbers">${num(t.against)}</td><td class="number">${
      signed(t.diff)}</td>${s.points?`<td class="number"><strong>${num(t.points)}</strong></td>`:''}</tr>`).join('');
    const tables=s.groups.map((group,index)=>`<div class="standings-group">${
      s.groups.length>1?`<h3>${L('Όμιλος','Group')} ${num(index+1)}</h3>`:''}<div class="table-wrap"><table class="standings-table"><thead><tr>${
      heads}</tr></thead><tbody>${body(group)}</tbody></table></div></div>`).join('');
    return `<section class="league-standings" aria-labelledby="league-standings-title"><div class="section-title"><h2 id="league-standings-title">${
      L('Βαθμολογία','Standings')}</h2></div><div class="panel">${
      tables}</div></section>`;
  }
  // Individual records under a league's standings (Pofepa.leagueIndividuals), for a
  // competition whose match sheets name at least one athlete. The team is its own column on a wide
  // screen and a line under the athlete on a phone.
  const LEAGUE_INDIVIDUALS=20;
  function individualTable(rows){
    const s=Pofepa.leagueIndividuals(rows,{name:id=>players.get(id)?.name||id});
    if(!s.rows.length)return '';
    const head=(el,en,title)=>`<abbr title="${E(title)}">${E(L(el,en))}</abbr>`;
    return `<section class="league-individuals" aria-labelledby="league-individuals-title"><div class="section-title"><h2 id="league-individuals-title" tabindex="-1">${
      L('Ατομικές επιδόσεις','Individual records')}</h2></div><p class="chart-note">${num(s.sheets)} ${L('από','of')} ${
      plural(s.reported,'συνάντηση','συναντήσεις','fixture','fixtures')}</p>`+
      paged(s.rows,items=>table(['#',L('Αθλητής','Athlete'),L('Ομάδα','Team'),head('Ν','W',L('Νίκες','Wins')),head('Η','L',L('Ήττες','Losses')),head('%','%',L('Ποσοστό νικών','Win rate'))],
        items.map(r=>`<tr><td class="number rank-num">${num(r.position)}</td><td class="player-cell">${pLink(r.id)}<span class="meta">${cLink(r.club)}</span></td><td class="team-cell">${
          cLink(r.club)}</td><td class="number"><strong>${num(r.wins)}</strong></td><td class="number">${num(r.losses)}</td><td class="number">${
          percent(r.wins/r.played)}</td></tr>`).join(''),'individuals-table'),'ipage',LEAGUE_INDIVIDUALS,L('αθλητές','athletes'))+'</section>';
  }
  function cupDraw(e,rows){
    const draw=db.cup_draws?.[e.id];
    if(!draw)return historicalCup(rows);
    return `<section class="cup-draw" aria-labelledby="cup-draw-title"><div class="section-title"><h2 id="cup-draw-title">${
      L('Ταμπλό κυπέλλου','Cup draw')}</h2></div><p class="chart-note">${
      L('Η αρχική κλήρωση, με τις προκρίσεις, τα BYE και τον τελικό όπως δημοσιεύθηκαν. Μετακινηθείτε οριζόντια για να ακολουθήσετε την πορεία κάθε ομάδας.','The original draw, with advancement, byes and the final as published. Scroll horizontally to follow each team’s path.')}</p>`+
      draw.pages.map((page,index)=>`<figure class="panel draw-page"><figcaption class="draw-toolbar"><strong>${
        L('Ταμπλό','Draw')} ${num(index+1)} / ${
        num(draw.pages.length)}</strong><div class="draw-controls"><label for="draw-zoom-${index}">${
        L('Προβολή','View')}</label><select id="draw-zoom-${index}" data-draw-zoom="${index}"><option value="fit">${
        L('Προσαρμογή πλάτους','Fit width')}</option><option value="1.4" selected>${
        L('Ανάγνωση','Reading size')}</option><option value="2">${
        L('Μεγέθυνση','Enlarge')}</option></select><button class="button secondary" data-draw-end="${index}">${
        L('Κύλιση δεξιά →','Scroll right →')}</button>${
        sourceLink(page.source)}</div></figcaption><div class="draw-viewport" id="draw-viewport-${
        index}" tabindex="0" role="region" aria-label="${
        L('Ταμπλό κυπέλλου, οριζόντια κύλιση','Cup draw, horizontally scrollable')} ${
        index+1}"><div class="draw-canvas" id="draw-canvas-${index}" data-width="${page.width}" style="width:${
        Math.round(page.width*1.4)}px"><img id="draw-image-${index}" class="draw-image" width="${page.width}" height="${
        page.height}" src="data:image/svg+xml,${E(encodeURIComponent(page.svg))}" alt="${E(eventTitle(e))} · ${
        E(e.season)} · ${L('πρωτότυπο ταμπλό, σελίδα','original draw, page')} ${page.page}" ${
        index?'loading="lazy"':''}>${
        (page.links||[]).map((link,li)=>`<a class="draw-link" href="${
          E(link.url)}" target="_blank" rel="noopener noreferrer" style="left:${link.bbox[0]/page.width*100}%;top:${
          link.bbox[1]/page.height*100}%;width:${(link.bbox[2]-link.bbox[0])/page.width*100}%;height:${
          (link.bbox[3]-link.bbox[1])/page.height*100}%" aria-label="${L('Φύλλο αγώνα','Match sheet')} ${li+1}" title="${
          L('Άνοιγμα φύλλου αγώνα','Open match sheet')}"></a>`).join('')}</div></div></figure>`).join('')+
      `</section><details class="panel panel-pad cup-results"><summary>${
        L('Αποτελέσματα συναντήσεων','Match results')} (${num(rows.length)})</summary>${
        rows.length?fixtureTable(rows,{showRound:false}):empty(L('Δεν έχουν δημοσιευθεί αποτελέσματα.','No results published yet.'))}</details>`;
  }
  function historicalCup(rows){
    const bracket=Pofepa.cupBracket(rows),rounds=bracket.rounds;
    const height=Math.max(1,...rounds.map(r=>r.matches.length))*116+70,positions=new Map();
    rounds.forEach((r,col)=>r.matches.forEach((m,i)=>positions.set(m.fixture.id,{x:col*292+16,y:54+(i+.5)*(height-70)/r.matches.length-46})));
    let edges=rounds.flatMap(r=>r.matches.flatMap(m=>m.feeders.map((id,slot)=>{
      const a=positions.get(id),b=positions.get(m.fixture.id);if(!a||!b)return '';
      const x=a.x+244,y=a.y+46,end=b.y+23+slot*44;
      return `<path d="M${x} ${y} H${x+16} V${end} H${b.x}"/>`;
    }))).join('');
    if(bracket.champion){
      const final=rounds.at(-1)?.matches.find(m=>m.winner===bracket.champion),p=final&&positions.get(final.fixture.id);
      if(p)edges+=`<path d="M${p.x+244} ${p.y+46} H${rounds.length*292+16}"/>`;
    }
    const champion=bracket.champion?`<section class="cup-champion" style="left:${rounds.length*292+16}px;top:${
      height/2-20}px"><h3>${L('Κυπελλούχος','Cup winner')}</h3>${cLink(bracket.champion)}</section>`:'';
    const board=rounds.length?`<section class="panel" aria-labelledby="cup-draw-title"><div class="draw-toolbar"><h2 id="cup-draw-title">${
      L('Ταμπλό κυπέλλου','Cup draw')}</h2><span class="chart-note">${
      L('Προκρίσεις από τα δημοσιευμένα αποτελέσματα. Οριζόντια κύλιση →','Advancement from published results. Scroll horizontally →')}</span></div><div class="draw-viewport" tabindex="0" role="region" aria-label="${
      L('Γύροι κυπέλλου','Cup rounds')}"><div class="knockout-board" style="width:${
      (rounds.length+(bracket.champion?1:0))*292+16}px;height:${
      height}px"><svg class="knockout-lines" width="100%" height="100%" aria-hidden="true">${edges}</svg>${
      rounds.map((round,col)=>`<section aria-label="${E(round.label)}"><h3 class="knockout-round" style="left:${
        col*292+16}px">${E(round.label)}</h3>${
        round.matches.map(m=>{
          const f=m.fixture,p=positions.get(f.id);
          return `<article class="knockout-match" style="left:${p.x}px;top:${p.y}px" aria-label="${
            E(f.home+' / '+f.away)}">${
            f.clubs.map((id,i)=>`<div class="knockout-team ${m.winner===id?'winner':''}"><span>${
              cLink(id)}</span><strong>${f.score?f.score[i]:'—'}</strong></div>`).join('')}<span class="knockout-source">${
            m.bye?'BYE · ':''}${
            f.sheet_url?external(f.sheet_url,L('Φύλλο αγώνα','Match sheet')):sourceLink(f.source)}</span></article>`;
        }).join('')}</section>`).join('')}${champion}</div></div></section>`:'';
    const stages=(items,label)=>items.length?`<section class="panel"><div class="round-heading"><h2>${label}</h2></div>${
      items.map(g=>`<h3 class="cup-stage">${E(g.label)}</h3>${fixtureTable(g.rows,{showRound:false})}`).join('')}</section>`:'';
    return board+stages(bracket.placement,L('Αγώνες κατάταξης','Placement matches'))+stages(bracket.groups,L('Φάση ομίλων','Group stage'));
  }
  function rubberDetails(rows){
    return `<details><summary>${L('Επιμέρους αγώνες','Individual results')} (${rows.length})</summary>${
      rows.map(r=>`<p>${
        r.status==='walkover'?E(r.names.join(' / '))+' ('+L('άνευ αγώνα','walkover')+')':r.kind==='singles'?r.players.map(pLink).join(' / '):E((r.home||r.names||[]).join(' / '))+' — '+E((r.away||[]).join(' / '))+' ('+L('διπλό','doubles')+')'} <b>${
        r.score.join('–')}</b></p>`).join('')}</details>`;
  }
  function matchSheetCoverage(){
    const c=db.coverage.match_sheets;if(!c)return '';
    const rows=[...c.reviews].sort((a,b)=>b.date.localeCompare(a.date));
    return `<section class="panel panel-pad"><h2>${
      L('Φύλλα αγώνων · πρόοδος εισαγωγής','Match sheets · import progress')}</h2>
      <p>${num(c.reviewed)} / ${num(c.linked)} ${
      L('συνδεδεμένα φύλλα ελέγχθηκαν, με προτεραιότητα στα νεότερα.','linked sheets reviewed, prioritising the newest.')}</p>
      <p>${num(c.imported_sheets??c.reviews.length)} ${L('φύλλα εισήχθησαν','sheets imported')} · ${num(c.held||0)} ${
      L('χρειάζονται διευκρίνιση','need clarification')} · ${num(c.pending)} ${
      L('δεν έχουν ακόμη ελεγχθεί','not yet reviewed')}</p>
      <p>${num(c.imported)} ${L('νέοι ατομικοί αγώνες','new singles matches')} · ${num(c.corroborated)} ${
      L('επιβεβαιωμένοι υπάρχοντες','existing results confirmed')} · ${num(c.excluded_walkovers)} ${
      L('άνευ αγώνα εξαιρέθηκαν','walkovers excluded')}</p>
      ${
      c.unavailable?`<p>${num(c.unavailable)} ${
        L('φύλλα δεν είναι διαθέσιμα στον διακομιστή της πηγής','sheets are unavailable on the source server')}</p>`:''}
      ${
      Object.entries(c.seasons||{}).slice(0,2).map(([season,s])=>`<p><strong>${E(season)}</strong>: ${
        num(s.reviewed)} / ${num(s.linked)} ${L('ελεγμένα','reviewed')} · ${num(s.accepted)} ${
        L('εισήχθησαν','imported')} · ${num(s.held)} ${L('χρειάζονται διευκρίνιση','need clarification')} · ${
        num(s.pending)} ${L('σε αναμονή ελέγχου','awaiting review')}${
        s.unavailable?` · ${num(s.unavailable)} ${L('μη διαθέσιμα','unavailable')}`:''}</p>`).join('')}
      ${
      c.excluded_team_walkovers?`<p>${num(c.excluded_team_walkovers)} ${
        L('ομαδικοί αγώνες δεν διεξήχθησαν · χωρίς προσθήκη ατομικών αποτελεσμάτων','team fixtures were not played · no individual results added')}</p>`:''}
      <p>${
      L('Οι χειρόγραφες ταυτότητες ελέγχονται με τον ΔΑΙ, το όνομα, την ομάδα και τις προηγούμενες πηγές. Οι κατατάξεις παραμένουν όπως δημοσιεύονται στους επίσημους πίνακες.','Handwritten identities are checked against registration numbers, names, teams and previous sources. Rankings remain as published in the official lists.')}</p>
      ${
      c.issues?.length?`<details><summary>${L('Φύλλα που χρειάζονται διευκρίνιση','Sheets needing clarification')} (${
        c.issues.length})</summary>${
        table([L('Φύλλο αγώνα','Match sheet'),L('Εκκρεμότητα','Outstanding issue')],c.issues.map(r=>`<tr><td>${
          external(r.url,decodeURIComponent(r.url.split('/').at(-1)))}</td><td>${
          E(L(r.details_el||r.details,r.details))}</td></tr>`).join(''))}</details>`:''}
      </section><div class="section-title"><h3 id="about-sheet-list" tabindex="-1">${
      L('Ελεγμένα φύλλα αγώνων','Reviewed match sheets')}</h3></div>`+
      paged(rows,rs=>table([L('Ημερομηνία','Date'),L('Φύλλο αγώνα','Match sheet'),L('Νέοι αγώνες','New matches'),L('Ήδη στο αρχείο','Already archived')],rs.map(r=>`<tr><td>${
        datefmt(r.date)}</td><td>${external(r.url,fileName(r.url))}</td><td>${r.imported||0}</td><td>${
        r.corroborated||0}</td></tr>`).join('')),'sheetpage',ABOUT_PAGE_SIZE,L('φύλλα','sheets'));
  }
  function documentReviews(){
    const rows=db.coverage.document_reviews||[];
    const labels={
      results_imported:L('Εισήχθησαν αποτελέσματα','Results imported'),standings_only:L('Μόνο βαθμολογίες ομάδων','Team standings only'),no_reported_results:L('Δεν δημοσιεύονται σκορ','No reported scores'),source_conflict:L('Αντιφατικές ονομασίες στην πηγή','Conflicting team labels in source')
    };
    return `<div class="section-title"><h2 id="about-documents" tabindex="-1">${
      L('Έλεγχος PDF και εικόνων','PDF and image review')}</h2></div><p class="muted">${num(rows.length)} ${
      L('αρχεία ελέγχθηκαν. Τα ομαδικά σκορ δεν προσμετρώνται ως ατομικοί αγώνες. Οι εικόνες βαθμολογίας δεν δίνουν αποτελέσματα συγκεκριμένων συναντήσεων.','documents reviewed. Team scores do not count as singles matches. Standings images do not provide individual fixture results.')}</p>`+
      paged(rows,rs=>table([L('Πηγή','Source'),L('Περίοδος','Season'),L('Αποτελέσματα','Results'),L('Έλεγχος','Review')],rs.map(r=>`<tr><td>${
        external(r.url,fileName(r.url))}</td><td>${E(r.season)}</td><td>${num(r.fixtures||0)}</td><td>${
        E(labels[r.review_status]||r.review_status)}${
        r.review_issues?.length?'<span class="meta">'+r.review_issues.length+' '+L('σκορ εξαιρέθηκαν','scores omitted')+'</span>':''}</td></tr>`).join('')),'docpage',ABOUT_PAGE_SIZE,L('αρχεία','documents'));
    }
  // A team page drops the team column; a list of one category drops the category column.
  function rankingTable(rows,{team=true,category=true,rankLabel='#'}={}){
    return table([rankLabel,L('Αθλητής','Player'),...(team?[L('Ομάδα στην πηγή','Team in source')]:[]),L('Βαθμοί','Points'),...(category?[L('Κατηγορία','Category')]:[])],rows.map(r=>`<tr><td class="rank-num ${
      r[1]!==null&&r[1]<=3?'rank-top':''}">${
      r[1]??'—'}</td><td class="player-cell">${
      pLink(r[0])}<span class="meta">${
      players.get(r[0]).registration?L('ΔΑΙ','ID')+' '+E(players.get(r[0]).registration):L('Χωρίς ΔΑΙ στην πηγή','No source registration')}</span></td>${
      team?`<td class="team-cell">${cLink(r[3])}</td>`:''}<td class="number"><b>${num(r[2],3)}</b></td>${
      category?`<td><span class="badge neutral">${E(r[4])}</span></td>`:''}</tr>`).join(''));
  }
  // Home leads with the latest national ranking. Lists offered are those the
  // newest national month publishes; the previous month is optional context.
  const HOME_LISTS=['ΓΕΝΙΚΟΣ','BET 40-49','BET 50-59','ANE 18-39','ΓΥΝΑΙΚΩΝ'];
  const nationalSnapshot=(list,period)=>db.snapshots.find(s=>s.region==='national'&&s.period===period&&s.list===list);
  const homeLists=()=>HOME_LISTS.filter(list=>nationalSnapshot(list,latestPeriod));
  function homeList(params){const lists=homeLists(),wanted=params.get('list');return lists.includes(wanted)?wanted:lists[0];}
  // The nearest earlier month with the same national list: summer months and
  // pre-2026 national tables are absent, so this is not simply the prior period.
  function previousSnapshot(list){
    return db.snapshots.filter(s=>s.region==='national'&&s.list===list&&s.period<latestPeriod).sort((a,b)=>a.period<b.period?-1:1).at(-1);
  }
  const homeListLabel=list=>list==='ΓΕΝΙΚΟΣ'?L('Γενική','Overall'):list==='ΓΥΝΑΙΚΩΝ'?L('Γυναίκες','Women'):listName(list);
  const rankingsParams=list=>list==='ΓΕΝΙΚΟΣ'?{class:'GENERAL'}:list==='ΓΥΝΑΙΚΩΝ'?{class:'WOMEN'}:{class:list.slice(0,3),age:list.slice(4)};
  const byPosition=(a,b)=>(a[1]??Infinity)-(b[1]??Infinity);
  function movement(position,previous,inPrevious){
    if(!inPrevious)return `<span class="move new">${L('νέος','new')}</span>`;
    if(position==null||previous==null)return '<span class="move same">—</span>';
    const d=previous-position;
    if(!d)return `<span class="move same" aria-hidden="true">=</span><span class="sr-only">${L('Ίδια θέση','No change')}</span>`;
    return `<span class="move ${d>0?'up':'down'}" aria-hidden="true">${d>0?'▲':'▼'} ${Math.abs(d)}</span><span class="sr-only">${
      d>0?L('Άνοδος','Up'):L('Πτώση','Down')} ${Math.abs(d)}</span>`;
  }
  function homeRanking(list,latest,previous){
    const rows=[...latest.rows].sort(byPosition),top=rows.slice(0,10),prevRows=previous?.rows?new Map(previous.rows.map(r=>[r[0],r])):null;
    // The bars span the gap between the first and the tenth: from zero the ten would look alike.
    const most=Math.max(...top.map(r=>r[2]||0),1),least=Math.min(...top.map(r=>r[2]||0)),bar=v=>most>least?Math.round(20+80*((v||0)-least)/(most-least)):100,short=p=>new Intl.DateTimeFormat(lang==='el'?'el-GR':'en-GB',{month:'short',timeZone:'UTC'}).format(new Date(p+'-01T12:00:00Z'));
    const heads=['#',L('Αθλητής','Player'),L('Βαθμοί','Points'),...(prevRows?[E(short(previous.period)+' → '+short(latest.period))]:[]),L('Νίκες–ήττες','Won–lost')];
    return `<section class="panel lead-ranking" aria-labelledby="home-ranking-title"><h2 id="home-ranking-title" class="sr-only">${
      E(listName(list))}</h2>`+table(heads,top.map(r=>{const s=statsByPlayer.get(r[0]),p=players.get(r[0]);
      return `<tr><td class="rank-num ${r[1]!==null&&r[1]<=3?'rank-top':''}">${r[1]??'—'}</td><td class="player-cell">${
        pLink(r[0])}<span class="meta">${cLink(r[3])}${p.registration?' · '+L('ΔΑΙ','ID')+' '+E(p.registration):''}</span></td><td class="points-cell"><span class="pts-bar" aria-hidden="true"><i style="width:${
        bar(r[2])}%"></i></span><b>${num(r[2],3)}</b></td>${
        prevRows?`<td>${movement(r[1],prevRows.get(r[0])?.[1],prevRows.has(r[0]))}</td>`:''}<td class="number muted">${
        s?.played?num(s.wins)+'–'+num(s.losses):'—'}</td></tr>`;}).join(''))+`<a class="panel-foot" href="${
      E(href('rankings',rankingsParams(list)))}">${L('Ολόκληρος ο πίνακας','The full table')} · ${num(rows.length)} ${L('αθλητές','players')} →</a></section>`;
  }
  // Points gained between the two published months: a bottom-of-table player
  // can climb hundreds of places on a few points, so places would mislead.
  function homeGainers(latest,previous){
    if(!previous?.rows)return '';
    const before=new Map(previous.rows.map(r=>[r[0],r]));
    const gains=latest.rows.filter(r=>before.has(r[0])&&r[2]!=null&&before.get(r[0])[2]!=null).map(r=>[r,r[2]-before.get(r[0])[2]]).filter(([,g])=>g>0).sort((a,b)=>b[1]-a[1]).slice(0,4);
    if(!gains.length)return '';
    return `<section class="panel tile" aria-labelledby="home-gainers"><h2 id="home-gainers">${
      L('Οι περισσότεροι νέοι βαθμοί','Most points gained')}</h2><p class="muted">${E(month(previous.period))} → ${E(month(latest.period))}</p><ol class="tile-list">${
      gains.map(([r,g])=>`<li><span class="gain">+${num(g,3)}</span><span class="grow">${pLink(r[0])}<span class="meta">${
        L('Θέση','Position')} ${before.get(r[0])[1]??'—'} → ${r[1]??'—'}</span></span></li>`).join('')}</ol></section>`;
  }
  // The last thirteen calendar months up to the newest result; the newest month is partial.
  function homeMonths(){
    const counts=new Map(db.matches_by_month||[]),last=db.coverage.match_date_max?.slice(0,7);
    if(!last||!counts.size)return '';
    const months=[];let [y,m]=last.split('-').map(Number);
    for(let i=0;i<13;i++){months.unshift(`${y}-${String(m).padStart(2,'0')}`);if(--m===0){m=12;y--;}}
    const most=Math.max(...months.map(k=>counts.get(k)||0),1),peak=months.reduce((a,b)=>(counts.get(b)||0)>(counts.get(a)||0)?b:a);
    // Every third month is named, counting back from the newest: single letters cannot tell June from July.
    const label=(k,i)=>(months.length-1-i)%3?'':new Intl.DateTimeFormat(lang==='el'?'el-GR':'en-GB',{month:'short',timeZone:'UTC'}).format(new Date(k+'-01T12:00:00Z'));
    return `<section class="panel tile tile-dark" aria-labelledby="home-months"><h2 id="home-months">${
      L('Αγώνες ανά μήνα','Matches per month')}</h2><p>${E(month(months[0]))} – ${E(month(last))}</p><div class="month-bars" role="img" aria-label="${
      E(L('Κορυφή','Peak')+': '+num(counts.get(peak)||0)+' '+L('αγώνες','matches')+', '+month(peak))}">${
      months.map((k,i)=>`<span class="${k===last?'partial':''}" title="${E(month(k)+': '+num(counts.get(k)||0))}"><i style="height:${
        Math.round((counts.get(k)||0)/most*100)}%"></i><small>${E(label(k,i))}</small></span>`).join('')}</div><p class="tile-note">${
      L('Ο τελευταίος μήνας έχει αποτελέσματα έως','The last month has results through')} ${datefmt(db.coverage.match_date_max)}.</p></section>`;
  }
  function homeRegions(season){
    const counts=new Map();
    for(const e of db.events)if(e.season===season){const r=e.competition_region||'unspecified';counts.set(r,(counts.get(r)||0)+1);}
    if(!counts.size)return '';
    const rows=[...counts].sort((a,b)=>b[1]-a[1]),shown=rows.slice(0,5),rest=rows.slice(5).reduce((n,[,c])=>n+c,0),most=shown[0][1];
    const name=r=>r==='nationwide'?regionName('national'):competitionRegionName(r);
    const line=(label,count,url)=>`<li><span class="grow">${url?`<a href="${E(url)}">${E(label)}</a>`:E(label)}</span><span class="pts-bar warm" aria-hidden="true"><i style="width:${
      Math.round(count/most*100)}%"></i></span><b class="mono">${num(count)}</b></li>`;
    return `<section class="panel tile" aria-labelledby="home-regions"><h2 id="home-regions">${
      L('Διοργανώσεις ανά περιοχή','Competitions by region')}</h2><p class="muted">${
      E(L('Αγωνιστική περίοδος '+season.replace('-','–'),season.replace('-','–')+' season'))}</p><ol class="tile-list">${
      shown.map(([r,c])=>line(name(r),c,href('events',{region:r,season}))).join('')}${
      rest?line(L('Υπόλοιπες περιοχές','Other regions'),rest):''}</ol></section>`;
  }
  const explore=createExplore();
  function home(){
    const list=homeList(current.params),latest=nationalSnapshot(list,latestPeriod),previous=previousSnapshot(list);
    // The newest season present in the data, so the panel follows each new season.
    const currentSeason=db.events.filter(e=>e.kind==='singles'&&e.region==='national').map(e=>e.season).sort().at(-1)||'';
    return `<div class="home-head"><div><div class="eyebrow">${
      L('ΠΑΝΕΛΛΑΔΙΚΗ ΚΑΤΑΤΑΞΗ','NATIONAL RANKING')} · ${E(month(latestPeriod))}</div><h1>${
      L('Ποιος είναι στην κορυφή','Who is on top')}</h1><p>${num(db.coverage.matches)} ${L('αγώνες','matches')} · ${
      num(db.players.filter(p=>!p.provisional).length)} ${L('αθλητές','players')} · ${num(db.coverage.events)} ${L('διοργανώσεις','competitions')} · ${
      num(db.coverage.ranking_periods.length)} ${L('μήνες κατάταξης','ranking months')}</p></div><form id="home-search" class="home-search" role="search" aria-label="${L('Αθλητές','Players')}"><input name="q" type="search" aria-label="${
      L('Αναζήτηση αθλητή','Search players')}" placeholder="${
      L('Όνομα αθλητή ή αριθμός ΔΑΙ…','Player name or registration number…')}" required><button class="primary">${
      L('Αναζήτηση','Search')}</button></form></div>${homeMe()}${explore.nav()}<nav class="chips home-tabs" aria-label="${L('Κατηγορία κατάταξης','Ranking list')}">${
      homeLists().map(l=>`<a href="${E(href('home',l===homeLists()[0]?{}:{list:l}))}" class="${l===list?'active':''}" ${
        l===list?'aria-current="page"':''}>${E(homeListLabel(l))}</a>`).join('')}</nav><div class="home-board">${
      latest?.rows?homeRanking(list,latest,previous):empty()}<div class="home-tiles">${homeFollowing()}${homeLatest()}${
      latest?.rows?homeGainers(latest,previous):''}${homeMonths()}${homeRegions(currentSeason)}</div></div><section class="panel home-card"><div class="card-head"><h2>${
      L('Πρόσφατα αποτελέσματα στο αρχείο','Latest archived results')}</h2>${
      link('matches',L('Όλοι οι αγώνες','All matches'))}</div>${
      matchTable(db.matches.slice(0,6))}</section><p class="chart-note">${L('Έλεγχος πηγών','Sources checked')}: ${
      datefmt(db.coverage.as_of)} · ${L('Ατομικά αποτελέσματα έως','Singles results through')}: ${
      datefmt(db.coverage.match_date_max)}</p>`;
  }
  function rankings(){
    const region=param('region','national');const periods=[...new Set(db.snapshots.filter(s=>s.region===region).map(s=>s.period))].sort().reverse();
    const period=periods.includes(param('period'))?param('period'):periods[0];
    const kind=param('class','BET');const relevant=db.snapshots.filter(s=>s.region===region&&s.period===period);
    const ages=relevant.filter(s=>s.list.startsWith(kind+' ')).map(s=>s.list.slice(4));
    const age=ages.includes(param('age'))?param('age'):ages.includes('40-49')?'40-49':ages[0];
    const list=rankingList(kind,age);
    const snap=relevant.find(s=>s.list===list);
    const rows=(snap?.rows||[]).filter(r=>search(players.get(r[0]).name+' '+players.get(r[0]).registration+' '+(clubs.get(r[3])?.name||''),param('q'))).sort((a,b)=>(a[1]??Infinity)-(b[1]??Infinity));
    return pageHead(L('Κατατάξεις ανά ηλικία & περιοχή','Rankings by age & region'))+
      `<div class="toolbar">${
        select('region',L('Περιοχή','Region'),['national','south','north'].map(r=>[r,regionName(r)]),region)}${
        select('class',L('Αγωνιστική κατηγορία','Player division'),['BET','ANE','WOMEN','GENERAL',...Object.keys(allAges)].map(t=>[t,typeName(t)]),kind)}${
        ages.length?select('age',L('Ηλικιακή κατηγορία','Age bracket'),ages.map(a=>[a,a]),age):''}${
        select('period',L('Μήνας πηγής','Source month'),periods.map(p=>[p,month(p)]),period)}${
        field('q',L('Αναζήτηση','Search'),param('q'),L('Όνομα, ΔΑΙ ή ομάδα','Name, ID or team'))}</div>`+

      (snap?`<div class="section-title"><h2>${E(listName(snap.list))}</h2>${
        sourceLink(snap.source)}</div><p class="chart-note">${E(regionName(region))} · ${month(period)} · ${
        L('Θέση εντός του επιλεγμένου πίνακα. Δεν υπολογίζεται ξανά μετά την αναζήτηση.','Rank within this list. Search does not renumber positions.')}</p>`+paged(rows,r=>rankingTable(r,{category:new Set(snap.rows.map(x=>x[4])).size>1})):empty());
  }
  function playerList(){
    const q=param('q'),category=param('category'),sort=param('sort','points'),snapshot=rosterSnapshot(category),ranks=new Map((snapshot?.rows||[]).map(r=>[r[0],r]));
    // Browsing lists the athletes tied to a registration or a reviewed historical identity; a name
    // from an old sheet that is tied to neither is found by searching for it.
    let rows=db.players.filter(p=>(q.trim()||!p.provisional)&&search([p.name,p.aliases.join(' '),p.registration,clubs.get(p.club)?.name].join(' '),q)&&(!category||p.category===category));
    const byName=(a,b)=>a.name.localeCompare(b.name,'el');
    rows.sort((a,b)=>sort==='name'?byName(a,b):sort==='wins'?statsByPlayer.get(b.id).wins-statsByPlayer.get(a.id).wins||byName(a,b):sort==='played'?statsByPlayer.get(b.id).played-statsByPlayer.get(a.id).played||byName(a,b):(ranks.get(a.id)?.[1]??Infinity)-(ranks.get(b.id)?.[1]??Infinity)||statsByPlayer.get(b.id).played-statsByPlayer.get(a.id).played||byName(a,b));
    return pageHead(L('Αθλητές','Players'),L('Βρες τον αθλητή και εξερεύνησε τη διαδρομή του.','Find a player and explore their record.'))+
      `<div class="panel panel-pad athlete-search"><div class="toolbar">${
        field('q',L('Αναζήτηση αθλητή','Search players'),q,L('Όνομα, ΔΑΙ ή ομάδα','Name, ID or team'))}${
        select('category',L('Κατηγορία','Category'),[['',L('Όλοι οι αθλητές','All players')],...[...new Set(db.players.map(p=>p.category).filter(Boolean))].sort().map(c=>[c,c])],category)}${
        select('sort',L('Ταξινόμηση','Sort by'),[['points',L('Θέση κατάταξης','Ranking position')],['played',L('Περισσότεροι αγώνες','Most matches')],['wins',L('Περισσότερες νίκες','Most wins')],['name',L('Αλφαβητικά','Alphabetical')]],sort)}</div></div>`+
      `<div class="section-title wraps"><h2>${L('Λίστα αθλητών','Player list')}</h2><span class="chart-note">${
        snapshot?E(listName(snapshot.list))+' · '+month(snapshot.period):''}</span></div>`+
      paged(rows,rs=>`<div class="athlete-directory"><div class="athlete-list-head" aria-hidden="true"><span>#</span><span></span><span>${
        L('Αθλητής','Player')}</span><span>${L('Βαθμοί','Points')}</span><span>${
        L('Νίκες–Ήττες','Wins–Losses')}</span></div>${
        rs.map(p=>{
          const st=statsByPlayer.get(p.id),rank=ranks.get(p.id);
          return `<a class="athlete-row" href="#player/${E(p.id)}"><span class="athlete-rank">${
            rank?.[1]??'—'}</span><span class="athlete-avatar" aria-hidden="true">${
            E(p.name.split(' ').slice(0,2).map(n=>n[0]).join(''))}</span><span class="athlete-name"><strong>${
            E(p.name)}</strong><span>${E(clubs.get(p.club)?.name||'—')}${p.registration?' · ΔΑΙ '+E(p.registration):''}${
            p.provisional?' · '+L('Προσωρινή ταυτότητα','Provisional identity'):''}</span></span><span class="athlete-points"><strong>${
            num(rank?.[2],3)}</strong><small>${
            E(p.category)||'—'}</small></span><span class="athlete-record" aria-label="${num(st.played)} ${
            L('αγώνες','matches')}, ${num(st.wins)} ${L('νίκες','wins')}, ${num(st.losses)} ${L('ήττες','losses')}">${
            st.played?`<span><b class="won">${num(st.wins)}</b> – <b class="lost">${
              num(st.losses)}</b></span><span class="record-bar"><i style="width:${st.winRate*100}%"></i></span><small>${
              percent(st.winRate)} · ${num(st.played)} ${L('αγ.','played')}</small>`:`<small>${
              L('Χωρίς αγώνες','No matches')}</small>`}</span></a>`;
        }).join('')}</div>`,'page',50,L('αθλητές','players'));
  }
  function combinedRankingHistory(id){
    const history=playerHistories.get(id)||db.snapshots.flatMap(s=>(s.rows||[]).filter(r=>r[0]===id).map(row=>({...s,row})));
    return [...new Map(history.filter(h=>h.list==='ΓΕΝΙΚΟΣ').map(h=>[JSON.stringify([h.period,h.row[2]]),h])).values()].sort((a,b)=>a.period.localeCompare(b.period));
  }
  // The athlete chart's points, each with what it shows when chosen: the readout
  // line (points, change from the point before, how many matches) and the list of
  // the athlete's matches that came in the same workbook as that ranking list
  // (PofepaAthleteStats.rankingPoints). A point stands for every general list of
  // its month that prints the same points, so it takes the sources and regions of
  // them all. rankChosen is the point the reader chose: it stays chosen while the
  // same page is drawn again (width, season, paging, language) and still shows it.
  let rankPointDetails=[],rankChosen=null;
  const rankEntry=()=>window.history?.state?.entry||'';
  function rankingPointDetails(id,rows){
    const history=playerHistories.get(id)||db.snapshots.flatMap(s=>(s.rows||[]).filter(r=>r[0]===id).map(row=>({...s,row})));
    const key=h=>JSON.stringify([h.period,h.row[2]]),sources=new Map(),regions=new Map();
    const add=(map,h,value)=>{if(value==null||value==='')return;if(!map.has(key(h)))map.set(key(h),new Set());map.get(key(h)).add(value);};
    for(const h of history)if(h.list==='ΓΕΝΙΚΟΣ'){add(sources,h,h.source);add(regions,h,h.region);}
    const points=PofepaAthleteStats.rankingPoints(rows.map(h=>({period:h.period,points:h.row[2],regions:[...(regions.get(key(h))||[])].sort(),
      sources:[...(sources.get(key(h))||[])].sort()})),matchesByPlayer.get(id)||[],id);
    // The month a change is measured from is named only when it is not the month before.
    const monthBefore=period=>new Date(Date.UTC(+period.slice(0,4),+period.slice(5,7)-2,1)).toISOString().slice(0,7);
    return new Map(rows.map((h,i)=>{const d=points[i],n=d.matches.length;
      const change=d.change===null?'':` · <span class="${d.change>0?'gain':d.change<0?'loss':'rank-level'}">${d.change>0?'+':d.change<0?'−':'±'}${
        num(Math.abs(d.change),3)}</span>${d.previous.period===monthBefore(d.period)?'':` <small>${L('από','since')} ${E(month(d.previous.period))}</small>`}`;
      const readout=`${E(month(d.period))}: ${num(d.points,3)} ${L('βαθμοί','points')}${change}${n?` · ${num(n)} ${
        L(n===1?'αγώνας':'αγώνες',n===1?'match':'matches')} <b class="won">${num(d.wins)}</b>–<b class="lost">${num(d.losses)}</b>`:''}`;
      const heading=`${num(n)} ${L(n===1?'αγώνας':'αγώνες',n===1?'match':'matches')} · ${month(d.period)}`;
      const matches=n?`<p class="rank-month-head">${E(heading)}</p><ul class="rank-month-list" aria-label="${E(heading)}">${d.matches.map(r=>`<li><span class="rank-month-result ${
        r.won?'won':'lost'}" aria-hidden="true">${r.won?L('Ν','W'):L('Η','L')}</span><span class="sr-only">${r.won?L('Νίκη','Win'):L('Ήττα','Loss')} </span>${
        players.has(r.opponent)?pLink(r.opponent):`<span>${E(r.match.names[r.match.p1===id?1:0]||r.opponent)}</span>`}<b>${r.score.join('–')}</b></li>`).join('')}</ul>`:'';
      return [h,{readout,matches,player:id,key:key(h)}];}));
  }
  // One athlete's general-ranking points, or with `series` ([{rows,name}], the head
  // to head) several athletes on shared axes. Each line then has its own marker
  // and dash, not only its own colour, and a legend names it. The points stay in
  // one date-ordered list whose labels name the athlete, so the arrow keys step
  // through time across both lines.
  function historyChart(history,{series,title,player}={}){
    const lines=(series||[{rows:history}]).map((s,i)=>({...s,i,rows:s.rows.filter(h=>Number.isFinite(h.row[2]))})),pair=lines.length>1;
    const rows=pair?lines.flatMap(s=>s.rows.map(h=>({...h,line:s.i}))).sort((a,b)=>a.period.localeCompare(b.period)||a.line-b.line):lines[0].rows;
    const range=['all','1y','6m','3m'].includes(param('range'))?param('range'):'all';
    const controls=`<div class="ranking-ranges" role="group" aria-label="${L('Διάστημα γραφήματος','Chart range')}">${
      [['all',L('Όλα','All')],['1y',L('1Ε','1Y')],['6m',L('6Μ','6M')],['3m',L('3Μ','3M')]].map(([value,label])=>`<button type="button" id="chart-range-${
        value}" data-chart-range="${value}" aria-pressed="${range===value}" class="${range===value?'active':''}">${
        label}</button>`).join('')}</div>`;
    const heading=`<div class="ranking-chart-head"><h2 id="athlete-rankings" tabindex="-1">${
      title||L('Βαθμοί κατάταξης στο χρόνο','Ranking points over time')}</h2>${controls}</div>`;
    if(!rows.length)return heading+empty(L('Δεν υπάρχει ιστορικό βαθμών.','No ranking points history.'));
    const time=h=>Date.parse(h.period+'-01T00:00:00Z'),last=Math.max(...rows.map(time)),cutoff=new Date(last);
    if(range!=='all')cutoff.setUTCMonth(cutoff.getUTCMonth()-({ '1y':12,'6m':6,'3m':3 }[range]));
    const shown=rows.filter(h=>range==='all'||time(h)>=cutoff.getTime());
    const details=pair||!player?null:rankingPointDetails(player,rows);
    let active=shown.length-1;
    if(details){rankPointDetails=shown.map(h=>details.get(h));
      if(rankChosen&&(rankChosen.player!==player||rankChosen.entry!==rankEntry()))rankChosen=null;
      const kept=rankChosen?rankPointDetails.findIndex(d=>d.key===rankChosen.key):-1;
      if(kept<0)rankChosen=null;else active=kept;}
    let t0=range==='all'?time(shown[0]):cutoff.getTime(),t1=last;
    if(t0===t1){t0-=15*86400000;t1+=15*86400000;}
    let low=Math.min(...shown.map(h=>h.row[2])),high=Math.max(...shown.map(h=>h.row[2]));
    if(low===high){const pad=Math.max(1,Math.abs(low)*.02);low-=pad;high+=pad;}
    const raw=(high-low)/5,mag=10**Math.floor(Math.log10(raw)),step=[1,2,2.5,5,10].map(v=>v*mag).find(v=>v>=raw);
    low=Math.floor(low/step)*step;high=Math.ceil(high/step)*step;
    const width=Math.max(240,Math.min(1060,(window.innerWidth||1200)-88)),left=58,right=width-22;
    const x=t=>left+(t-t0)/(t1-t0)*(right-left),y=v=>22+(high-v)/(high-low)*260;
    const ticks=[];for(let v=low;v<=high+step/2;v+=step)ticks.push(v);
    const points=shown.map(h=>[x(time(h)),y(h.row[2])]);
    const xticks=[];
    const start=new Date(t0),end=new Date(t1),total=(end.getUTCFullYear()-start.getUTCFullYear())*12+end.getUTCMonth()-start.getUTCMonth(),most=Math.max(1,Math.min(6,Math.floor((right-left)/100)));
    // At most one date label per 100 units of plot, so two never meet; a history too long for
    // the listed steps takes whole years. A label past the right edge is set back to end there.
    const monthStep=[1,2,3,6,12,24,36].find(n=>total/n<=most)||Math.ceil(total/most/12)*12;
    for(let i=0;i<=total;i+=monthStep){const t=Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+i,1);if(t>=t0&&t<=t1)xticks.push(t);}
    const labelWidth=60,atEnd=t=>x(t)+labelWidth/2>width;
    let labelled=-Infinity;
    const dated=new Set(xticks.filter(t=>{const from=atEnd(t)?x(t)-labelWidth:x(t)-labelWidth/2;
      if(from<labelled+6)return false;labelled=from+labelWidth;return true;}));
    const label=h=>(pair?lines[h.line].name+' · ':'')+month(h.period)+': '+num(h.row[2],3)+' '+L('βαθμοί','points');
    // Line 0 keeps the athlete chart's circles; line 1 has diamonds and a dashed line.
    const marker=(cx,cy,i,extra='')=>i?`<rect x="${cx-4.5}" y="${cy-4.5}" width="9" height="9" transform="rotate(45 ${cx} ${cy})" class="rank-mark-1"${extra}/>`:
      `<circle cx="${cx}" cy="${cy}" r="3.5"${extra?' class="rank-mark-0"':''}${extra}/>`;
    const polylines=pair?lines.map(s=>{const own=points.filter((p,i)=>shown[i].line===s.i);
      return own.length?`<polyline points="${own.map(p=>p.join(',')).join(' ')}" class="rank-line rank-line-${s.i}" fill="none" stroke-width="2"/>`:'';}).join(''):`<polyline points="${
      points.map(p=>p.join(',')).join(' ')}" class="rank-line" fill="none" stroke-width="2"/>`;
    const marks=points.map(([cx,cy],i)=>pair?marker(cx,cy,shown[i].line,` data-rank-point="${E(label(shown[i]))}"`).replace(/\/>$/,`><title>${E(label(shown[i]))}</title></${shown[i].line?'rect':'circle'}>`):`<circle cx="${cx}" cy="${cy}" r="3.5"${details?` data-rank-index="${i}"${i===active?' class="active"':''}`:''} data-rank-point="${
        E(label(shown[i]))}"><title>${E(label(shown[i]))}</title></circle>`).join('');
    const legend=pair?`<ul class="rank-legend">${lines.map(s=>{const own=shown.filter(h=>h.line===s.i).length;
      return `<li><svg width="38" height="14" viewBox="0 0 38 14" aria-hidden="true" class="rank-key"><path d="M2 7H36" class="rank-line rank-line-${
        s.i}" fill="none" stroke-width="2"/>${marker(19,7,s.i)}</svg><span>${E(s.name)}${s.note?` <small>· ${E(s.note)}</small>`:own?'':` <small>· ${
        s.rows.length?L('κανένα σημείο σε αυτό το διάστημα','no points in this range'):L('χωρίς δημοσιευμένους βαθμούς','no published points')}</small>`}</span></li>`;}).join('')}</ul>`:'';
    const readout=pair?lines.map(s=>shown.filter(h=>h.line===s.i).at(-1)).filter(Boolean).map(label).join(' · '):label(shown.at(-1));
    return heading+legend+`<div class="ranking-chart-scroll"><svg class="chart athlete-ranking-chart" viewBox="0 0 ${
      width} 330" tabindex="0" role="group" aria-label="${
      pair?L('Βαθμοί γενικής κατάταξης των δύο αθλητών · τα βέλη μετακινούν ανάμεσα στα σημεία με σειρά ημερομηνίας','General-ranking points of both players · arrow keys move between points in date order'):
        L('Ιστορικό βαθμών κατάταξης · τα βέλη μετακινούν ανάμεσα στα σημεία','Ranking points history · arrow keys move between points')}" aria-describedby="ranking-readout"${
        details?` data-active="${active}"`:''}>${
      ticks.map(v=>`<path d="M${left} ${y(v)}H${right}" class="rank-grid"/><text x="${left-12}" y="${
        y(v)+4}" text-anchor="end">${num(v,1)}</text>`).join('')}${
      xticks.map(t=>`<path d="M${x(t)} 22V282" class="rank-grid"/>${dated.has(t)?`<text x="${x(t)}" y="312" text-anchor="${
        atEnd(t)?'end':'middle'}">${E(month(new Date(t).toISOString().slice(0,7)))}</text>`:''}`).join('')}${polylines}${
      marks}</svg></div><p class="ranking-readout" id="ranking-readout" aria-live="polite"${details?` data-point="${active}"`:''}>${
      details?rankPointDetails[active].readout:E(readout)}</p>${details?`<div class="rank-month" id="ranking-month">${rankPointDetails[active].matches}</div>`:''}<p class="chart-note">${shown.length} / ${rows.length} ${
      L('δημοσιευμένα σημεία · Αγγίξτε ένα σημείο ή χρησιμοποιήστε τα βέλη στο γράφημα για λεπτομέρειες.','published points · Tap a point, or use the arrow keys on the chart, for details.')}</p>`;
  }
  function athleteInsights(summary){
    const row=(label,value,cls='')=>`<div class="athlete-stat-row ${cls}"><span>${label}</span><span>${value}</span></div>`;
    const record=([w,l])=>`<b>${num(w)}–${num(l)}</b> <small>${percent(w+l?w/(w+l):null)}</small>`;
    const totals=summary.totals,opponents=summary.opponents.slice(0,6);
    const scoreMax=Math.max(1,...summary.scoreLines.map(line=>line.count));
    const scoreRows=summary.scoreLines.map(line=>`<div class="athlete-stat-row score-line">`+`<span class="${
      line.mine>line.theirs?'won':'lost'}">${line.mine>line.theirs?'✓':'✕'} ${line.mine}–${line.theirs}</span>`+`<span class="score-bar ${
      line.mine>line.theirs?'won':'lost'}" aria-hidden="true"><i style="width:${
      Math.round(line.count/scoreMax*100)}%"></i></span><span>`+`<b>${num(line.count)}</b>`+`</span></div>`).join('');
    const rankLabels={
      higher:L('Αντίπαλος σε υψηλότερη θέση','Higher-ranked opponent'),lower:L('Αντίπαλος σε χαμηλότερη θέση','Lower-ranked opponent'),level:L('Ίδια θέση','Same rank'),unknown:L('Χωρίς σύγκριση','Not comparable')
    };
    return `<section aria-labelledby="athlete-analysis"><div class="section-title"><h2 id="athlete-analysis" tabindex="-1">${
      L('Ανάλυση αγώνων','Match breakdown')}</h2></div><div class="athlete-insight-grid"><section class="panel panel-pad"><h3>${
      L('Σκορ αγώνων','Match scores')}</h3>${scoreRows}${
      row(L('Αγώνες στο τελευταίο σετ','Deciding-game matches'),record([totals.decidingWins,totals.deciding-totals.decidingWins]))}${
      row(L('Σετ υπέρ–κατά','Games won–lost'),`<b>${num(totals.gamesWon)}–${num(totals.gamesLost)}</b>`)}</section><section class="panel panel-pad"><h3>${
      L('Ανάλογα με τη θέση του αντιπάλου','By opponent ranking')}</h3>${
      Object.entries(summary.vsRanking).filter(([k,v])=>k!=='level'||v[0]+v[1]).map(([k,v])=>row(rankLabels[k],record(v))).join('')}</section><section class="panel panel-pad"><h3>${
      L('Καλύτερες νίκες','Best wins')}</h3>${
      summary.bestWins.length?summary.bestWins.map(b=>{
        const snap=snapshotMap.get(b.snapshot),m=b.match;
        return row(`<strong>#${b.rank}</strong> · ${pLink(b.opponent)}<small class="stat-context">${
          E(regionName(snap?.region))} · ${snap?month(snap.period):''} · ${snap?sourceLink(snap.source):''}</small>`,`<b>${
          (m.p1===current.id?m.score:[...m.score].reverse()).join('–')}</b><small class="stat-context">${
          datefmt(m.date)}</small>`,'best-win');
      }).join(''):`<p class="chart-note">${
        L('Δεν υπάρχουν νίκες με συγκρίσιμη προηγούμενη κατάταξη.','No wins with a comparable earlier ranking.')}</p>`}<p class="chart-note">${
      L('Νίκες απέναντι στις υψηλότερες θέσεις των αντίστοιχων πινάκων πριν από τον μήνα του αγώνα.','Wins against the highest positions in the respective source lists before the match month.')}</p></section><section class="panel panel-pad"><h3>${
      L('Συχνότεροι αντίπαλοι','Most frequent opponents')}</h3>${
      opponents.map(o=>row(pLink(o.id),record([o.wins,o.losses]))).join('')}<p class="chart-note">${
      num(summary.opponents.length)} ${L('διαφορετικοί αντίπαλοι','distinct opponents')}</p></section></div></section>`;
  }
  function athleteSeasonTables(summary,id){
    const seasonRows=summary.bySeason.map(r=>`<tr><td>${
      link('player/'+id,r.season,{season:r.season,...(param('range')?{range:param('range')}:{})})}</td><td class="number">${
      num(r.events)}</td><td class="number">${num(r.played)}</td><td class="number won">${
      num(r.wins)}</td><td class="number lost">${num(r.losses)}</td><td class="number">${percent(r.winRate)}</td></tr>`).join('');
    return `<div class="athlete-seasons-grid"><section><div class="section-title"><h2>${
      L('Ανά αγωνιστική περίοδο','By season')}</h2></div><div class="panel">${
      table([L('Περίοδος','Season'),L('Διοργ.','Events'),L('Αγ.','Played'),L('Ν','W'),L('Η','L'),'%'],seasonRows)}</div></section><section aria-labelledby="athlete-events"><div class="section-title"><h2 id="athlete-events" tabindex="-1">${
      L('Διοργανώσεις','Competitions')} · ${num(summary.byEvent.length)}</h2></div>${
      paged(summary.byEvent,rs=>table([L('Τελευταίος αγώνας','Last match'),L('Διοργάνωση','Competition'),L('Αγ.','Played'),L('Ν–Η','W–L')],rs.map(r=>`<tr><td>${
        datefmt(r.last)}</td><td>${link('event/'+r.id,events.get(r.id).name)}<span class="meta">${
        E(events.get(r.id).season)}</span></td><td class="number">${num(r.played)}</td><td class="number">${
        num(r.wins)}–${num(r.losses)}</td></tr>`).join('')),'epage',8,L('διοργανώσεις','competitions'))}</section></div>`;
  }
  // Career-wide form, streaks, milestones and points high (PofepaAthleteStats.career).
  // It sits above the season filter and always covers every archived season. rows
  // are newest first, as in the match history; marks and milestones link to the
  // season and history page (10 per page) that list the match.
  function athleteCareer(id,rows,chartRows){
    const c=PofepaAthleteStats.career(rows,id,events,chartRows.map(h=>({period:h.period,points:h.row[2],region:h.region,source:h.source})));
    if(!c.played&&!c.high)return '';
    const place=new Map(),seen=new Map();
    for(const m of rows){const season=events.get(m.event)?.season,n=seen.get(season)||0;seen.set(season,n+1);place.set(m.id,{season,page:Math.floor(n/10)});}
    const at=m=>{const {season,page}=place.get(m.id);
      return href('player/'+id,{...(season?{season}:{}),...(page?{page}:{}),...(param('range')?{range:param('range')}:{})});};
    const row=(label,value,cls='')=>`<div class="athlete-stat-row ${cls}"><span>${label}</span><span>${value}</span></div>`;
    const span=({min,max})=>min===max?num(max):num(min)+'–'+num(max);
    const results=(n,won)=>won?L(n===1?'νίκη':'νίκες',n===1?'win':'wins'):L(n===1?'ήττα':'ήττες',n===1?'loss':'losses');
    const describe=r=>`${r.won?L('Νίκη','Win'):L('Ήττα','Loss')} ${r.score.join('–')} · ${L('αντίπαλος','opponent')}: ${
      players.get(r.opponent)?.name||r.opponent} · ${datefmt(r.date)} · ${events.get(r.match.event)?.name||''}`;
    const strip=c.form.map((r,i)=>{
      const cls=['form-mark',r.won?'won':'lost',r.date===c.form[0].date?'latest':'',i&&c.form[i-1].date!==r.date?'day-start':'',
        c.form[i-1]?.date===r.date||c.form[i+1]?.date===r.date?'same-day':'',c.form[i+1]?.date===r.date?'day-joined':''].filter(Boolean).join(' ');
      return `<li class="${cls}"><a href="${E(at(r.match))}" title="${E(describe(r))}" aria-label="${
        E(describe(r)+' · '+L('Εμφάνιση στο ιστορικό αγώνων','Show in match history'))}"><span aria-hidden="true">${
        r.won?L('Ν','W'):L('Η','L')}</span></a></li>`;
    }).join('');
    const current=c.current;
    const currentValue=!current?'—':current.result===null?`<b>—</b><small class="stat-context">${
      L(`Τελευταία ημέρα (${datefmt(current.day.date)}): ${num(current.day.wins)} Ν, ${num(current.day.losses)} Η`,
        `Latest day (${datefmt(current.day.date)}): ${num(current.day.wins)} W, ${num(current.day.losses)} L`)}</small>`:
      `<b class="${current.result==='W'?'won':'lost'}">${span(current)}</b> ${results(current.max,current.result==='W')}`;
    const form=c.played?`<section class="panel panel-pad"><h3>${L('Φόρμα','Form')}</h3><div class="form-axis" aria-hidden="true"><span>${
      L('Πιο πρόσφατος','Latest')} · ${datefmt(c.form[0].date)}</span><span>${datefmt(c.form.at(-1).date)}</span></div><ol class="form-strip" role="list" aria-label="${
      E(L(`Τελευταίοι ${c.form.length} αγώνες, πρώτα ο πιο πρόσφατος`,`Latest ${c.form.length} matches, newest first`))}">${strip}</ol>${
      row(L(`Τελευταίοι ${c.form.length} αγώνες`,`Last ${c.form.length} matches`),`<b>${num(c.formRecord.wins)}–${num(c.formRecord.losses)}</b>`)}${
      row(L('Τρέχον σερί','Current streak'),currentValue,current?.result===null?'best-win':'')}${
      row(L('Μεγαλύτερο σερί νικών','Longest winning streak'),c.longestWin.max?`<b>${span(c.longestWin)}</b> ${results(c.longestWin.max,true)}`:'—')}</section>`:'';
    const high=c.high,first=rows.at(-1);
    const highValue=high?`<b>${num(high.points,3)}</b><small class="stat-context">${month(high.period)} · ${
      high.rows.map(h=>E(regionName(h.region))+(h.source?' · '+sourceLink(h.source):'')).join(' / ')}${
      high.months>1?' · '+L(`και σε ${num(high.months-1)} ακόμη ${high.months===2?'μήνα':'μήνες'}`,`also in ${num(high.months-1)} later ${high.months===2?'month':'months'}`):''}</small>`:'—';
    const ordinal=n=>L(num(n)+'ός αγώνας',num(n)+'th match');
    const milestones=c.milestones.map(m=>row(ordinal(m.count),`<a href="${E(at(m.match))}">${datefmt(m.date)}</a>${
      m.season?`<small class="stat-context">${E(m.season)}</small>`:''}`)).join('')+(c.next&&c.played?row(`<span class="muted">${ordinal(c.next.count)}</span>`,`<small>${
      L(`απομένουν ${num(c.next.remaining)}`,`${num(c.next.remaining)} to go`)}</small>`):'');
    const careerPanel=`<section class="panel panel-pad"><h3>${L('Πορεία στο αρχείο','Career in the archive')}</h3>${
      row(L('Υψηλότεροι δημοσιευμένοι βαθμοί','Highest published points'),highValue,'best-win high-points')}${
      c.played?row(L('Πρώτος αγώνας στο αρχείο','First archived match'),`<a href="${E(at(first))}">${datefmt(c.first)}</a>`)+
        row(L('Περίοδοι με αγώνες','Seasons with matches'),`<b>${num(c.seasons)}</b>`)+milestones:
        `<p class="chart-note">${L('Δεν υπάρχουν αγώνες στο αρχείο.','No archived matches.')}</p>`}</section>`;
    return `<section class="athlete-career" aria-labelledby="athlete-form"><div class="section-title"><h2 id="athlete-form" tabindex="-1">${
      L('Φόρμα & πορεία','Form & career')}</h2></div><div class="athlete-career-grid">${
      form}${careerPanel}</div></section>`;
  }
  function playerDetail(id) {
    const p=players.get(id);if(!p)return notFound();
    const rows=[...(matchesByPlayer.get(id)||[])].sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id));
    const seasons=[...new Set(rows.map(m=>events.get(m.event).season))].sort().reverse();
    const filtered=rows.filter(m=>!param('season')||events.get(m.event).season===param('season'));
    const summary=PofepaAthleteStats.summarize(filtered,id,events,playerRankComparisons.get(id)||db.match_rankings||{}),s=summary.totals;
    const chartRows=combinedRankingHistory(id);
    const latest=chartRows.at(-1),latestPoints=[...new Set(chartRows.filter(h=>h.period===latest?.period&&h.row[2]!==null).map(h=>h.row[2]))];
    return breadcrumb([L('Αθλητές','Players'),'players'])+`<div class="athlete-profile">`+
      `<div class="profile-head athlete-hero"><div class="profile-identity has-avatar"><div class="avatar" aria-hidden="true">${
        E(p.name.split(' ').slice(0,2).map(n=>n[0]).join(''))}</div><div><div class="eyebrow">${
        p.registration?'ΔΑΙ '+E(p.registration):L('Προσωρινή ταυτότητα','Provisional identity')}</div><h1>${
        E(p.name)}</h1><div class="athlete-chips"><span>${cLink(p.club)} · ${month(p.period)}</span>${
        p.category?`<span>${E(p.category)}</span>`:''}${
        meControl(p)}${
        latestPoints.length?`<span>${latestPoints.map(v=>num(v,3)).join(' / ')} ${L('βαθμοί','points')} · ${
          month(latest.period)}</span>`:''}</div></div></div><div class="profile-actions">${followButton('players',id)}<a class="button secondary" href="${
        E(href('h2h',{p1:id}))}">${L('Σύγκριση αθλητών','Compare players')}</a>${shareButton()}</div></div>`+
      `<nav class="profile-jumps" aria-label="${
        L('Ενότητες αθλητή','Athlete sections')}"><button type="button" data-jump="athlete-rankings">${
        L('Κατάταξη','Ranking')}</button>${
        s.played?`<button type="button" data-jump="athlete-analysis">${L('Ανάλυση','Breakdown')}</button>`:''}<button type="button" data-jump="athlete-matches">${
        L('Αγώνες','Matches')}</button>${
        doublesByPlayer.get(id)?.length?`<button type="button" data-jump="athlete-doubles">${L('Διπλά','Doubles')}</button>`:''}${
        rows.length?explore.shortcut('print',{formId:id}):''}</nav>`+
      (p.provisional?`<div class="notice">${
        L('Αυτή η εγγραφή δεν συνδέθηκε με βεβαιότητα με αριθμό ΔΑΙ. Οι αγώνες της παραμένουν χωριστά από ομώνυμους αθλητές.','This source identity could not be resolved to a registration number. Its matches remain separate from players with the same name.')}</div>`:'')+
      (p.identity_conflict?`<div class="notice">${
        L('Ο ίδιος ΔΑΙ εμφανίζεται με διαφορετικά ονόματα στις πηγές. Οι διαφορετικές εγγραφές διατηρούνται χωριστές μέχρι να ελεγχθούν.','This registration number appears under different names in the sources. Those identities remain separate pending review.')}</div>`:'')+
      `<section class="panel panel-pad athlete-chart-panel" aria-labelledby="athlete-rankings">${historyChart(chartRows,{player:id})}</section>`+
      athleteCareer(id,rows,chartRows)+
      `<div class="toolbar athlete-season">${
        select('season',L('Περίοδος αγώνων','Match season'),[['',L('Όλες οι περίοδοι','All seasons')],...seasons.map(v=>[v,v])],param('season'))}<p class="chart-note">${
        num(s.played)} ${
        L('αγώνες στο αρχείο','archived matches')}</p></div>`+
      `<div class="athlete-results">${metric(s.played?num(s.wins):'—',L('Νίκες','Wins'),'win')}${
        metric(s.played?num(s.losses):'—',L('Ήττες','Losses'),'loss')}${
        metric(percent(s.winRate),L('Ποσοστό νικών','Win rate'))}</div>`+
      (s.played?athleteInsights(summary)+athleteSeasonTables(summary,id):'')+
      `<section aria-labelledby="athlete-matches"><div class="section-title"><h2 id="athlete-matches" tabindex="-1">${
        L('Ιστορικό αγώνων','Match history')}</h2><button class="button secondary" data-export="player" data-id="${
        E(id)}">CSV</button></div>${paged(filtered,r=>matchTable(r,id),'page',10)}</section>${athleteDoubles(id)}</div>`;
  }
  // The hosted Matches page reads a compact list (data/match-list.json.gz); full
  // records stay in data/matches.json.gz for CSV export. Offline uses db.matches.
  let matchIndex=null;
  async function loadMatchIndex(){
    if(!matchIndex){
      const list=await fetchData('data/match-list.json.gz');
      matchIndex||=Pofepa.expandMatchList(list);
    }return matchIndex;
  }
  const nameForms=new Map();
  // Shared by the Matches view and its CSV export. A season or competition that
  // does not belong to this view (or to each other) is ignored, not applied.
  function matchFilters(view){const singles=view==='singles',relevant=db.events.filter(e=>e.kind===(singles?'singles':'fixtures'));
    const seasons=[...new Set(relevant.map(e=>e.season))].sort().reverse(),season=seasons.includes(param('season'))?param('season'):'';
    const competitions=relevant.filter(e=>!season||e.season===season),event=competitions.some(e=>e.id===param('event'))?param('event'):'';
    const region=param('region'),status=param('status'),found=pairSearch(param('q'),nameForms);
    const keep=m=>(!event||m.event===event)&&(!season||events.get(m.event).season===season)&&(!region||(m.regions||[m.region]).includes(region))&&(!status||m.status===status)&&(singles?found(m.names[0],m.names[1]):found(m.home,m.away));
    return {seasons,season,competitions,event,keep};}
  function competitionLabel(e){
    const name=eventTitle(e),short=e.season.length===9?e.season.slice(0,5)+e.season.slice(7):e.season,place=eventPlace(e,regionName(e.region));
    return name+(name.includes(e.season)||name.includes(short)?'':' · '+e.season)+(place?' · '+place:'');}
  function competitionSelect(competitions,value){const seasons=[...new Set(competitions.map(e=>e.season))].sort().reverse();
    return `<div class="field competition-field"><label for="filter-event">${
      E(L('Διοργάνωση','Competition'))}</label><select id="filter-event" data-filter="event"><option value="">${
      E(L('Όλες οι διοργανώσεις','All competitions'))}</option>${
      seasons.map(season=>`<optgroup label="${E(season)}">${
        competitions.filter(e=>e.season===season).map(e=>[e.id,competitionLabel(e)]).sort((a,b)=>a[1].localeCompare(b[1],'el')).map(([id,label])=>`<option value="${
          E(id)}" ${id===value?'selected':''}>${E(label)}</option>`).join('')}</optgroup>`).join('')}</select></div>`;
  }
  function matchList(){const view=param('view','singles');const {seasons,season,competitions,event,keep}=matchFilters(view);
    const rows=(view==='singles'?db.matches:db.fixtures).filter(keep);
    return pageHead(L('Αγώνες & αποτελέσματα','Matches & results'),'',view==='singles'?`<button class="button secondary" data-export="matches">${
      L('Εξαγωγή CSV','Export CSV')}</button>`:'')+
      `<div class="chips"><a class="${view==='singles'?'active':''}" href="#matches">${
        L('Ατομικοί αγώνες','Singles')}</a><a class="${view==='teams'?'active':''}" href="#matches?view=teams">${
        L('Ομαδικές συναντήσεις','Team fixtures')}</a></div><div class="toolbar">${
        field('q',L('Αναζήτηση','Search'),param('q'),view==='singles'?L('Όνομα αθλητή','Player name'):L('Όνομα ομάδας','Team name'))}${
        select('season',L('Περίοδος','Season'),[['',L('Όλες οι περίοδοι','All seasons')],...seasons.map(s=>[s,s])],season)}${
        competitionSelect(competitions,event)}${
        view==='singles'?select('region',L('Περιοχή πηγής','Source region'),[['',L('Όλες οι περιοχές','All regions')],...['national','south','north'].map(r=>[r,regionName(r)])],param('region')):select('status',L('Κατάσταση','Status'),[['',L('Όλες','All')],['reported',L('Με αποτέλεσμα','Reported results')],['scheduled',L('Χωρίς αποτέλεσμα','No result yet')],['void',L('Ακυρώθηκε','Void')]],param('status'))}</div>`+paged(rows,r=>view==='singles'?matchTable(r):fixtureTable(r));
  }
  function eventList(){
    const seasons=[...new Set(db.events.map(e=>e.season))].sort().reverse();
    const season=param('season',seasons[0]),kind=param('kind','fixtures'),region=param('region'),competition=param('competition');
    // The hosted bootstrap carries match_count; the offline edition counts its archive once.
    let counts;const matchCount=e=>e.match_count??(counts||=[...(db.matches||[]),...(db.fixtures||[]),...(db.doubles||[]).filter(g=>events.get(g.event)?.kind==='doubles')].reduce((c,m)=>c.set(m.event,(c.get(m.event)||0)+1),new Map())).get(e.id)??0;
    // A competition with nothing archived stays off the list; a cup keeps its row for its draw.
    const rows=db.events.filter(e=>(kind==='all'||e.kind===kind)&&(season==='all'||e.season===season)&&(!region||e.competition_region===region)&&(!competition||e.competition_type===competition)&&search(eventTitle(e)+' '+competitionRegionName(e.competition_region),param('q'))&&(e.competition_type==='cup'||matchCount(e)>0));
    const order=id=>{const n=competitionRegions.findIndex(r=>r.id===id);return n<0?competitionRegions.length:n;};
    rows.sort((a,b)=>order(a.competition_region)-order(b.competition_region)||b.season.localeCompare(a.season));
    const grouped=rs=>competitionRegions.map(region=>{
      const group=rs.filter(e=>(e.competition_region||'unspecified')===region.id);if(!group.length)return '';
      const sections=[['league',L('Πρωταθλήματα','Leagues')],['cup',L('Κύπελλα','Cups')],['singles',L('Ατομικά αποτελέσματα','Singles results')],['doubles',L('Τουρνουά διπλών','Doubles tournaments')]].map(([type,label])=>{
        const competitions=group.filter(e=>(e.competition_type||e.kind)===type);if(!competitions.length)return '';
        return `<div class="competition-kind" data-competition-type="${type}"><h3>${label}</h3>`+table([L('Διοργάνωση','Competition'),L('Περίοδος','Season'),L('Προβολή','View'),L('Συναντήσεις','Matches')],competitions.map(e=>`<tr><td class="player-cell">${
          link('event/'+e.id,eventTitle(e))}</td><td>${e.season}</td><td>${
          e.kind==='doubles'?L('Όμιλοι και νοκ άουτ','Groups and knockout'):e.kind==='singles'?L('Ατομικά αποτελέσματα','Singles results'):e.competition_type==='cup'?L('Αποτελέσματα κυπέλλου','Cup results'):L('Ανά αγωνιστική','By matchday')}</td><td class="number">${
          num(matchCount(e))}</td></tr>`).join(''),'competition-list')+'</div>';
      }).join('');
      return `<section class="competition-group" aria-labelledby="competition-${E(region.id)}"><h2 id="competition-${
        E(region.id)}">${E(competitionRegionName(region.id))}</h2>${sections}</section>`;
    }).join('');
    return pageHead(L('Διοργανώσεις','Competitions'),L('Οι διοργανώσεις ανά περιφέρεια, όπως οργανώνονται στις σελίδες αποτελεσμάτων του ΠΟΦΕΠΑ.','Competitions by region, following the organisation of POFΕPA’s results pages.'))+
      `<div class="toolbar">${field('q',L('Αναζήτηση','Search'),param('q'))}${
        select('season',L('Περίοδος','Season'),[['all',L('Όλες οι περίοδοι','All seasons')],...seasons.map(s=>[s,s])],season)}${
        select('region',L('Περιφέρεια','Region'),[['',L('Όλες οι περιφέρειες','All regions')],...competitionRegions.map(r=>[r.id,competitionRegionName(r.id)])],region)}${
        select('kind',L('Δεδομένα','Records'),[['fixtures',L('Ομαδικές διοργανώσεις','Team competitions')],['singles',L('Ατομικά αποτελέσματα','Singles results')],['doubles',L('Τουρνουά διπλών','Doubles tournaments')],['all',L('Όλα','All')]],kind)}${
        kind!=='singles'&&kind!=='doubles'?select('competition',L('Τύπος διοργάνωσης','Competition type'),[['',L('Πρωταθλήματα & κύπελλα','Leagues & cups')],['league',L('Πρωταθλήματα','Leagues')],['cup',L('Κύπελλα','Cups')]],competition):''}</div>`+paged(rows,grouped);
  }
  const DOUBLES='data/doubles.json.gz';
  function eventDoubles(id){
    const rows=(db.doubles||[]).filter(g=>g.event===id);if(!rows.length)return '';
    const section=(tools,body)=>`<section aria-labelledby="event-doubles"><div class="section-title"><h2 id="event-doubles" tabindex="-1">${
      L('Διπλά','Doubles')}</h2>${tools}</div>${body}</section>`;
    const categories=doublesCategories.filter(c=>rows.some(g=>g.category===c[0]));
    if(!categories.length)return section('',paged(rows,r=>doublesTable(r),'dpage',20,L('αγώνες διπλών','doubles games')));
    // A tournament: one category at a time, from the final back to the groups.
    const chosen=categories.some(c=>c[0]===param('dcat'))?param('dcat'):categories[0][0];
    const games=rows.filter(g=>g.category===chosen).sort((a,b)=>a.order-b.order);
    const block=(title,list)=>`<section class="doubles-stage"><h3>${E(title)}</h3><div class="doubles-games">${
      list.map(g=>`<div class="doubles-game match-players">${doublesPairs(g)}</div>`).join('')}</div></section>`;
    const groups=[...new Set(games.filter(g=>g.stage==='group').map(g=>g.group))],proof=games[0].evidence[0];
    return section(categories.length>1?select('dcat',L('Κατηγορία','Category'),categories.map(c=>[c[0],`${L(c[1],c[2])} (${num(rows.filter(g=>g.category===c[0]).length)})`]),chosen):'',
      `<p class="doubles-meta">${E(L(...categories.find(c=>c[0]===chosen).slice(1)))} · ${datefmt(games[0].date)} · ${sourceLink(proof.source,0,proof.page)}</p>`+
      doublesRounds.map(r=>[L(r[1],r[2]),games.filter(g=>g.stage===r[0])]).filter(([,list])=>list.length).map(([title,list])=>block(title,list)).join('')+
      groups.map(letter=>block(doublesGroup(letter),games.filter(g=>g.group===letter))).join(''));
  }
  function eventDetail(id){const e=events.get(id);if(!e)return notFound();const rows=e.kind==='doubles'?[]:(e.kind==='singles'?db.matches:db.fixtures).filter(m=>m.event===id);
    const region=e.competition_region&&e.competition_region!=='unspecified'?e.competition_region:'';
    const cup=e.competition_type==='cup',teams=e.kind==='fixtures',standings=teams&&!cup?Pofepa.leagueStandings(rows,{name:e.name}):null;
    // One table, at least one result and no later phase: the header can name its size and who leads it.
    const group=standings?.kind==='table'&&standings.groups.length===1&&!standings.laterPhase?standings.groups[0]:null;
    const voided=teams?rows.filter(f=>f.status==='void').length:0;
    const top=group?.[0],leads=top?.played&&group[1]?.position!==top.position;
    const pairGames=(db.doubles||[]).filter(g=>g.event===id).length;
    const chips=[E(e.season),...(region?[E(competitionRegionName(region))]:[]),
      ...(!rows.length?[]:teams?[`${num(rows.filter(f=>f.status==='reported').length)} / ${num(rows.length-voided)} ${L('αποτελέσματα','results')}`]:[plural(rows.length,'αγώνας','αγώνες','match','matches')]),
      ...(e.kind!=='fixtures'&&pairGames?[plural(pairGames,'αγώνας διπλών','αγώνες διπλών','doubles game','doubles games')]:[]),
      ...(voided?[plural(voided,'ακύρωση','ακυρώσεις','void fixture','void fixtures')]:[]),
      ...(group?[plural(group.length,'ομάδα','ομάδες','team','teams')]:[]),
      ...(leads?[`${L('1η θέση','1st')} · ${clubs.has(top.club)?link('team/'+top.club,top.name):E(top.name)}`]:[])];
    return breadcrumb([L('Διοργανώσεις','Competitions'),'events'],...(region?[[competitionRegionName(region),'events',{region,season:e.season}]]:[]))+
      hero({eyebrow:e.kind==='doubles'?L('Τουρνουά διπλών','Doubles tournament'):!teams?L('Ατομικά αποτελέσματα','Singles results'):cup?L('Κύπελλο','Cup'):e.competition_type==='league'?L('Πρωτάθλημα','League'):L('Ομαδική διοργάνωση','Team competition'),
        title:eventTitle(e),chips,actions:external(sources.get(e.sources[0])?.url,L('Πηγή','Source'),'button secondary').replace(/^—$/,'')})+
      (cup?cupDraw(e,rows):(teams?leagueTable(standings)+individualTable(rows):'')+(teams?fixturesByRound(rows):e.kind==='doubles'?'':paged(rows,matchTable))+eventDoubles(id));
  }
  // Team page history (Pofepa.team*): fixtures not yet reported in the newest
  // season, the record season by season, and the athletes who played for the
  // club. The hosted site reads the singles summary from TEAM_PLAYERS, which
  // only the team route downloads; the offline edition computes the same.
  const TEAM_PLAYERS='data/team-players.json.gz',TEAM_TOP_MIN=10;
  const teamJumps={duepage:'team-due-title',athletepage:'team-athletes-title',page:'team-fixtures-title'};
  const seasonOf=id=>events.get(id)?.season;
  let offlineClubSingles=null;
  const clubSinglesFor=id=>(db.lazy?db.club_singles:(offlineClubSingles||=Pofepa.clubSingles(db.matches,db.fixtures,seasonOf)))?.[id]||[];
  const shortSeason=s=>/^\d{4}-\d{4}$/.test(s||'')?s.slice(0,5)+s.slice(7):E(s);
  const sourceText=v=>/^[\s\-–—]*$/.test(String(v||''))?'—':E(v);
  const eventLink=id=>events.has(id)?link('event/'+id,eventTitle(events.get(id))):'—';
  function teamDue(id){
    const due=Pofepa.teamUnreported(db.fixtures,id,seasonOf);
    if(!due.fixtures)return '';
    const rounds=due.competitions.flatMap(c=>c.rounds.map(r=>({event:c.event,...r})));
    return `<section class="team-due" aria-labelledby="team-due-title"><div class="section-title"><h2 id="team-due-title" tabindex="-1">${
      L('Δεν έχει δηλωθεί αποτέλεσμα','Not yet reported')} · ${E(due.season)}</h2></div><p class="chart-note">${
      plural(due.fixtures,'συνάντηση','συναντήσεις','fixture','fixtures')} ${
      L('της σεζόν '+E(due.season)+' χωρίς δηλωμένο αποτέλεσμα, ανά αγωνιστική.','of the '+E(due.season)+' season with no result reported yet, by round.')}</p>`+
      paged(rounds,items=>{
        const side=(f,i)=>f.clubs[i]===id?`<strong>${E(clubs.get(id).name)}</strong>`:cLink(f.clubs[i]),blocks=[];
        for(const g of items){if(blocks.at(-1)?.event!==g.event)blocks.push({event:g.event,rounds:[]});blocks.at(-1).rounds.push(g);}
        return blocks.map(b=>`<section class="team-due-competition"><h3>${eventLink(b.event)}</h3>${
          table([L('Αγωνιστική','Round'),L('Γηπεδούχος – φιλοξενούμενος','Home – away'),L('Προθεσμία · σημείωση (πηγή)','Deadline · note (source)')],
            b.rounds.map(g=>g.rows.map((f,i)=>`<tr${i?'':' class="round-start"'}>${i?'':`<th scope="rowgroup" rowspan="${g.rows.length}">${
              E(g.label||L('Δεν αναφέρεται αγωνιστική','Round not specified'))}</th>`}<td class="team-due-pair"><span>${side(f,0)}</span><span>– ${side(f,1)}</span>${fixturePreviewLink(f)}</td><td>${
              sourceText(f.deadline)}${sourceText(f.schedule_note)==='—'?'':`<span class="meta">${sourceText(f.schedule_note)}</span>`}</td></tr>`).join('')).join(''))}</section>`).join('');
      },'duepage',8,L('αγωνιστικές','rounds'))+'</section>';
  }
  function teamSeasonTable(seasons){
    if(!seasons.length)return '';
    const draws=seasons.some(s=>s.competitions.some(c=>c.drawn));
    const standing=c=>{const s=c.standing;if(!s)return '—';
      return `<a href="${E(href('event/'+c.event))}">${num(s.position)} / ${num(s.teams)}</a>${
        s.groups>1||s.laterPhase?`<span class="meta">${E([s.groups>1?L('στον όμιλο','in its group'):'',s.laterPhase?L('πρώτη φάση','first phase'):''].filter(Boolean).join(' · '))}</span>`:''}`;};
    const rows=seasons.map(s=>s.competitions.map((c,i)=>`<tr${i?'':' class="season-start"'}>${
      i?'':`<th scope="rowgroup" rowspan="${s.competitions.length}">${shortSeason(s.season)}</th>`}<td class="team-competition">${eventLink(c.event)}${
      c.unreported?`<span class="meta">${plural(c.unreported,'συνάντηση χωρίς αποτέλεσμα','συναντήσεις χωρίς αποτέλεσμα','fixture without a result','fixtures without a result')}</span>`:''}</td><td class="number">${
      num(c.played)}</td><td class="number">${num(c.won)}</td>${draws?`<td class="number">${num(c.drawn)}</td>`:''}<td class="number">${
      num(c.lost)}</td><td class="number">${standing(c)}</td></tr>`).join('')).join('');
    const competitions=seasons.reduce((n,s)=>n+s.competitions.length,0);
    return `<section class="team-seasons" aria-labelledby="team-seasons-title"><div class="section-title"><h2 id="team-seasons-title" tabindex="-1">${
      L('Ανά σεζόν','Season by season')}</h2></div><p class="chart-note">${
      plural(seasons.length,'σεζόν','σεζόν','season','seasons')} · ${plural(competitions,'διοργάνωση','διοργανώσεις','competition','competitions')}</p><div class="panel team-season-table">${
      table([L('Σεζόν','Season'),L('Διοργάνωση','Competition'),`<abbr title="${E(L('Αγώνες','Played'))}">${L('Αγ.','P')}</abbr>`,`<abbr title="${E(L('Νίκες','Won'))}">${L('Ν','W')}</abbr>`,
        ...(draws?[`<abbr title="${E(L('Ισοπαλίες','Drawn'))}">${L('Ι','D')}</abbr>`]:[]),`<abbr title="${E(L('Ήττες','Lost'))}">${L('Η','L')}</abbr>`,L('Θέση','Position')],rows)}</div></section>`;
  }
  function teamAthletes(id){
    const {players:list}=Pofepa.teamPlayers(db.fixtures,id,seasonOf,clubSinglesFor(id));
    const seasonsCell=p=>p.seasons.length?`<span class="team-season">${shortSeason(p.seasons[0])}</span>${p.seasons.length>1?' – <span class="team-season">'+shortSeason(p.seasons.at(-1))+'</span>':''}<span class="meta">${
      plural(p.seasons.length,'σεζόν','σεζόν','season','seasons')}</span>`:'—';
    const athlete=p=>`${pLink(p.id)}${p.lineup?`<span class="meta">${num(p.lineup)} ${L('από φύλλα αγώνα','from match sheets')}</span>`:''}`;
    const top=Pofepa.teamTopPerformers(list,{min:TEAM_TOP_MIN});
    const topSection=`<section class="team-top" aria-labelledby="team-top-title"><div class="section-title"><h2 id="team-top-title" tabindex="-1">${
      L('Περισσότερες νίκες','Top performers')}</h2></div><p class="chart-note">${
      L('Οι αθλητές με τις περισσότερες νίκες για την ομάδα, ανάμεσα σε όσους έχουν τουλάχιστον '+TEAM_TOP_MIN+' αγώνες γι’ αυτήν.',
        'The athletes with the most wins for the team, among those with at least '+TEAM_TOP_MIN+' results for it.')}</p><div class="panel">${
      top.length?table(['#',L('Αθλητής','Athlete'),L('Νίκες','Wins'),L('Αγώνες','Matches'),L('Ποσοστό νικών','Win rate')],top.map((p,i)=>`<tr><td class="number rank-num">${
        num(i+1)}</td><td class="player-cell">${pLink(p.id)}</td><td class="number"><strong>${num(p.wins)}</strong></td><td class="number">${
        num(p.played)}</td><td class="number">${percent(p.wins/p.played)}</td></tr>`).join('')):empty(L('Κανένας αθλητής δεν έχει '+TEAM_TOP_MIN+' αγώνες για την ομάδα.','No athlete has '+TEAM_TOP_MIN+' results for the team.'))}</div></section>`;
    return (list.length?topSection:'')+`<section class="team-athletes" aria-labelledby="team-athletes-title"><div class="section-title"><h2 id="team-athletes-title" tabindex="-1">${
      L('Όλοι οι αθλητές της ομάδας','Everyone who has played for the team')}</h2></div>`+
      paged(list,items=>table([L('Αθλητής','Athlete'),L('Αγώνες','Matches'),L('Νίκες','Wins'),L('Σεζόν','Seasons')],items.map(p=>`<tr><td class="player-cell">${
        athlete(p)}</td><td class="number">${num(p.played)}</td><td class="number">${num(p.wins)}</td><td>${seasonsCell(p)}</td></tr>`).join('')),
        'athletepage',25,L('αθλητές','athletes'))+'</section>';
  }
  function teamDetail(id){
    const c=clubs.get(id);
    if(!c)return notFound();
    const roster=latestGeneral.rows.filter(r=>r[3]===id),fixtures=db.fixtures.filter(f=>f.clubs.includes(id));
    // The newest season's competition: its league when it plays one, for the way back and the header.
    const seasons=Pofepa.teamSeasons(db.fixtures,id,eid=>events.get(eid)),now=seasons[0];
    const league=now?.competitions.find(c=>c.standing)||now?.competitions.find(c=>events.get(c.event)?.competition_type==='league')||now?.competitions[0];
    const known=league&&events.has(league.event),place=league?.standing;
    const chips=[...(known?[eventLink(league.event)+(place?` · ${L('Θέση','Position')} ${num(place.position)} / ${num(place.teams)}`:'')]:[]),
      ...(league?.played?[(league.drawn?L('Νίκες–ισοπαλίες–ήττες','Won–drawn–lost'):L('Νίκες–ήττες','Won–lost'))+' '+
        [league.won,...(league.drawn?[league.drawn]:[]),league.lost].map(n=>num(n)).join('–')]:[]),
      ...(roster.length?[plural(roster.length,'αθλητής στην κατάταξη','αθλητές στην κατάταξη','ranked player','ranked players')]:[])];
    return breadcrumb([L('Διοργανώσεις','Competitions'),'events'],...(known?[[eventTitle(events.get(league.event)),'event/'+league.event]]:[]))+
      hero({avatar:initials(c.name),eyebrow:L('Ομάδα','Team'),title:c.name,chips,actions:followButton('clubs',id)})+`<div class="section-title"><h2>${
      L('Αθλητές στην κατάταξη','Ranked players')} · ${month(latestPeriod)}</h2></div><div class="panel">${
      roster.length?rankingTable(roster,{team:false,rankLabel:L('Θέση','Rank')}):empty()}</div>`+teamDue(id)+
      teamSeasonTable(seasons)+teamAthletes(id)+`<div class="section-title"><h2 id="team-fixtures-title" tabindex="-1">${
      L('Ομαδικές συναντήσεις','Team fixtures')}</h2></div>`+paged(fixtures,fixtureTable);
  }
  // Fixture page (#fixture/<id>): the score and the individual results once it is
  // played, each team's athletes in the latest general ranking (as the team page
  // lists them), the pairs of them who have met in singles (Pofepa.rosterMeetings)
  // and the other fixtures between the two clubs (Pofepa.clubMeetings). A fixture
  // row links here from its score; a row of the newest season still waiting for
  // its result links here as a preview. A bye has no page.
  // The hosted site shows the page as soon as the fixtures are in, then reads the
  // meetings from one side's athlete archives and fills that section in place;
  // the result is kept for the visit. The offline edition has every match already.
  const FIXTURE_PAIRS=15,fixtureJumps={mpage:'fixture-meetings-title',page:'fixture-history-title'};
  const fixtureMeetingsLoaded=new Map();
  let fixturesById=null,fixtureSeasonNow='';
  const fixtureById=id=>db.fixtures?(fixturesById||=new Map(db.fixtures.map(f=>[f.id,f]))).get(id):undefined;
  const fixtureOpens=f=>!!f&&clubs.has(f.clubs?.[0])&&clubs.has(f.clubs?.[1])&&f.clubs[0]!==f.clubs[1];
  const fixtureTitle=f=>clubs.get(f.clubs[0]).name+' – '+clubs.get(f.clubs[1]).name;
  const fixtureDue=f=>Pofepa.fixtureAwaited(f)&&fixtureOpens(f)&&seasonOf(f.event)===(fixtureSeasonNow||=Pofepa.newestFixtureSeason(db.fixtures||[],seasonOf));
  const fixturePreviewLink=f=>fixtureOpens(f)?`<a class="fixture-preview-link" href="${E(href('fixture/'+f.id))}" aria-label="${
    E(L('Προεπισκόπηση','Preview')+': '+fixtureTitle(f))}">${L('Προεπισκόπηση','Preview')}</a>`:'';
  function fixtureScore(f){
    if(f.status==='void')return link('fixture/'+f.id,L('Ακυρώθηκε','Void'));
    if(!f.score)return fixtureDue(f)?fixturePreviewLink(f):'—';
    const score=f.score.join(' – ');
    return fixtureOpens(f)?`<a class="fixture-score-link" href="${E(href('fixture/'+f.id))}" aria-label="${E(fixtureTitle(f)+' '+score)}">${score}</a>`:score;
  }
  const fixtureRoster=club=>latestGeneral.rows.filter(r=>r[3]===club).sort((a,b)=>(b[2]??-1)-(a[2]??-1)||byPosition(a,b));
  function fixtureMeetingsBody(f,rows){
    if(!rows.length)return empty(L('Δεν υπάρχουν μεταξύ τους αγώνες στο αρχείο.','No meetings in the archive.'));
    const name=id=>players.get(id)?.name||id;
    return paged(rows,items=>table([E(clubs.get(f.clubs[0]).name),L('Νίκες','Wins'),E(clubs.get(f.clubs[1]).name),L('Τελευταίος αγώνας','Last meeting')],items.map(r=>`<tr><td class="player-cell">${
      pLink(r.home)}</td><td class="fixture-record"><b>${num(r.homeWins)}–${num(r.awayWins)}</b><a href="${E(href('h2h',{p1:r.home,p2:r.away}))}" aria-label="${
      E(L('Σύγκριση','Compare')+': '+name(r.home)+' – '+name(r.away))}">${L('Σύγκριση','Compare')}</a></td><td class="player-cell">${
      pLink(r.away)}</td><td class="fixture-last">${datefmt(r.last)}</td></tr>`).join(''),'fixture-pairs'),'mpage',FIXTURE_PAIRS,L('ζευγάρια αθλητών','pairs of athletes'));
  }
  const fixtureMeetingsFailed=()=>`<div class="notice" role="alert">${
    L('Δεν ήταν δυνατή η λήψη των αγώνων.','The matches could not be downloaded.')} <button type="button" id="retry">${L('Επανάληψη','Retry')}</button></div>`;
  // The pairs, or null while the hosted site is still reading them.
  function fixtureMeetings(f,sides){
    const ids=sides.map(rows=>rows.map(r=>r[0])),name=id=>players.get(id)?.name||id;
    if(!ids[0].length||!ids[1].length)return [];
    if(!db.lazy)return Pofepa.rosterMeetings(ids[0].flatMap(id=>matchesByPlayer.get(id)||[]),ids[0],ids[1],{name});
    const known=fixtureMeetingsLoaded.get(f.id);
    if(Array.isArray(known))return known;
    if(!known){
      // Either side's archives hold every meeting: read the side that needs fewer files.
      const files=list=>new Set(list.map(id=>players.get(id).archive).filter(path=>!downloads.has(path))).size;
      const side=files(ids[1])<files(ids[0])?1:0;
      // An archive without the athlete comes from another build of the site: that is a failed download, not "never met".
      const job=Promise.all(ids[side].map(async id=>{const record=(await fetchData(players.get(id).archive))[id];
        if(!record)throw new Error('Athlete archive without '+id);return record.matches;}))
        .then(lists=>Pofepa.rosterMeetings(lists.flat(),ids[0],ids[1],{name}));
      fixtureMeetingsLoaded.set(f.id,job);
      job.then(rows=>{fixtureMeetingsLoaded.set(f.id,rows);return true;},error=>{fixtureMeetingsLoaded.delete(f.id);console.error(error);return false;}).then(done=>{
        const slot=current.name==='fixture'&&current.id===f.id&&app.querySelector?.('#fixture-meetings-body');
        if(slot)slot.innerHTML=done?fixtureMeetingsBody(f,fixtureMeetingsLoaded.get(f.id)):fixtureMeetingsFailed();
      });
    }
    return null;
  }
  function fixtureRubbers(f){
    if(!f.rubbers?.length)return '';
    const side=(r,i)=>r.status==='walkover'?E(r.names?.[i]||'—'):r.kind==='singles'&&r.players?pLink(r.players[i]):E(((i?r.away:r.home||r.names)||[]).join(' / ')||'—');
    return `<section class="fixture-rubbers" aria-labelledby="fixture-rubbers-title"><div class="section-title"><h2 id="fixture-rubbers-title">${
      L('Επιμέρους αγώνες','Individual results')}</h2></div><div class="panel">${
      table(['#',E(clubs.get(f.clubs[0]).name),L('Σετ','Games'),E(clubs.get(f.clubs[1]).name)],f.rubbers.map((r,n)=>{
        const [a,b]=r.score||[],tag=r.status==='walkover'?L('άνευ αγώνα','walkover'):r.kind==='doubles'?L('διπλό','doubles'):'';
        return `<tr><td class="number rank-num">${num(r.row??n+1)}</td><td class="player-cell${a>b?' won':''}">${side(r,0)}</td><td class="score">${
          E((r.score||[]).join('–'))}${tag?`<span class="meta">${tag}</span>`:''}</td><td class="player-cell${b>a?' won':''}">${side(r,1)}</td></tr>`;
      }).join(''),'fixture-rubber-list')}</div></section>`;
  }
  function fixtureDetail(id){
    const f=fixtureById(id);
    if(!fixtureOpens(f))return notFound();
    const e=events.get(f.event),sides=f.clubs.map(fixtureRoster),round=String(f.round||'').replace(/\s+/g,' ').trim();
    const text=v=>sourceText(v)==='—'?'':sourceText(v),note=resultNote(f);
    const chips=[...(e?[eventLink(f.event)]:[]),...(e&&!String(e.name).includes(e.season)?[E(e.season)]:[]),...(round?[E(round)]:[]),
      ...(f.date?[datefmt(f.date)]:!f.score&&text(f.deadline)?[L('Προθεσμία','Deadline')+' '+text(f.deadline)]:[]),...(!f.score&&text(f.schedule_note)?[text(f.schedule_note)]:[])];
    const team=(i,label)=>`<div class="fixture-team"><small>${label}</small>${cLink(f.clubs[i])}</div>`;
    const board=`<div class="panel fixture-score">${team(0,L('Γηπεδούχος','Home team'))}<div class="fixture-score-mid">${
      f.status==='void'?`<small>${E(note)}</small>`:f.score?`<strong>${f.score.map(n=>num(n)).join(' – ')}</strong>${note?`<small>${E(note)}</small>`:''}`:Pofepa.fixtureAwaited(f)?`<small>${
        L('Δεν έχει δηλωθεί αποτέλεσμα','Not yet reported')}</small>`:'<strong aria-hidden="true">–</strong>'}</div>${team(1,L('Φιλοξενούμενος','Away team'))}</div>`;
    const rosters=`<section class="fixture-rosters" aria-labelledby="fixture-rosters-title"><div class="section-title"><h2 id="fixture-rosters-title">${
      L('Αθλητές στην κατάταξη','Ranked players')} · ${month(latestPeriod)}</h2></div><div class="fixture-sides">${
      f.clubs.map((club,i)=>`<div class="fixture-side"><h3>${cLink(club)}</h3><div class="panel">${
        sides[i].length?rankingTable(sides[i],{team:false,category:false,rankLabel:L('Θέση','Rank')}):empty(L('Κανένας αθλητής στην κατάταξη.','No ranked players.'))}</div></div>`).join('')}</div></section>`;
    const met=fixtureMeetings(f,sides);
    const meetings=`<section class="fixture-meetings" aria-labelledby="fixture-meetings-title"><div class="section-title"><h2 id="fixture-meetings-title" tabindex="-1">${
      L('Αθλητές που έχουν συναντηθεί','Athletes who have met')}</h2></div><div id="fixture-meetings-body">${
      met?fixtureMeetingsBody(f,met):`<p role="status">${L('Φόρτωση αρχείου…','Loading archive…')}</p>`}</div></section>`;
    const others=Pofepa.clubMeetings(db.fixtures,f.clubs[0],f.clubs[1],seasonOf,f.id);
    const history=`<section class="fixture-history" aria-labelledby="fixture-history-title"><div class="section-title"><h2 id="fixture-history-title" tabindex="-1">${
      L('Μεταξύ τους συναντήσεις','Fixtures between the two teams')}</h2></div>${
      others.length?paged(others,rows=>table([L('Διοργάνωση','Competition'),L('Γηπεδούχος – φιλοξενούμενος','Home – away'),L('Σκορ','Score')],rows.map(g=>{
        const ev=events.get(g.event),where=[ev&&!String(ev.name).includes(ev.season)?ev.season:'',String(g.round||'').replace(/\s+/g,' ').trim()].filter(Boolean).join(' · ');
        return `<tr><td>${eventLink(g.event)}${where?`<span class="meta">${E(where)}</span>`:''}</td><td class="team-due-pair"><span>${cLink(g.clubs[0])}</span><span>– ${
          cLink(g.clubs[1])}</span></td><td class="score">${fixtureScore(g)}${resultNote(g)?`<span class="meta">${E(resultNote(g))}</span>`:''}</td></tr>`;
      }).join(''),'fixture-others'),'page',10,L('συναντήσεις','fixtures')):empty(L('Καμία άλλη συνάντηση των δύο ομάδων στο αρχείο.','No other fixtures between the two teams in the archive.'))}</section>`;
    const proof=f.sheet_url?external(f.sheet_url,L('Φύλλο αγώνα','Match sheet'),'button secondary'):external(sources.get(f.source)?.url,L('Πηγή','Source'),'button secondary');
    return breadcrumb([L('Διοργανώσεις','Competitions'),'events'],...(e?[[eventTitle(e),'event/'+e.id]]:[]))+
      hero({eyebrow:L('Ομαδική συνάντηση','Team fixture'),title:fixtureTitle(f),chips,actions:proof.replace(/^—$/,'')})+board+fixtureRubbers(f)+rosters+meetings+history;
  }
  const playerOption=p=>p.name+' · '+(p.registration?'ΔΑΙ '+p.registration:p.id);
  // Head-to-head player picker: an ARIA combobox over the same accent-insensitive
  // search as the player list, instead of a datalist of every profile.
  const pickerForms=new Map();
  const pickerText=p=>[p.name,p.aliases.join(' '),p.registration,clubs.get(p.club)?.name].join(' ');
  const suggestPlayers=(query,limit=8)=>Pofepa.playerSuggestions(db.players,query,{
    text:pickerText,played:p=>statsByPlayer.get(p.id)?.played||0,limit,cache:pickerForms
  });
  function playerPicker(key,name,label,player){const id='compare-'+key;
    return `<div class="field player-picker"><label for="${id}">${E(label)}</label><input id="${
      id}" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-list" value="${
      E(player?playerOption(player):'')}" placeholder="${
      E(L('Όνομα, ΔΑΙ ή ομάδα','Name, ID or team'))}" autocomplete="off" autocapitalize="off" spellcheck="false" required><input type="hidden" name="${
      name}" value="${E(player?.id||'')}"><ul id="${id}-list" class="picker-list" role="listbox" aria-label="${
      E(label)}" hidden></ul><span class="sr-only" role="status" id="${id}-status"></span></div>`;
  }
  const pickerParts=input=>{
    const picker=input.closest('.player-picker');
    return {
      picker,list:picker.querySelector('[role=listbox]'),status:picker.querySelector('[role=status]'),chosen:picker.querySelector('input[type=hidden]')
    };
  };
  function closePicker(input){
    const {list}=pickerParts(input);
    list.hidden=true;
    input.setAttribute('aria-expanded','false');
    input.removeAttribute('aria-activedescendant');
  }
  function showSuggestions(input){const {list,status}=pickerParts(input),{total,results}=suggestPlayers(input.value),typed=input.value.trim();
    list.innerHTML=results.length?results.map((p,i)=>`<li id="${input.id}-opt-${
      i}" role="option" aria-selected="false" data-player="${E(p.id)}"><strong>${E(p.name)}</strong><small>${
      E([p.registration?L('ΔΑΙ','ID')+' '+p.registration:L('Προσωρινή ταυτότητα','Provisional identity'),clubs.get(p.club)?.name,p.category,statsByPlayer.get(p.id)?.played?num(statsByPlayer.get(p.id).played)+' '+L('αγώνες','matches'):''].filter(Boolean).join(' · '))}</small></li>`).join('')+(total>results.length?`<li class="picker-more" role="presentation">${
      E(L(`Εμφανίζονται ${num(results.length)} από ${num(total)} · συνεχίστε να πληκτρολογείτε`,`Showing ${
        num(results.length)} of ${num(total)} · keep typing`))}</li>`:''):typed?`<li class="picker-more" role="presentation">${
      E(L('Δεν βρέθηκε αθλητής','No matching player'))}</li>`:'';
    list.hidden=!typed;input.setAttribute('aria-expanded',String(results.length>0));input.removeAttribute('aria-activedescendant');
    status.textContent=typed?(total?num(total)+' '+L(total===1?'αθλητής':'αθλητές','matching players'):L('Δεν βρέθηκε αθλητής','No matching player')):'';}
  function choosePlayer(input,option){const player=players.get(option?.dataset.player);if(!player)return;const {chosen,status}=pickerParts(input);
    input.value=playerOption(player);
    chosen.value=player.id;
    status.textContent='';
    closePicker(input);
    const error=document.getElementById('compare-error');
    if(error)error.textContent='';
  }
  function movePicker(input,step){
    const {list}=pickerParts(input);
    if(list.hidden)showSuggestions(input);
    const options=[...list.querySelectorAll('[role=option]')];
    if(!options.length)return;
    const current=options.findIndex(o=>o.id===input.getAttribute('aria-activedescendant')),next=current<0?(step>0?0:options.length-1):Math.min(options.length-1,Math.max(0,current+step));
    options.forEach((o,i)=>{o.setAttribute('aria-selected',String(i===next));o.classList.toggle('active',i===next);});
    input.setAttribute('aria-activedescendant',options[next].id);
    options[next].scrollIntoView({block:'nearest'});
  }
  // On submit: the chosen suggestion, else the exact label, else a unique match for the typed text.
  function pickedPlayer(form,name){
    const chosen=form.querySelector(`input[type=hidden][name="${name}"]`),text=chosen?.closest('.player-picker')?.querySelector('[role=combobox]')?.value.trim()||'';
    if(players.has(chosen?.value))return players.get(chosen.value);const exact=db.players.find(p=>playerOption(p)===text);if(exact)return exact;
    const registered=db.players.filter(p=>p.registration&&p.registration===text);if(registered.length===1)return registered[0];
    const {total,results}=suggestPlayers(text,1);return total===1?results[0]:null;}
  // Head to head: the record first, then each athlete's archive figures side by
  // side, the meetings, both general-ranking histories on one chart and the
  // opponents both have played. prepareView loads both athletes' archives; when
  // one fails, its side keeps only the bootstrap totals and a notice offers a retry.
  const h2hReady=id=>!db.lazy||playerHistories.has(id);
  const h2hName=(p,other)=>p.name+(other&&other.name===p.name?' ('+(p.registration?L('ΔΑΙ','ID')+' '+p.registration:p.id)+')':'');
  function h2hChart(a,b){
    return historyChart(null,{title:L('Βαθμοί γενικής κατάταξης στο χρόνο','General-ranking points over time'),series:[[a,b],[b,a]].map(([p,o])=>({
      name:h2hName(p,o),rows:h2hReady(p.id)?combinedRankingHistory(p.id):[],note:h2hReady(p.id)?'':L('το αρχείο δεν φορτώθηκε','archive not loaded')}))});
  }
  function h2hSide(p){const ready=h2hReady(p.id),rows=ready?matchesByPlayer.get(p.id)||[]:[];
    const history=ready?combinedRankingHistory(p.id):[];
    return {ready,s:ready?stats(rows,p.id):statsByPlayer.get(p.id)||stats([],p.id),latest:latestRows.get(p.id),
      high:PofepaAthleteStats.careerHigh(history.map(h=>({period:h.period,points:h.row[2],region:h.region}))),
      first:rows.reduce((first,m)=>!first||m.date<first?m.date:first,null)};
  }
  function h2hStats(a,b){const sides=[h2hSide(a),h2hSide(b)],missing=L('δεν φορτώθηκε','not loaded');
    const record=(w,l)=>`<b>${num(w)}–${num(l)}</b>${w+l?` <small>${percent(w/(w+l))}</small>`:''}`;
    const figures=[
      [L('Αγώνες στο αρχείο','Archived matches'),({s})=>`<b>${num(s.played)}</b>`],
      [L('Νίκες–ήττες','Wins–losses'),({s})=>record(s.wins,s.losses)],
      [L('Σετ υπέρ–κατά','Games won–lost'),({s})=>`<b>${num(s.gamesWon)}–${num(s.gamesLost)}</b>`],
      [L('Αγώνες στο τελευταίο σετ','Deciding-game matches'),({s})=>record(s.decidingWins,s.deciding-s.decidingWins)],
      [L(`Βαθμοί · γενικός πίνακας ${month(latestPeriod)}`,`Points · ${month(latestPeriod)} general ranking`),({latest})=>latest&&latest[2]!==null?`<b>${num(latest[2],3)}</b>`:`<small>${L('εκτός πίνακα','not listed')}</small>`],
      [L('Θέση στον ίδιο πίνακα','Position in that list'),({latest})=>latest&&latest[1]!==null?`<b>#${num(latest[1])}</b>`:'—'],
      [L('Υψηλότεροι δημοσιευμένοι βαθμοί','Highest published points'),({ready,high})=>!ready?`<small>${missing}</small>`:high?`<b>${num(high.points,3)}</b> <small>${month(high.period)}</small>`:'—'],
      [L('Πρώτος αγώνας στο αρχείο','First archived match'),({ready,first})=>!ready?`<small>${missing}</small>`:first?datefmt(first):'—'],
    ];
    return `<section aria-labelledby="h2h-stats"><div class="section-title"><h2 id="h2h-stats" tabindex="-1">${
      L('Τα στοιχεία των δύο','Side by side')}</h2></div><div class="panel h2h-stats">${
      table([L('Στοιχείο','Figure'),pLink(a.id),pLink(b.id)],figures.map(([label,cell])=>`<tr><th scope="row">${label}</th>${
        sides.map(side=>`<td class="number">${cell(side)}</td>`).join('')}</tr>`).join(''))}</div></section>`;
  }
  function h2hOpponents(a,b){
    const head=`<div class="section-title"><h2 id="h2h-opponents" tabindex="-1">${L('Κοινοί αντίπαλοι','Common opponents')}</h2></div>`;
    if(!h2hReady(a.id)||!h2hReady(b.id))return `<section class="h2h-common" aria-labelledby="h2h-opponents">${head}${
      empty(L('Χρειάζονται τα αρχεία και των δύο αθλητών.','This needs both players’ archives.'))}</section>`;
    const common=Pofepa.commonOpponents(matchesByPlayer.get(a.id),matchesByPlayer.get(b.id),a.id,b.id,{name:id=>players.get(id)?.name||id});
    const record=r=>`<b${r.wins>r.losses?' class="won"':r.wins<r.losses?' class="lost"':''}>${num(r.wins)}–${num(r.losses)}</b>`;
    // On a phone only the surname shows; the rest of the name stays for screen readers.
    const column=(p,o)=>{const [first,...rest]=h2hName(p,o).split(' ');
      return `<span>${E(first)}</span>${rest.length?`<span class="h2h-given"> ${E(rest.join(' '))}</span>`:''} <small>${L('Ν–Η','W–L')}</small>`;};
    return `<section class="h2h-common" aria-labelledby="h2h-opponents">${head}${common.rows.length?paged(common.rows,rows=>table([L('Αντίπαλος','Opponent'),
      column(a,b),column(b,a),L('Αγ.','Total')],rows.map(r=>`<tr><td>${
        pLink(r.id)}</td><td class="number">${record(r.a)}</td><td class="number">${record(r.b)}</td><td class="number">${num(r.played)}</td></tr>`).join('')),
      'epage',15,L('κοινοί αντίπαλοι','common opponents')):empty(L('Δεν βρέθηκαν κοινοί αντίπαλοι στο αρχείο.','No common opponents in the archive.'))}<p class="chart-note">${
      L('Ταξινόμηση κατά συνολικούς αγώνες με τον αντίπαλο.','Sorted by total matches against the opponent.')}</p></section>`;
  }
  function compare(){const a=players.get(param('p1')),b=players.get(param('p2')),same=a&&b&&a.id===b.id;
    const form=pageHead(L('Σύγκριση αθλητών','Head to head'),L('Επίλεξε δύο αθλητές. Η διεύθυνση κρατά τη σύγκριση για να τη μοιραστείς.','Choose two players. The URL preserves your comparison for sharing.'))+`<form id="compare-form" class="panel panel-pad"><div class="compare">${
      playerPicker('a','p1',L('Πρώτος αθλητής','First player'),a)}<span class="versus">vs</span>${
      playerPicker('b','p2',L('Δεύτερος αθλητής','Second player'),b)}</div><button class="primary" style="margin-top:20px">${
      L('Σύγκριση','Compare')}</button><p id="compare-error" role="alert" style="margin-top:14px"></p></form>`;
    if(same)return form+empty(L('Επίλεξε δύο διαφορετικούς αθλητές.','Choose two different players.'));
    if(!a||!b)return form;
    // Meetings come from whichever archive arrived; both hold every meeting.
    const source=[a,b].find(p=>h2hReady(p.id)),failed=[a,b].filter(p=>!h2hReady(p.id));
    const rows=source?h2h(matchesByPlayer.get(source.id)||[],a.id,b.id).sort((x,y)=>y.date.localeCompare(x.date)||x.id.localeCompare(y.id)):[];
    const noMeetings=source&&!rows.length;
    return form+(failed.length?`<div class="notice h2h-failed" role="alert">${
      E(L(`Δεν ήταν δυνατή η λήψη του αρχείου: ${failed.map(p=>p.name).join(', ')}. Φαίνονται μόνο τα συνολικά στοιχεία από την αρχική λήψη· το ιστορικό, ο πρώτος αγώνας και οι κοινοί αντίπαλοι λείπουν.`,
        `The archive could not be downloaded for ${failed.map(p=>p.name).join(', ')}. Only the totals from the initial download are shown; the ranking history, first match and common opponents are missing.`))} <button type="button" id="retry">${
      L('Επανάληψη','Retry')}</button></div>`:'')+`<div class="panel compare-score"><div><div class="avatar" aria-hidden="true">${E(initials(a.name))}</div><h2>${
        pLink(a.id)}</h2><small>${E(a.category)}</small></div><div class="compare-tally">${rows.length?`<strong>${stats(rows,a.id).wins} : ${
        stats(rows,b.id).wins}</strong>`:''}<small>${rows.length?L(`${num(rows.length)} ${rows.length===1?'συνάντηση':'συναντήσεις'} στο αρχείο · τελευταία ${datefmt(rows[0].date)}`,
          `${num(rows.length)} ${rows.length===1?'meeting':'meetings'} in the archive · last ${datefmt(rows[0].date)}`):L('Καμία συνάντηση στο αρχείο','No meetings in the archive')}</small>${source?shareButton():''}</div><div><div class="avatar" aria-hidden="true">${E(initials(b.name))}</div><h2>${
        pLink(b.id)}</h2><small>${E(b.category)}</small></div></div><nav class="profile-jumps" aria-label="${
        L('Ενότητες σύγκρισης','Comparison sections')}">${[['h2h-stats',L('Στοιχεία','Figures')],...(noMeetings?[]:[['h2h-meetings',L('Συναντήσεις','Meetings')]]),['athlete-rankings',L('Βαθμοί','Points')],
          ['h2h-opponents',L('Κοινοί αντίπαλοι','Common opponents')]].map(([id,label])=>`<button type="button" data-jump="${id}">${label}</button>`).join('')}</nav>`+
      h2hStats(a,b)+(noMeetings?'':`<section aria-labelledby="h2h-meetings"><div class="section-title"><h2 id="h2h-meetings" tabindex="-1">${
        L('Μεταξύ τους αγώνες','Meetings')}</h2></div>${
        rows.length?paged(rows,rs=>matchTable(rs,a.id),'page',20,L('συναντήσεις','meetings')):empty(source?L('Δεν υπάρχουν μεταξύ τους αγώνες στο αρχείο.','No meetings in the archive.'):
          L('Οι συναντήσεις χρειάζονται το αρχείο ενός από τους δύο.','Meetings need one of the two archives.'))}</section>`)+
      `<section class="panel panel-pad athlete-chart-panel rank-pair" aria-labelledby="athlete-rankings">${h2hChart(a,b)}</section>`+
      h2hOpponents(a,b);
  }
  // Share as a picture, on an athlete page and on a head to head of two athletes.
  // shareCard() is what the picture says, as text (null on any other page), from
  // PofepaAthleteStats.shareCard / pairShareCard; paintShareCard() paints it on a
  // 1080×1350 canvas in the page's own colours and typeface. The address on it is
  // this page's, or the public site's when the copy was opened from a file, and
  // names the page only: no chart range, season or list page.
  // A browser may refuse a share that does not follow the tap at once. So nothing
  // waits between the tap and the share sheet: the picture is made in one go
  // (sharePictureFile), when a finger or the pointer comes down on the button or,
  // failing that, in the tap itself. Only a typeface still on its way is waited for.
  const SITE_URL='https://thanospolimeridis.github.io/pofepa-stats/';
  const siteBase=()=>/^https?:$/.test(location.protocol||'')?location.origin+location.pathname:SITE_URL;
  const shareButton=()=>`<span class="share-control"><button type="button" class="button secondary share" data-share="picture">${
    L('Κοινοποίηση','Share')}</button><span class="share-status" role="status"></span></span>`;
  function shareCard(){
    const base=siteBase();
    const page=path=>({url:base+path,address:(base+path).replace(/^https?:\/\//,''),site:'POFEPA STATS'});
    const points=(history)=>{const d=PofepaAthleteStats.shareCard([],'',history.map(h=>({period:h.period,points:h.row[2]})));
      return d.points.length?{label:L('Βαθμοί γενικής κατάταξης','General-ranking points')+' · '+month(d.period),value:d.points.map(v=>num(v,3)).join(' / ')}:
        {label:L('Βαθμοί γενικής κατάταξης','General-ranking points'),value:'—'};};
    if(current.name==='player'){const p=players.get(current.id);if(!p)return null;
      const d=PofepaAthleteStats.shareCard(matchesByPlayer.get(p.id)||[],p.id);
      return {kind:'athlete',...page('#player/'+p.id),file:`pofepa-stats-${p.id}.png`,title:p.name+' · POFEPA Stats',
        eyebrow:p.registration?'ΔΑΙ '+p.registration:'',name:p.name,club:clubs.get(p.club)?.name||'',points:points(combinedRankingHistory(p.id)),
        record:{label:L('Νίκες–ήττες','Wins–losses'),wins:d.played?num(d.wins):'',losses:d.played?num(d.losses):''},
        rate:{label:L('Ποσοστό νικών','Win rate'),value:percent(d.winRate)},
        form:{label:d.played?L(`Τελευταίοι ${d.form.length} αγώνες`,`Last ${d.form.length} matches`):L('Χωρίς αγώνες','No matches'),
          marks:d.form.map(won=>({won,text:won?L('Ν','W'):L('Η','L')}))}};
    }
    if(current.name==='h2h'){const a=players.get(param('p1')),b=players.get(param('p2')),source=[a,b].find(p=>p&&h2hReady(p.id));
      if(!a||!b||a.id===b.id||!source)return null;
      const d=PofepaAthleteStats.pairShareCard(matchesByPlayer.get(source.id)||[],a.id,b.id);
      const latest=latestRows.get.bind(latestRows);
      return {kind:'pair',...page('#h2h?p1='+encodeURIComponent(a.id)+'&p2='+encodeURIComponent(b.id)),file:`pofepa-stats-${a.id}-${b.id}.png`,
        title:a.name+' – '+b.name+' · POFEPA Stats',eyebrow:L('Σύγκριση αθλητών','Head to head'),tally:d.meetings?[num(d.wins[0]),num(d.wins[1])]:null,
        meetings:d.meetings?L(`${num(d.meetings)} ${d.meetings===1?'συνάντηση':'συναντήσεις'} στο αρχείο`,`${num(d.meetings)} ${d.meetings===1?'meeting':'meetings'} in the archive`):
          L('Καμία συνάντηση στο αρχείο','No meetings in the archive'),
        sides:[[a,b],[b,a]].map(([p,o])=>({name:h2hName(p,o),points:points(h2hReady(p.id)?combinedRankingHistory(p.id):
          latest(p.id)?.[2]!=null?[{period:latestPeriod,row:latest(p.id)}]:[])}))};
    }
    return null;
  }
  // What the picture is drawn in: the page's colours and typeface, as they resolve now.
  function shareLook(){
    // A custom property may be written in any colour form, or point at another: a probe gives what it resolves to.
    const probe=document.createElement('span');probe.style.cssText='position:absolute;visibility:hidden';document.body.append(probe);
    const c=Object.fromEntries(['bg','paper','ink','muted','line','brand','on-brand','on-brand-muted','mint','raised','chip-ink','won','lost','on-accent'].map(name=>{
      probe.style.color=`var(--${name})`;return [name,getComputedStyle(probe).color];}));
    const family=getComputedStyle(document.body).fontFamily||'Inter,sans-serif';probe.remove();
    return {c,family};
  }
  // A canvas does not fetch a face by drawing with it. The page's own text has asked
  // for the bundled faces already, so they are nearly always in: shareFontsIn says
  // so for the very text of the card, and shareFonts waits for them, a few seconds at most.
  const shareFaces=card=>{const family=getComputedStyle(document.body).fontFamily||'Inter,sans-serif';
    return [500,700,800].map(weight=>[`${weight} 40px ${family}`,JSON.stringify(card)]);};
  // A face that has been waited for once is not waited for again: the card is then drawn in what there is.
  let shareWaited=false;
  function shareFontsIn(card){try{return shareFaces(card).every(face=>document.fonts.check(...face));}catch{return true;/* Drawn in the fallback face. */}}
  function shareFonts(card){
    let wait;try{wait=Promise.race([Promise.all(shareFaces(card).map(face=>document.fonts.load(...face))).then(()=>document.fonts.ready),
      new Promise(resolve=>setTimeout(resolve,3000))]).catch(()=>{});}catch{wait=Promise.resolve();}
    return wait.then(()=>{shareWaited=true;});
  }
  function paintShareCard(card,canvas,ctx,{c,family}){
    const W=canvas.width=1080,H=canvas.height=1350,M=60,P=50;
    const font=(weight,size)=>`${weight} ${size}px ${family}`;
    const box=(x,y,w,h,r,fill,stroke)=>{ctx.beginPath();ctx.moveTo(x+r,y);ctx.arcTo(x+w,y,x+w,y+h,r);ctx.arcTo(x+w,y+h,x,y+h,r);ctx.arcTo(x,y+h,x,y,r);ctx.arcTo(x,y,x+w,y,r);ctx.closePath();
      ctx.fillStyle=fill;ctx.fill();if(stroke){ctx.lineWidth=2;ctx.strokeStyle=stroke;ctx.stroke();}};
    // One line: set smaller until it fits `max` (not below `min`), then cut short. Returns the width drawn.
    const write=(text,x,y,{size,weight=500,fill=c.ink,align='left',max=W-2*M,min=Math.min(size,24)}={})=>{
      let px=size,shown=String(text);ctx.font=font(weight,px);
      while(px>min&&ctx.measureText(shown).width>max){px-=2;ctx.font=font(weight,px);}
      while(shown.length>2&&ctx.measureText(shown).width>max)shown=shown.slice(0,-2).trimEnd()+'…';
      ctx.fillStyle=fill;ctx.textAlign=align;ctx.textBaseline='alphabetic';ctx.fillText(shown,x,y);return ctx.measureText(shown).width;};
    // A name: one line if it fits at `size`, else two, broken at the space that leaves the shorter long line.
    const split=(name,max,size,weight,min)=>{const words=name.split(/\s+/);ctx.font=font(weight,size);
      if(words.length<2||ctx.measureText(name).width<=max)return {lines:[name],size};
      let best=null;
      for(let i=1;i<words.length;i++){const lines=[words.slice(0,i).join(' '),words.slice(i).join(' ')],width=Math.max(...lines.map(line=>ctx.measureText(line).width));
        if(!best||width<best.width)best={lines,width};}
      let px=size;while(px>min&&best.width*px/size>max)px-=2;
      return {lines:best.lines,size:px};};
    const tile=(x,y,w,h)=>box(x,y,w,h,28,c.paper,c.line);
    const label=(text,x,y,max)=>write(text,x,y,{size:30,fill:c.muted,max,min:20});
    ctx.fillStyle=c.bg;ctx.fillRect(0,0,W,H);
    if(card.kind==='athlete'){
      box(M,M,W-2*M,430,36,c.brand);
      if(card.eyebrow)write(card.eyebrow,M+P,150,{size:32,weight:700,fill:c.mint});
      const name=split(card.name,W-2*M-2*P,84,800,50);
      name.lines.forEach((line,i)=>write(line,M+P,(name.lines.length>1?245:280)+i*Math.round(name.size*1.14),{size:name.size,weight:800,fill:c['on-brand'],max:W-2*M-2*P,min:40}));
      if(card.club){ctx.font=font(500,32);const width=Math.min(W-2*M-2*P,ctx.measureText(card.club).width+48);
        box(M+P,388,width,62,14,c.raised);write(card.club,M+P+24,431,{size:32,fill:c['chip-ink'],max:width-48,min:32});}
      tile(M,520,W-2*M,250);label(card.points.label,M+P,596,W-2*M-2*P);
      write(card.points.value,M+P,722,{size:112,weight:800,max:W-2*M-2*P,min:48});
      const half=(W-2*M-30)/2;
      tile(M,800,half,210);label(card.record.label,M+P,870,half-2*P);
      if(card.record.wins){const parts=[[card.record.wins,c.won],['–',c.ink],[card.record.losses,c.lost]];
        let px=84;const width=()=>{ctx.font=font(800,px);return parts.reduce((sum,[text])=>sum+ctx.measureText(text).width,0);};
        while(px>40&&width()>half-2*P)px-=2;
        let x=M+P;for(const [text,fill] of parts)x+=write(text,x,968,{size:px,weight:800,fill,min:px});
      }else write('—',M+P,968,{size:84,weight:800});
      tile(M+half+30,800,half,210);label(card.rate.label,M+half+30+P,870,half-2*P);
      write(card.rate.value,M+half+30+P,968,{size:84,weight:800,max:half-2*P,min:40});
      tile(M,1040,W-2*M,190);label(card.form.label,M+P,1106,W-2*M-2*P);
      card.form.marks.forEach((mark,i)=>{const x=M+P+i*86;box(x,1130,68,68,14,mark.won?c.won:c.lost);
        write(mark.text,x+34,1176,{size:34,weight:800,fill:c['on-accent'],align:'center'});});
    }else{
      box(M,M,W-2*M,600,36,c.brand);
      write(card.eyebrow,W/2,145,{size:32,weight:700,fill:c.mint,align:'center'});
      // Two athletes who never met have no tally, as on the page: the names, with that said between them.
      const names=card.tally?[240,535]:[320,500];
      card.sides.forEach((side,i)=>write(side.name,W/2,names[i],{size:60,weight:800,fill:c['on-brand'],align:'center',max:W-2*M-2*P,min:34}));
      if(card.tally)write(card.tally.join(' : '),W/2,440,{size:200,weight:800,fill:c.mint,align:'center',max:W-2*M-2*P,min:90});
      write(card.meetings,W/2,card.tally?612:406,{size:card.tally?30:34,fill:c['on-brand-muted'],align:'center',max:W-2*M-2*P,min:20});
      card.sides.forEach((side,i)=>{const y=690+i*280;tile(M,y,W-2*M,250);
        write(side.name,M+P,y+86,{size:42,weight:700,max:W-2*M-2*P,min:28});
        const width=write(side.points.value,W-M-P,y+196,{size:84,weight:800,align:'right',max:460,min:44});
        label(side.points.label,M+P,y+190,W-2*M-2*P-width-30);});
    }
    // The address has a line of its own: the public one is too long to share a line with the site name at a readable size.
    write(card.site,M,H-72,{size:34,weight:800});
    write(card.address,M,H-34,{size:26,fill:c.muted,min:16});
  }
  // The picture of a card as a file, made in one go and kept for as long as the
  // card says the same, the page has the same colours and the same faces are in
  // (one drawn before they arrived is drawn again after). Null without a canvas.
  // url is the address a download of it uses; it lasts until another picture is made.
  let shareReady=null;
  function sharePictureFile(card){
    if(typeof document.createElement!=='function')return null;
    const canvas=document.createElement('canvas'),ctx=canvas.getContext?.('2d');if(!ctx)return null;
    const look=shareLook(),key=JSON.stringify([card,look,shareFontsIn(card)]);
    if(shareReady?.key===key)return shareReady;
    paintShareCard(card,canvas,ctx,look);
    const data=String(canvas.toDataURL?.('image/png')||'');if(!data.startsWith('data:image/png;base64,'))return null;
    const blob=new Blob([Uint8Array.from(atob(data.slice(data.indexOf(',')+1)),ch=>ch.charCodeAt(0))],{type:'image/png'});
    if(shareReady?.url)URL.revokeObjectURL(shareReady.url);
    return shareReady={key,blob,file:typeof File==='function'?new File([blob],card.file,{type:'image/png'}):null,url:''};
  }
  // Before the tap, when a finger or the pointer comes down on the button.
  function prepareSharePicture(){
    try{const card=shareCard();if(!card)return;
      if(shareFontsIn(card)||shareWaited)sharePictureFile(card);
      else shareFonts(card).then(()=>{try{const now=shareCard();if(now)sharePictureFile(now);}catch{/* The tap makes it. */}});
    }catch{/* The tap makes it, or says that it could not. */}
  }
  // The device's share sheet when it takes a picture file, else a download. Nothing is sent anywhere by the page itself.
  function sharePicture(button){
    const card=shareCard(),status=button.parentElement?.querySelector?.('.share-status');
    if(!card||button.getAttribute?.('aria-busy')==='true')return;
    const say=text=>{if(status)status.textContent=text;};
    const failed=()=>say(L('Δεν ήταν δυνατή η δημιουργία της εικόνας.','The picture could not be made.'));
    // Busy ends by itself: a share sheet left open, or an answer that never comes, must not lock the button.
    let timer;
    const free=()=>{clearTimeout(timer);button.setAttribute?.('aria-busy','false');};
    const busy=()=>{button.setAttribute?.('aria-busy','true');clearTimeout(timer);timer=setTimeout(free,4000);};
    const save=picture=>{if(!picture.url)picture.url=URL.createObjectURL(picture.blob);download(picture.url,card.file);};
    const send=(picture,atOnce)=>{
      const device=typeof navigator==='undefined'?null:navigator;
      let takes=false;try{takes=!!(picture.file&&device?.share&&device.canShare?.({files:[picture.file]}));}catch{/* A download then. */}
      if(!takes){save(picture);return;}
      let sent;try{sent=Promise.resolve(device.share({files:[picture.file],title:card.title,url:card.url}));}catch(error){sent=Promise.reject(error);}
      busy();
      sent.then(free,error=>{free();
        // Closing the share sheet, or one already open, is not a failure.
        if(error?.name==='AbortError'||error?.name==='InvalidStateError')return;
        // Refused for coming too long after the tap: the picture is ready now, and the next tap shares it at once.
        if(error?.name==='NotAllowedError'&&!atOnce){say(L('Η εικόνα είναι έτοιμη. Πατήστε ξανά.','The picture is ready. Tap again.'));return;}
        save(picture);});
    };
    say('');
    let picture=null,fonts=true;
    try{fonts=shareFontsIn(card)||shareWaited;if(fonts)picture=sharePictureFile(card);}catch{/* Said below. */}
    if(picture){send(picture,true);return;}
    if(fonts){failed();return;}
    busy();
    shareFonts(card).then(()=>sharePictureFile(card)).then(made=>{free();if(made)send(made,false);else failed();},()=>{free();failed();});
  }
  app.addEventListener('pointerdown',event=>{if(event.target?.closest?.('button[data-share]'))prepareSharePicture();});
  function aboutBase(){const c=db.coverage;
    return pageHead(L('Κάλυψη & πηγές','Coverage & sources'),L('Ανεξάρτητο έργο, με την ίδια στατική αρχιτεκτονική του Greek TT Archive. Δεν αποτελεί επίσημη υπηρεσία του ΠΟΦΕΠΑ.','An independent project using the static architecture of Greek TT Archive. Not an official POFΕPA service.'))+
      `<div class="metric-grid">${metric(num(c.matches),L('Ατομικοί αγώνες','Singles matches'))}${
        metric(num(c.doubles||0),L('Αγώνες διπλών','Doubles games'))}${
        metric(num(c.ranking_rows),L('Εγγραφές κατάταξης','Ranking records'))}${
        metric(num(c.reported_fixtures),L('Ομαδικά αποτελέσματα','Reported fixtures'))}${
        metric(num(c.provisional_players),L('Μη συνδεδεμένες ταυτότητες','Unresolved identities'))}</div><div class="panel panel-pad prose"><h2>${
        L('Τι περιλαμβάνει το αρχείο','What the archive includes')}</h2><p>${
        L('Εισάγονται όλα τα συνδεδεμένα αρχεία Excel του επίσημου αρχείου, από '+month(c.ranking_periods[0])+' έως '+month(c.ranking_periods.at(-1))+'. Διατηρούνται οι ξεχωριστοί πίνακες Βόρειας, Νότιας Ελλάδας και οι πανελλαδικοί, ανά ηλικιακή κατηγορία. Από τον Σεπτέμβριο 2026 οι περιφερειακοί πίνακες ενοποιούνται.','Every linked Excel workbook in the official archive is imported, from '+month(c.ranking_periods[0])+' through '+month(c.ranking_periods.at(-1))+'. North Greece, Attica & South Greece and national lists retain their separate age-bracket positions. Regional rankings were unified from September 2026.')}</p><p>${
        L('Ατομικοί αγώνες στις εισαγμένες πηγές','Singles matches in imported sources')}: ${
        datefmt(c.match_date_min)} – ${datefmt(c.match_date_max)}. ${L('Έλεγχος πηγών','Sources checked')}: ${
        datefmt(c.as_of)}.</p><h2>${L('Ηλικία και περιοχή','Age and region')}</h2><p>${
        L('Χρησιμοποιούμε τους επίσημους πίνακες ANE και BET για κάθε ηλικιακό εύρος. Οι κατηγορίες και οι θέσεις λαμβάνονται από το αντίστοιχο φύλλο, δεν υπολογίζονται από έτη γέννησης ή από φιλτραρισμένη γενική κατάταξη. Τα έτη γέννησης δεν περιλαμβάνονται στο αρχείο. Η πηγή δίνει ενιαίο πίνακα γυναικών, όχι χωριστούς ανά ηλικία.','We use the official ANE and BET sheets for each age bracket. Categories and positions come from the relevant sheet, not from birth years or a filtered overall ranking. Birth years are not included. The source supplies one combined women’s list, not separate age lists.')}</p><h2>${
        L('Τι μετράει ως αγώνας','What counts as a match')}</h2><p>${
        L('Μετράνε μόνο γραμμές με δύο αθλητές, έγκυρη ημερομηνία και τελικό σκορ 3–0, 3–1 ή 3–2. Bonus, μη τυπικά σκορ (π.χ. 1–0), αποτελέσματα με σήμανση «α/α» (άνευ αγώνα), γραμμές χωρίς αντίπαλο («ΧΧΧ», παύλα ή «ΑΝΕΥ» στη θέση του ονόματος), κενές ή ίδιες ταυτότητες αποκλείονται. Κάθε αποτέλεσμα διατηρεί την πηγή και τη γραμμή του στο αρχείο ή στο φύλλο αγώνα. Δεν εμφανίζονται επιμέρους πόντοι σετ.','Only rows with two players, a valid date and a final 3–0, 3–1 or 3–2 score count. Bonus rows, nonstandard scores (such as 1–0), results marked “α/α” (walkover, not played), rows with no opponent (“ΧΧΧ”, a dash or “ΑΝΕΥ” in place of a name), missing or identical participants are excluded. Each result retains its source and row in the workbook or match sheet. Individual game points are not displayed.')}</p><p>${
        L('Εξαιρέσεις ανά λόγο','Excluded rows by reason')}: ${
        Object.entries(c.excluded_rows).map(([k,v])=>E(k)+': '+num(v)).join(' · ')}.</p><h2>${
        L('Σύνδεση αθλητών','Player identity')}</h2><p>${
        L('Οι κατατάξεις συνδέονται με τον επίσημο αριθμό ΔΑΙ. Τα μηνιαία φύλλα αποτελεσμάτων Excel δεν έχουν ΔΑΙ: χρησιμοποιούμε ακριβές όνομα και ομάδα στους πίνακες του ίδιου μήνα. Αν η ομάδα είναι κενή, συνδέουμε μόνο μοναδικό όνομα σε αυτούς τους πίνακες και σημειώνουμε την προσωρινή συσχέτιση. Αμφίσημα ονόματα παραμένουν χωριστά. Μοναδικό ακριβές όνομα μπορεί να συνδεθεί προσωρινά όταν διαφέρει η ομάδα. Παλαιότερες λίστες χωρίς ΔΑΙ συνδέονται με ακριβές όνομα και ομάδα ή μοναδικό ακριβές όνομα. Επαναλαμβανόμενα ιστορικά ονόματα παραμένουν χωριστά. Σύνδεση μοναδικού ονόματος με διαφορετική ομάδα σημειώνεται ως προσωρινή.','Rankings link by official DAI registration number where supplied. Monthly Excel results sheets omit DAI: we match exact name and team across the same month’s ranking lists. Unique exact names can be provisionally linked when the team is blank or differs. Ambiguous names remain separate. Before registration numbers appeared, historical rows are linked by an exact name and team, or a unique exact name across registered profiles. Repeated historical names remain separate. Exact-name matches with a different team are marked provisional. No fuzzy name matching is used.')}</p><h2>${
        L('Περιορισμοί κάλυψης','Coverage limitations')}</h2><p>${
        L('Τα ατομικά αποτελέσματα περιλαμβάνουν τις μηνιαίες λίστες και τα ελεγμένα φύλλα αγώνων. Τα ομαδικά προγράμματα ενημερώνονται ξεχωριστά και μπορεί να έχουν πιο πρόσφατα σκορ. Οι ημερομηνίες ορισμού δεν θεωρούνται ημερομηνίες διεξαγωγής. Οι αμφίσημες γραμμές, οι μη διαθέσιμες περίοδοι και τα μη αναγνώσιμα τμήματα καταγράφονται αναλυτικά παρακάτω. Δεν συμπληρώνουμε κενά με υποθετικούς αγώνες.','Singles coverage includes imported monthly workbooks and reviewed match sheets. Team schedules are collected separately and may have more recent scores. Scheduled deadlines are not treated as actual play dates. Ambiguous rows, missing periods and unparsed document sections are listed below. Gaps are not filled with inferred results.')}</p><h2>${L('Διορθώσεις','Corrections')}</h2><p>${
        L('Αν ένα αποτέλεσμα, ένα όνομα ή μια ομάδα είναι λάθος, στείλτε αναφορά. Η αναφορά είναι δημόσια στο GitHub: μη γράφετε περισσότερα προσωπικά στοιχεία από όσα χρειάζονται.','If a result, a name or a team is wrong, send a report. Reports are public on GitHub: include no more personal detail than needed.')} ${
        reportTag()}</p>${feedbackNote()}${visitsNote()}<p>${
        external('https://www.pofepa.gr/',L('Ιστότοπος ΠΟΦΕΠΑ','POFΕPA website'))} · ${
        external(db.ranking_index,L('Επίσημο αρχείο κατατάξεων','Official ranking archive'))}</p><button class="button secondary" data-export="data">${
        L('Λήψη δεδομένων (JSON, gzip)','Download dataset (JSON, gzip)')}</button> <button class="button secondary" data-export="matches">${
        L('Αγώνες CSV','Matches CSV')}</button></div>`;
  }
  // Long audit lists are paginated so the explanations stay at the top of the page.
  const ABOUT_PAGE_SIZE=25;
  const aboutJumps={sheetpage:'about-sheet-list',docpage:'about-documents',sourcepage:'about-sources'};
  const fileName=url=>decodeURIComponent(url.split('/').at(-1));
  function sourceInventory(){const c=db.coverage;
    return `<div class="section-title"><h2 id="about-sources" tabindex="-1">${L('Εισαγμένες πηγές','Imported sources')}</h2></div>`+
      paged(db.sources,rows=>table([L('Αρχείο / σελίδα','File / page'),L('Ανάκτηση UTC','Retrieved UTC'),L('SHA-256','SHA-256')],rows.map(s=>`<tr><td class="source-cell">${
        external(s.url,fileName(s.url))}</td><td>${E(s.retrieved_at)}</td><td><details><summary>${
        s.sha256.slice(0,12)}…</summary><code style="overflow-wrap:anywhere">${s.sha256}</code></details></td></tr>`).join('')),'sourcepage',ABOUT_PAGE_SIZE,L('πηγές','sources'))+
      `<details class="panel panel-pad"><summary>${
        L('Σελίδες και αγωνιστικές που χρειάζονται ξεχωριστή εισαγωγή','Pages and rounds needing separate ingestion')} (${
        c.deferred.length})</summary>${
        table([L('Πηγή','Source'),L('Αιτία','Reason')],c.deferred.map(d=>`<tr><td>${external(d.url,d.label)}</td><td>${
          E(d.reason)}${d.printed_results!==undefined?' · '+num(d.printed_results)+' '+L('αποτελέσματα στη σελίδα','results printed'):''}</td></tr>`).join(''))}</details>`;
  }
  function about(){
    return aboutBase()+matchSheetCoverage()+documentReviews()+`<section class="panel panel-pad"><h2>${
      L('ΔΑΙ με διαφορετικά ονόματα','Registration numbers with changed names')}</h2><p>${
      L('Οι παρακάτω παραλλαγές διατηρούνται σε χωριστά προφίλ μέχρι να ελεγχθούν, ακόμη και όταν φαίνονται σαν απλά ορθογραφικά λάθη.','These variants remain separate profiles pending review, even when they appear to be spelling corrections.')}</p>${
      table(['ΔΑΙ',L('Ονόματα στις πηγές','Names in source')],db.coverage.identity_conflicts.map(c=>`<tr><td>${
        E(c.registration)}</td><td>${c.names.map(E).join('<br>')}</td></tr>`).join(''))}</section>`+sourceInventory();
  }
  // What's new: what the latest data update added (scripts/latest_update.py builds db.latest).
  // Listed by arrival, not by date played: an update often brings results from earlier weeks.
  const plural=(n,el1,el,en1,en)=>num(n)+' '+(n===1?L(el1,en1):L(el,en));
  const teamCell=(id,name)=>clubs.has(id)?cLink(id):E(name);
  function homeLatest(){const t=db.latest_update;if(!t)return '';
    const parts=[];
    if(t.fixtures)parts.push(plural(t.fixtures,'ομαδικό αποτέλεσμα','ομαδικά αποτελέσματα','team result','team results'));
    if(t.matches)parts.push(plural(t.matches,'ατομικός αγώνας','ατομικοί αγώνες','singles result','singles results'));
    for(const p of t.ranking_periods)parts.push(L('κατάταξη ','ranking ')+month(p));
    return `<section class="panel tile latest-tile" aria-labelledby="home-latest"><h2 id="home-latest">${
      L('Νέα στο αρχείο','What’s new')}</h2><p class="muted">${L('Ενημέρωση της','Update of')} ${datefmt(t.as_of)}</p><p class="latest-teaser">${
      parts.length?E(parts.join(' · ')):L('Χωρίς νέα αποτελέσματα','No new results')}</p><a class="latest-more" href="#latest">${
      L('Τι πρόσθεσε η ενημέρωση','What the update added')} →</a></section>`;
  }
  function latestList(id,title,note,items,total,render){
    const rest=total-items.length;
    return `<section class="panel tile" aria-labelledby="${id}"><h3 id="${id}">${E(title)}</h3><p class="muted">${E(note)}</p>${
      items.length?`<ol class="tile-list">${items.map(render).join('')}</ol>`:`<p>${L('Καμία εγγραφή.','None.')}</p>`}${
      rest>0?`<p class="tile-note">${L('και ακόμη','and')} ${num(rest)}${L('',' more')}</p>`:''}</section>`;
  }
  function latestHighlights(h,id){
    const upsets=h.upsets.length?`<section class="panel" aria-labelledby="${id}-upsets"><div class="card-head"><div><h3 id="${id}-upsets">${
      L('Νίκες επί αθλητών με καλύτερη θέση','Wins over better-ranked players')}</h3><p class="muted">${
      plural(h.upsets_total,'τέτοια νίκη','τέτοιες νίκες','such win','such wins')}${h.upsets_total>h.upsets.length?L(' · οι μεγαλύτερες διαφορές θέσεων',' · the largest gaps in position'):''}</p></div></div>${
      table([L('Νικητής · σκορ · ηττημένος','Winner · score · loser'),L('Διαφορά θέσεων','Gap')],h.upsets.map(u=>`<tr><td class="upset"><span>${
        pLink(u.winner)} <small>#${num(u.ranks[0])}</small></span><b class="score">${u.score.join('–')}</b><span>${
        pLink(u.loser)} <small>#${num(u.ranks[1])}</small></span><span class="meta">${datefmt(u.date)}${
        events.has(u.event)?' · '+link('event/'+u.event,events.get(u.event).name):''}</span></td><td class="number"><b>${num(u.ranks[0]-u.ranks[1])}</b>${
        u.period?`<span class="meta">${L('κατάταξη','ranking')} ${E(month(u.period))}</span>`:''}</td></tr>`).join(''))}</section>`:'';
    const debuts=latestList(id+'-debuts',L('Πρώτες εμφανίσεις','First appearances'),
      L('Αθλητές με τον πρώτο τους αγώνα στο αρχείο εδώ.','Players whose first archived match is among these.'),h.debuts,h.debuts_total,
      d=>`<li><span class="grow">${pLink(d.player)}</span><span class="muted mono">${datefmt(d.date)}</span></li>`);
    const milestones=latestList(id+'-milestones',L('Ορόσημα','Milestones'),
      L('100ός, 250ός, 500ός ή 1000ός αγώνας στο αρχείο.','100th, 250th, 500th or 1000th archived match.'),h.milestones,h.milestones.length,
      m=>`<li><span class="gain">${num(m.count)}${L('ός','th')}</span><span class="grow">${pLink(m.player)}</span><span class="muted mono">${datefmt(m.date)}</span></li>`);
    return upsets+`<div class="latest-tiles">${debuts}${milestones}</div>`;
  }
  function latestTeams(rows){
    if(!rows.length)return `<p class="chart-note">${L('Η ενημέρωση δεν έφερε νέα ομαδικά αποτελέσματα.','This update brought no new team results.')}</p>`;
    const groups=new Map();
    for(const f of rows){if(!groups.has(f.event))groups.set(f.event,[]);groups.get(f.event).push(f);}
    return [...groups].map(([id,fixtures])=>{const e=events.get(id),dated=fixtures.some(f=>f.date);
      return `<section class="panel" aria-label="${E(e?.name||id)}"><div class="card-head"><div><h3>${e?link('event/'+id,eventTitle(e)):E(id)}</h3>${
        e?`<p class="muted">${E(e.season)}${eventPlace(e,'')?' · '+E(eventPlace(e,'')):''}</p>`:''}</div><span class="muted">${
        plural(fixtures.length,'αποτέλεσμα','αποτελέσματα','result','results')}</span></div>${
        table([L('Γηπεδούχος','Home team'),L('Σκορ','Score'),L('Φιλοξενούμενος','Away team'),...(dated?[L('Ημερομηνία αγώνα','Match date')]:[])],fixtures.map(f=>`<tr><td class="latest-team">${
          teamCell(f.clubs[0],f.home)}</td><td class="score">${f.score.join(' – ')}</td><td class="latest-team">${
          teamCell(f.clubs[1],f.away)}</td>${dated?`<td>${f.date?datefmt(f.date):'—'}</td>`:''}</tr>`).join(''),'latest-fixtures')}</section>`;
    }).join('');
  }
  function latestRanking(r,u){
    if(!r)return '';
    const latest=nationalSnapshot('ΓΕΝΙΚΟΣ',latestPeriod),previous=previousSnapshot('ΓΕΝΙΚΟΣ');
    const arrived=u?.current?(u.ranking_periods.includes(r.period)?L('Ο μήνας αυτός ήρθε με την τελευταία ενημέρωση.','This month arrived with the latest update.'):
      L('Ο μήνας αυτός ήταν ήδη στο αρχείο πριν από την τελευταία ενημέρωση.','This month was already in the archive before the latest update.')):'';
    const row=(pid,rank,extra='')=>`<li><span class="grow">${pLink(pid)}</span><span class="muted mono">#${rank??'—'}${extra}</span></li>`;
    return `<div class="section-title"><h2 id="latest-ranking">${L('Γενική κατάταξη','Overall ranking')}: ${E(month(r.period))} ${
      L('έναντι','against')} ${E(month(r.previous))}</h2>${link('rankings',L('Ολόκληρος ο πίνακας','The full table'),{class:'GENERAL'})}</div>${arrived?`<p class="chart-note">${arrived}</p>`:''}<div class="latest-tiles">${
      latest?.rows&&previous?.rows&&previous.period===r.previous?homeGainers(latest,previous):''}${
      latestList('latest-entries',L('Νέοι στη λίστα','New in the list'),plural(r.entries_total,'αθλητής','αθλητές','player','players'),r.entries,r.entries_total,
        ([pid,rank,points])=>row(pid,rank,` · ${num(points,3)} ${L('β.','pts')}`))}${
      latestList('latest-exits',L('Εκτός λίστας','No longer listed'),plural(r.exits_total,'αθλητής','αθλητές','player','players')+' '+L('της λίστας του','listed in')+' '+month(r.previous),r.exits,r.exits_total,
        ([pid,rank])=>row(pid,rank))}</div>`;
  }
  function latestPage(){
    const page=db.latest,u=page?.update,w=page?.workbook;
    let body=pageHead(L('Νέα στο αρχείο','What’s new'),L('Ό,τι πρόσθεσε η τελευταία ενημέρωση από τον ιστότοπο της ΠΟΦΕΠΑ.','What the latest update from the POFEPA site added.'));
    if(!page)return body+empty(L('Δεν υπάρχουν στοιχεία για την τελευταία ενημέρωση.','There is no information about the latest update.'));
    if(!u)body+=`<div class="notice">${L('Δεν έχει καταγραφεί ακόμη ενημέρωση.','No update has been recorded yet.')}</div>`;
    else{
      if(!u.current)body+=`<div class="notice">${L('Το αρχείο άλλαξε μετά από αυτή την ενημέρωση, με αλλαγή που δεν έγινε μέσω της εβδομαδιαίας ενημέρωσης (έλεγχος πηγών','The archive changed after this update through a change made outside the weekly update (sources checked')} ${
        datefmt(page.as_of)}). ${L('Η σελίδα δείχνει ό,τι πρόσθεσε η ενημέρωση της','This page shows what the update of')} ${datefmt(u.as_of)}${L('.',' added.')}</div>`;
      body+=`<div class="section-title"><h2 id="latest-update">${L('Ενημέρωση της','Update of')} ${datefmt(u.as_of)}</h2></div>${
        u.previous_as_of?`<p class="chart-note">${L('Σε σύγκριση με την προηγούμενη ενημέρωση','Compared with the previous update')} (${datefmt(u.previous_as_of)}).${
        u.unmatched?' '+plural(u.unmatched,'εγγραφή','εγγραφές','record','records')+' '+L('της ενημέρωσης διορθώθηκαν έκτοτε και δεν εμφανίζονται.','from this update were corrected since and are not shown.'):''}</p>`:''}<div class="metric-grid">${
        metric(num(u.fixtures.length),L('νέα ομαδικά αποτελέσματα','new team results'))}${
        metric(num(u.singles?.matches||0),L('νέοι ατομικοί αγώνες','new singles results'))}${
        metric(num(u.singles?.debuts_total||0),L('πρώτες εμφανίσεις','first appearances'))}${
        metric(u.ranking_periods.length?u.ranking_periods.map(month).map(E).join(', '):'—',L('νέος μήνας κατάταξης','new ranking month'))}</div>`;
      body+=`<h2 class="latest-sub">${L('Ομαδικά αποτελέσματα','Team results')}</h2>${latestTeams(u.fixtures)}`;
      body+=`<h2 class="latest-sub">${L('Ατομικοί αγώνες','Singles results')}</h2>`+(w?.in_update?`<p class="chart-note">${
        L('Η ενημέρωση έφερε τη μηνιαία λίστα κατάταξης του','This update brought the monthly ranking workbook for')} ${E(month(w.period))}${
        L(' · οι αγώνες της είναι παρακάτω.','; its results are below.')}</p>`:u.singles?latestHighlights(u.singles,'latest-update'):
        `<p class="chart-note">${L('Η ενημέρωση δεν έφερε ατομικούς αγώνες. Αυτοί έρχονται μία φορά τον μήνα, με τη μηνιαία λίστα κατάταξης της ΠΟΦΕΠΑ· η νεότερη είναι παρακάτω.','This update brought no singles results. They arrive once a month with the federation’s ranking workbook; the newest one is below.')}</p>`);
    }
    if(w)body+=`<div class="section-title"><h2 id="latest-workbook">${L('Νεότερη μηνιαία λίστα κατάταξης','Newest monthly ranking workbook')}: ${
      E(month(w.period))}</h2></div><p class="chart-note">${plural(w.matches,'ατομικός αγώνας','ατομικοί αγώνες','singles result','singles results')} ${
      L('από','from')} ${w.files.map(f=>external(sources.get(f.source)?.url,f.filename)+(f.retrieved?' ('+L('ανάκτηση','retrieved')+' '+datefmt(f.retrieved)+')':'')).join(', ')}. ${
      L('Η λίστα φέρνει τους αγώνες που δηλώθηκαν στην ΠΟΦΕΠΑ για τον μήνα της.','The workbook brings the results reported to the federation for its month.')}</p>${latestHighlights(w,'latest-workbook')}`;
    return body+latestRanking(page.ranking,u);
  }
  // Records: records counted from the archive's singles matches (scripts/records.py builds db.records).
  // The hosted site loads them only here; the offline edition carries them in its catalog.
  const RECORDS='data/records.json.gz';
  const recordSpan=({min,max})=>min===max?num(max):num(min)+'–'+num(max);
  const recordYears=days=>new Intl.NumberFormat(lang==='el'?'el-GR':'en-GB',{minimumFractionDigits:1,maximumFractionDigits:1}).format(days/365.25)+' '+L('έτη','years');
  function recordList(id,title,note,list,value,detail){
    const rows=list?.rows||[];
    return `<section class="panel tile records-tile" aria-labelledby="${id}"><h3 id="${id}">${E(title)}</h3><p class="muted">${E(note)}</p>${
      rows.length?`<ol class="tile-list records-list">${rows.map(r=>`<li><span class="records-rank">${
        num(r.rank)}</span><span class="grow">${pLink(r.player)}<small class="records-detail">${detail(r)}</small></span><b class="mono">${
        value(r)}</b></li>`).join('')}</ol>`:`<p>${L('Καμία εγγραφή.','None.')}</p>`}${
      list?.more_tied?`<p class="tile-note">${L(`και ακόμη ${num(list.more_tied)} με την ίδια τιμή`,`and ${num(list.more_tied)} more on the same figure`)}</p>`:''}</section>`;
  }
  function recordUpsets(list,season){
    const rows=list?.rows||[];
    return `<section class="panel records-upsets" aria-labelledby="records-upsets"><div class="card-head"><div><h3 id="records-upsets">${
      L('Μεγαλύτερες εκπλήξεις','Biggest upsets')}</h3><p class="muted">${
      L('Νίκες επί αθλητή με καλύτερη θέση, με τη μεγαλύτερη διαφορά θέσεων. Θέσεις από την τελευταία γενική κατάταξη που δημοσιεύθηκε πριν από τον μήνα του αγώνα, όπως στις σελίδες αθλητών και στα Νέα.',
        'Wins over a better-placed athlete, by the largest gap in position. Positions come from the latest general ranking published before the match month, as on athlete pages and What’s new.')} ${
      plural(list?.eligible||0,'τέτοια νίκη','τέτοιες νίκες','such win','such wins')}${season?L(' αυτή την περίοδο',' this season'):L(' στο αρχείο',' in the archive')}.</p></div></div>${
      rows.length?table([L('Θέση','Rank'),L('Νικητής · σκορ · ηττημένος','Winner · score · loser'),L('Διαφορά θέσεων','Gap')],rows.map(u=>`<tr><td class="number">${num(u.rank)}</td><td class="upset"><span>${
        pLink(u.winner)} <small>#${num(u.ranks[0])}</small></span><b class="score">${u.score.join('–')}</b><span>${
        pLink(u.loser)} <small>#${num(u.ranks[1])}</small></span><span class="meta">${datefmt(u.date)}${
        events.has(u.event)?' · '+link('event/'+u.event,events.get(u.event).name):''}</span></td><td class="number"><b>${num(u.ranks[0]-u.ranks[1])}</b>${
        u.period?`<span class="meta">${L('κατάταξη','ranking')} ${E(month(u.period))}</span>`:''}</td></tr>`).join('')):`<p class="panel-pad">${L('Καμία εγγραφή.','None.')}</p>`}${
      list?.more_tied?`<p class="tile-note panel-pad">${L(`και ακόμη ${num(list.more_tied)} με την ίδια διαφορά`,`and ${num(list.more_tied)} more with the same gap`)}</p>`:''}</section>`;
  }
  function recordCoverage(c){
    const years=[...c.years].sort((a,b)=>a[1]-b[1]||(a[0]<b[0]?-1:1)),most=years.at(-1);
    return `<p class="chart-note">${L('Τα ατομικά αποτελέσματα του αρχείου καλύπτουν','The archive’s singles results run from')} ${datefmt(c.first)} – ${datefmt(c.last)}.</p><details class="records-years"><summary>${
      L('Κάλυψη ανά περιοχή πηγής και έτος','Coverage by source region and year')}</summary><p>${
      L('Κάθε αγώνας μετράει μία φορά, στην κύρια περιοχή της πηγής του.','Each match counts once, under its source’s primary region.')}</p><ul>${
      c.regions.map(r=>`<li>${E(regionName(r.region)||r.region)}: ${datefmt(r.first)} – ${datefmt(r.last)} · ${plural(r.matches,'αγώνας','αγώνες','match','matches')}</li>`).join('')}</ul><p>${
      L('Αγώνες ανά έτος','Matches per year')}: ${c.years.map(([y,n])=>`${E(y)}: ${num(n)}`).join(' · ')}. ${
      L('Λιγότεροι','Fewest')}: ${E(years[0][0])} (${num(years[0][1])}); ${L('περισσότεροι','most')}: ${E(most[0])} (${num(most[1])}).</p><p>${
      L(`Ονόματα χωρίς συνδεδεμένο αθλητή (${num(c.placeholders)} προσωρινές ταυτότητες) δεν κατέχουν ρεκόρ· οι αγώνες τους μετρούν για τους αντιπάλους τους, όπως στις σελίδες αθλητών.`,
        `Names without a linked athlete (${num(c.placeholders)} placeholder identities) hold no record; their matches count for their opponents, as on athlete pages.`)}</p></details>`;
  }
  function recordsPage(){
    const page=db.records;
    const head=pageHead(L('Ρεκόρ','Records'),L('Ρεκόρ από τους ατομικούς αγώνες του αρχείου.','Records from the singles matches in this archive.'));
    if(!page)return head+empty(L('Δεν υπάρχουν στοιχεία ρεκόρ.','No records are available.'));
    const season=param('scope')==='season'&&page.season,division=page.divisions?.[param('division')]?param('division'):'';
    const scope=(division?page.divisions[division]:page.scopes)[season?'season':'all'],lists=scope.lists;
    // Scope and division chips; each keeps the other's choice.
    const chip=(label,params,active)=>`<a href="${E(href('records',params))}" class="${active?'active':''}" ${active?'aria-current="page"':''}>${label}</a>`;
    const keep=(key,value)=>value?{[key]:value}:{};
    const min=page.minimums[season?'season':'all'],short=s=>s.length===9?s.slice(0,5)+s.slice(7):s;
    const wl=(w,n)=>`${num(w)}–${num(n-w)}`;
    const tiles=[
      recordList('records-played',L('Περισσότεροι αγώνες','Most matches played'),plural(lists.played.eligible,'αθλητής με αγώνες','αθλητές με αγώνες','athlete with matches','athletes with matches'),lists.played,
        r=>num(r.played),r=>`${plural(r.wins,'νίκη','νίκες','win','wins')}`),
      recordList('records-wins',L('Περισσότερες νίκες','Most wins'),L('Νίκες σε ατομικούς αγώνες','Singles wins'),lists.wins,
        r=>num(r.wins),r=>L(`σε ${num(r.played)} αγώνες`,`in ${num(r.played)} matches`)),
      recordList('records-rate',L('Υψηλότερο ποσοστό νικών','Best win rate'),L(`Τουλάχιστον ${num(min.matches)} αγώνες · ${num(lists.win_rate.eligible)} αθλητές`,`At least ${num(min.matches)} matches · ${num(lists.win_rate.eligible)} athletes`),lists.win_rate,
        r=>percent(r.wins/r.played),r=>`${wl(r.wins,r.played)} ${L('νίκες–ήττες','won–lost')}`),
      recordList('records-streak',L('Μεγαλύτερο σερί νικών','Longest winning streak'),L('Συνεχόμενες νίκες, από την πρώτη έως την τελευταία ημέρα του σερί','Consecutive wins, from the first to the last day of the run'),lists.streak,
        r=>recordSpan(r),r=>`${datefmt(r.from)} – ${datefmt(r.to)}`),
      recordList('records-deciding',L('Περισσότερες νίκες με 3–2','Most 3–2 wins'),L('Νίκες στο πέμπτο σετ','Wins in a deciding fifth game'),lists.deciding_wins,
        r=>num(r.wins),r=>L(`${wl(r.wins,r.deciding)} σε αγώνες 3–2`,`${wl(r.wins,r.deciding)} in 3–2 matches`)),
      recordList('records-deciding-rate',L('Καλύτερο ρεκόρ στο 3–2','Best deciding-game record'),L(`Τουλάχιστον ${num(min.deciding)} αγώνες 3–2 · ${num(lists.deciding_rate.eligible)} αθλητές`,`At least ${num(min.deciding)} matches going to 3–2 · ${num(lists.deciding_rate.eligible)} athletes`),lists.deciding_rate,
        r=>percent(r.wins/r.deciding),r=>`${wl(r.wins,r.deciding)} ${L('νίκες–ήττες','won–lost')}`),
      ...(lists.span?[recordList('records-span',L('Μεγαλύτερη πορεία στο αρχείο','Longest careers in the archive'),L('Από τον πρώτο έως τον τελευταίο αγώνα στο αρχείο','From the first to the last archived match'),lists.span,
        r=>recordYears(r.days),r=>`${datefmt(r.first)} – ${datefmt(r.last)}`)]:[]),
      ...(lists.seasons?[recordList('records-seasons',L('Περισσότερες περίοδοι με αγώνες','Most seasons with matches'),L('Αγωνιστικές περίοδοι με τουλάχιστον έναν αγώνα','Seasons with at least one archived match'),lists.seasons,
        r=>num(r.seasons),r=>`${E(short(r.first))} – ${E(short(r.last))} · ${plural(r.played,'αγώνας','αγώνες','match','matches')}`)]:[]),
    ];
    return head+`${
      recordCoverage(page.coverage)}${
      page.season?`<nav class="chips" aria-label="${L('Εύρος','Scope')}">${
        chip(L('Όλα τα χρόνια','All time'),keep('division',division),!season)}${
        chip(L('Περίοδος ','Season ')+E(short(page.season)),{scope:'season',...keep('division',division)},season)}</nav>`:''}${
      page.divisions?`<nav class="chips records-divisions" aria-label="${L('Κατηγορία','Division')}">${
        chip(L('Όλοι οι αθλητές','All athletes'),keep('scope',season&&'season'),!division)}${
        ['BET','ANE'].map(d=>chip(typeName(d),{...keep('scope',season&&'season'),division:d},division===d)).join('')}</nav>`:''}<p class="chart-note">${
      season?L(`Μόνο οι ${num(scope.matches)} αγώνες της περιόδου ${short(page.season)}, της νεότερης στο αρχείο.`,`Only the ${num(scope.matches)} matches of the ${short(page.season)} season, the newest in the archive.`):
        L(`Όλοι οι ${num(scope.matches)} ατομικοί αγώνες του αρχείου.`,`All ${num(scope.matches)} singles matches in the archive.`)}${
      division?' '+typeName(division)+': '+plural(scope.athletes,'αθλητής','αθλητές','athlete','athletes')+'.':''}</p><div class="records-grid">${
      tiles.join('')}</div>${recordUpsets(lists.upsets,season)}`;
  }
  const followLabel=on=>on?`<span aria-hidden="true">★</span> ${L('Ακολουθείτε','Following')}`:`<span aria-hidden="true">☆</span> ${L('Ακολούθηση','Follow')}`;
  function followButton(kind,id){const on=Boolean(follows[kind][id]);
    return `<span class="follow-control"><button type="button" class="button secondary follow" data-follow="${kind}" data-id="${E(id)}" aria-pressed="${on}">${
      followLabel(on)}</button><span class="follow-status" role="status"></span></span>`;
  }
  // Updates the button in place, so focus stays on it, and redraws the menu.
  function toggleFollow(button){
    const kind=button.dataset.follow,id=button.dataset.id,was=Boolean(follows[kind][id]);
    let message='';
    if(!was&&Object.keys(follows[kind]).length>=Pofepa.FOLLOW_LIMIT)message=L(`Μπορείτε να ακολουθείτε έως ${Pofepa.FOLLOW_LIMIT}.`,`You can follow up to ${Pofepa.FOLLOW_LIMIT}.`);
    else{const now=was?null:followNow(kind,id)||{seen:null,played:null,points:null};
      if(saveFollows(fresh=>{if(was)delete fresh[kind][id];else fresh[kind][id]=now;})){if(now)followSeen[kind][id]=now;}
      else message=L('Ο browser δεν επιτρέπει αποθήκευση σε αυτή τη σελίδα.','This browser does not allow saving on this page.');
    }
    const on=Boolean(follows[kind][id]);
    button.setAttribute('aria-pressed',String(on));button.innerHTML=followLabel(on);
    const status=button.parentElement?.querySelector('.follow-status');
    if(status)status.textContent=message||(on?L('Αποθηκεύτηκε σε αυτόν τον browser.','Saved in this browser.'):L('Αφαιρέθηκε.','Removed.'));
    const top=app.querySelector?.('.topbar');if(top){top.outerHTML=header();syncNav();}
  }
  const followNote=()=>L('Η λίστα αποθηκεύεται μόνο σε αυτόν τον browser και δεν στέλνεται πουθενά.','This list is kept only in this browser and is never sent anywhere.');
  function pointsChange(now,before){
    if(now==null||before==null||now===before)return '';
    return ` · <span class="${now>before?'gain':'loss'}">${now>before?'+':'−'}${num(Math.abs(now-before),3)}</span> ${L('από την προηγούμενη επίσκεψη','since your previous visit')}`;
  }
  function followingPage(){
    const ids=Object.keys(follows.players),teams=Object.keys(follows.clubs),shown=8;
    const head=pageHead(L('Ακολουθώ','Following'),followNote());
    if(!ids.length&&!teams.length)return head+empty(L('Δεν ακολουθείτε ακόμη κανέναν. Πατήστε «Ακολούθηση» στη σελίδα ενός αθλητή ή μιας ομάδας.',
      'You are not following anyone yet. Press “Follow” on an athlete’s or a team’s page.'));
    let fresh=0;const seenNow={players:{},clubs:{}};
    const status=(rows,before,all)=>rows.length?'':`<p class="muted">${before.seen?
      L('Κανένα νέο αποτέλεσμα από την προηγούμενη επίσκεψη.','No new results since your previous visit.'):
      L('Από την επόμενη επίσκεψή σας εδώ θα βλέπετε τα νέα αποτελέσματα.','New results show here from your next visit.')} ${all}</p>`;
    const failed=`<p class="muted">${L('Τα αποτελέσματα δεν φορτώθηκαν. Δοκιμάστε ξανά αργότερα.','The results could not be loaded. Please try again later.')}</p>`;
    const athleteCards=ids.map(id=>{
      const p=players.get(id),now=followNow('players',id),before=followSeen.players[id]||{},rank=latestRows.get(id);
      const info=`<p class="muted">${cLink(p.club)}${rank?` · ${L('Θέση','Rank')} ${num(rank[1])} · ${num(rank[2],3)} ${L('βαθμοί','points')} (${E(month(latestPeriod))})${
        pointsChange(now?.points,before.points)}`:''}</p>`;
      let body=failed;
      if(now){
        const rows=Pofepa.unseenRows(newestFirst(matchesByPlayer.get(id)||[]),m=>Pofepa.followMatchKey(m,id),before.seen);
        fresh+=rows.length;seenNow.players[id]=now;
        body=rows.length?`<p><b>${plural(rows.length,'νέο αποτέλεσμα','νέα αποτελέσματα','new result','new results')}</b></p>${matchTable(rows.slice(0,shown),id)}${
          rows.length>shown?`<p>${link('player/'+id,L('Όλοι οι αγώνες','All matches'))}</p>`:''}`:status(rows,before,link('player/'+id,L('Όλοι οι αγώνες','All matches')));
      }
      return `<section class="panel follow-card"><div class="card-head"><h3>${pLink(id)}</h3>${followButton('players',id)}</div>${info}${body}</section>`;
    });
    const teamCards=teams.map(id=>{
      const now=followNow('clubs',id),before=followSeen.clubs[id]||{};
      let body=failed;
      if(now){
        const rows=Pofepa.unseenRows(teamResults(id),Pofepa.followFixtureKey,before.seen);
        fresh+=rows.length;seenNow.clubs[id]=now;
        body=rows.length?`<p><b>${plural(rows.length,'νέο αποτέλεσμα','νέα αποτελέσματα','new result','new results')}</b></p>${fixtureTable(rows.slice(0,shown))}${
          rows.length>shown?`<p>${cLink(id)}</p>`:''}`:status(rows,before,link('team/'+id,L('Όλες οι συναντήσεις','All fixtures')));
      }
      return `<section class="panel follow-card"><div class="card-head"><h3>${cLink(id)}</h3>${followButton('clubs',id)}</div>${body}</section>`;
    });
    const section=(title,cards)=>cards.length?`<div class="section-title"><h2>${E(title)}</h2></div><div class="follow-list">${cards.join('')}</div>`:'';
    const html=head+`<p class="chart-note">${fresh?plural(fresh,'νέο αποτέλεσμα','νέα αποτελέσματα','new result','new results')+' '+L('από την προηγούμενη επίσκεψη.','since your previous visit.'):
      L('Τίποτα νέο από την προηγούμενη επίσκεψη.','Nothing new since your previous visit.')}</p>`+
      section(L('Αθλητές','Players'),athleteCards)+section(L('Ομάδες','Teams'),teamCards);
    // Recorded as seen once the page is built; an athlete or team unfollowed in another tab stays unfollowed.
    if(Object.keys(seenNow.players).length||Object.keys(seenNow.clubs).length)saveFollows(stored=>{
      for(const kind of ['players','clubs'])for(const [id,entry] of Object.entries(seenNow[kind]))if(stored[kind][id])stored[kind][id]=entry;});
    return html;
  }
  // Home: counts from the bootstrap only (matches played, latest points), no download.
  function homeFollowing(){
    const ids=Object.keys(follows.players),teams=Object.keys(follows.clubs);
    if(!ids.length&&!teams.length)return '';
    const line=id=>{const e=follows.players[id],played=statsByPlayer.get(id)?.played,extra=e.played!=null&&played>e.played?played-e.played:0;
      const points=latestRows.get(id)?.[2],diff=e.points!=null&&points!=null&&points!==e.points?points-e.points:null;
      const notes=[extra?'+'+plural(extra,'αποτέλεσμα','αποτελέσματα','result','results'):'',diff!=null?`<span class="${diff>0?'gain':'loss'}">${diff>0?'+':'−'}${num(Math.abs(diff),3)}</span> ${L('βαθμοί','points')}`:''].filter(Boolean);
      return `<li><span class="grow">${pLink(id)}</span><span class="muted">${notes.join(' · ')||L('τίποτα νέο','nothing new')}</span></li>`;};
    return `<section class="panel tile" aria-labelledby="home-following"><h2 id="home-following">${L('Ακολουθώ','Following')}</h2><p class="muted">${
      L('Από την προηγούμενη επίσκεψη','Since your previous visit')}</p><ol class="tile-list">${ids.slice(0,6).map(line).join('')}${
      teams.slice(0,Math.max(0,6-ids.length)).map(id=>`<li><span class="grow">${cLink(id)}</span></li>`).join('')}</ol><p>${
      link('following',L('Όλα τα νέα','See what’s new'))}</p></section>`;
  }
  // "This is me" (myId, above route): the control on an athlete's page, and the
  // card Home shows for the marked athlete.
  const meLabel=p=>String(p?.category||'').startsWith('ΓΥΝ')?L('Αυτή είμαι εγώ','This is me'):L('Αυτός είμαι εγώ','This is me');
  const meUndo=()=>L('Αναίρεση','Undo');
  function meControl(p){const on=myId()===p.id,label=meLabel(p);
    return `<div class="me-control"><span class="me-mark"${on?'':' hidden'}><span aria-hidden="true">✓</span> ${E(label)}</span><button type="button" class="me-toggle" data-me="${
      E(p.id)}"${on?` aria-label="${E(meUndo()+': '+label)}"`:''}>${E(on?meUndo():label)}</button><span class="me-status" role="status"></span></div>`;
  }
  // Updates the control in place, so focus stays on the button.
  function toggleMe(button){
    const id=button.dataset.me,p=players.get(id),was=myId()===id;
    let message='';
    try{if(was)localStorage.removeItem(ME_KEY);else localStorage.setItem(ME_KEY,Pofepa.writeMe(id));}
    catch{message=L('Ο browser δεν επιτρέπει αποθήκευση σε αυτή τη σελίδα.','This browser does not allow saving on this page.');}
    const on=myId()===id,label=meLabel(p),control=button.parentElement;
    button.textContent=on?meUndo():label;
    if(on)button.setAttribute('aria-label',meUndo()+': '+label);else button.removeAttribute('aria-label');
    const mark=control?.querySelector('.me-mark'),status=control?.querySelector('.me-status');
    if(mark)mark.hidden=!on;
    if(status)status.textContent=message||(on===was?'':on?L('Αποθηκεύτηκε.','Saved.'):L('Αφαιρέθηκε.','Removed.'));
  }
  // Its own listener, registered before the page's main ones.
  app.addEventListener('click',event=>{const button=event.target.closest?.('button');if(button?.dataset?.me)toggleMe(button);});
  /* Home, above the ranking: who I am, my latest general-ranking points and their
   * change from the list before, my last ten results as the athlete page's form
   * marks, my club's next fixtures, and a link to compare. One function with one
   * insertion point (home()). The bootstrap has the name, club and latest points;
   * the hosted edition downloads the rest after the page is drawn (the list
   * before, my archive, and the fixtures when I have a club) and fills each part
   * of the card in place, so its links and the keyboard focus stay where they are.
   * A part that is waiting holds its room (`me-wait` in style.css).
   */
  let meFilling='';
  const meNeeds=id=>({results:db.lazy&&!playerHistories.has(id)&&statsByPlayer.get(id)?.played!==0,previous:Boolean(previousSnapshot('ΓΕΝΙΚΟΣ'))&&!previousSnapshot('ΓΕΝΙΚΟΣ').rows,
    fixtures:clubs.has(players.get(id)?.club)&&!db.fixtures});
  function fillHomeMe(id){
    meFilling=id;
    const previous=previousSnapshot('ΓΕΝΙΚΟΣ'),needs=meNeeds(id);
    Promise.allSettled([
      needs.results?loadPlayer(id):null,
      needs.previous?fetchData(previous.archive).then(rows=>{previous.rows||=rows;}):null,
      needs.fixtures&&db.archives?.fixtures?fetchData(db.archives.fixtures).then(rows=>{db.fixtures||=rows;}):null,
    ]).then(()=>{
      meFilling='';
      const card=app.querySelector?.('#home-me');
      if(!card||current.name!=='home'||myId()!==id)return;
      // Only the parts that were drawn waiting: a part already complete keeps its links, and the focus on one.
      for(const part of meParts(id)){const place=card.querySelector(`[data-me-part="${part.key}"]`);if(!place?.classList.contains('me-wait'))continue;
        if(part.title!=null){const head=place.querySelector('h3');if(head)head.textContent=part.title;}
        const body=place.querySelector('.me-body');if(body)body.innerHTML=part.body;}
      card.removeAttribute('aria-busy');
    });
  }
  // The card's parts: `title` is a heading of plain text that changes once the part has loaded; `wait` says the part is not here yet.
  function meParts(id){
    const p=players.get(id),previous=previousSnapshot('ΓΕΝΙΚΟΣ'),needs=meNeeds(id),loading=meFilling===id;
    const pending=`<p class="muted">${loading?L('Φόρτωση…','Loading…'):L('Δεν φορτώθηκαν. Δοκιμάστε ξανά αργότερα.','Could not be loaded. Please try again later.')}</p>`;
    // Points and their change.
    const row=latestRows.get(id),before=previous?.rows?.find(r=>r[0]===id);
    let change='',moved='';
    if(row&&row[2]!=null&&previous?.rows){
      const diff=before&&before[2]!=null?row[2]-before[2]:null;
      moved=' '+movement(row[1],before?.[1],Boolean(before));
      if(diff!=null)change=`<p class="me-change"><span class="${diff>0?'gain':diff<0?'loss':'muted'}">${diff>0?'+':diff<0?'−':'±'}${num(Math.abs(diff),3)}</span> ${
        L('βαθμοί από','points since')} ${E(month(previous.period))}</p>`;
    }
    const parts=[{key:'points',head:`${L('Γενική κατάταξη','General ranking')} · ${E(month(latestPeriod))}`,body:`<p class="me-points">${
      row&&row[2]!=null?`<b>${num(row[2],3)}</b> ${L('βαθμοί','points')}${row[1]!=null?` · ${L('Θέση','Position')} ${num(row[1])}`:''}${moved}`:
        `<span class="muted">${L('εκτός πίνακα','not listed')}</span>`}</p>${change||(loading&&row&&row[2]!=null&&needs.previous?pending:'')}`,wait:Boolean(row&&row[2]!=null&&needs.previous)}];
    // The last ten results, as on the athlete page: each mark opens its place in the match history.
    if(needs.results)parts.push({key:'form',title:L('Τελευταίοι αγώνες','Latest matches'),body:pending,wait:true});
    else{
      const rows=newestFirst(matchesByPlayer.get(id)||[]),c=PofepaAthleteStats.career(rows,id,events,[]);
      const place=new Map(),seen=new Map();
      for(const m of rows){const season=events.get(m.event)?.season,n=seen.get(season)||0;seen.set(season,n+1);place.set(m.id,{season,page:Math.floor(n/10)});}
      const at=m=>{const {season,page}=place.get(m.id);return href('player/'+id,{...(season?{season}:{}),...(page?{page}:{})});};
      const describe=r=>`${r.won?L('Νίκη','Win'):L('Ήττα','Loss')} ${r.score.join('–')} · ${L('αντίπαλος','opponent')}: ${
        players.get(r.opponent)?.name||r.opponent} · ${datefmt(r.date)} · ${events.get(r.match.event)?.name||''}`;
      parts.push({key:'form',title:c.played?L(`Τελευταίοι ${c.form.length} αγώνες`,`Last ${c.form.length} matches`)+` · ${num(c.formRecord.wins)}–${num(c.formRecord.losses)}`:
        L('Τελευταίοι αγώνες','Latest matches'),body:c.played?`<ol class="form-strip" role="list" aria-label="${
        E(L(`Τελευταίοι ${c.form.length} αγώνες, πρώτα ο πιο πρόσφατος`,`Latest ${c.form.length} matches, newest first`))}">${c.form.map((r,i)=>{
        const cls=['form-mark',r.won?'won':'lost',r.date===c.form[0].date?'latest':'',i&&c.form[i-1].date!==r.date?'day-start':'',
          c.form[i-1]?.date===r.date||c.form[i+1]?.date===r.date?'same-day':'',c.form[i+1]?.date===r.date?'day-joined':''].filter(Boolean).join(' ');
        return `<li class="${cls}"><a href="${E(at(r.match))}" title="${E(describe(r))}" aria-label="${E(describe(r))}"><span aria-hidden="true">${
          r.won?L('Ν','W'):L('Η','L')}</span></a></li>`;}).join('')}</ol>`:`<p class="muted">${L('Δεν υπάρχουν αγώνες στο αρχείο.','No archived matches.')}</p>`});
    }
    // The club's next fixtures: the round as the source words it, and the opponent.
    if(clubs.has(p.club)){
      let body=pending;
      if(db.fixtures){
        const next=Pofepa.teamNext(db.fixtures,p.club,seasonOf,3,db.coverage.as_of);
        body=next.rows.length?`<ul class="me-fixtures">${next.rows.map(({round,fixture:f})=>{const other=f.clubs[0]===p.club?1:0;
          return `<li><span class="me-round">${E(round||L('Δεν αναφέρεται αγωνιστική','Round not specified'))}</span><span>${
            clubs.has(f.clubs[other])?cLink(f.clubs[other]):E(other?f.away:f.home)}</span></li>`;}).join('')}</ul>${
          next.total>next.rows.length?`<p>${link('team/'+p.club,L('Όλες','All')+' · '+num(next.total))}</p>`:''}`:
          `<p class="muted">${L('Καμία επόμενη συνάντηση.','No fixtures ahead.')}</p>`;
      }
      parts.push({key:'fixtures',head:`${L('Επόμενες συναντήσεις','Next fixtures')} · ${cLink(p.club)}`,body,wait:!db.fixtures});
    }
    return parts;
  }
  function homeMe(){
    const id=myId();if(!id)return '';
    const needs=meNeeds(id);
    if(db.lazy&&meFilling!==id&&(needs.results||needs.previous||(needs.fixtures&&db.archives?.fixtures)))fillHomeMe(id);
    const loading=meFilling===id;
    return `<section class="panel me-card" id="home-me" aria-labelledby="home-me-title"${loading?' aria-busy="true"':''}><div class="me-head"><div><div class="eyebrow">${
      L('Εγώ','Me')}</div><h2 id="home-me-title">${pLink(id)}</h2></div><a href="${E(href('h2h',{p1:id}))}">${
      L('Σύγκριση με άλλον αθλητή','Compare with someone')} →</a></div><div class="me-parts">${meParts(id).map(part=>
      `<div class="me-part${part.key==='form'?' me-form':''}${loading&&part.wait?' me-wait':''}" data-me-part="${part.key}"><h3>${
        part.title!=null?E(part.title):part.head}</h3><div class="me-body">${part.body}</div></div>`).join('')}</div></section>`;
  }
  /* Feedback form (#feedback; README, "Feedback form"). The site has no server, so the browser
   * posts the message to Web3Forms, which forwards it by email. FEEDBACK_KEY is that service's
   * access key; it is public by design (all it can do is send mail to its owner). While it is
   * empty the form, the links to it and its route are absent.
   */
  const FEEDBACK_URL='https://api.web3forms.com/submit';
  const FEEDBACK_KEY='e4632a59-f88d-4593-a338-f8254e0a719f';
  const FEEDBACK_PRIVACY_URL='https://web3forms.com/privacy';
  const FEEDBACK_TOPICS=[['idea','Ιδέα ή πρόταση','Idea or suggestion'],['broken','Κάτι δεν λειτουργεί','Something does not work'],
    ['unclear','Κάτι είναι δυσνόητο ή δύσκολο να βρεθεί','Something is unclear or hard to find'],['other','Κάτι άλλο','Something else']];
  const feedbackOn=()=>!!FEEDBACK_KEY;
  // What the visitor has typed lives here, so drawing the page again (a language switch, a failed
  // send) keeps it. `from` is the page they were on before opening the form; `trap` is a field
  // people never see.
  const fb={topic:'idea',message:'',email:'',trap:'',status:'idle',error:'',from:''};
  const feedbackErrors={
    empty:['Γράψτε ένα μήνυμα πριν από την αποστολή.','Write a message before sending.'],
    email:['Η διεύθυνση email δεν φαίνεται σωστή. Διορθώστε την ή αφήστε το πεδίο κενό.','The email address does not look right. Correct it or leave the field empty.'],
    failed:['Το μήνυμα δεν στάλθηκε. Ελέγξτε τη σύνδεσή σας και δοκιμάστε ξανά· το κείμενό σας δεν χάθηκε.','The message was not sent. Check your connection and try again; your text is still here.']};
  function feedbackPage(){
    const head=pageHead(L('Πώς να γίνει καλύτερο το αρχείο;','How can the archive be better?'),
      L('Γράψτε τι λείπει, τι δεν δουλεύει ή τι σας δυσκόλεψε. Κάθε μήνυμα διαβάζεται.','Say what is missing, what does not work or what was hard to find. Every message is read.'));
    if(fb.status==='sent')return head+`<div class="panel panel-pad feedback" role="status"><h2>${
      L('Ευχαριστούμε, το μήνυμα στάλθηκε.','Thank you, your message was sent.')}</h2><p>${
      L('Αν αφήσατε email, η απάντηση θα έρθει εκεί.','If you left an email address, the reply will come there.')}</p><p class="feedback-actions"><button class="button secondary" id="feedback-again" type="button">${
      L('Νέο μήνυμα','Send another')}</button><a class="button secondary" href="${E(fb.from||'#home')}">${L('Επιστροφή','Go back')}</a></p></div>`;
    const busy=fb.status==='sending';
    const page=fb.from?L(`η σελίδα από την οποία ήρθατε (${fb.from}), `,`the page you came from (${fb.from}), `):'';
    return head+`<form class="panel panel-pad feedback" id="feedback-form" novalidate><div class="field"><label for="fb-topic">${
      L('Θέμα','Topic')}</label><select id="fb-topic">${
      FEEDBACK_TOPICS.map(([key,el,en])=>`<option value="${key}"${fb.topic===key?' selected':''}>${L(el,en)}</option>`).join('')}</select></div><div class="field"><label for="fb-message">${
      L('Το μήνυμά σας','Your message')}</label><textarea id="fb-message" rows="7" maxlength="4000" required>${E(fb.message)}</textarea></div><div class="field"><label for="fb-email">${
      L('Email για απάντηση','Email for a reply')} <span>(${L('προαιρετικό','optional')})</span></label><input type="email" id="fb-email" autocomplete="email" maxlength="200" value="${
      E(fb.email)}" aria-describedby="fb-email-note"><small id="fb-email-note">${
      L('Χρησιμοποιείται μόνο για απάντηση στο μήνυμά σας.','Used only to reply to your message.')}</small></div><div hidden><label for="fb-website">Website</label><input id="fb-website" tabindex="-1" autocomplete="off" value="${
      E(fb.trap)}"></div>${fb.error?`<p class="form-error" role="alert">${L(...feedbackErrors[fb.error])}</p>`:''}<button class="primary" id="fb-send" type="submit"${busy?' disabled':''}>${
      busy?L('Αποστολή…','Sending…'):L('Αποστολή','Send feedback')}</button><p class="form-note">${
      E(L(`Μαζί με το μήνυμα στέλνονται ${page}η έκδοση του ιστότοπου και η γλώσσα. Το μήνυμα παραδίδεται με email μέσω της υπηρεσίας Web3Forms.`,
        `Sent with your message: ${page}the site version and the language. The message is delivered by email through the Web3Forms service.`))}</p><p class="form-note">${
      L('Για λάθος αποτέλεσμα:','For a wrong result:')} ${reportTag(fb.from||location.hash||'')}</p></form>`;
  }
  // The field at fault, or the button to try again with, gets the keyboard once the page is drawn again.
  const feedbackFocus=id=>render().then(()=>document.getElementById(id)?.focus?.());
  function sendFeedback(){
    if(fb.status==='sending')return;
    const message=fb.message.trim(),email=fb.email.trim();
    fb.error=!message?'empty':email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)?'email':'';
    if(fb.error){feedbackFocus(fb.error==='email'?'fb-email':'fb-message');return;}
    // Only a script fills the hidden field: it gets the thanks and nothing is sent.
    if(fb.trap){fb.status='sent';fb.message='';render();return;}
    const topic=FEEDBACK_TOPICS.find(([key])=>key===fb.topic)[2];
    const body={access_key:FEEDBACK_KEY,subject:'POFEPA Stats feedback: '+topic,from_name:'POFEPA Stats',topic,message,
      page:fb.from||'(opened directly)',version:db.version||'',language:lang};
    if(email)body.email=email;
    fb.status='sending';render();
    Promise.resolve().then(()=>fetch(FEEDBACK_URL,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify(body)}))
      .then(response=>response.json().then(reply=>{if(!response.ok||!reply||reply.success!==true)throw new Error('Feedback was not accepted');}))
      .then(()=>{fb.status='sent';fb.message='';},()=>{fb.status='idle';fb.error='failed';})
      .then(()=>{if(route().name==='feedback')fb.status==='sent'?render().then(focusPage):feedbackFocus('fb-send');});
  }
  // What Coverage & sources says about the form: where it is, what it sends and to whom.
  // Storage, transfers, spam filtering and the three years (the service's own setting for a
  // form, unless its owner changes it) are as Web3Forms' privacy policy states them (18 Dec 2026).
  function feedbackNote(){
    if(!feedbackOn())return '';
    return `<h2>${L('Σχόλια','Feedback')}</h2><p>${
      L('Έχετε μια ιδέα για το αρχείο ή βρήκατε κάτι που δεν δουλεύει;','Have an idea for the archive, or found something that does not work?')} ${
      link('feedback',L('Στείλτε σχόλια','Send feedback'))}</p><p>${
      L('Η χρήση της φόρμας είναι προαιρετική. Στέλνει το θέμα και το μήνυμά σας, το email σας αν το δώσετε, τη σελίδα από την οποία ήρθατε, την έκδοση του ιστότοπου και τη γλώσσα. Ο browser σας τα στέλνει στην υπηρεσία Web3Forms, που τα προωθεί με email στα εισερχόμενα του διαχειριστή του ιστότοπου. Η Web3Forms λαμβάνει επίσης τη διεύθυνση IP σας και στοιχεία του browser σας. Σύμφωνα με την πολιτική απορρήτου της, μπορεί να διαβιβάσει την IP και το email σε φίλτρα ανεπιθύμητων μηνυμάτων, λειτουργεί από την Ινδία (οι διαβιβάσεις από την ΕΕ βασίζονται σε τυποποιημένες συμβατικές ρήτρες) και διατηρεί τις υποβολές έως τρία χρόνια.',
        "Using the form is optional. It sends your topic and message, your email address if you give one, the page you came from, the site version and the language. Your browser sends these to Web3Forms, a form-to-email service, which forwards them by email to the site owner's inbox. Web3Forms also receives your IP address and your browser's details. Its privacy policy says that it may pass the IP and email address to spam filters, that it operates from India (transfers from the EU rely on Standard Contractual Clauses) and that it keeps submissions for up to three years.")} ${
      external(FEEDBACK_PRIVACY_URL,L('Πολιτική απορρήτου της Web3Forms','Web3Forms privacy policy'))}</p>`;
  }
  function notFound(){
    return pageHead(L('Η σελίδα δεν βρέθηκε','Page not found'))+`<a class="button" href="#home">${
      L('Επιστροφή στην αρχική','Back to overview')}</a>`;
  }
  function header(){const active={player:'players',team:'events',event:'events',fixture:'events'}[current.name]||current.name;
    return `<header class="topbar"><div class="top-inner"><a class="brand" href="#home"><span class="brandmark" aria-hidden="true"><svg viewBox="0 0 32 32"><path d="m19 18 8 9" style="stroke:var(--gold)" stroke-width="5"/><ellipse cx="13" cy="12" rx="10" ry="9" style="fill:var(--mint)"/><circle cx="27" cy="5" r="3" style="fill:var(--on-brand)"/></svg></span><span><b>POFEPA <span>STATS</span></b><small>${
      L('ΑΓΩΝΕΣ & ΑΘΛΗΤΕΣ','MATCHES & PLAYERS')}</small></span></a>${searchBox()}<button type="button" class="nav-more" aria-expanded="false" aria-controls="site-nav" aria-label="${
      L('Όλες οι ενότητες','All sections')}" hidden><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 8 5 5 5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button><nav class="nav" id="site-nav" aria-label="${
      L('Κύρια πλοήγηση','Main navigation')}">${
      [...navItems,...(followCount()||current.name==='following'?[['following','Ακολουθώ','Following']]:[])].map(([r,el,en])=>`<a href="#${r}" class="${active===r?'active':''}" ${
        active===r?'aria-current="page"':''}>${L(el,en)}</a>`).join('')}</nav><button class="lang" id="lang" aria-label="${
      L('Switch to English','Αλλαγή σε Ελληνικά')}">${L('EN','ΕΛ')}</button><p class="side-note">${
      L('Έλεγχος πηγών','Sources checked')} ${datefmt(db.coverage.as_of)}<br>${num(db.coverage.matches)} ${L('αγώνες','matches')}</p></div></header>`;
  }
  // A new issue on the project's GitHub page, opened with the page it was sent from already
  // written: this page's address, or the public site's when the copy was opened from a file,
  // then the release and the day of its data. Issues are public, so the title names the page
  // by its route and never by what the page is about.
  function reportTag(hash=location.hash||''){
    const route=hash.replace(/^#/,'').split('?')[0];
    const title=L('Αναφορά προβλήματος','Problem report')+(route?' · '+route:'');
    const lines=[L('Σελίδα','Page')+': '+siteBase()+hash,
      [db.version?L('Έκδοση','Version')+' v'+db.version:'',L('έλεγχος πηγών','sources checked')+' '+db.coverage.as_of].filter(Boolean).join(' · '),
      '',L('Τι είναι λάθος:','What is wrong:'),''];
    return external(REPORT_URL+'?title='+encodeURIComponent(title)+'&body='+encodeURIComponent(lines.join('\n')),L('Αναφορά προβλήματος','Report a problem'));
  }
  function footer(){
    return `<footer class="footer"><div class="wrap footer-inner"><div><b>POFEPA STATS</b>${
      versionTag()}<span id="visit-total">${visitsTag()}</span><br>${
      L('Ανεξάρτητο αρχείο · όχι επίσημη υπηρεσία ΠΟΦΕΠΑ.','Independent archive · not an official POFΕPA service.')}</div><div>${
      link('about',L('Κάλυψη & πηγές','Coverage & sources'))}${reportTag()}${feedbackOn()?link('feedback',L('Σχόλια','Feedback')):''}${external('https://www.pofepa.gr/','pofepa.gr')}${
      external('https://thanospolimeridis.github.io/greek-tt-stats/','Greek TT Archive')}</div></div></footer>`;
  }
  /* Site search: one box in the header of every page. In the side menu (1180px
   * and up) it is always there; below that a magnifier button opens it as a row
   * under the top bar (the switch is CSS). Typing lists athletes, teams and
   * competitions, a few of each with the total found (Pofepa.siteSearch), as a
   * combobox like the player picker: arrows move, Enter opens, Escape closes, and
   * "/" focuses the box from anywhere outside a text field. The header is redrawn
   * on every render: the text in the box is carried over to the new header, and
   * a box being typed in keeps its focus, caret and list too.
   */
  const SEARCH_LIMITS={players:5,clubs:3,events:3};
  let searchKeep=null,searchRanked=null,searchArchived=null;
  // Teams by their athletes in the latest general ranking; competitions as the Competitions page lists them.
  const searchClubWeight=c=>{
    if(!searchRanked){searchRanked=new Map();for(const r of latestGeneral?.rows||[])searchRanked.set(r[3],(searchRanked.get(r[3])||0)+1);}
    return searchRanked.get(c.id)||0;};
  function searchEvents(){
    if(!searchArchived){let held;
      const archived=e=>e.match_count!=null?e.match_count>0:(held||=new Set([...(db.matches||[]),...(db.fixtures||[])].map(m=>m.event))).has(e.id);
      searchArchived=db.events.filter(e=>e.competition_type==='cup'||archived(e));}
    return searchArchived;
  }
  const searchFind=query=>Pofepa.siteSearch(query,{players:db.players,clubs:db.clubs,events:searchEvents()},{
    playerText:pickerText,played:p=>statsByPlayer.get(p.id)?.played||0,clubWeight:searchClubWeight,
    eventText:e=>[eventTitle(e),e.season,eventPlace(e,'')].join(' '),limits:SEARCH_LIMITS,cache:pickerForms});
  function searchBox(){
    // The box as the page has it now: its text is kept on every redraw; focus, caret, list and open row only if it is in use.
    const old=app.querySelector?.('#site-search'),typed=old?.value||'';
    searchKeep=old&&document.activeElement===old?{at:old.selectionStart}:null;
    if(searchKeep)Promise.resolve().then(restoreSearch);
    const label=L('Αναζήτηση αθλητή, ομάδας ή διοργάνωσης','Search players, teams and competitions');
    return `<button type="button" class="search-toggle" aria-expanded="${Boolean(searchKeep)}" aria-controls="site-search-box" aria-label="${
      L('Αναζήτηση','Search')}"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="m13 13 4.5 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button><div class="site-search${
      searchKeep?' open':''}" id="site-search-box" role="search" aria-label="${L('Ιστότοπος','Site')}"><label class="sr-only" for="site-search">${label}</label><input id="site-search" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="site-search-list" aria-keyshortcuts="/" value="${
      E(typed)}" placeholder="${
      E(L('Αθλητής, ομάδα, διοργάνωση','Player, team, competition'))}" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go"><div id="site-search-list" class="search-list" role="listbox" aria-label="${
      E(label)}" hidden></div><span class="sr-only" role="status" id="site-search-status"></span></div>`;
  }
  const searchParts=()=>{const box=app.querySelector?.('#site-search-box');
    return box?{box,input:box.querySelector('#site-search'),list:box.querySelector('#site-search-list'),status:box.querySelector('#site-search-status'),toggle:app.querySelector('.search-toggle')}:null;};
  // The groups of suggestions for a query, as HTML, with the totals found.
  function searchSuggestions(query){
    const found=searchFind(query);let n=0;
    const option=(url,title,note)=>`<a id="site-search-opt-${n++}" role="option" aria-selected="false" tabindex="-1" href="${E(url)}"><strong>${E(title)}</strong>${note?`<small>${E(note)}</small>`:''}</a>`;
    const groups=[
      ['players',L('Αθλητές','Players'),p=>option(href('player/'+p.id),p.name,[p.registration?L('ΔΑΙ','ID')+' '+p.registration:'',clubs.get(p.club)?.name].filter(Boolean).join(' · '))],
      ['clubs',L('Ομάδες','Teams'),c=>option(href('team/'+c.id),c.name,searchClubWeight(c)?plural(searchClubWeight(c),'αθλητής στην κατάταξη','αθλητές στην κατάταξη','ranked player','ranked players'):'')],
      ['events',L('Διοργανώσεις','Competitions'),e=>option(href('event/'+e.id),eventTitle(e),[String(e.name).includes(e.season)?'':e.season,eventPlace(e,'')].filter(Boolean).join(' · '))],
    ].filter(([key])=>found[key].total);
    const totals={players:found.players.total,clubs:found.clubs.total,events:found.events.total};
    return {totals,html:groups.map(([key,title,row])=>`<div role="group" aria-labelledby="site-search-${key}"><div class="search-group" id="site-search-${key}">${
      E(title)} <span>${num(found[key].total)}</span></div>${found[key].results.map(row).join('')}</div>`).join('')||
      `<div class="search-none">${L('Δεν βρέθηκε τίποτα','Nothing found')}</div>`,options:groups.reduce((sum,[key])=>sum+found[key].results.length,0)};
  }
  // On a wide screen the list hangs beside the side menu, under the box wherever the menu has scrolled it.
  function placeSearch({input,list}){const below=input.getBoundingClientRect?.().bottom;if(below!=null)list.style?.setProperty('--search-top',Math.round(below+4)+'px');}
  function showSearch(){const parts=searchParts();if(!parts)return;const {input,list,status}=parts,typed=input.value.trim();
    const found=typed?searchSuggestions(typed):null;
    list.innerHTML=found?.html||'';list.hidden=!typed;list.scrollTop=0;
    placeSearch(parts);
    input.setAttribute('aria-expanded',String(Boolean(found?.options)));input.removeAttribute('aria-activedescendant');
    status.textContent=!found?'':found.options?[plural(found.totals.players,'αθλητής','αθλητές','player','players'),plural(found.totals.clubs,'ομάδα','ομάδες','team','teams'),
      plural(found.totals.events,'διοργάνωση','διοργανώσεις','competition','competitions')].join(', '):L('Δεν βρέθηκε τίποτα','Nothing found');
  }
  function hideSearchList(){const parts=searchParts();if(!parts)return;
    parts.list.hidden=true;parts.input.setAttribute('aria-expanded','false');parts.input.removeAttribute('aria-activedescendant');}
  function openSearch(){const parts=searchParts();if(!parts)return;
    parts.box.classList.add('open');parts.toggle?.setAttribute('aria-expanded','true');parts.input.focus();parts.input.select?.();
    if(parts.input.value.trim())showSearch();}
  // Closes the list and, where the box is a row under the top bar, the row. `clear` also empties the box.
  function closeSearch(clear=false){const parts=searchParts();if(!parts)return;
    hideSearchList();if(clear){parts.input.value='';parts.status.textContent='';}
    parts.box.classList.remove('open');parts.toggle?.setAttribute('aria-expanded','false');}
  function restoreSearch(){const keep=searchKeep,parts=searchParts();searchKeep=null;if(!keep||!parts)return;
    parts.input.focus();try{parts.input.setSelectionRange(keep.at,keep.at);}catch{}
    showSearch();}
  function moveSearch(step){const parts=searchParts();if(!parts)return;const {input,list}=parts;
    if(list.hidden)showSearch();
    const options=[...list.querySelectorAll('[role=option]')];if(!options.length)return;
    const at=options.findIndex(o=>o.id===input.getAttribute('aria-activedescendant')),next=at<0?(step>0?0:options.length-1):Math.min(options.length-1,Math.max(0,at+step));
    options.forEach((o,i)=>{o.setAttribute('aria-selected',String(i===next));o.classList.toggle('active',i===next);});
    input.setAttribute('aria-activedescendant',options[next].id);options[next].scrollIntoView?.({block:'nearest'});
  }
  // Leaves the box empty and closed, then opens the page (a pick of the page already open only closes it).
  function goSearch(option){const target=option.getAttribute('href')||'';
    searchParts()?.input.blur?.();closeSearch(true);
    if(target.startsWith('#')&&target!==location.hash)location.hash=target.slice(1);else focusPage();}
  function searchKey(event){
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();moveSearch(event.key==='ArrowDown'?1:-1);return;}
    const parts=searchParts();if(!parts)return;const {input,list,toggle}=parts;
    if(event.key==='Enter'){event.preventDefault();if(list.hidden)showSearch();
      const options=[...list.querySelectorAll('[role=option]')],active=options.find(o=>o.id===input.getAttribute('aria-activedescendant'))||options[0];
      if(active)goSearch(active);}
    else if(event.key==='Escape'){event.preventDefault();closeSearch();toggle?.focus();}
  }
  // Its own listeners, registered before the page's main ones.
  app.addEventListener('input',event=>{if(event.target.id==='site-search')showSearch();});
  app.addEventListener('keydown',event=>{if(event.target.id==='site-search')searchKey(event);});
  // A press on a suggestion or on the magnifier must not take focus from the box: losing focus would close it
  // before the click lands. The magnifier also remembers how it was when pressed, so a click that still finds
  // the box closed under it (a browser that moved focus all the same) does not open it again.
  let searchPressed=null;
  app.addEventListener('mousedown',event=>{const toggle=event.target.closest?.('.search-toggle');
    if(toggle)searchPressed=toggle.getAttribute('aria-expanded')==='true';
    if(toggle||event.target.closest?.('.search-list'))event.preventDefault();});
  app.addEventListener('click',event=>{
    const option=event.target.closest?.('.search-list [role=option]');
    if(option?.getAttribute){
      // A click that asks for a new tab or window is the browser's.
      if(event.metaKey||event.ctrlKey||event.shiftKey||event.button>0)return;
      event.preventDefault();goSearch(option);return;}
    const button=event.target.closest?.('button');
    if(button?.classList?.contains('search-toggle')){
      // A click from the keyboard (detail 0) has no press before it.
      const wasOpen=event.detail&&searchPressed!=null?searchPressed:button.getAttribute('aria-expanded')==='true';searchPressed=null;
      if(wasOpen){closeSearch();button.focus?.();}else openSearch();}
  });
  // Focus leaving the box and its button closes it.
  app.addEventListener('focusout',event=>{const from=event.target;if(!from?.closest?.('#site-search-box,.search-toggle'))return;
    setTimeout(()=>{const active=document.activeElement;
      if(from.isConnected&&!active?.closest?.('#site-search-box,.search-toggle'))closeSearch();},150);});
  // Crossing the side menu's width: a box in use becomes the open row when the page narrows and stays in use, and
  // when it widens the row's state is dropped and the list is placed beside the menu.
  const searchWide=window.matchMedia?.('(min-width:1180px)');
  searchWide?.addEventListener?.('change',()=>{const parts=searchParts();if(!parts)return;
    const {box,input,list,toggle}=parts,inUse=document.activeElement===input||!list.hidden;
    if(searchWide.matches||!inUse){box.classList.remove('open');toggle?.setAttribute('aria-expanded','false');}
    else{box.classList.add('open');toggle?.setAttribute('aria-expanded','true');}
    if(!inUse)return;
    if(document.activeElement!==input)input.focus();
    placeSearch(parts);});
  window.addEventListener('keydown',event=>{
    if(event.key!=='/'||event.ctrlKey||event.metaKey||event.altKey||event.defaultPrevented)return;
    if(event.target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable=false])'))return;
    if(!searchParts())return;
    event.preventDefault();openSearch();});
  // Every state (loading, error, page) shares one shell, so the menu and footer never move.
  const shell=(body,withFooter=true)=>`<div class="shell">${header()}<div class="shell-main"><main id="main" class="wrap main">${body}</main>${withFooter?footer():''}</div></div>`;
  // The language button sits outside the scrolling nav so it stays visible on
  // narrow screens. Keep the active section in view and fade clipped edges.
  // A row too narrow for every section also gets a button that opens the whole
  // list in place; it is in the page only while something is out of sight.
  function navEdges(nav){
    const hidden=nav.scrollWidth-nav.clientWidth,open=nav.classList.contains('open');
    const more=nav.parentElement?.querySelector?.('.nav-more');
    if(more)more.hidden=!open&&hidden<=1;
    nav.classList.toggle('fade-start',!open&&nav.scrollLeft>1);
    nav.classList.toggle('fade-end',!open&&hidden-nav.scrollLeft>1);
  }
  function toggleNav(button){
    const nav=app.querySelector('.nav');if(!nav)return;
    const open=nav.classList.toggle('open');
    button.setAttribute('aria-expanded',String(open));
    if(open)navEdges(nav);else syncNav();
  }
  function syncNav(){const nav=app.querySelector?.('.nav');if(!nav)return;const active=nav.querySelector('[aria-current]');
    navEdges(nav);
    if(active&&nav.scrollWidth>nav.clientWidth){
      const a=active.getBoundingClientRect(),n=nav.getBoundingClientRect();
      if(a.left<n.left||a.right>n.right)nav.scrollLeft+=a.left-n.left-(n.width-a.width)/2;
    }
    navEdges(nav);}
  const snapshotMap=map(db.snapshots);
  async function loadPlayer(id){const p=players.get(id);if(!p||!db.lazy)return;
    const records=await fetchData(p.archive),record=records[id];
    matchesByPlayer.set(id,record.matches);
    playerRankComparisons.set(id,record.rank_comparisons||{});
    doublesByPlayer.set(id,record.doubles||[]);
    playerHistories.set(id,record.history.map(([sid,row])=>({...snapshotMap.get(sid),row})));
  }
  // A pair of a doubles game was once listed as an athlete: its old address leads to the competition.
  async function formerPair(r){
    if(r.name!=='player'||players.has(r.id)||!/^u-/.test(r.id||''))return;
    const games=db.doubles||=await fetchData(DOUBLES),game=games.find(g=>g.pairs?.includes(r.id));
    if(game){history.replaceState(history.state,'',href('event/'+game.event));current=route();return current;}
  }
  async function prepareView(r){
    r=await formerPair(r)||r;
    if(!db.lazy)return db.matches;
    if(r.name==='event'&&events.get(r.id)?.doubles_count&&!db.doubles)db.doubles=await fetchData(DOUBLES);
    if(r.name==='players'){const snapshot=rosterSnapshot(r.params.get('category'));if(snapshot&&!snapshot.rows)snapshot.rows=await fetchData(snapshot.archive);}
    if(r.name==='team'||(r.name==='matches'&&r.params.get('view')==='teams')||(r.name==='event'&&events.get(r.id)?.kind==='fixtures')){
      if(!db.fixtures&&db.archives?.fixtures)db.fixtures=await fetchData(db.archives.fixtures);
    }
    if(r.name==='team'&&!db.club_singles)db.club_singles=await fetchData(TEAM_PLAYERS);
    if(r.name==='fixture'&&!db.fixtures&&db.archives?.fixtures)db.fixtures=await fetchData(db.archives.fixtures);
    if(r.name==='event'&&events.get(r.id)?.draw_archive){
      db.cup_draws||={};
      if(!db.cup_draws[r.id])db.cup_draws[r.id]=await fetchData(events.get(r.id).draw_archive);
    }
    if(r.name==='about'&&db.archives?.about){
      const archive=await fetchData(db.archives.about);
      db.sources=archive.sources;db.coverage=archive.coverage;
      for(const source of db.sources)sources.set(source.id,source);
    }
    if(r.name==='home'){const list=homeList(r.params),latest=nationalSnapshot(list,latestPeriod),previous=previousSnapshot(list);
      if(latest&&!latest.rows)latest.rows=await fetchData(latest.archive);
      if(previous&&!previous.rows)previous.rows=await fetchData(previous.archive).catch(()=>undefined);
    }
    if(r.name==='latest'){if(!db.latest&&db.archives?.latest)db.latest=await fetchData(db.archives.latest);
      const latest=nationalSnapshot('ΓΕΝΙΚΟΣ',latestPeriod),previous=previousSnapshot('ΓΕΝΙΚΟΣ');
      if(latest&&!latest.rows)latest.rows=await fetchData(latest.archive);
      if(previous&&!previous.rows)previous.rows=await fetchData(previous.archive).catch(()=>undefined);
    }
    if(r.name==='records'&&!db.records)db.records=await fetchData(RECORDS);
    if(r.name==='player'){await loadPlayer(r.id);return db.recent_matches;}
    if(r.name==='following'){
      await Promise.allSettled(Object.keys(follows.players).map(loadPlayer));
      if(Object.keys(follows.clubs).length&&!db.fixtures&&db.archives?.fixtures)db.fixtures=await fetchData(db.archives.fixtures).catch(()=>undefined);
      return db.recent_matches;
    }
    // "Me" filled in by the page only fills the form: until a second athlete is named there is nothing to download.
    if(r.name==='h2h'&&r.mine&&!players.has(r.params.get('p2')))return [];
    // Both athletes' archives; one that fails still leaves the other's figures (compare shows a notice).
    if(r.name==='h2h'){const ids=[...new Set(['p1','p2'].map(k=>r.params.get(k)).filter(id=>players.has(id)))];
      const results=await Promise.allSettled(ids.map(loadPlayer)),loaded=ids.find((id,i)=>results[i].status==='fulfilled');
      if(ids.length&&!loaded)throw results[0].reason;
      return loaded?matchesByPlayer.get(loaded)||[]:[];}
    if(r.name==='play'){
      const [matches,css]=await Promise.all([loadMatchIndex(),fetchData('data/play.json.gz')]);
      const style=document.getElementById('play-style');
      if(!style.textContent)style.textContent=css;
      return matches;
    }
    if(r.name==='matches'&&r.params.get('view')!=='teams')return loadMatchIndex();
    if(r.name==='event'&&events.get(r.id)?.kind==='singles')return fetchData(events.get(r.id).archive);
    if(r.name==='rankings'){
      const region=r.params.get('region')||'national',all=db.snapshots.filter(s=>s.region===region);
      const periods=[...new Set(all.map(s=>s.period))].sort().reverse(),period=periods.includes(r.params.get('period'))?r.params.get('period'):periods[0];
      const kind=r.params.get('class')||'BET',relevant=all.filter(s=>s.period===period),ages=relevant.filter(s=>s.list.startsWith(kind+' ')).map(s=>s.list.slice(4));
      const age=ages.includes(r.params.get('age'))?r.params.get('age'):ages.includes('40-49')?'40-49':ages[0];
      const list=rankingList(kind,age);
      const snap=relevant.find(s=>s.list===list);if(snap&&!snap.rows)snap.rows=await fetchData(snap.archive);
    }
    return db.recent_matches;
  }
  // Detail routes take the record's name; a missing record or unknown route is "not found".
  function pageTitle(view){
    if(current.name==='fixture'){const f=fixtureById(current.id);return fixtureOpens(f)?fixtureTitle(f):L('Η σελίδα δεν βρέθηκε','Page not found');}
    const record={player:players,event:events,team:clubs}[current.name]?.get(current.id)?.name;
    if(view===notFound||(['player','event','team'].includes(current.name)&&!record))return L('Η σελίδα δεν βρέθηκε','Page not found');
    if(current.name==='play')return explore.title();
    return record||navItems.find(n=>n[0]===current.name)?.[lang==='el'?1:2]||{about:L('Κάλυψη & πηγές','Coverage & sources'),following:L('Ακολουθώ','Following'),feedback:L('Σχόλια','Feedback')}[current.name]||'POFEPA Stats';}
  let renderSerial=0;
  function renderError(error,reload=false){
    app.innerHTML=shell(`<h1>${
      L('Αδυναμία φόρτωσης','Unable to load data')}</h1><p>${
      reload?L('Ανανεώστε τη σελίδα για να φορτώσετε ξανά το αρχείο.','Reload the page to load the archive again.'):L('Δοκιμάστε ξανά.','Please retry.')}</p><button id="${
      reload?'reload':'retry'}">${reload?L('Ανανέωση σελίδας','Reload page'):L('Επανάληψη','Retry')}</button>`);
    syncNav();
    console.error(error);
  }
  async function render(){const serial=++renderSerial;current=route();document.documentElement.lang=lang;countSection(current.name);
    if(current.name!=='feedback')fb.from=location.hash||'#home';
    const pending=prepareView(current);
    if(db.lazy){app.innerHTML=shell(`<p role="status">${L('Φόρτωση αρχείου…','Loading archive…')}</p>`,false);syncNav();}
    let loaded;try{loaded=await pending;}catch(error){if(serial===renderSerial)renderError(error);return;}
    if(serial!==renderSerial)return;db.matches=loaded;

    const view={
      home,play:explore.page,rankings,players:playerList,player:()=>playerDetail(current.id),matches:matchList,events:eventList,event:()=>eventDetail(current.id),team:()=>teamDetail(current.id),fixture:()=>fixtureDetail(current.id),h2h:compare,about,latest:latestPage,following:followingPage,records:recordsPage,...(feedbackOn()?{feedback:feedbackPage}:{})
    }[current.name]||notFound;
    let body;try{body=view();}catch(error){renderError(error,true);return;}
    document.title=pageTitle(view)+' · POFEPA Stats';
    app.innerHTML=shell(body);
    syncNav();
  }
  async function updateFilter(name,value){const focus=document.activeElement?.id;let pos;try{pos=document.activeElement.selectionStart;}catch{}
    const params=new URLSearchParams(current.params);
    value?params.set(name,value):params.delete(name);
    if(!['page','epage','range','mpage','ipage','dpage','ppage'].includes(name)){params.delete('page');params.delete('epage');}params.delete('rpage');
    if(name==='region'&&current.name==='rankings'){
      params.delete('period');
      params.delete('list');
    }if(name==='class')params.delete('age');
    if(name==='season'&&current.name==='matches'&&value&&events.get(params.get('event'))?.season!==value)params.delete('event');
    if(name==='kind'&&(value==='singles'||value==='doubles'))params.delete('competition');
    history.replaceState(history.state,'',href(current.name+(current.id?'/'+current.id:''),Object.fromEntries(params)));await render();
    if(focus){const el=document.getElementById(focus);el?.focus();try{el?.setSelectionRange(pos,pos);}catch{}}
  }
  let searchTimer;
  app.addEventListener('input',event=>{
    const typed={'fb-message':'message','fb-email':'email','fb-website':'trap'}[event.target.id];
    if(typed){fb[typed]=event.target.value;return;}
    if(event.target.matches('input[data-filter]')){
      clearTimeout(searchTimer);
      const {filter}=event.target.dataset,value=event.target.value;
      searchTimer=setTimeout(()=>updateFilter(filter,value),160);
    }
    else if(event.target.matches('.player-picker [role=combobox]')){pickerParts(event.target).chosen.value='';showSuggestions(event.target);}});
  // Suggestions are chosen on pointer-up (a touch scroll of the list cancels the
  // pointer, so it never chooses); mouse-down only keeps focus in the combobox.
  app.addEventListener('mousedown',event=>{if(event.target.closest?.('.picker-list'))event.preventDefault();});
  app.addEventListener('pointerup',event=>{
    const option=event.target.closest?.('.picker-list [role=option]');
    if(option)choosePlayer(option.closest('.player-picker').querySelector('[role=combobox]'),option);
  });
  app.addEventListener('focusout',event=>{
    const input=event.target;
    if(input.matches?.('.player-picker [role=combobox]'))setTimeout(()=>{
      if(document.activeElement!==input&&input.isConnected)closePicker(input);
    },150);
  });
  app.addEventListener('change',event=>{
    if(event.target.id==='fb-topic'){if(FEEDBACK_TOPICS.some(([key])=>key===event.target.value))fb.topic=event.target.value;return;}
    if(event.target.matches('select[data-draw-zoom]')){
      const image=document.getElementById('draw-canvas-'+event.target.dataset.drawZoom);
      image.style.width=event.target.value==='fit'?'100%':Math.round(Number(image.dataset.width)*Number(event.target.value))+'px';
    }if(event.target.matches('select[data-filter]'))updateFilter(event.target.dataset.filter,event.target.value);
  });
  function jumpToSection(id){
    const section=document.getElementById(id);
    if(section){section.focus({preventScroll:true});section.scrollIntoView({block:'start'});}
  }
  // The athlete chart: pointing at a point previews its line; a tap, or the arrow
  // keys, chooses it, which also lists its matches. The pair chart has no such points.
  function showRankingMonth(point,choose){
    const detail=point.dataset.rankIndex===undefined?null:rankPointDetails[point.dataset.rankIndex],chart=detail&&point.closest('.athlete-ranking-chart');
    if(!chart)return false;
    const readout=document.getElementById('ranking-readout'),matches=document.getElementById('ranking-month');
    if(choose){chart.dataset.active=point.dataset.rankIndex;rankChosen={player:detail.player,entry:rankEntry(),key:detail.key};
      chart.querySelectorAll('[data-rank-point]').forEach(p=>p.classList.toggle('active',p===point));
      if(matches)matches.innerHTML=detail.matches;}
    if(readout&&readout.dataset.point!==point.dataset.rankIndex){readout.dataset.point=point.dataset.rankIndex;readout.innerHTML=detail.readout;}
    return true;
  }
  function showRankingPoint(event){
    const point=event.target.closest('[data-rank-point]');
    if(point){
      if(showRankingMonth(point,event.type==='click'))return;
      const readout=document.getElementById('ranking-readout');
      if(readout)readout.textContent=point.dataset.rankPoint;
    }
  }
  app.addEventListener('focusin',showRankingPoint);
  // The chart is one tab stop; arrow keys, Home and End step through its points.
  // Player picker keys: arrows move through suggestions, Enter chooses, Escape closes.
  function pickerKey(event){const input=event.target;
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();movePicker(input,event.key==='ArrowDown'?1:-1);return;}
    const {list}=pickerParts(input),open=!list.hidden,options=[...list.querySelectorAll('[role=option]')];
    if(event.key==='Enter'&&open&&options.length){
      const active=document.getElementById(input.getAttribute('aria-activedescendant')||'')||(options.length===1?options[0]:null);
      if(active){event.preventDefault();choosePlayer(input,active);}
    }
    else if(event.key==='Escape'&&open){event.preventDefault();closePicker(input);}}
  app.addEventListener('keydown',event=>{if(event.target.matches?.('.player-picker [role=combobox]'))return pickerKey(event);
    const chart=event.target.closest?.('.athlete-ranking-chart');if(!chart)return;
    const points=[...chart.querySelectorAll('[data-rank-point]')],steps={ArrowLeft:-1,ArrowDown:-1,ArrowRight:1,ArrowUp:1};if(!points.length)return;
    let index=Number(chart.dataset.active??points.length-1);
    if(event.key in steps)index=Math.min(points.length-1,Math.max(0,index+steps[event.key]));
    else if(event.key==='Home')index=0;
    else if(event.key==='End')index=points.length-1;
    else return;
    event.preventDefault();chart.dataset.active=index;points.forEach((point,i)=>point.classList.toggle('active',i===index));
    if(showRankingMonth(points[index],true))return;
    const readout=document.getElementById('ranking-readout');if(readout)readout.textContent=points[index].dataset.rankPoint;});
  app.addEventListener('scroll',event=>{if(event.target.classList?.contains('nav'))navEdges(event.target);},true);
  app.addEventListener('mouseover',showRankingPoint);
  // Leaving a point puts the chosen point's line back.
  app.addEventListener('mouseout',event=>{const point=event.target.closest?.('[data-rank-index]'),chart=point?.closest('.athlete-ranking-chart');if(!chart)return;
    const points=chart.querySelectorAll('[data-rank-index]'),chosen=points[chart.dataset.active??points.length-1];if(chosen)showRankingMonth(chosen,false);});
  app.addEventListener('click',event=>{showRankingPoint(event);const button=event.target.closest('button');if(!button)return;
    if(button.dataset.chartRange){updateFilter('range',button.dataset.chartRange);return;}
    if(button.dataset.drawEnd!==undefined){
      const viewport=document.getElementById('draw-viewport-'+button.dataset.drawEnd);
      viewport.scrollTo({left:viewport.scrollLeft+viewport.clientWidth*.8,behavior:'auto'});
      return;
    }
    if(button.dataset.jump){jumpToSection(button.dataset.jump);return;}
    if(button.classList?.contains('nav-more')){toggleNav(button);return;}
    if(button.id==='retry')render();
    if(button.id==='reload')location.reload();
    if(button.id==='feedback-again'){fb.status='idle';render().then(focusPage);return;}
    if(button.id==='lang'){lang=lang==='el'?'en':'el';try{localStorage.setItem('pofepa-lang',lang);}catch{}render();}
    if(button.dataset.page!==undefined){
      const key=button.dataset.pageKey||'page',athlete=current.name==='player',rounds=current.name==='event'&&events.get(current.id)?.kind==='fixtures';
      updateFilter(key,button.dataset.page).then(()=>{
        if(athlete)jumpToSection(key==='epage'?'athlete-events':key==='dpage'||key==='ppage'?'athlete-doubles':'athlete-matches');
        else if(current.name==='event'&&key==='dpage')jumpToSection('event-doubles');
        else if(rounds&&key==='ipage')jumpToSection('league-individuals-title');
        else if(rounds)jumpToSection('fixture-round-0');
        else if(current.name==='h2h')jumpToSection(key==='epage'?'h2h-opponents':'h2h-meetings');
        else if(current.name==='about'&&aboutJumps[key])jumpToSection(aboutJumps[key]);
        else if(current.name==='team'&&teamJumps[key])jumpToSection(teamJumps[key]);
        else if(current.name==='fixture'&&fixtureJumps[key])jumpToSection(fixtureJumps[key]);
      });
    }
    if(button.dataset.follow){toggleFollow(button);return;}
    if(button.dataset.share){sharePicture(button);return;}
    if(button.dataset.export)exportData(button.dataset.export,button.dataset.id);
  });
  app.addEventListener('submit',event=>{event.preventDefault();const form=event.target;
    if(form.id==='feedback-form'){sendFeedback();return;}
    if(form.id==='home-search')location.hash=href('players',{q:new FormData(form).get('q')}).slice(1);
    if(form.id==='compare-form'){const a=pickedPlayer(form,'p1'),b=pickedPlayer(form,'p2');
      if(!a||!b||a.id===b.id){
        document.getElementById('compare-error').textContent=L('Επίλεξε δύο διαφορετικούς αθλητές από τις προτάσεις.','Select two different players from the suggestions.');
        return;
      }
      location.hash=href('h2h',{p1:a.id,p2:b.id}).slice(1);
    }
  });
  function download(href,filename){const a=document.createElement('a');a.href=href;a.download=filename;a.click();}
  // The dataset is offered as the published gzip file. Neither edition parses
  // and re-serialises the 140 MB catalog in the page just to save it.
  function exportDataset(){
    if(db.lazy){download(payload.revision?'data/catalog.json.gz?data='+payload.revision:'data/catalog.json.gz','pofepa-data.json.gz');return;}
    const blob=payload.compressed?new Blob([decodeBase64(payload.compressed)],{type:'application/gzip'}):new Blob([JSON.stringify(db)],{type:'application/json'});
    const url=URL.createObjectURL(blob);download(url,payload.compressed?'pofepa-data.json.gz':'pofepa-data.json');setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  async function exportData(kind,id){let content,mime,filename;
    if(kind==='data')return exportDataset();
    {
      // Resolve the filters at click time, before the hosted archive arrives.
      const keep=kind==='matches'&&current.name==='matches'?matchFilters('singles').keep:null;
      let rows=kind==='player'?(matchesByPlayer.get(id)||[]).filter(m=>!param('season')||events.get(m.event).season===param('season')):db.lazy?await fetchData('data/matches.json.gz'):db.matches;
      if(keep)rows=rows.filter(keep);
      const quote=v=>'"'+String(v??'').replace(/^[=+@-]/,"'$&").replace(/"/g,'""')+'"';
      const evidenceColumns=['document_sources','correction_flags','correction_original_state','correction_reasons'];
      content='\ufeff'+[['date','player_1','player_2','games_1','games_2','event','region','source','sheet_row','identity_1','identity_2',...evidenceColumns],...rows.map(m=>{
        const evidence=Evidence.csvFields(m,{sourceUrl:id=>sources.get(id)?.url||''});
        return [m.date,...m.names,...m.score,events.get(m.event).name,m.region,sources.get(m.source).url,m.row,...m.identity,...evidenceColumns.map(k=>evidence[k])];
      })].map(r=>r.map(quote).join(',')).join('\r\n');
      mime='text/csv;charset=utf-8';
      filename='pofepa-matches.csv';
    }
    const url=URL.createObjectURL(new Blob([content],{type:mime}));download(url,filename);setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  document.querySelector('.skip').addEventListener('click',event=>{
    event.preventDefault();
    const main=document.getElementById('main');
    main.setAttribute('tabindex','-1');
    main.focus();
    main.scrollIntoView();
  });
  // Back/forward returns to where the reader left each page; new pages start at
  // the top. Positions are kept per history entry, so revisiting a section from
  // the menu still opens it at the top.
  const pageHistory=window.history,scrollPositions=new Map();
  if(pageHistory&&'scrollRestoration' in pageHistory)pageHistory.scrollRestoration='manual';
  function historyEntry(){if(!pageHistory)return null;let id=pageHistory.state?.entry;
    if(!id){
      id=Date.now().toString(36)+Math.random().toString(36).slice(2,8);
      try{pageHistory.replaceState({...pageHistory.state,entry:id},'');}catch{}
    }return id;
  }
  let currentEntry=historyEntry();
  window.addEventListener('scroll',()=>{if(currentEntry)scrollPositions.set(currentEntry,window.scrollY);},{passive:true});
  // Announce the new page to screen readers and start keyboard focus there.
  function focusPage(){if(document.activeElement?.id==='site-search')return;const target=app.querySelector?.('main h1')||app.querySelector?.('main');if(!target)return;
    if(!target.hasAttribute('tabindex'))target.setAttribute('tabindex','-1');target.focus({preventScroll:true});}
  window.addEventListener('hashchange',()=>{clearTimeout(searchTimer);currentEntry=historyEntry();if(fb.status==='sent')fb.status='idle';fb.error='';const top=scrollPositions.get(currentEntry)||0;
    if(!top)window.scrollTo(0,0);render().then(()=>{window.scrollTo(0,top);focusPage();});});
  // The bundled typeface is wider than a fallback: measure the menu again once it is in.
  document.fonts?.ready?.then?.(syncNav);
  let chartResizeTimer,chartWidth=window.innerWidth;
  window.addEventListener('resize',()=>{
    if(window.innerWidth===chartWidth)return;chartWidth=window.innerWidth;clearTimeout(chartResizeTimer);
    chartResizeTimer=setTimeout(()=>{
      syncNav();
      if(current.name==='player'){
        const panel=document.querySelector('.athlete-chart-panel');
        if(panel)panel.innerHTML=historyChart(combinedRankingHistory(current.id),{player:current.id});
      }
      const pair=current.name==='h2h'&&document.querySelector('.rank-pair'),a=players.get(param('p1')),b=players.get(param('p2'));
      if(pair&&a&&b&&a!==b)pair.innerHTML=h2hChart(a,b);
    },120);
  });
  // Explore is available from the main menu, independently of the overview.
  function createExplore(){
    const views=new Map();
    const modes=[
      ['quiz','Ποιος κέρδισε;','Call It','M9 8a3.3 3.3 0 1 1 5 3c-1.6 1-2 1.4-2 3m0 3v.2M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0Z'],
      ['print','Αποτύπωμα φόρμας','Form Print',[6,16].flatMap(x=>[6,16].map(y=>`M${x-3} ${y}a3 3 0 1 0 6 0 3 3 0 1 0-6 0Z`)).join('')],
      ['race','Κούρσα νικών','Win Race','M3 5h16M3 12h12M3 19h8M21 3v18']
    ];
    const mode=()=>views.has(param('mode'))?param('mode'):modes[0][0];
    const label=key=>{const [,el,en]=modes.find(([k])=>k===key);return L(el,en);};
    function nav(active){
      return `<nav class="play-tabs" aria-label="${L('Εξερεύνηση','Explore')}">${modes.map(([key,el,en,d])=>
        `<a data-mode="${key}" href="${href('play',{mode:key})}" ${key===active?'aria-current="page"':''}>${icon(d)}${L(el,en)}</a>`
      ).join('')}</nav>`;
    }
    const shortcut=(key,params)=>`<a class="play-shortcut" href="${E(href('play',{mode:key,...params}))}">${label(key)} ↗</a>`;
    // Hosted profile shards can replace individual entries in matchesByPlayer.
    // Build Form Print’s full match index only when it is first needed.
    let singles;
    function page(){
      const key=mode();
      if(key==='print') singles ||= db.lazy?indexSingles(db.matches):matchesByPlayer;
      return nav(key)+`<div class="playground">${views.get(key)()}</div>`;
    }
    function onExplore(type,listener){
      app.addEventListener(type,event=>{if(current.name==='play')listener(event);});
    }
    const two=n=>String(n).padStart(2,'0');
    const playerName=id=>E(players.get(id)?.name||id);
    const fullMonth=key=>new Intl.DateTimeFormat(lang==='el'?'el-GR':'en-GB',
      {month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(key+'-01T12:00:00Z'));
    const caption=(a,b)=>`<div class="play-tag">${a}<i></i>${b}</div>`;
    const moreLink=(url,text)=>`<a class="read-more" href="${E(url)}">${E(text)} ${arrow}</a>`;
    function rosterIds(){
      const ranked=[...latestRows.values()].sort(byPosition).map(row=>row[0]).filter(id=>players.has(id));
      return ranked.length?ranked:[...singles.keys()].filter(identified);
    }
    const identified = id=>players.has(id) && !id.startsWith('u-');
    const opponent = (m,id)=>m.p1===id ? m.p2 : m.p1;
    const scoreFor = (m,id)=>m.p1===id ? m.score : [m.score[1],m.score[0]];
    const icon = (d)=>`<svg class="play-icon" width="20" height="20" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
    const arrow=icon('M4 12h16m-6-6 6 6-6 6');

    // A five-question game. Only the score reveals the winner. The
    // order of players changes independently of the order on the match sheet.
    let quizState;
    function makeQuiz() {
      const games=[],seen=new Set();
      for (const m of db.matches) {
        if (m.p1===m.p2||!identified(m.p1)||!identified(m.p2)||Math.max(...m.score)!==3||Math.min(...m.score)!==2) continue;
        if (m.sheet_corrections?.length) continue;
        const pair=[m.p1,m.p2].sort().join('/');
        if (seen.has(pair)) continue;
        games.push(m);
        seen.add(pair);
        if (games.length===500) break;
      }
      const questions=[];
      while(questions.length<5 && games.length) {
        const m=games.splice(Math.floor(Math.random()*games.length),1)[0];
        const sides=Math.random()<.5?[m.p1,m.p2]:[m.p2,m.p1];
        questions.push({m,sides,winner:m.score[0]>m.score[1]?m.p1:m.p2});
      }
      return {questions,index:0};
    }
    function questionMarkup() {
      quizState ||= makeQuiz();
      const {questions,index}=quizState, q=questions[index];
      if (!q) return empty(L('Δεν υπάρχουν διαθέσιμοι αγώνες για το παιχνίδι.','No eligible matches for this quiz.'));
      const {m,sides,winner,answer}=q, correct=winner===answer;
      const points=questions.filter(v=>v.winner===v.answer).length;
      const last=index===questions.length-1;
      return `<div class="quiz-top">
        <div class="quiz-status">
          <span>${L('Γύρος','Round')} ${two(index+1)} / ${two(questions.length)}</span>
          <div>${questions.map((v,i)=>`<i class="${v.answer?v.answer===v.winner?'hit':'miss':i===index?'here':''}"></i>`).join('')}</div>
          <span>${L('Σωστά','Correct')} ${points} / ${questions.length}</span>
        </div>
        <h1>${answer?last?L(`Σκορ ${points} στα ${questions.length}`,`You scored ${points} of ${questions.length}`):correct?L('Το βρήκες!','You got it!'):L('Λάθος επιλογή','Not this time'):L('Ποιος κέρδισε;','Who won?')}</h1>
        <a class="quiz-event" href="#event/${E(m.event)}">${E(events.get(m.event).name.split(' · ')[0])} · ${datefmt(m.date)}</a>
      </div>
      <div class="quiz-table">
        <div class="quiz-art" aria-hidden="true"></div>
        ${sides.map((id,i)=>`<button data-guess="${i}" ${answer?'disabled':''} class="${answer?(winner===id?'correct':'incorrect'):''}">
          <span>${answer?scoreFor(m,id)[0]:i?'B':'A'}</span>
          <b>${playerName(id)}</b>${answer&&winner===id?`<small>✓ ${L('Νίκη','Winner')}</small>`:''}
        </button>`).join('')}
      </div>
      <div class="quiz-end" role="status">
        ${answer?`<a href="${E(href('h2h',{p1:sides[0],p2:sides[1]}))}">${L('Μεταξύ τους','Head to head')} ${arrow}</a>
          <button class="play-pill" data-question>${last?L('Παίξε ξανά','Play again'):L('Επόμενος αγώνας','Next match')}${arrow}</button>`:
        L('Κάθε αγώνας κρίθηκε στο πέμπτο σετ. Διάλεξε μία ρακέτα.','Every match went to a fifth game. Pick a paddle.')}</div>`;
    }
    views.set('quiz',()=>`<div class="play-home quiz-page"><section class="play-wrap" id="play-quiz">${questionMarkup()}</section></div>`);
    onExplore('click',e=>{
      const button=e.target.closest?.('[data-guess],[data-question]');
      if (!button || !quizState) return;
      const question=quizState.questions[quizState.index];
      if (button.hasAttribute('data-guess')) {
        if (question.answer) return;
        question.answer=question.sides[Number(button.dataset.guess)];
      } else if (question.answer && ++quizState.index===quizState.questions.length) quizState=makeQuiz();
      const root=document.getElementById('play-quiz');
      root.innerHTML=questionMarkup();
      root.querySelector('[data-question],[data-guess]:enabled')?.focus({preventScroll:true});
    });

    // One ball for every recorded singles result, newest first. A horizontal
    // mark distinguishes losses when the two colours are hard to tell apart.
    function formExample() {
      const roster=rosterIds().filter(id=>singles.has(id));
      return roster.find(id=>{
        const last=singles.get(id)?.slice(0,100);
        if(last?.length!==100) return false;
        const wins=stats(last,id).wins;
        return wins>=40 && wins<=65;
      })||roster[0];
    }
    function printResult(m,id) {
      const other=opponent(m,id),score=scoreFor(m,id);
      return `<span>${datefmt(m.date)}</span><b>${num(score[0])} – ${num(score[1])}</b>${pLink(other)}`;
    }
    views.set('print',()=>{
      const id=players.has(param('formId'))?param('formId'):formExample();
      if(!id)return empty();
      const options=[20,50,100], limit=options.includes(+param('window'))?+param('window'):100;
      const games=(singles.get(id)||[]).slice(0,limit);
      const s=stats(games,id);
      return `<div class="play-home ink-page"><div class="play-wrap ink-layout">
        <section class="ink-copy">
          ${caption(L('Αποτύπωμα φόρμας','Form print'),L('Ατομικοί αγώνες','Singles'))}
          <h1>${L('Μία μπάλα,<br><em>ένας αγώνας.</em>','One ball,<br><em>one match.</em>')}</h1>
          <form class="ink-search" id="ink-search">
            ${playerPicker('print','formId',L('Αθλητής','Player'),players.get(id))}
            <button aria-label="${L('Αναζήτηση','Search')}">${arrow}</button>
          </form>
          <div id="print-error" role="status" class="play-error"></div>
          <div class="ink-totals">
            <strong>${percent(s.winRate)}</strong>
            <div><span>${num(s.wins)} ${L('νίκες','wins')}</span>
            <span>${num(s.losses)} ${L('ήττες','losses')}</span></div>
          </div>
          ${moreLink('#player/'+id,L('Προφίλ αθλητή','Player profile'))}
        </section>
        <section class="ink-board">
          <div class="ink-tools"><span>${L('Τελευταίοι αγώνες','Recent matches')}</span>
            <nav>${options.map(n=>`<a href="${E(href('play',{mode:'print',formId:id,window:n}))}" ${n===limit?'aria-current="true"':''}>${n}</a>`).join('')}</nav>
          </div>
          ${games.length?`<div class="ink-grid">
            ${games.map((m,i)=>{
              const score=scoreFor(m,id);
              const desc=[datefmt(m.date),players.get(opponent(m,id))?.name,score.join(' – ')].join(' · ');
              return `<button data-ball="${i}" aria-pressed="${i===0}" class="${score[0]>score[1]?'good':'lost'}"
                aria-label="${E(desc)}" tabindex="${i===0?0:-1}"></button>`;
            }).join('')}
          </div>
          <div class="ink-readout" aria-live="polite" data-print-player="${E(id)}">${printResult(games[0],id)}</div>
          <div class="ink-hint">${L('Από τον νεότερο στον παλαιότερο. Διάλεξε μπάλα για το σκορ.',
            'Newest first. Select a ball to see the score.')}</div>`:empty(L('Χωρίς ατομικούς αγώνες.','No singles on record.'))}
        </section>
      </div></div>`;
    });
    onExplore('submit',e=>{
      if(e.target.id!=='ink-search') return;
      const p=pickedPlayer(e.target,'formId');
      const error=document.getElementById('print-error');
      if (!p) {error.textContent=L('Επίλεξε αθλητή από τη λίστα.','Choose a player from the list.');return;}
      error.textContent='';
      location.hash=href('play',{mode:'print',formId:p.id,window:param('window')||100});
    });
    function inspectBall(e) {
      const ball=e.target.closest?.('[data-ball]');
      if (!ball || ball.getAttribute('aria-pressed')==='true') return;
      const old=ball.parentNode.querySelector('[aria-pressed=true]');
      old.setAttribute('aria-pressed','false');
      old.tabIndex=-1;
      ball.setAttribute('aria-pressed','true');
      ball.tabIndex=0;
      const readout=app.querySelector('.ink-readout'),id=readout.dataset.printPlayer;
      readout.innerHTML=printResult(singles.get(id)[+ball.dataset.ball],id);
    }
    for (const type of ['pointerover','focusin','click']) onExplore(type,inspectBall);
    onExplore('keydown',e=>{
      if (!e.target.matches?.('[data-ball]')) return;
      const i=+e.target.dataset.ball;
      const keys={ArrowUp:-10,ArrowDown:10,ArrowLeft:-1,ArrowRight:1};
      if (!(e.key in keys)) return;
      e.preventDefault();
      app.querySelector(`[data-ball="${i+keys[e.key]}"]`)?.focus();
    });

    // Monthly totals use the competition season from each match. Each
    // frame includes all previous months, including wins against unlinked names.
    const raceSeasons=new Map();
    function raceFrames(season) {
      if (raceSeasons.has(season)) return raceSeasons.get(season);
      const wins=new Map(), buckets=new Map();
      for (const m of db.matches) {
        if (seasonOf(m.event)!==season) continue;
        const winner=m.score[0]>m.score[1]?m.p1:m.p2;
        if(!identified(winner)||m.score[0]===m.score[1]) continue;
        const key=m.date.slice(0,7);
        if (!buckets.has(key)) buckets.set(key,[]);
        buckets.get(key).push(winner);
      }
      const frames=[...buckets.keys()].sort().map(key=>{
        for (const id of buckets.get(key)) wins.set(id,(wins.get(id)||0)+1);
        const top=[...wins].sort(([a,x],[b,y])=>y-x||players.get(a).name.localeCompare(players.get(b).name,'el')).slice(0,7);
        return {key,top};
      });
      raceSeasons.set(season,frames);
      return frames;
    }
    const racePlay=()=>icon('M7 4 20 12 7 20Z');
    const racePause=()=>icon('M8 5V19M16 5V19');
    function raceRows(frame) {
      const leader=frame.top[0][1];
      return frame.top.map(([id,n])=>`<a class="race-row" data-runner="${E(id)}" href="#player/${E(id)}"
        style="--length:${100*n/leader}%">
        <small>${two(frame.top.findIndex(([,count])=>count===n)+1)}</small>
        <b>${playerName(id)}</b><span><i></i></span><strong>${num(n)}</strong></a>`).join('');
    }
    views.set('race',()=>{
      const seasons=[...new Set(db.matches.map(m=>seasonOf(m.event)).filter(Boolean))].sort().reverse();
      if(!seasons.length)return empty();
      const season=seasons.includes(param('trackSeason'))?param('trackSeason'):seasons[1]||seasons[0];
      const frames=raceFrames(season),last=frames.at(-1);
      return `<div class="play-home race-page"><div class="play-wrap">
        <div class="race-heading">
          <div>${caption('POFEPA',L('Ατομικοί αγώνες','Singles'))}
            <h1>${L('Η κούρσα των νικών.','The race for wins.')}</h1>
          </div>
          ${select('trackSeason',L('Σεζόν','Season'),seasons.map(s=>[s,s.replace('-','–')]),season)}
        </div>
        ${frames.length?`<section class="race-stage" data-race="${E(season)}">
          <div class="race-clock">
            <button data-play ${frames.length===1?'disabled':''} aria-label="${L('Αναπαραγωγή','Play')}" aria-pressed="false">${racePlay()}</button>
            <output>${fullMonth(last.key)}</output>
            <input aria-label="${L('Μήνας','Month')}" type="range" min="0" max="${frames.length-1}" value="${frames.length-1}"
              aria-valuetext="${fullMonth(last.key)}" style="--elapsed:100%">
            <button data-speed aria-label="${L('Ταχύτητα','Playback speed')}">1×</button>
          </div>
          <div class="race-legend"><span>${L('Πρώτη επτάδα','Top seven')}</span><span>${L('Νίκες από την αρχή της σεζόν','Wins since season start')}</span></div>
          <div class="race-runners">${raceRows(last)}</div>
        </section>`:empty()}
        <div class="race-foot"><span>${L('Μόνο ταυτοποιημένοι αθλητές. Αλφαβητική σειρά στις ισοβαθμίες.',
          'Identified players only. Ties are sorted alphabetically.')}</span>
          ${moreLink(href('matches',{season}),L('Αγώνες σεζόν','Season results'))}
        </div>
      </div></div>`;
    });
    function showFrame(stage,index) {
      const frames=raceFrames(stage.dataset.race), frame=frames[index];
      const slider=stage.querySelector('input'), list=stage.querySelector('.race-runners');
      slider.value=index;
      slider.style.setProperty('--elapsed',100*index/Math.max(1,frames.length-1)+'%');
      slider.setAttribute('aria-valuetext',fullMonth(frame.key));
      stage.querySelector('output').textContent=fullMonth(frame.key);
      // Keep the new reading order in the DOM. Measure the previous frame on
      // screen so dragging the timeline mid-transition also moves continuously.
      const motion=!matchMedia('(prefers-reduced-motion: reduce)').matches;
      const prior=new Map();
      if (motion) for (const row of list.children) {
        prior.set(row.dataset.runner,{y:row.getBoundingClientRect().top,width:row.querySelector('i').getBoundingClientRect().width});
      }
      list.innerHTML=raceRows(frame);
      if (!motion) return;
      const timing={duration:440,easing:'cubic-bezier(.2,.8,.25,1)'};
      for (const row of list.children) {
        const old=prior.get(row.dataset.runner),bar=row.querySelector('i');
        const offset=old ? old.y-row.getBoundingClientRect().top : 10;
        const scale=old ? old.width/Math.max(1,bar.getBoundingClientRect().width) : 0;
        row.animate([{transform:`translateY(${offset}px)`,opacity:old?1:0},{transform:'none',opacity:1}],timing);
        bar.animate([{transform:`scaleX(${scale})`},{transform:'none'}],timing);
      }
    }
    let raceTimer;
    function playRace(stage,playing) {
      clearTimeout(raceTimer);
      const button=stage.querySelector('[data-play]'),slider=stage.querySelector('input');
      button.innerHTML=playing?racePause():racePlay();
      button.setAttribute('aria-pressed',String(playing));
      button.setAttribute('aria-label',playing?L('Παύση','Pause'):L('Αναπαραγωγή','Play'));
      if (!playing) return;
      if (slider.value===slider.max) showFrame(stage,0);
      const tick=()=>{
        if (!stage.isConnected) return;
        if (!window.innerWidth || document.hidden) {playRace(stage,false);return;}
        showFrame(stage,Number(slider.value)+1);
        if (slider.value===slider.max) playRace(stage,false);
        else raceTimer=setTimeout(tick,1050/Number(stage.dataset.playRate||1));
      };
      raceTimer=setTimeout(tick,1050/Number(stage.dataset.playRate||1));
    }
    onExplore('click',e=>{
      const stage=e.target.closest?.('[data-race]');
      if(!stage) return;
      const play=e.target.closest('[data-play]'),speed=e.target.closest('button[data-speed]');
      if (play && stage.querySelector('input').max!=='0') playRace(stage,play.getAttribute('aria-pressed')!=='true');
      if (speed) {
        stage.dataset.playRate=stage.dataset.playRate==='2'?'0.5':stage.dataset.playRate==='0.5'?'1':'2';
        speed.textContent=stage.dataset.playRate+'×';
        speed.setAttribute('aria-label',L('Ταχύτητα','Playback speed')+' '+speed.textContent);
      }
    });
    onExplore('input',e=>{
      if(!e.target.matches?.('.race-clock input')) return;
      const stage=e.target.closest('[data-race]');
      playRace(stage,false);
      showFrame(stage,Number(e.target.value));
    });
    onExplore('focusin',e=>{
      if (e.target.matches?.('.race-row')) playRace(e.target.closest('[data-race]'),false);
    });
    return {nav,page,shortcut,title:()=>label(mode())};
  }

  // Installing and opening without a connection (README, "Deployment"): the hosted page
  // registers the service worker its build names. The offline edition names none, and nothing
  // is registered from a file: address. What a first visit downloaded before the worker existed
  // is asked for once more when the worker takes the page over, so that the worker keeps it too.
  function registerWorker(){
    try{
      const workers=typeof navigator==='object'&&navigator?navigator.serviceWorker:null;
      if(!payload.worker||!workers||!/^https?:$/.test(location.protocol))return;
      if(!workers.controller)workers.addEventListener('controllerchange',()=>{
        for(const path of downloads.keys())fetch(path+(path.includes('?')?'&':'?')+'data='+payload.revision).catch(()=>{});
      },{once:true});
      workers.register(payload.worker).catch(()=>{});
    }catch{/* The archive opens without it. */}
  }
  // Neither is awaited: the archive opens without waiting for GoatCounter.
  countVisit();loadVisitTotal();
  await render();
  registerWorker();
})().catch(error=>{
  document.getElementById('app').innerHTML='<main class="wrap main"><h1>Unable to load archive / Αδυναμία φόρτωσης</h1><p>Please reload the page / Ανανεώστε τη σελίδα.</p></main>';
  console.error(error);
});
