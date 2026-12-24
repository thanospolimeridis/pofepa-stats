#!/usr/bin/env python3
"""Guard rails for published data, compared by content rather than by id.

Ids are not a safe measure of loss: workbook results and placeholder athletes
take their ids from the workbook's source, so a re-issued workbook renews
thousands of ids without losing a single result, and a sheet-imported single
moves under the workbook's competition once the monthly workbook carries it.
Here a record is what a reader sees:

- a singles result: its date, both athletes (registered id, else the name as
  written) and the score; a doubles game counts the same way, under both
  printed pairs, and keeps the athletes it is linked to;
- a team result: competition page, home and away team, and the score;
- a ranking row: month, list, region and athlete, with rank, points, club and
  category;
- a registered athlete, and a competition page.

lost()          what disappears or is rewritten (results, team results,
                ranking rows, athletes, competitions);
closed_changes() any change, added records included, in periods the weekly
                check never looks at: ranking months and results more than a
                year older than the newest ranking month, and team
                competitions of seasons older than the two newest;
misdated()      new results dated far from the month of the workbook that lists
                them, which is how a mistyped year or month shows;
repeated()      new results that enter a team match a second time, under another
                date or from another source;
moved()         results listed as singles in one catalog and as doubles in the
                other;
shrunk()        tables that hold fewer records than before.

The command compares the committed catalog with a published release
(default: the newest v* tag) and exits 1 when anything published would be
lost or rewritten, or a closed period would change; 2 when it cannot tell.
The weekly job publishes nothing unless it exits 0.

    python3 scripts/data_guard.py                  # against the newest release
    python3 scripts/data_guard.py --against v0.6.0
    python3 scripts/data_guard.py --write-sample   # re-pin the archive sample (deliberately)
"""
import argparse
from collections import Counter, defaultdict
from datetime import date
import json
import re
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import io

import doubles

ROOT = Path(__file__).resolve().parents[1]
SAMPLE = ROOT / 'tests/data/archive-sample.json'
NEWEST_SEASONS = 2  # the seasons update.py checks every week
EXAMPLES = 8
REPEAT_DAYS = 240  # the longest gap seen between two entries of one match
REPEAT_SHARE = .7  # of the shorter entry's games: a sheet and a workbook may differ in a score
WORKBOOK_MONTHS = range(-6, 2)  # a workbook lists its own month, late results of earlier ones and the first days of the next


def norm(name):
    from collect import key
    return key(name)


def teams_of(f):
    """Both team names, without the footnote marks a page may add to them later."""
    from collect import unmarked
    return unmarked(f['home']), unmarked(f['away'])


def athlete(pid, name):
    """Who played: the registered id, else the name as written (placeholder ids change with their source)."""
    return pid if not pid.startswith('u-') else 'name:' + norm(name)


def result_key(match):
    sides = [athlete(match['p1'], match['names'][0]), athlete(match['p2'], match['names'][1])]
    score = list(match['score'])
    if sides[1] < sides[0]:
        sides, score = sides[::-1], score[::-1]
    return match['date'], sides[0], sides[1], tuple(score)


def results(data):
    """Every individual result, doubles included: a pair counts under its printed name, whichever table holds it."""
    return Counter(map(result_key, doubles.rows(data)))


def doubles_links(data):
    """(result, printed name) -> the athlete each player of a doubles game is linked to."""
    return Counter((result_key(doubles.as_row(g)), name, pid) for g in data.get('doubles', [])
                   for names, ids in zip(g['names'], g['players']) for name, pid in zip(names, ids) if pid)


def moved(before, after):
    """Results listed as singles before and as doubles now, or the other way round."""
    names = {**names_of(before), **names_of(after)}
    tables = lambda data: (Counter(map(result_key, data['matches'])), Counter(result_key(doubles.as_row(g)) for g in data.get('doubles', [])))
    (singles, pairs), (now_singles, now_pairs) = tables(before), tables(after)
    return (listed('singles result(s) now listed as doubles', [show_result(k, names) for k in ((singles - now_singles) & (now_pairs - pairs)).elements()])
            + listed('doubles result(s) now listed as singles', [show_result(k, names) for k in ((pairs - now_pairs) & (now_singles - singles)).elements()]))


