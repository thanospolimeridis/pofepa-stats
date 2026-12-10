/* Pure profile summaries over the already validated, completed singles archive. */
(function(root) {
  'use strict';

  const compare = (a,b) => String(a).localeCompare(String(b),'en');
  const emptyRecord = () => ({played:0,wins:0,losses:0,winRate:null});
  function addResult(record,won) {
    record.played++;
    record.wins += Number(won);
    record.losses += Number(!won);
  }
  function finish(record) {
    return {...record,winRate:record.played?record.wins/record.played:null};
  }

  /**
   * events accepts an event array, Map, or ID-keyed object. rankComparisons
   * accepts a Map or ID-keyed object containing source-bound comparisons:
   * {snapshot: snapshotID, ranks: [p1Rank,p2Rank]}. No current ranking is read.
   *
   * scoreLines contain {mine,theirs,count}; bestWins retain the original match
   * object as `match`, but neither that object nor any input collection changes.
   * Caller-selected season/event subsets define the scope of every summary.
   */
  function summarize(rows,pid,events=[],rankComparisons={}) {
    const eventIndex=Array.isArray(events)?new Map(events.map(e=>[e.id,e])):events;
    const lookup=(index,id)=>typeof index?.get==='function'?index.get(id):index?.[id];
    const totals={...emptyRecord(),gamesWon:0,gamesLost:0,deciding:0,decidingWins:0};
    const lines=new Map(),opponents=new Map(),seasons=new Map(),competitions=new Map();
    const vsRanking={higher:[0,0],lower:[0,0],level:[0,0],unknown:[0,0]},bestWins=[];
    for(const match of rows) {
      if(match.p1!==pid&&match.p2!==pid)continue;
      const first=match.p1===pid,side=first?0:1;
      const mine=match.score[side],theirs=match.score[1-side],won=mine>theirs;
      const opponent=first?match.p2:match.p1;
      addResult(totals,won);
      totals.gamesWon+=mine;totals.gamesLost+=theirs;
      if(mine+theirs===5) {totals.deciding++;totals.decidingWins+=Number(won);}

      const scoreKey=mine+'-'+theirs,line=lines.get(scoreKey)||{mine,theirs,count:0};
      line.count++;lines.set(scoreKey,line);
      const other=opponents.get(opponent)||{id:opponent,...emptyRecord()};
      addResult(other,won);opponents.set(opponent,other);

      const season=lookup(eventIndex,match.event)?.season||'—';
      const seasonRow=seasons.get(season)||{season,eventIds:new Set(),...emptyRecord()};
      seasonRow.eventIds.add(match.event);addResult(seasonRow,won);seasons.set(season,seasonRow);
      const eventRow=competitions.get(match.event)||{id:match.event,last:match.date,...emptyRecord()};
      if(match.date>eventRow.last)eventRow.last=match.date;
      addResult(eventRow,won);competitions.set(match.event,eventRow);

      const comparison=lookup(rankComparisons,match.id);
      const comparable=typeof comparison?.snapshot==='string'&&comparison.snapshot.length>0&&
        Array.isArray(comparison.ranks)&&comparison.ranks.length===2&&
        comparison.ranks.every(rank=>Number.isInteger(rank)&&rank>0);
      let category='unknown';
      if(comparable) {
        const ownRank=comparison.ranks[side],opponentRank=comparison.ranks[1-side];
        category=opponentRank<ownRank?'higher':opponentRank>ownRank?'lower':'level';
        if(won)bestWins.push({match,opponent,rank:opponentRank,snapshot:comparison.snapshot});
      }
      vsRanking[category][won?0:1]++;
    }
    return {
      totals:finish(totals),
      scoreLines:[...lines.values()].sort((a,b)=>Number(b.mine>b.theirs)-Number(a.mine>a.theirs)||
        (a.mine>a.theirs?a.theirs-b.theirs:b.mine-a.mine)),
      opponents:[...opponents.values()].map(finish).sort((a,b)=>b.played-a.played||compare(a.id,b.id)),
      bySeason:[...seasons.values()].map(({eventIds,...record})=>({...finish(record),events:eventIds.size}))
        .sort((a,b)=>compare(b.season,a.season)),
      byEvent:[...competitions.values()].map(finish).sort((a,b)=>compare(b.last,a.last)||compare(a.id,b.id)),
      vsRanking,
      bestWins:bestWins.sort((a,b)=>a.rank-b.rank||compare(b.match.date,a.match.date)||compare(a.match.id,b.match.id)).slice(0,5),
    };
  }
  /* Career figures: form, streaks, milestones and the published points high.
   *
   * Matches carry a date but no time, so the order of one athlete's matches on
   * the same day is unknown. Listing order mirrors the profile's match history
   * (newest date first, then match ID), so the form strip lines up with page 1.
   * Streaks never rely on that order: every streak is a {min,max} range over all
   * possible orders within each day, equal when the order cannot matter.
   */
  const MILESTONES=[100,250,500,1000];
  const newestFirst=(a,b)=>compare(b.date,a.date)||compare(a.id,b.id);
  const lookupIn=(index,id)=>typeof index?.get==='function'?index.get(id):index?.[id];

  // Longest winning run when each day's order is the most favourable (max) or
  // the least favourable (min). Days are {wins,losses} in date order.
  function longestWinRange(days) {
    let run=0,max=0;
    for(const {wins,losses} of days) {
      if(!losses) {run+=wins;max=Math.max(max,run);}
      else {max=Math.max(max,run+wins);run=wins;}
    }
    // Can every day be ordered so that no winning run exceeds T? Keeping the
    // fewest wins at the end of each day leaves the most room for the next.
    const fits=T=>{
      let carry=0;
      for(const {wins,losses} of days) {
        if(!losses) {carry+=wins;if(carry>T)return false;continue;}
        const left=Math.max(0,wins-(T-carry)-(losses-1)*T);
        if(left>T)return false;
        carry=left;
      }
      return true;
    };
    let min=0;while(min<max&&!fits(min))min++;
    return {min,max};
  }

  // history rows: {period:'YYYY-MM', points, ...}; extra fields are kept.
  function careerHigh(history) {
    const rows=history.filter(h=>Number.isFinite(h?.points));
    if(!rows.length)return null;
    const points=Math.max(...rows.map(h=>h.points));
    const top=rows.filter(h=>h.points===points);
    const periods=[...new Set(top.map(h=>h.period))].sort(compare);
    return {points,period:periods[0],rows:top.filter(h=>h.period===periods[0]),months:periods.length};
  }

  function career(rows,pid,events=[],history=[],{formSize=10}={}) {
    const eventIndex=Array.isArray(events)?new Map(events.map(e=>[e.id,e])):events;
    const own=rows.filter(m=>m.p1===pid||m.p2===pid).sort(newestFirst);
    const result=match=>{
      const side=match.p1===pid?0:1,mine=match.score[side],theirs=match.score[1-side];
      return {match,won:mine>theirs,opponent:side?match.p1:match.p2,score:[mine,theirs],date:match.date};
    };
    const days=[];
    for(const match of [...own].reverse()) {
      const r=result(match);
      if(days.at(-1)?.date!==match.date)days.push({date:match.date,wins:0,losses:0});
      days.at(-1)[r.won?'wins':'losses']++;
    }
    const dayOf=new Map(days.map(d=>[d.date,d]));
    const season=match=>lookupIn(eventIndex,match.event)?.season;
    const seasons=new Set(own.map(season).filter(Boolean));

    let current=null;
    if(days.length) {
      const last=days.at(-1);
      if(last.wins&&last.losses)current={result:null,min:0,max:0,day:{...last}};
      else {
        const key=last.wins?'wins':'losses',other=last.wins?'losses':'wins';
        let min=0,i=days.length-1;
        for(;i>=0&&!days[i][other];i--)min+=days[i][key];
        current={result:last.wins?'W':'L',min,max:min+(i>=0?days[i][key]:0),day:{...last}};
      }
    }
    const form=own.slice(0,formSize).map(m=>({...result(m),dayCount:dayOf.get(m.date).wins+dayOf.get(m.date).losses}));
    // The oldest day shown may not fit whole; which of its matches appear then follows match IDs.
    const edge=form.at(-1),edgeShown=edge?form.filter(r=>r.date===edge.date).length:0;
    const partialDay=edge&&edgeShown<edge.dayCount?{date:edge.date,shown:edgeShown,total:edge.dayCount}:null;
    const chronological=[...own].reverse();
    const milestones=MILESTONES.filter(n=>n<=own.length).map(n=>{
      const match=chronological[n-1],day=dayOf.get(match.date);
      return {count:n,date:match.date,match,season:season(match)||null,dayCount:day.wins+day.losses};
    });
    const upcoming=MILESTONES.find(n=>n>own.length);
    return {
      played:own.length,
      first:chronological[0]?.date||null,
      last:own[0]?.date||null,
      seasons:seasons.size,
      form,
      formRecord:{wins:form.filter(r=>r.won).length,losses:form.filter(r=>!r.won).length},
      partialDay,
      current,
      longestWin:longestWinRange(days),
      milestones,
      next:upcoming?{count:upcoming,remaining:upcoming-own.length}:null,
      high:careerHigh(history),
    };
  }
  const api={summarize,career,careerHigh,longestWinRange,newestFirst};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  else root.PofepaAthleteStats=api;
})(globalThis);
