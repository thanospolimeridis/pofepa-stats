#!/usr/bin/env python3
"""Guard rails for published data, compared by content rather than by id.

Ids are not a safe measure of loss: workbook results and placeholder athletes
take their ids from the workbook's source, so a re-issued workbook renews
thousands of ids without losing a single result, and a sheet-imported single
moves under the workbook's competition once the monthly workbook carries it.
Here a record is what a reader sees:

- a singles result: its date, both athletes (registered id, else the name as
  written) and the score;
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
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import io

ROOT = Path(__file__).resolve().parents[1]
SAMPLE = ROOT / 'tests/data/archive-sample.json'
NEWEST_SEASONS = 2  # the seasons update.py checks every week
EXAMPLES = 8


def norm(name):
    from collect import key
    return key(name)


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
    return Counter(result_key(m) for m in data['matches'])


def team_results(data):
    """(page, home, away) -> scores of the reported fixtures."""
    found = defaultdict(Counter)
    for f in data['fixtures']:
        if f.get('score'):
            found[(f['event'], f['home'], f['away'])][tuple(f['score'])] += 1
    return found


def ranking_rows(data):
    """(month, list, region, athlete) -> (rank, points, club, category); the source row number is left out."""
    return {(s['period'], s['list'], s['region'], row[0]): tuple(row[1:5]) for s in data['snapshots'] for row in s['rows']}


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
    rows_then, rows_now = ranking_rows(before), ranking_rows(after)
    per_list = defaultdict(Counter)
    for key, value in rows_then.items():
        if key not in rows_now:
            per_list[key[:3]]['gone'] += 1
        elif rows_now[key] != value:
            per_list[key[:3]]['changed'] += 1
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
    rows = lambda data: {k: v for k, v in ranking_rows(data).items() if k[0] < first_open}
    rows_then, rows_now = rows(before), rows(after)
    changed = Counter(k[:3] for k in rows_then.keys() | rows_now.keys() if rows_then.get(k) != rows_now.get(k))
    for (period, name, region), n in sorted(changed.items()):
        lines.append(f'ranking {period} {name} ({region}) is closed but {n} row(s) changed')
    events = {**competitions(before), **competitions(after)}
    closed = {e for e, event in events.items() if event.get('season') not in open_seasons}
    fixtures = lambda data: Counter((f['event'], f['home'], f['away'], tuple(f.get('score') or ()), f.get('status'))
                                    for f in data['fixtures'] if f['event'] in closed)
    f_then, f_now = fixtures(before), fixtures(after)
    show = lambda k: f'{events[k[0]]["name"]}: {k[1]} – {k[2]} {"-".join(map(str, k[3])) or k[4]}'
    lines += listed('closed-season fixture(s) gone or changed', [show(k) for k in f_then - f_now])
    lines += listed('closed-season fixture(s) added', [show(k) for k in f_now - f_then])
    c_then, c_now = closed & competitions(before).keys(), closed & competitions(after).keys()
    lines += listed('closed-season competition(s) added', [events[e]['name'] for e in c_now - c_then])
    return lines


def counts(data):
    return {'results': len(data['matches']), 'team results': sum(bool(f.get('score')) for f in data['fixtures']),
            'ranking rows': sum(len(s['rows']) for s in data['snapshots']), 'athletes': len(athletes(data)),
            'competitions': len(competitions(data))}


def shrunk(before, after):
    then, now = counts(before), counts(after)
    return [f'{name}: {then[name]} -> {now[name]}' for name in then if now[name] < then[name]]


def problems(before, after):
    """Everything that keeps an update from being published without a person."""
    return ([f'lost or rewritten: {line}' for line in lost(before, after)]
            + [f'closed period: {line}' for line in closed_changes(before, after)]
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
    for key, value in sorted(ranking_rows(data).items()):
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
    gone += [f'ranking row {k}' for k, v in pinned['ranking_rows'] if rows.get(tuple(k)) != tuple(v)]
    gone += [f'team result {t}' for t in pinned['team_results'] if teams.get(tuple(t[:3]), {}).get(tuple(t[3]), 0) == 0]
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