def team_results(data):
    """(page, home, away) -> scores of the reported fixtures; footnote marks are not part of a name."""
    found = defaultdict(Counter)
    for f in data['fixtures']:
        if f.get('score'):
            found[(f['event'], *teams_of(f))][tuple(f['score'])] += 1
    return found


def ranking_rows(data):
    """Count every occurrence, even if an athlete appears twice on one sheet."""
    return Counter((s['period'], s['list'], s['region'], *row[:5])
                   for s in data['snapshots'] for row in s['rows'])


def ranking_changes(before, after):
    then, now = ranking_rows(before), ranking_rows(after)
    removed, added = Counter(), Counter()
    for row, n in (then - now).items():
        removed[row[:4]] += n
    for row, n in (now - then).items():
        added[row[:4]] += n
    for key in removed.keys() | added.keys():
        changed = min(removed[key], added[key])
        yield key, removed[key] - changed, changed, added[key] - changed


def decision(f):
    """Keep the sporting effect of a note, independent of punctuation and dates."""
    if f.get('administrative_status'):
        return f['administrative_status']
    note = norm((f.get('score_text') if f.get('score') else f.get('schedule_note')) or '')
    if re.search(r'Α\s*[./]\s*Α', note):
        return 'walkover'
    if 'ΜΗΔ' in note or 'ΑΝΤΙΚΑΝΟΝΙΚ' in note:
        return 'zeroed'
    return ''


def protected_links(data):
    rows = Counter()
    matches = {m['id']: m for m in data['matches']}
    for f in data['fixtures']:
        for r in f.get('rubbers', []):
            m = matches.get(r.get('match'))
            rows[(f['id'], r['row'], teams_of(f), tuple(r.get('players', [])),
                  tuple(r['score']), r.get('status', 'played'), result_key(m) if m else None)] += 1
    return rows


def athletes(data):
    return {p['id']: p['name'] for p in data['players'] if not p['id'].startswith('u-')}


def competitions(data):
    return {e['id']: e for e in data['events'] if e.get('kind') == 'fixtures'}


def names_of(data):
    return {p['id']: p['name'] for p in data['players']}


def show_result(key, names):
    date, a, b, score = key
    label = lambda side: side[5:] if side.startswith('name:') else names.get(side, side)
    return f'{date} {label(a)} – {label(b)} {score[0]}-{score[1]}'


def listed(kind, items):
    items = sorted(items)
    more = f' and {len(items) - EXAMPLES} more' if len(items) > EXAMPLES else ''
    return [f'{len(items)} {kind}: {"; ".join(items[:EXAMPLES])}{more}'] if items else []


