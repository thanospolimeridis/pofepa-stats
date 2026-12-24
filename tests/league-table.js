/* Computed league standings: node tests/league-table.js */
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const {leagueStandings}=require('../src/core.js');

let serial=0;
const club=name=>name?'c-'+name.replace(/[^\p{L}\p{N}]/gu,'_'):'';
// home/away are printed names; an empty or XXX name is a bye (no club id).
function fx(round,home,away,score,extra={}){
  const bye=n=>!n||/^(?:XXX|ΧΧΧ|-)$/.test(n);
  return {id:'f-'+(++serial),event:'e',round,home,away,score,status:score?'reported':'scheduled',schedule_note:'',
    clubs:[bye(home)?'':club(home),bye(away)?'':club(away)],...extra};
}
const row=(r,name)=>r.groups.flat().find(t=>t.name===name);
const table=r=>r.groups.map(g=>g.map(t=>[t.position,t.name,t.played,t.won,t.lost,t.for,t.against,t.points]));

// Points: 3 for a win, 1 for a loss, 0 for a walkover loss; byes are not matches.
{
  const rows=[
    fx('1η Αγωνιστική','A','B',[5,2]),
    fx('1η Αγωνιστική','C','XXX',null),
    fx('2η Αγωνιστική','B','C',[0,5],{score_text:'0-5 (α.α.)'}),
    fx('2η Αγωνιστική','ΧΧΧ','A',null),
    fx('3η Αγωνιστική','C','A',[4,5]),
    fx('3η Αγωνιστική','B','-',null),
  ];
  const saved=JSON.stringify(rows);
  const r=leagueStandings(rows);
  assert.equal(r.kind,'table');
  assert.equal(r.points,true);
  assert.deepEqual(r.counts,{results:3,unreported:0,voided:0,unscoredWalkovers:0,byes:3,walkovers:1,zeroed:0,draws:0});
  assert.deepEqual(table(r),[[[1,'A',2,2,0,10,6,6],[2,'C',2,1,1,9,5,4],[3,'B',2,0,2,2,10,1]]]);
  assert.equal(row(r,'B').forfeits,1,'The walkover loss is recorded');
  assert.equal(row(r,'A').club,'c-A','Teams link to their club id');
  assert.equal(JSON.stringify(rows),saved,'No input mutation');
  assert.deepEqual(leagueStandings([...rows].reverse()).groups[0].map(t=>t.name),['A','C','B'],'Totals do not depend on row order');
}

// The walkover mark comes from score_text only; the score field keeps the numbers.
{
  const r=leagueStandings([fx('1η','A','B',[0,4],{score_text:'4-0 (α.α.)'})]);
  assert.deepEqual(table(r),[[[1,'B',1,1,0,4,0,3],[2,'A',1,0,1,0,4,0]]]);
}

// League pages print walkovers as "α/α", "(α. α.)" or "{α.α.)", and zeroings in words:
// each is a 0-point loss with the awarded score. Photo labels are not notes.
{
  const rows=[
    fx('1η','A','B',[5,0],{score_text:'5-0 α/α'}),
    fx('1η','C','D',[5,0],{score_text:'5-0 {α. α.)'}),
    fx('2η','A','C',[0,5],{score_text:'0-5 (μηδενισμός λόγω αντικανονικής συμμετοχής αθλητή)'}),
    fx('2η','B','D',[5,4],{score_text:'5-4 λόγω αντικανονικής αλλαγής αθλητή, (4-5)'}),
    fx('3η','A','D',[5,3],{score_text:'5-3 [pic]'}),
  ];
  const r=leagueStandings(rows);
  assert.equal(r.counts.walkovers,2);
  assert.equal(r.counts.zeroed,2);
  assert.equal(row(r,'B').points,3,'B: a walkover loss (0) and an awarded win (3)');
  assert.equal(row(r,'D').points,1,'D: a walkover loss and a zeroed loss score 0; a played loss scores 1');
  assert.equal(row(r,'A').points,6,'A: two wins and a zeroed loss');
  assert.equal(row(r,'D').forfeits,2);
}

