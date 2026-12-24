/* Doubles: node tests/doubles.js (after scripts/build.py for the built-data checks). */
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
const C=require('../src/core.js');
const root=path.resolve(__dirname,'..');

{
  const g=(players,names,score,extra={})=>({players,names,score,...extra});
  const games=[
    g([['a','b'],['x','y']],[['A','B'],['X','Y']],[3,1]),
    g([['x','y'],['b','a']],[['X','Y'],['B','A']],[3,2]),
    g([['a',''],['x','y']],[['A','Παπάς'],['X','Y']],[3,0]),
    g([['x',''],['','a']],[['X','Q'],['ΠΑΠΑΣ','A']],[0,3]),
    g([['a','b'],['x','y']],[['A','B'],['X','Y']],[3,0],{status:'walkover'}),
    g([['b','c'],['x','y']],[['B','C'],['X','Y']],[3,0]),
  ];
  // A tournament sheet may name the winner without a score; a walkover there has no score either.
  const named=[g([['a','b'],['x','y']],[['A','B'],['X','Y']],null,{winner:0}),g([['x','y'],['a','b']],[['X','Y'],['A','B']],null,{winner:0}),
    g([['a','b'],['x','y']],[['A','B'],['X','Y']],null,{winner:0,status:'walkover'})];
  assert.deepEqual(named.map(C.doublesWinner),[0,0,0]);assert.equal(C.doublesWinner(games[3]),1);
  const w=C.doublesRecord(named,'a');assert.deepEqual([w.played,w.wins,w.losses],[2,1,1],'A result without a score still counts');
  const r=C.doublesRecord(games,'a',{name:id=>({b:'ΒΗΤΑ'})[id]||id});
  assert.deepEqual([r.played,r.wins,r.losses],[4,3,1],'Either side and either seat; a walkover and other people’s games count nowhere');
  assert.deepEqual(r.partners,[{id:'',name:'Παπάς',wins:2,losses:0},{id:'b',name:'ΒΗΤΑ',wins:1,losses:1}],'An unlinked partner is told apart by the printed name, accents aside');
  assert.deepEqual(C.doublesRecord([],'a'),{played:0,wins:0,losses:0,partners:[]});
}

const read=file=>JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(root,'dist',file))));
const full=read('data/catalog.json.gz'),games=read('data/doubles.json.gz'),bootstrap=read('data/bootstrap.json.gz');
assert.deepEqual(games,full.doubles,'The hosted file is the catalog’s table');
assert(!Object.hasOwn(bootstrap,'doubles'),'Doubles must be deferred from bootstrap');
assert.equal(bootstrap.coverage.doubles,games.length);
const counts={};for(const g of games)counts[g.event]=(counts[g.event]||0)+1;
for(const e of bootstrap.events)assert.equal(e.doubles_count,counts[e.id],'Doubles of '+e.name);
// An athlete's own file holds exactly their doubles, and their singles file is free of them.
const mine=new Map();for(const g of games)for(const id of g.players.flat())if(id)mine.set(id,[...(mine.get(id)||[]),g.id]);
const files=new Map();let checked=0;
for(const p of bootstrap.players){
  if(!mine.has(p.id)||checked>=60)continue;
  if(!files.has(p.archive))files.set(p.archive,read(p.archive));
  assert.deepEqual(files.get(p.archive)[p.id].doubles.map(g=>g.id),mine.get(p.id));checked++;
}
assert.equal(checked,60);
const ids=new Set(games.map(g=>g.id));assert(!full.matches.some(m=>ids.has(m.id)),'No game is both singles and doubles');
const athletes=new Set(full.players.map(p=>p.id));
assert(games.every(g=>(g.pairs||[]).every(id=>!athletes.has(id))),'A pair is no athlete');
console.log('Doubles: '+games.length+' games checked.');