def lost(before, after):
    """What a reader of `before` would no longer find in `after`, or would find changed."""
    lines = []
    events = {**competitions(before), **competitions(after)}
    gone = competitions(before).keys() - competitions(after).keys()
    lines += listed('competition(s) gone', [f'{events[e]["name"]} ({events[e].get("season", "")})' for e in gone])
    names = {**names_of(before), **names_of(after)}
    lines += listed('result(s) gone or changed', [show_result(k, names) for k in (results(before) - results(after))])
    then, now = team_results(before), team_results(after)
    rewritten = []
    for key, scores in then.items():
        if key[0] in gone:
            continue
        for score in scores - now.get(key, Counter()):
            current = ', '.join(f'{a}-{b}' for a, b in now.get(key, {})) or 'gone'
            rewritten.append(f'{events.get(key[0], {}).get("name", key[0])}: {key[1]} – {key[2]} {score[0]}-{score[1]} (now {current})')
    lines += listed('team result(s) gone or changed', rewritten)
    current = {f['id']: f for f in after['fixtures']}
    decisions = []
    for f in before['fixtures']:
        new = current.get(f['id'])
        if not new and (decision(f) or f.get('sheet_url')):
            decisions.append(f"{f['id']}: lost decision or match sheet")
        if new and f.get('original_result') and f['original_result'] != new.get('original_result'):
            decisions.append(f"{f['id']}: changed historical score evidence")
        if new and decision(f) != decision(new) and (f.get('score') or decision(f)):
            decisions.append(f"{f['id']} {f['home']} – {f['away']}: {decision(f) or 'ordinary'} → {decision(new) or 'ordinary'}")
        if new and f.get('sheet_url') and f['sheet_url'] != new.get('sheet_url'):
            decisions.append(f"{f['id']}: changed match sheet")
    lines += listed('fixture decision(s) or source link(s) changed', decisions)
    links = protected_links(before) - protected_links(after)
    lines += listed('reviewed game(s) gone or reassigned', [f'{k[0]} row {k[1]}' for k in links.elements()])
    dropped = doubles_links(before) - doubles_links(after)
    lines += listed('doubles player(s) no longer linked to the same athlete',
                    [f'{k[1]} ({names.get(k[2], k[2])}) in {show_result(k[0], names)}' for k in dropped.elements()])
    per_list = defaultdict(Counter)
    for key, gone_count, changes, _ in ranking_changes(before, after):
        if gone_count:
            per_list[key[:3]]['gone'] += gone_count
        if changes:
            per_list[key[:3]]['changed'] += changes
    for (period, name, region), counts in sorted(per_list.items()):
        lines.append(f'ranking {period} {name} ({region}): ' + ', '.join(f'{n} row(s) {k}' for k, n in sorted(counts.items())))
    people = athletes(before)
    lines += listed('athlete(s) gone', [f'{people[p]} ({p})' for p in people.keys() - athletes(after).keys()])
    return lines


def closed_scope(data):
    """(first open month, open seasons) for this catalog: what update.py's weekly check looks at."""
    latest = max((s['period'] for s in data['snapshots']), default=None)
    first_open = f'{int(latest[:4]) - 1}{latest[4:]}' if latest else ''  # no rankings: no month is closed
    seasons = sorted({e['season'] for e in competitions(data).values()}, reverse=True)[:NEWEST_SEASONS]
    return first_open, set(seasons)


def closed_changes(before, after):
    """Every change, additions included, in periods the weekly check does not look at."""
    first_open, open_seasons = closed_scope(after)
    names = {**names_of(before), **names_of(after)}
    lines = []
    old = lambda data: Counter(k for k in results(data).elements() if k[0][:7] < first_open)
    then, now = old(before), old(after)
    lines += listed(f'result(s) before {first_open} gone or changed', [show_result(k, names) for k in then - now])
    lines += listed(f'result(s) before {first_open} added', [show_result(k, names) for k in now - then])
    changed = Counter()
    for key, gone, edited, added in ranking_changes(before, after):
        if key[0] < first_open:
            changed[key[:3]] += gone + edited + added
    for (period, name, region), n in sorted(changed.items()):
        lines.append(f'ranking {period} {name} ({region}) is closed but {n} row(s) changed')
    events = {**competitions(before), **competitions(after)}
    closed = {e for e, event in events.items() if event.get('season') not in open_seasons}
    fixtures = lambda data: Counter((f['event'], f['home'], f['away'], tuple(f.get('score') or ()), f.get('status'), decision(f))
                                    for f in data['fixtures'] if f['event'] in closed)
    f_then, f_now = fixtures(before), fixtures(after)
    show = lambda k: f'{events[k[0]]["name"]}: {k[1]} – {k[2]} {"-".join(map(str, k[3])) or k[4]}'
    lines += listed('closed-season fixture(s) gone or changed', [show(k) for k in f_then - f_now])
    lines += listed('closed-season fixture(s) added', [show(k) for k in f_now - f_then])
    c_then, c_now = closed & competitions(before).keys(), closed & competitions(after).keys()
    lines += listed('closed-season competition(s) added', [events[e]['name'] for e in c_now - c_then])
    return lines


