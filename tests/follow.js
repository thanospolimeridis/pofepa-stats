/* Following: stored state and content keys (src/core.js). */
const assert=require('node:assert/strict');
const C=require('../src/core.js');
const empty={players:{},clubs:{}};

// Anything unreadable is an empty list.
for(const text of ['','el','en','null','[]','{"v":2,"p":{"a":{}}}','{"v":1,"p":[1,2]}','{bad json'])assert.deepEqual(C.readFollows(text),empty,text);

// Round trip, profile redirects, garbage entries and the size limit.
{const state={players:{'p-1':{seen:['a','b'],played:4,points:12.5},'p-2':{seen:null,played:null,points:null}},clubs:{'c-1':{seen:[],played:null,points:null}}};
  assert.deepEqual(C.readFollows(C.writeFollows(state)),state);
  const read=C.readFollows(JSON.stringify({v:1,p:{'p-old':{s:['x',3,'y'],n:'4',pt:7}},c:{}}),{'p-old':'p-new'});
  assert.deepEqual(read.players,{'p-new':{seen:['x','y'],played:null,points:7}},'Redirected id, string keys only, numbers only');
  const many=Object.fromEntries(Array.from({length:80},(_,i)=>['p-'+i,{}]));
  assert.equal(Object.keys(C.readFollows(JSON.stringify({v:1,p:many,c:{}})).players).length,C.FOLLOW_LIMIT);}

// A match is its date, opponent and score from the followed athlete's side, not its id.
{const m={id:'m-1',date:'2026-11-02',p1:'p-1',p2:'p-2',names:['A','B'],score:[3,1]};
  const renewed={...m,id:'m-renewed'},flipped={...m,id:'m-3',p1:'p-2',p2:'p-1',names:['B','A'],score:[1,3]};
  assert.equal(C.followMatchKey(renewed,'p-1'),C.followMatchKey(m,'p-1'),'A renewed workbook id is not a new result');
  assert.equal(C.followMatchKey(flipped,'p-1'),C.followMatchKey(m,'p-1'),'Side order does not matter');
  assert.notEqual(C.followMatchKey({...m,score:[3,2]},'p-1'),C.followMatchKey(m,'p-1'));
  assert.notEqual(C.followMatchKey(m,'p-1'),C.followMatchKey(m,'p-2'));
  const placeholder={...m,p2:'u-77',names:['A','Βασίλης  Παπάς']},renumbered={...placeholder,p2:'u-12',names:['A','ΒΑΣΙΛΗΣ ΠΑΠΑΣ']};
  assert.equal(C.followMatchKey(renumbered,'p-1'),C.followMatchKey(placeholder,'p-1'),'A placeholder opponent is matched by name');

  const late={id:'m-old',date:'2025-01-10',p1:'p-1',p2:'p-9',names:['A','C'],score:[0,3]};
  const seen=[m].map(r=>C.followMatchKey(r,'p-1'));
  assert.deepEqual(C.unseenRows([renewed,late],r=>C.followMatchKey(r,'p-1'),seen),[late],'An older result that arrives late is new');
  assert.deepEqual(C.unseenRows([late],r=>r.id,null),[],'Nothing is new before the first visit');
  const twin={...m,id:'m-twin'};
  assert.deepEqual(C.unseenRows([m,twin],r=>C.followMatchKey(r,'p-1'),seen),[twin],'A second identical result the same day is new');
  assert.deepEqual(C.unseenRows([m,twin],r=>C.followMatchKey(r,'p-1'),[...seen,...seen]),[]);}

// A fixture is its competition, teams and score.
{const f={id:'f-1',event:'e-1',home:'X',away:'Y',score:[5,2]};
  assert.equal(C.followFixtureKey({...f,id:'f-shifted'}),C.followFixtureKey(f));
  assert.notEqual(C.followFixtureKey({...f,score:[5,3]}),C.followFixtureKey(f));}
console.log('follow: ok');
