"""What the latest data update brought, for the site's What's new page.

The catalog keeps no record of when each record arrived: a new team result is a
fixture whose status changes, and a page's `retrieved_at` marks the page, not its
rows. So scripts/update.py writes `data/latest-update.json` with every update it
applies: the ids of the fixtures that became reported results, the singles
results that are new by content (a re-issued workbook gives old results new ids)
and any new ranking months, all from the two collections it compares. A data
change made another way (a reviewed match-sheet import, a re-issued workbook
applied by hand) leaves the record as it was, and the page then says the record
is older than the archive.

build.py joins the record to the catalog with page(). Singles results arrive once
a month with the federation's ranking workbook, so most weekly updates hold team
results only; the page also covers the newest ranking month's workbook, which the
catalog itself identifies. Ranks quoted here are the official positions of the
latest general ranking published before each match's month (the same comparison
the athlete pages use); nothing is recalculated.
"""
from collections import Counter, defaultdict
import json
from pathlib import Path

from data_guard import result_key

ROOT = Path(__file__).resolve().parents[1]
RECORD = 'data/latest-update.json'
SCHEMA = 1
MILESTONES = (100, 250, 500, 1000)
UPSETS = 10
DEBUTS = 15
RANKING_ROWS = 15


def record(before, after):
    """The ids of what `after` adds to `before` (two collections or two catalogs)."""
    # A reported result is a fixture with a score, as scripts/data_guard.py counts them.
    # PDF layout changes can move a result to a new id. Match by content
    # after reserving existing ids so that repeated pairings count once each.
    def team_key(f):
        return f['event'], f['home'], f['away'], tuple(f['score'])
    prior = {f['id']: f for f in before.get('fixtures', []) if f.get('score')}
    scored = [f for f in after.get('fixtures', []) if f.get('score')]
    unchanged = {f['id'] for f in scored if f['id'] in prior and team_key(prior[f['id']]) == team_key(f)}
    spare = Counter(team_key(prior[fid]) for fid in prior.keys() - unchanged)
    fixtures = []
    for f in scored:
        if f['id'] not in unchanged:
            key = team_key(f)
            if spare[key]:
                spare[key] -= 1
            else:
                fixtures.append(f['id'])
    ids = {m['id'] for m in before.get('matches', [])}
    # Reserve unchanged ids first. A re-keyed row consumes exactly one old
    # occurrence, leaving additional same-day identical games visible.
    kept = ids.intersection(m['id'] for m in after.get('matches', []))
    remaining = Counter(result_key(m) for m in before.get('matches', []) if m['id'] not in kept)
    new = []
    for m in after.get('matches', []):
        if m['id'] in kept:
            continue
        key = result_key(m)
        if remaining[key]:
            remaining[key] -= 1
        else:
            new.append(m['id'])
    periods = set(before.get('coverage', {}).get('ranking_periods', []))
    return {
        'as_of': after['coverage']['as_of'],
        'previous_as_of': before.get('coverage', {}).get('as_of'),
        'fixtures': fixtures,
        'matches': new,
        'ranking_periods': sorted(set(after['coverage'].get('ranking_periods', [])) - periods),
    }


def encode_record(value):
    return json.dumps(value, ensure_ascii=False, indent=1) + '\n'


def read_record(root=ROOT):
    path = Path(root) / RECORD
    return json.loads(path.read_text(encoding='utf-8')) if path.exists() else None


def comparable(comparison):
    """The same test athlete-stats.js applies to a source-bound rank comparison."""
    ranks = (comparison or {}).get('ranks')
    snapshot = (comparison or {}).get('snapshot')
    return (isinstance(snapshot, str) and bool(snapshot) and isinstance(ranks, list) and len(ranks) == 2 and
            all(isinstance(r, int) and not isinstance(r, bool) and r > 0 for r in ranks))


def upset(match, comparison, periods):
    """The match as an upset, or None: a win over an opponent with a better official
    position in the latest general ranking before the match month. The Records page
    (scripts/records.py) uses the same rule."""
    if not comparable(comparison) or match['score'][0] == match['score'][1]:
        return None
    won = 0 if match['score'][0] > match['score'][1] else 1
    ranks = comparison['ranks']
    if ranks[won] <= ranks[1 - won]:
        return None
    return {'match': match['id'], 'date': match['date'], 'event': match['event'],
            'winner': [match['p1'], match['p2']][won], 'loser': [match['p1'], match['p2']][1 - won],
            'ranks': [ranks[won], ranks[1 - won]],
            'score': [match['score'][won], match['score'][1 - won]],
            'period': periods.get(comparison['snapshot'])}


def upset_order(u):
    """Sort key for upsets, used in reverse: the largest gap in position, then the newest."""
    return (u['ranks'][0] - u['ranks'][1], u['date'], u['match'])


def player_order(matches):
    """Each athlete's archived singles results in date order (id breaks ties)."""
    order = defaultdict(list)
    for match in matches:
        for pid in (match['p1'], match['p2']):
            order[pid].append((match['date'], match['id']))
    for rows in order.values():
        rows.sort()
    return order