def misdated(before, after):
    """Results `before` does not hold, dated far from the month of a workbook that lists them."""
    month = lambda text: int(text[:4]) * 12 + int(text[5:7])
    books = {b['source']: b for b in after.get('coverage', {}).get('workbook_inventory', []) if b.get('source')}
    held, names, found = results(before), names_of(after), []
    for m in doubles.rows(after):
        if held[result_key(m)]:
            continue
        far = [books[e['source']] for e in m.get('evidence', []) if e['source'] in books
               and month(m['date']) - month(books[e['source']]['period']) not in WORKBOOK_MONTHS]
        if far:
            found.append(f"{show_result(result_key(m), names)} in {far[0]['filename']}")
    return listed("new result(s) dated far from their workbook's month", found)


def repeated(before, after):
    """Team matches entered a second time by results `before` does not hold.

    The federation lists a late result again in the next workbook under another
    date, and a workbook may date a match otherwise than its reviewed sheet. A
    return match has the other team at home, and a team's name may be spelled two
    ways, so two entries are compared when one team stands on the same side of both.
    One source that lists both sides at home on one day holds two legs.
    """
    def day(text):
        return date.fromisoformat(text).toordinal()

    def game(m, ordered):
        sides = [(norm(n), s) for n, s in zip(m['names'], m['score'])]
        return tuple(sides if ordered else sorted(sides))
    seasons = {e['id']: e.get('season') for e in after['events']}
    held, now, ties = results(before), results(after), defaultdict(list)
    for m in doubles.rows(after):
        clubs = tuple(m.get('clubs') or ())
        if len(clubs) == 2 and all(clubs):
            ties[(clubs, seasons.get(m['event']), m['date'], m.get('source') or '')].append(m)
    beside = defaultdict(list)
    for tie in ties:
        for side, club in enumerate(tie[0]):
            beside[(side, club, tie[1])].append(tie)
    names = {c['id']: c['name'] for c in after.get('clubs', [])}
    # By count: a second copy under another provisional athlete has the name, and so the key, of the first.
    fresh = {tie for tie, games in ties.items() if any(now[k] > held[k] for k in map(result_key, games))}
    found = {}
    for new in fresh:
        clubs, season, played, source = new
        others = {tie for side, club in enumerate(clubs) for tie in beside[(side, club, season)]}
        others |= {tie for tie in beside[(1, clubs[0], season)] 
                   if tie[2] == played and tie[0] == clubs[::-1] and tie[3] != source}
        for old in others - {new}:
            same_day = old[2] == played
            if abs(day(played) - day(old[2])) > REPEAT_DAYS:
                continue
            a, b = (Counter(game(m, ordered=not same_day) for m in ties[tie]) for tie in (new, old))
            shared = sum((a & b).values())
            if shared >= (1 if same_day else max(2, REPEAT_SHARE * min(a.total(), b.total()))):
                first, last = sorted((new, old), key=lambda tie: (tie[2], tie[3]))
                found[first, last] = (f"{last[2]} {' – '.join(names.get(c, c) for c in last[0])}: "
                                      f"{shared} game(s) also entered on {first[2]}")
    return listed('team match(es) entered twice', found.values())


def counts(data):
    return {'results': len(data['matches']) + len(data.get('doubles', [])), 'team results': sum(bool(f.get('score')) for f in data['fixtures']),
            'ranking rows': sum(len(s['rows']) for s in data['snapshots']), 'athletes': len(athletes(data)),
            'competitions': len(competitions(data))}


def shrunk(before, after):
    then, now = counts(before), counts(after)
    return [f'{name}: {then[name]} -> {now[name]}' for name in then if now[name] < then[name]]


def problems(before, after):
    """Everything that keeps an update from being published without a person."""
    return ([f'lost or rewritten: {line}' for line in lost(before, after)]
            + [f'moved: {line}' for line in moved(before, after)]
            + [f'closed period: {line}' for line in closed_changes(before, after)]
            + [f'date to check: {line}' for line in misdated(before, after)]
            + [f'entered twice: {line}' for line in repeated(before, after)]
            + [f'fewer {line}' for line in shrunk(before, after)])


