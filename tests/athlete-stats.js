/* Profile aggregation invariants: node tests/athlete-stats.js */
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const {summarize}=require('../src/athlete-stats.js');

const events=[{id:'new',season:'2025-2026'},{id:'cup',season:'2025-2026'},{id:'old',season:'2024-2025'}];
const match=(id,p1,p2,score,date,event)=>({id,p1,p2,score,date,event});
const rows=[
  match('a','athlete','other-b',[3,0],'2025-10-01','new'),
  match('b','other-b','athlete',[3,2],'2025-10-02','new'),
  match('c','other-c','athlete',[1,3],'2025-10-03','cup'),
  match('d','athlete','other-c',[0,3],'2025-10-04','cup'),
  match('e','other-d','athlete',[2,3],'2024-10-04','old'),
  match('f','athlete','other-d',[1,3],'2024-10-05','old'),
  match('unrelated','someone','else',[3,0],'2025-11-01','new'),
];
const ranks={
  a:{snapshot:'general:2025-09',ranks:[20,10]},  // beat a higher-ranked opponent
  b:{snapshot:'general:2025-09',ranks:[30,20]},  // lost, viewed from the second side
  c:{snapshot:'general:2025-09',ranks:[10,10]},  // equal official position
  d:{snapshot:'general:2025-09',ranks:[10,null]},
  e:{snapshot:'general:2024-09',ranks:[40,30]},  // beat a lower-ranked opponent
};
const saved=JSON.stringify({rows,events,ranks});
const summary=summarize(rows,'athlete',events,ranks);
assert.deepEqual(summary.totals,{played:6,wins:3,losses:3,winRate:.5,gamesWon:12,gamesLost:12,deciding:2,decidingWins:1});
assert.deepEqual(summary.scoreLines.map(r=>[r.mine,r.theirs,r.count]),[[3,0,1],[3,1,1],[3,2,1],[2,3,1],[1,3,1],[0,3,1]]);
assert.deepEqual(summary.opponents.map(o=>[o.id,o.played,o.wins,o.losses,o.winRate]),[
  ['other-b',2,1,1,.5],['other-c',2,1,1,.5],['other-d',2,1,1,.5],
]);
assert.deepEqual(summary.bySeason.map(s=>[s.season,s.events,s.played,s.wins,s.losses,s.winRate]),[
  ['2025-2026',2,4,2,2,.5],['2024-2025',1,2,1,1,.5],
]);
assert.deepEqual(summary.byEvent.map(e=>[e.id,e.last,e.played,e.wins,e.losses,e.winRate]),[
  ['cup','2025-10-04',2,1,1,.5],['new','2025-10-02',2,1,1,.5],['old','2024-10-05',2,1,1,.5],
]);
assert.deepEqual(summary.vsRanking,{higher:[1,0],lower:[1,1],level:[1,0],unknown:[0,2]});
assert.deepEqual(summary.bestWins.map(w=>[w.match.id,w.opponent,w.rank,w.snapshot]),[
  ['c','other-c',10,'general:2025-09'],['a','other-b',10,'general:2025-09'],['e','other-d',40,'general:2024-09'],
]);
assert.equal(summary.bestWins[0].match,rows[2],'Evidence retains the original match');
assert.equal(JSON.stringify({rows,events,ranks}),saved,'No input mutation');
assert.deepEqual(summarize([...rows].reverse(),'athlete',new Map(events.map(e=>[e.id,e])),new Map(Object.entries(ranks))),summary,'Input ordering and index shape cannot alter results');
assert.deepEqual(summarize(rows,'athlete',Object.fromEntries(events.map(e=>[e.id,e])),ranks),summary);

// Every result appears once in each independent partition.
for(const total of [summary.scoreLines.reduce((n,r)=>n+r.count,0),summary.opponents.reduce((n,r)=>n+r.played,0),summary.bySeason.reduce((n,r)=>n+r.played,0),summary.byEvent.reduce((n,r)=>n+r.played,0),Object.values(summary.vsRanking).flat().reduce((a,b)=>a+b,0)])assert.equal(total,summary.totals.played);
const season=summarize(rows.filter(m=>m.event==='old'),'athlete',events,ranks);
assert.equal(season.totals.played,2);assert.equal(season.totals.deciding,1);
assert.deepEqual(season.bestWins.map(w=>w.match.id),['e']);
assert.deepEqual(season.opponents.map(o=>o.id),['other-d']);