// Unreported fixtures, both-team zeroing and walkovers without a score are not counted.
{
  const r=leagueStandings([
    fx('1η','A','B',[5,0]),
    fx('1η','C','D',null),
    fx('2η','A','C',null,{schedule_note:'μηδενισμός αμφοτέρων'}),
    fx('2η','B','D',null,{schedule_note:'- α/α'}),
    fx('3η','A','D',[5,1],{status:'postponed'}),
  ]);
  assert.deepEqual(r.counts,{results:1,unreported:2,voided:1,unscoredWalkovers:1,byes:0,walkovers:0,zeroed:0,draws:0});
  assert.deepEqual(r.groups[0].map(t=>[t.name,t.played]),[['A',1],['B',1],['C',0],['D',0]],'Teams without a counted result stay in the table');
  assert.deepEqual(r.groups[0].map(t=>t.position),[1,2,3,3],'Identical records share a position');
}

// Equal points: head-to-head points first, even against a better rubber difference.
{
  const r=leagueStandings([
    fx('1η','A','B',[5,4]),  // A beats B
    fx('1η','C','D',[5,0]),
    fx('2η','A','C',[0,5]),
    fx('2η','B','D',[5,0]),
    fx('3η','A','D',[5,4]),
    fx('3η','B','C',[5,0]),
  ]);
  // A, B, C: 2 wins and 1 loss each = 7 points; D: 3 points.
  assert.deepEqual(r.groups[0].map(t=>[t.name,t.points]),[['B',7],['C',7],['A',7],['D',3]]);
  assert.deepEqual(r.groups[0].map(t=>t.h2h&&[t.h2h.points,t.h2h.diff]),[[4,4],[4,0],[4,-4],null],
    'A three-way tie goes to the mini table; equal mini points fall to the mini rubber difference');
  assert.deepEqual(r.groups[0].map(t=>t.position),[1,2,3,4]);
}
{
  // Two tied pairs: the winner of their match goes first although its rubbers are worse.
  const r=leagueStandings([
    fx('1η','A','B',[5,4]),
    fx('1η','C','D',[4,5]),
    fx('2η','A','C',[0,5]),
    fx('2η','B','D',[5,0]),
    fx('3η','D','A',[4,5]),
    fx('3η','C','B',[0,5]),
  ]);
  assert.deepEqual(r.groups[0].map(t=>[t.name,t.points,t.diff]),[['A',7,-3],['B',7,9],['D',5,-5],['C',5,-1]],
    'Head-to-head before rubber difference');
  assert.deepEqual(r.groups[0].map(t=>[t.h2h.points,t.h2h.diff]),[[3,1],[1,-1],[3,1],[1,-1]]);
}
{
  // Tied teams that never met: overall rubber difference, then rubbers won, then name.
  const r=leagueStandings([fx('1η','A','X',[5,1]),fx('1η','B','Y',[5,0]),fx('2η','C','Z',[5,1]),fx('2η','X','Y',[5,4]),fx('3η','Y','Z',[5,4]),fx('3η','Z','X',[5,4])]);
  const tied=r.groups[0].filter(t=>t.points===3);
  assert.deepEqual(tied.map(t=>[t.name,t.diff,t.for,t.position]),[['B',5,5,4],['A',4,5,5],['C',4,5,5]],
    'A and C differ only by name and share fifth place');
}

// A draw has no published points rule: no points, ordered by wins, rubber difference, rubbers won.
{
  const r=leagueStandings([fx('1η','A','B',[3,3]),fx('1η','C','D',[4,2]),fx('2η','A','C',[4,0]),fx('2η','B','D',[2,4])]);
  assert.equal(r.points,false);
  assert.equal(r.counts.draws,1);
  assert.deepEqual(r.groups[0].map(t=>[t.name,t.won,t.drawn,t.lost,t.points]),[['A',1,1,0,null],['D',1,0,1,null],['C',1,0,1,null],['B',0,1,1,null]]);
}

