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
  /**
   * What each point of the ranking chart can say for itself. points are in date
   * order: {period:'YYYY-MM', points, regions:[region, ...], sources:[source id, ...]},
   * the regions and sources of every list that prints that value that month.
   *
   * change is measured from the point of the latest earlier month. When that
   * month has several values, the one from a list of the same region is used,
   * else the nationwide one, else the one whose region name sorts first, and
   * of two in one region the lower value; the order of the input never decides.
   *
   * matches are the athlete's matches whose source document, or any evidence
   * source, is one of the point's sources, newest first, each as
   * {match,won,opponent,score:[mine,theirs],date}. A match belongs to one point
   * only: the earliest that cites it; of two in that month, the one whose
   * source is the match's own, else the first by the order above.
   */
  function rankingPoints(points,rows,pid) {
    const regions=points.map(point=>[...new Set((point.regions||[]).filter(r=>r!=null).map(String))].sort(compare));
    const cites=points.map(point=>new Set(point.sources||[]));
    // The fixed order of two values of one month: nationwide list, region name, value.
    const fixed=(a,b)=>(regions[a].includes('national')?0:1)-(regions[b].includes('national')?0:1)||
      compare(regions[a].join('|'),regions[b].join('|'))||points[a].points-points[b].points;
    const shares=(a,b)=>regions[a].some(r=>regions[b].includes(r))?0:1;
    const owned=points.map(()=>[]);
    for(const match of rows) {
      if(match.p1!==pid&&match.p2!==pid)continue;
      const cited=[...new Set([match.source,...(match.evidence||[]).map(e=>e.source)].filter(Boolean))];
      const own=i=>cites[i].has(match.source)?0:1;
      const at=points.map((point,i)=>i).filter(i=>cited.some(source=>cites[i].has(source)))
        .sort((a,b)=>compare(points[a].period,points[b].period)||own(a)-own(b)||fixed(a,b))[0];
      if(at!==undefined)owned[at].push(match);
    }
    return points.map((point,i)=>{
      const earlier=points.map((p,j)=>j).filter(j=>compare(points[j].period,point.period)<0&&Number.isFinite(points[j].points));
      const month=earlier.reduce((latest,j)=>!latest||compare(points[j].period,latest)>0?points[j].period:latest,null);
      const at=earlier.filter(j=>points[j].period===month).sort((a,b)=>shares(a,i)-shares(b,i)||fixed(a,b))[0];
      const previous=at===undefined?null:points[at];
      const matches=owned[i].sort(newestFirst).map(match=>{
        const side=match.p1===pid?0:1,mine=match.score[side],theirs=match.score[1-side];
        return {match,won:mine>theirs,opponent:side?match.p1:match.p2,score:[mine,theirs],date:match.date};
      });
      const wins=matches.filter(r=>r.won).length;
      return {period:point.period,points:point.points,previous:previous?{period:previous.period,points:previous.points}:null,
        change:previous?point.points-previous.points:null,matches,wins,losses:matches.length-wins};
    });
  }
  /**
   * What an athlete's share card says. rows are every match of the athlete,
   * whatever season the page shows; form is the page's form strip (career),
   * newest first, true for a win. history is the chart's points
   * ({period:'YYYY-MM', points}); points holds each distinct value of the
   * latest month that has one, as the page header prints them.
   */
  function shareCard(rows,pid,history=[],{formSize=10}={}) {
    const form=career(rows,pid,[],[],{formSize}).form;
    const own=rows.filter(m=>m.p1===pid||m.p2===pid);
    const wins=own.filter(m=>{const side=m.p1===pid?0:1;return m.score[side]>m.score[1-side];}).length;
    const ranked=history.filter(h=>Number.isFinite(h?.points));
    const period=ranked.reduce((latest,h)=>!latest||compare(h.period,latest)>0?h.period:latest,null);
    return {played:own.length,wins,losses:own.length-wins,winRate:own.length?wins/own.length:null,form:form.map(r=>r.won),
      period,points:[...new Set(ranked.filter(h=>h.period===period).map(h=>h.points))]};
  }
  // Two athletes' record against each other, from either one's matches: wins are [a's, b's].
  function pairShareCard(rows,a,b) {
    const met=a===b?[]:rows.filter(m=>(m.p1===a&&m.p2===b)||(m.p1===b&&m.p2===a));
    const first=met.filter(m=>{const side=m.p1===a?0:1;return m.score[side]>m.score[1-side];}).length;
    return {meetings:met.length,wins:[first,met.length-first]};
  }
  const api={summarize,career,careerHigh,longestWinRange,newestFirst,rankingPoints,shareCard,pairShareCard};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  else root.PofepaAthleteStats=api;
})(globalThis);