// Rankings must be paired, source-bound positive positions. An absent or
// malformed comparison is unknown, never a current-rank fallback.
for(const comparison of [undefined,{}, {snapshot:'old',ranks:[10]}, {snapshot:'old',ranks:[0,1]}, {snapshot:'old',ranks:[10,'2']},{ranks:[10,2]}]) {
  const result=summarize([rows[0]],'athlete',events,{a:comparison});
  assert.deepEqual(result.vsRanking.unknown,[1,0]);assert.deepEqual(result.bestWins,[]);
}
const otherSide=summarize([rows[2]],'other-c',events,ranks);
assert.deepEqual(otherSide.scoreLines,[{mine:1,theirs:3,count:1}]);
assert.deepEqual(otherSide.vsRanking.level,[0,1]);
assert.deepEqual(otherSide.bestWins,[]);

const victories=Array.from({length:8},(_,i)=>match('v'+i,'athlete','opponent-'+i,[3,0],'2025-10-01','new'));
const victoryRanks=Object.fromEntries(victories.map(m=>[m.id,{snapshot:'general:2025-09',ranks:[20,1]}]));
assert.deepEqual(summarize([...victories].reverse(),'athlete',events,victoryRanks).bestWins.map(w=>w.match.id),['v0','v1','v2','v3','v4'],'Best wins are capped with deterministic ties');