// Spellings that differ only in footnote marks, spacing, punctuation, accents or
// look-alike Latin/Greek capitals are one team; other differences stay apart.
{
  const r=leagueStandings([
    fx('1η','SPATANEOΙ *','ΑΕΚ 4',[5,1]),
    fx('2η','AEK 4','SPATANEOΙ',[5,3]),
    fx('3η','Α.ΚΕ.Ζ ΑΔΙΑΦΟΡΟΙ','ΑΕΚ  4',[5,0]),
    fx('4η','Α.ΚΕ.Ζ. ΑΔΙΑΦΟΡΟΙ','SPATANEOI',[0,5]),
    fx('5η','ΑΚΕΖ ΑΔΙΑΦΟΡΟΙ 2','ΠΡΟΟΔΕΥΤΙΚΉ',[5,0]),
    fx('6η','ΠΡΟΟΔΕΥΤΙΚΗ','ΑΚΕΖ ΑΔΙΑΦΟΡΟΙ 2',[5,0]),
  ]);
  assert.equal(r.merged,4);
  assert.equal(r.groups.length,2);
  assert.deepEqual(r.groups[0].map(t=>[t.name,t.played,t.spellings]),[['SPATANEOΙ',3,3],['ΑΕΚ 4',3,3],['Α.ΚΕ.Ζ ΑΔΙΑΦΟΡΟΙ',2,2]],
    'The most printed spelling names the team, without its footnote mark');
  assert.equal(row(r,'ΑΕΚ 4').club,'c-ΑΕΚ_4');
}
{
  // A mark in brackets is left out of the shown name too; a bracketed word is not.
  const r=leagueStandings([fx('1η','PINGI','ΜΑΚΑΜΠΗ 2 (*)',[5,0]),fx('1η','ΠΑΝΘΕΟ','RED LIONS (-)',[5,0]),fx('2η','PINGI','SPIN (B)',[5,0])]);
  const names=r.groups.flat().map(t=>t.name);
  for(const name of ['ΜΑΚΑΜΠΗ 2','RED LIONS','SPIN (B)'])assert.ok(names.includes(name),name);
}

// Later phases: a restart that brings back teams already seen, or a play-off heading, ends the table.
{
  const rows=[fx('1η Αγωνιστική (1/10)','A','B',[5,0]),fx('1η Αγωνιστική (1/10)','C','D',[5,0]),
    fx('2η Αγωνιστική','A','C',[5,0]),fx('2η Αγωνιστική','B','D',[5,0]),
    fx('1η Αγωνιστική (1/4)','A','B',[0,5]),fx('1η Αγωνιστική (1/4)','C','D',null)];
  const r=leagueStandings(rows);
  assert.deepEqual(r.laterPhase,{label:'1η Αγωνιστική (1/4)',restart:true,fixtures:2,reported:1});
  assert.equal(r.counts.results,4);
  assert.equal(r.counts.unreported,0,'Later-phase fixtures are not part of the notices');
  assert.deepEqual(leagueStandings([...rows.slice(0,4),fx('PLAY OFFS (ΘΕΣΕΙΣ 1-4)','A','B',[5,0])]).laterPhase,{label:'PLAY OFFS (ΘΕΣΕΙΣ 1-4)',restart:false,fixtures:1,reported:1});
  assert.equal(leagueStandings([...rows.slice(0,4),fx('13η Αγωνιστική','A','B',[5,0]),fx('13η Αγωνιστική (αναβολή)','C','D',[5,0])]).laterPhase,null,
    'A repeated round number is not a restart');
}
{
  // A restart with only new teams is a second regional group of the same league.
  const r=leagueStandings([fx('1η (ΚΟΖΑΝΗ)','A','B',[5,0]),fx('2η (ΚΟΖΑΝΗ)','B','A',[5,3]),
    fx('1η (ΙΩΑΝΝΙΝΑ)','C','D',[5,2]),fx('2η (ΙΩΑΝΝΙΝΑ)','D','C',[1,5]),fx('Final Four','A','C',[5,4])]);
  assert.equal(r.laterPhase.label,'Final Four');
  assert.deepEqual(r.groups.map(g=>g.map(t=>[t.position,t.name])),[[[1,'A'],[2,'B']],[[1,'C'],[2,'D']]]);
}