# ---------------------------------------------------------------- the pinned archive sample

def sample(data):
    """One workbook result and one ranked row per closed year (registered athletes), and one team result per closed season."""
    first_open, open_seasons = closed_scope(data)
    picked = {'results': {}, 'ranking_rows': {}, 'team_results': {}}
    for m in sorted(data['matches'], key=lambda m: m['id']):
        year = m['date'][:4]
        if (m['date'][:7] < first_open and m.get('origin') != 'match_sheet' and year not in picked['results']
                and m['p1'].startswith('p-') and m['p2'].startswith('p-')):
            date, a, b, score = result_key(m)
            picked['results'][year] = [date, a, b, list(score)]
    for record in sorted(ranking_rows(data), key=lambda r: r[:4]):
        key, value = record[:4], record[4:]
        if (key[0] < first_open and key[3].startswith('p-') and None not in value[:2]
                and key[0][:4] not in picked['ranking_rows']):
            picked['ranking_rows'][key[0][:4]] = [list(key), list(value)]
    events = competitions(data)
    for f in sorted(data['fixtures'], key=lambda f: f['id']):
        season = events.get(f['event'], {}).get('season')
        if f.get('score') and season and season not in open_seasons and season not in picked['team_results']:
            picked['team_results'][season] = [f['event'], f['home'], f['away'], list(f['score'])]
    return {kind: [v for _, v in sorted(found.items())] for kind, found in picked.items()}


def missing_from(data, pinned):
    """Pinned archive records the catalog no longer holds as they were."""
    have, rows, teams = results(data), ranking_rows(data), team_results(data)
    gone = [f'result {r}' for r in pinned['results'] if have[(r[0], r[1], r[2], tuple(r[3]))] == 0]
    gone += [f'ranking row {k}' for k, v in pinned['ranking_rows'] if not rows[(*k, *v)]]
    gone += [f'team result {t}' for t in pinned['team_results'] if teams.get((t[0], *teams_of({'home': t[1], 'away': t[2]})), {}).get(tuple(t[3]), 0) == 0]
    return gone


# ---------------------------------------------------------------- command line

def catalog_at(ref):
    """The catalog committed at a git ref."""
    import dataset
    archive = subprocess.run(['git', 'archive', ref, 'data/catalog'], cwd=ROOT, capture_output=True, check=True).stdout
    with tempfile.TemporaryDirectory() as folder:
        with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
            tar.extractall(folder, filter='data')
        return dataset.load(Path(folder) / 'data/catalog')


def newest_release():
    tags = subprocess.run(['git', 'tag', '--list', 'v*', '--sort=-v:refname'], cwd=ROOT, capture_output=True,
                          text=True, check=True).stdout.split()
    if not tags:
        raise SystemExit('No release tag to compare with.')
    return tags[0]


def main():
    sys.path.insert(0, str(ROOT / 'scripts'))
    import dataset
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--against', help='the published release to compare with (default: the newest v* tag)')
    parser.add_argument('--write-sample', action='store_true', help='pin a new archive sample in tests/data/archive-sample.json')
    args = parser.parse_args()
    current = dataset.load()
    if args.write_sample:
        SAMPLE.parent.mkdir(parents=True, exist_ok=True)
        SAMPLE.write_text(json.dumps(sample(current), ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
        print(f'Pinned {sum(map(len, sample(current).values()))} archive records in {SAMPLE}')
        return 0
    ref = args.against or newest_release()
    found = problems(catalog_at(ref), current)
    if not found:
        print(f'Nothing published in {ref} is lost or rewritten, and no closed period changed.')
        return 0
    print(f'Compared with {ref}, the catalog would need a person before it is published:')
    for line in found:
        print(f'  - {line}')
    return 1


if __name__ == '__main__':
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception as error:  # noqa: BLE001 - the weekly job reads any failure as "do not publish"
        print(f'Could not compare the catalogs: {type(error).__name__}: {error}', file=sys.stderr)
        sys.exit(2)