const empty=summarize([],'athlete');
assert.deepEqual(empty,{totals:{played:0,wins:0,losses:0,winRate:null,gamesWon:0,gamesLost:0,deciding:0,decidingWins:0},scoreLines:[],opponents:[],bySeason:[],byEvent:[],vsRanking:{higher:[0,0],lower:[0,0],level:[0,0],unknown:[0,0]},bestWins:[]});
assert.deepEqual(summarize(rows,'absent'),empty);
assert.equal(summarize([rows[0]],'athlete').bySeason[0].season,'—');
// Career figures: form, streaks, milestones and the published points high.
{
  const {career,careerHigh,longestWinRange}=require('../src/athlete-stats.js');
  const seasons=[{id:'s24',season:'2024-2025'},{id:'s25',season:'2025-2026'}];
  // [date, result, event]; each athlete match gets a unique, order-revealing ID.
  const play=(list,pid='me')=>list.map(([date,result,event='s25'],i)=>{
    const id='m'+String(i).padStart(4,'0'),won=result==='W',first=i%2===0;
    return match(id,first?pid:'opp'+i,first?'opp'+i:pid,first===won?[3,1]:[1,3],date,event);
  });
  const shuffle=list=>list.map((m,i)=>[(i*7919)%list.length,m]).sort((a,b)=>a[0]-b[0]).map(([,m])=>m);

  const none=career([],'me',seasons,[]);
  assert.deepEqual(none,{played:0,first:null,last:null,seasons:0,form:[],formRecord:{wins:0,losses:0},partialDay:null,current:null,
    longestWin:{min:0,max:0},milestones:[],next:{count:100,remaining:100},high:null},'No matches and no ranking rows');
  assert.equal(career(rows,'absent',events).played,0);

  // Fewer than ten: newest first, mirroring the match history (date desc, then ID asc).
  const few=career(play([['2025-10-01','W'],['2025-10-03','L'],['2025-10-02','W']]),'me',seasons);
  assert.deepEqual(few.form.map(r=>[r.date,r.won?'W':'L',r.score.join('-')]),[['2025-10-03','L','1-3'],['2025-10-02','W','3-1'],['2025-10-01','W','3-1']]);
  assert.deepEqual(few.formRecord,{wins:2,losses:1});
  assert.equal(few.form[0].opponent,'opp1');
  assert.deepEqual([few.first,few.last,few.seasons],['2025-10-01','2025-10-03',1]);
  assert.deepEqual(few.current,{result:'L',min:1,max:1,day:{date:'2025-10-03',wins:0,losses:1}});
  assert.deepEqual(few.longestWin,{min:2,max:2});

  // A streak continues across seasons; single-match days leave no doubt about order.
  const across=play([['2024-05-01','L','s24'],['2024-05-10','W','s24'],['2024-06-01','W','s24'],['2025-09-20','W'],['2025-10-01','W'],['2025-10-08','L'],['2025-10-09','W']]);
  const span=career(across,'me',seasons);
  assert.deepEqual(span.longestWin,{min:4,max:4},'Winning run crosses the season boundary');
  assert.deepEqual(span.current,{result:'W',min:1,max:1,day:{date:'2025-10-09',wins:1,losses:0}});
  assert.deepEqual([span.first,span.last,span.seasons],['2024-05-01','2025-10-09',2]);
  assert.equal(span.form.length,7);
  const ten=career(play(Array.from({length:14},(_,i)=>['2025-10-'+String(i+1).padStart(2,'0'),i%3?'W':'L'])),'me',seasons);
  assert.equal(ten.form.length,10);assert.equal(ten.form[0].date,'2025-10-14');assert.equal(ten.form[9].date,'2025-10-05');
  assert.deepEqual(career(across,'me',seasons,[],{formSize:3}).form.map(r=>r.date),['2025-10-09','2025-10-08','2025-10-01']);
  assert.equal(ten.partialDay,null);
  // The 3rd and 4th newest share a day: a strip of 3 shows only part of that day.
  const cut=play([['2025-10-01','W'],['2025-10-02','L'],['2025-10-02','W'],['2025-10-03','W'],['2025-10-04','L']]);
  assert.deepEqual(career(cut,'me',seasons,[],{formSize:3}).partialDay,{date:'2025-10-02',shown:1,total:2});
  assert.equal(career(cut,'me',seasons,[],{formSize:4}).partialDay,null);
  assert.equal(career(cut,'me',seasons).partialDay,null,'Fewer than ten matches show every day whole');

  // Same-day ties: a day holding both a win and a loss gives a range, never one guessed order.
  const mixed=play([['2025-10-01','L'],['2025-10-02','W'],['2025-10-03','W'],['2025-10-04','W'],['2025-10-04','L'],['2025-10-05','W']]);
  const tie=career(mixed,'me',seasons);
  assert.deepEqual(tie.longestWin,{min:2,max:3},'W W [W L] W: 3 if the day began with its win, 2 at worst');
  assert.deepEqual(tie.current,{result:'W',min:1,max:2,day:{date:'2025-10-05',wins:1,losses:0}});
  assert.deepEqual(career(play([['2025-10-01','W'],['2025-10-02','W'],['2025-10-03','W'],['2025-10-03','L'],['2025-10-04','W'],['2025-10-05','W']]),'me',seasons).longestWin,{min:3,max:3},'Either order of the mixed day gives the same run');
  assert.deepEqual(tie.form.filter(r=>r.date==='2025-10-04').map(r=>r.dayCount),[2,2]);
  assert.deepEqual(tie.form.filter(r=>r.date==='2025-10-04').map(r=>r.match.id),['m0003','m0004'],'Same-day form order follows match IDs');
  const latestMixed=career(play([['2025-10-01','W'],['2025-10-02','W'],['2025-10-02','L']]),'me',seasons);
  assert.deepEqual(latestMixed.current,{result:null,min:0,max:0,day:{date:'2025-10-02',wins:1,losses:1}},'A mixed latest day has no known current streak');
  const sameDayOnly=career(play([['2025-10-01','W'],['2025-10-01','W'],['2025-10-01','W']]),'me',seasons);
  assert.deepEqual([sameDayOnly.longestWin,sameDayOnly.current.min,sameDayOnly.current.max],[{min:3,max:3},3,3],'A uniform day is certain');
  for(const list of [mixed,across,few.form.map(r=>r.match)]) {
    assert.deepEqual(career(shuffle(list),'me',seasons),career(list,'me',seasons),'Input order cannot change any figure');
  }
  assert.deepEqual(longestWinRange([{wins:5,losses:1}]),{min:3,max:5},'Five wins and one loss in a day: at least 3 in a row');
  assert.deepEqual(longestWinRange([{wins:2,losses:0},{wins:1,losses:1},{wins:2,losses:0}]),{min:3,max:3});
  assert.deepEqual(longestWinRange([{wins:2,losses:0},{wins:2,losses:1},{wins:2,losses:0}]),{min:3,max:4});
  assert.deepEqual(longestWinRange([{wins:0,losses:3}]),{min:0,max:0});
  // The range is exact: check it against every order of a small day mix.
  {
    const days=[{wins:1,losses:0},{wins:2,losses:1},{wins:1,losses:2},{wins:1,losses:0}];
    const orders=day=>{const out=new Set();const walk=(w,l,s)=>{if(!w&&!l)out.add(s);if(w)walk(w-1,l,s+'W');if(l)walk(w,l-1,s+'L');};walk(day.wins,day.losses,'');return [...out];};
    let lo=Infinity,hi=0;
    const each=(i,s)=>{if(i===days.length){const best=Math.max(0,...s.split('L').map(x=>x.length));lo=Math.min(lo,best);hi=Math.max(hi,best);return;}for(const o of orders(days[i]))each(i+1,s+o);};
    each(0,'');
    assert.deepEqual(longestWinRange(days),{min:lo,max:hi});
  }

  // Milestones: the Nth archived match, exactly at each boundary.
  const daily=n=>play(Array.from({length:n},(_,i)=>[new Date(Date.UTC(2020,0,1+Math.floor(i/2))).toISOString().slice(0,10),'W',i<n/2?'s24':'s25']));
  assert.deepEqual(career(daily(99),'me',seasons).milestones,[]);
  assert.deepEqual(career(daily(99),'me',seasons).next,{count:100,remaining:1});
  const hundred=career(daily(100),'me',seasons);
  assert.deepEqual(hundred.milestones.map(m=>[m.count,m.date,m.match.id,m.season,m.dayCount]),[[100,'2020-02-19','m0098','2025-2026',2]],'Within a day, counting runs opposite to the history list (ID descending); the date is exact');
  assert.deepEqual(hundred.next,{count:250,remaining:150});
  assert.deepEqual(career(daily(250),'me',seasons).milestones.map(m=>[m.count,m.date]),[[100,'2020-02-19'],[250,'2020-05-04']]);
  const thousand=career(daily(1000),'me',seasons);
  assert.deepEqual(thousand.milestones.map(m=>m.count),[100,250,500,1000]);
  assert.equal(thousand.milestones[3].match.id,'m0998');assert.equal(thousand.next,null);
  assert.deepEqual(career(shuffle(daily(250)),'me',seasons).milestones,career(daily(250),'me',seasons).milestones);
  assert.equal(career(daily(100),'me',[]).milestones[0].season,null,'An unknown event has no season');

  // Career high: published points only, the larger of two values in one month, earliest month on ties.
  const history=[
    {period:'2024-01',points:90,region:'south'},
    {period:'2024-03',points:100,region:'south'},{period:'2024-03',points:120,region:'national'},
    {period:'2024-06',points:120,region:'national'},{period:'2024-07',points:null,region:'national'},
  ];
  assert.deepEqual(careerHigh(history),{points:120,period:'2024-03',rows:[history[2]],months:2});
  const both=[{period:'2024-03',points:120,region:'south'},{period:'2024-03',points:120,region:'national'}];
  assert.deepEqual(careerHigh(both).rows.map(h=>h.region),['south','national'],'Equal values in one month keep both sources');
  assert.equal(careerHigh([{period:'2024-03',points:null}]),null);
  assert.equal(careerHigh([]),null);
  const ranked=career([],'me',seasons,history);
  assert.equal(ranked.played,0);assert.equal(ranked.high.points,120,'Ranking rows without matches still give a career high');
  const savedCareer=JSON.stringify({mixed,history});
  career(mixed,'me',seasons,history);
  assert.equal(JSON.stringify({mixed,history}),savedCareer,'No input mutation');
}
const browser={};vm.runInNewContext(fs.readFileSync(require.resolve('../src/athlete-stats.js'),'utf8'),browser,require('./lib/source.js')('athlete-stats.js'));
assert.equal(typeof browser.PofepaAthleteStats.summarize,'function');
console.log('Passed athlete score, opponent, season, event and source-ranking summaries, and career form, streak, milestone and points-high figures.');