def highlights(matches, rankings, order, periods):
    """Upsets, first appearances and milestones among `matches`.

    An upset is a win over an opponent with a better official position in the
    latest general ranking before the match month; the gap is the difference
    between the two positions. A first appearance is an athlete whose earliest
    archived result is among `matches`; a milestone is an athlete's 100th, 250th,
    500th or 1000th archived result.
    """
    chosen = {m['id'] for m in matches}
    upsets = [u for u in (upset(match, rankings.get(match['id']), periods) for match in matches) if u]
    upsets.sort(key=upset_order, reverse=True)
    debuts, milestones = [], []
    for pid in sorted({pid for m in matches for pid in (m['p1'], m['p2'])}):
        rows = order[pid]
        if rows and rows[0][1] in chosen:
            debuts.append({'player': pid, 'date': rows[0][0], 'match': rows[0][1]})
        for count in MILESTONES:
            if len(rows) >= count and rows[count - 1][1] in chosen:
                milestones.append({'player': pid, 'count': count, 'date': rows[count - 1][0],
                                   'match': rows[count - 1][1]})
    debuts.sort(key=lambda d: (d['date'], d['player']))
    milestones.sort(key=lambda m: (-m['count'], m['date'], m['player']))
    return {'matches': len(matches), 'upsets_total': len(upsets), 'upsets': upsets[:UPSETS],
            'debuts_total': len(debuts), 'debuts': debuts[:DEBUTS], 'milestones': milestones}


def ranking_change(data):
    """Entries to and exits from the newest national general list, against the
    nearest earlier month that published the same list (as the home page does)."""
    general = sorted((s for s in data['snapshots'] if s['region'] == 'national' and s['list'] == 'ΓΕΝΙΚΟΣ'),
                     key=lambda s: (s['period'], s['id']))
    newest = data['coverage']['ranking_periods'][-1]
    latest = next((s for s in general if s['period'] == newest), None)
    earlier = [s for s in general if s['period'] < newest]
    if latest is None or not earlier:
        return None
    previous = earlier[-1]
    before = {row[0] for row in previous['rows']}
    after = {row[0] for row in latest['rows']}
    position = lambda row: (row[1] is None, row[1] or 0, row[0])
    entries = sorted((r for r in latest['rows'] if r[0] not in before), key=position)
    exits = sorted((r for r in previous['rows'] if r[0] not in after), key=position)
    compact = lambda row: [row[0], row[1], row[2]]
    return {'period': latest['period'], 'previous': previous['period'],
            'snapshot': latest['id'], 'previous_snapshot': previous['id'],
            'entries_total': len(entries), 'entries': [compact(r) for r in entries[:RANKING_ROWS]],
            'exits_total': len(exits), 'exits': [compact(r) for r in exits[:RANKING_ROWS]]}


def newest_workbook(data, rankings, order, periods):
    """The singles results of the newest ranking month's workbook(s)."""
    newest = data['coverage']['ranking_periods'][-1]
    books = [w for w in data['coverage'].get('workbook_inventory', [])
             if w.get('period') == newest and w.get('imported') and w.get('source')]
    if not books:
        return None
    sources = {w['source'] for w in books}
    retrieved = {s['id']: s.get('retrieved_at', '')[:10] for s in data['sources']}
    matches = [m for m in data['matches'] if m['source'] in sources]
    return {'period': newest,
            'files': [{'source': w['source'], 'filename': w.get('filename', ''), 'retrieved': retrieved.get(w['source'], '')}
                      for w in books],
            'match_ids': sorted(m['id'] for m in matches),
            **highlights(matches, rankings, order, periods)}


def page(data, rankings, update):
    """The What's new page's data. `update` is the record update.py wrote, or None."""
    periods = {s['id']: s['period'] for s in data['snapshots']}
    order = player_order(data['matches'])
    workbook = newest_workbook(data, rankings, order, periods)
    result = {'schema': SCHEMA, 'as_of': data['coverage']['as_of'], 'update': None, 'workbook': workbook,
              'ranking': ranking_change(data)}
    if update:
        fixtures = {f['id']: f for f in data['fixtures']}
        matches = {m['id']: m for m in data['matches']}
        reported = [fixtures[i] for i in update['fixtures'] if fixtures.get(i, {}).get('score')]
        added = [matches[i] for i in update['matches'] if i in matches]
        singles = highlights(added, rankings, order, periods) if added else None
        result['update'] = {
            'as_of': update['as_of'], 'previous_as_of': update.get('previous_as_of'),
            'current': update['as_of'] == data['coverage']['as_of'],
            # Recorded records the catalog no longer holds as such (a later correction).
            'unmatched': len(update['fixtures']) - len(reported) + len(update['matches']) - len(added),
            'ranking_periods': update.get('ranking_periods', []),
            'fixtures': [{'id': f['id'], 'event': f['event'], 'home': f['home'], 'away': f['away'],
                          'score': f['score'], 'clubs': f.get('clubs') or [None, None], 'date': f.get('date', '')}
                         for f in reported],
            'singles': singles,
        }
        # The workbook came with this update when its month is new here. Some of its results may
        # already be archived from match sheets, so the update's own new singles can be fewer.
        if workbook and (workbook['period'] in result['update']['ranking_periods'] or
                         (singles and set(workbook['match_ids']) <= {m['id'] for m in added})):
            workbook['in_update'] = True
    if workbook:
        del workbook['match_ids']
    return result


def teaser(page_data):
    """The few figures the home page links with; they stay in the bootstrap."""
    update = page_data.get('update')
    if not update:
        return None
    return {'as_of': update['as_of'], 'current': update['current'], 'fixtures': len(update['fixtures']),
            'matches': (update['singles'] or {}).get('matches', 0), 'ranking_periods': update['ranking_periods']}