{
  // A restart with the same teams over as many rounds is a second leg and counts;
  // a following group of new teams still gets its table; the final four does not.
  const r=leagueStandings([
    fx('1η (ΠΤΟΛΕΜΑΪΔΑ - 6/10)','A','B',[5,0]),fx('2η (ΚΟΖΑΝΗ - 13/10)','B','C',[5,1]),fx('3η (ΚΟΖΑΝΗ - 20/10)','C','A',[5,2]),
    fx('1η (ΦΙΛΩΤΑΣ - 19/1)','B','A',[5,3]),fx('2η (ΚΟΖΑΝΗ - 9/2)','C','B',[5,4]),fx('3η (ΠΤΟΛΕΜΑΪΔΑ - 23/2)','A','C',[5,0]),
    fx('1η (ΙΩΑΝΝΙΝΑ)','D','E',[5,1]),fx('2η (ΛΕΥΚΑΔΑ)','E','D',[2,5]),
    fx('Final Four (ΚΟΖΑΝΗ)','A','D',[5,4])]);
  assert.deepEqual(r.groups.map(g=>g.map(t=>[t.name,t.played])),[[['A',4],['B',4],['C',4]],[['D',2],['E',2]]]);
  assert.equal(r.laterPhase.label,'Final Four (ΚΟΖΑΝΗ)');
  // Fewer rounds with the same teams (a play-off / play-out split) is a later phase.
  const split=leagueStandings([
    fx('1η (1/10)','A','B',[5,0]),fx('1η (1/10)','C','D',[5,0]),fx('2η (8/10)','A','C',[5,0]),fx('2η (8/10)','B','D',[5,0]),fx('3η (15/10)','A','D',[5,0]),fx('3η (15/10)','B','C',[5,0]),
    fx('1η (1/4)','A','B',[5,0]),fx('1η (1/4)','C','D',[5,0])]);
  assert.deepEqual(split.laterPhase,{label:'1η (1/4)',restart:true,fixtures:2,reported:2});
  assert.equal(split.counts.results,6);
  // The same teams in fewer rounds, still one pool and no pairing repeated: a
  // second leg played in gatherings (2023-24 West Macedonia "2ος Γύρος").
  const gathered=leagueStandings([
    fx('1η (1/10)','A','B',[5,0]),fx('1η (1/10)','C','D',[5,0]),fx('2η (8/10)','A','C',[5,0]),fx('2η (8/10)','B','D',[5,0]),fx('3η (15/10)','A','D',[5,0]),fx('3η (15/10)','B','C',[5,0]),
    fx('1η (ΙΩΑΝΝΙΝΑ - 1/4)','B','A',[5,0]),fx('1η (ΙΩΑΝΝΙΝΑ - 1/4)','D','C',[5,0]),fx('1η (ΙΩΑΝΝΙΝΑ - 1/4)','C','A',[5,0]),
    fx('2η (ΚΟΖΑΝΗ - 8/4)','D','B',[5,0]),fx('2η (ΚΟΖΑΝΗ - 8/4)','D','A',[5,0]),fx('2η (ΚΟΖΑΝΗ - 8/4)','C','B',[5,0])]);
  assert.equal(gathered.laterPhase,null);
  assert.deepEqual(gathered.groups[0].map(t=>[t.name,t.played]),[['A',6],['B',6],['C',6],['D',6]]);
  // A pairing that repeats inside the restart (a play-off series) is not a second leg.
  const series=leagueStandings([
    fx('1η (1/10)','A','B',[5,0]),fx('1η (1/10)','C','D',[5,0]),fx('2η (8/10)','A','C',[5,0]),fx('2η (8/10)','B','D',[5,0]),fx('3η (15/10)','A','D',[5,0]),fx('3η (15/10)','B','C',[5,0]),
    fx('1η (1/4)','A','D',[5,0]),fx('1η (1/4)','B','C',[5,0]),fx('2η (8/4)','D','A',[5,0]),fx('2η (8/4)','A','B',[5,0])]);
  assert.equal(series.laterPhase.label,'1η (1/4)');
}

// Teams that never meet, directly or through others, get separate tables;
// a team that only ever had byes joins the largest group.
{
  const r=leagueStandings([fx('1η','A','B',[5,0]),fx('1η','C','D',[5,0]),fx('2η','B','E',[5,0]),fx('2η','F','XXX',null)]);
  assert.deepEqual(r.groups.map(g=>g.map(t=>t.name)),[['B','A','E','F'],['C','D']],'B (4 points) leads A (3); F has no match');
}

// No table for play-off competitions, or before any result is reported.
assert.equal(leagueStandings([fx('PDF · 1 · 2','A','B',[5,0])],{name:'Play offs'}).kind,'playoff');
assert.equal(leagueStandings([fx('Final Four Πρωταθλητή','A','B',[5,0])]).kind,'playoff');
assert.equal(leagueStandings([fx('1η','A','B',null)]).kind,'empty');
assert.equal(leagueStandings([]).kind,'empty');

// The browser build exposes the same function.
const browser={};vm.runInNewContext(fs.readFileSync(require.resolve('../src/core.js'),'utf8'),browser,require('./lib/source.js')('core.js'));
assert.equal(typeof browser.Pofepa.leagueStandings,'function');
{
  const expelled=fx('1η','A','X',null,{status:'void',administrative_status:'expelled',original_result:{score:[5,1]}});
  const r=leagueStandings([expelled,fx('2η','A','B',[2,5])]);
  assert.equal(row(r,'X'),undefined);
  assert.equal(row(r,'A').played,1);
  assert.equal(r.counts.voided,1);
  assert.equal(r.counts.unreported,0);
  assert.equal(require('../src/core.js').fixtureAwaited(expelled),false);
}
console.log('League table checks passed');
