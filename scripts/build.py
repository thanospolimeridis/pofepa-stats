#!/usr/bin/env python3
"""Build lazy GitHub Pages data shards and a self-contained offline archive."""
import base64
from collections import Counter, defaultdict
import gzip
import hashlib
import json
from pathlib import Path
import re
import shutil

from dataset import load, encode, save
from validate import validate
from competition_regions import attach_regions
from cup_draws import attach_draws
from athlete_rankings import match_ranking_context
import latest_update
from records import page as records_page

ROOT = Path(__file__).resolve().parents[1]
VERSION_FORMAT = re.compile(r'(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)')


def read_version(root=ROOT):
    """The site's release version, from the committed VERSION file.

    The file is the only source: reading Git or the clock here would make the same
    commit build differently in CI. scripts/release.py is what changes it. A copy
    of the project without the file builds an unversioned site.
    """
    path = root / 'VERSION'
    if not path.exists():
        return None
    version = path.read_text(encoding='utf-8').strip()
    if not VERSION_FORMAT.fullmatch(version):
        raise SystemExit(f'VERSION must hold MAJOR.MINOR.PATCH, found {version!r}')
    return version


def player_stats(rows, pid):
    result = dict(played=len(rows), wins=0, gamesWon=0, gamesLost=0, deciding=0, decidingWins=0)
    for m in rows:
        a, b = m['score'] if m['p1'] == pid else reversed(m['score'])
        result['wins'] += a > b
        result['gamesWon'] += a
        result['gamesLost'] += b
        result['deciding'] += a + b == 5
        result['decidingWins'] += a + b == 5 and a > b
    result['losses'] = len(rows) - result['wins']
    result['winRate'] = result['wins'] / len(rows) if rows else None
    return result


BOOTSTRAP_SCHEMA = 2
ROUTE_ARCHIVES = {
    'fixtures': 'data/fixtures.json.gz',
    'about': 'data/about.json.gz',
    'latest': 'data/latest.json.gz',
}
MATCH_LIST = 'data/match-list.json.gz'
# Team pages only; a fixed path, so the bootstrap stays as it is.
TEAM_PLAYERS = 'data/team-players.json.gz'


def club_singles(matches, fixtures, events):
    """Per club, each athlete's singles results the source lists with it: [athlete, played, wins, seasons].

    The same summary as core.js clubSingles, which the offline edition computes
    itself: a result a match-sheet line-up links to is left out, because the
    team page counts it from the fixture's side.
    """
    season = {event['id']: event['season'] for event in events}
    linked = {rubber['match'] for fixture in fixtures for rubber in fixture.get('rubbers') or [] if rubber.get('match')}
    totals = defaultdict(dict)
    for match in matches:
        if match['id'] in linked:
            continue
        for side, club in enumerate(match.get('clubs') or []):
            if not club:
                continue
            pid = (match['p1'], match['p2'])[side]
            entry = totals[club].setdefault(pid, [0, 0, set()])
            entry[0] += 1
            entry[1] += int(match['score'][side] > match['score'][1 - side])
            entry[2].add(season[match['event']])
    return {club: [[pid, played, wins, sorted(seasons)] for pid, (played, wins, seasons) in sorted(players.items())]
            for club, players in sorted(totals.items())}


# Loaded by competition pages that have doubles; an athlete's own are in the athlete's file.
DOUBLES = 'data/doubles.json.gz'


# Installing the hosted site and opening it without a connection (README, "Deployment").
# False is the switch-off: the build then publishes, at the same sw.js address, a worker that
# deletes this site's caches and removes itself, and the page registers none.
OFFLINE_WORKER = True
SERVICE_WORKER = 'sw.js'
# A line of src/template.html that only the hosted page fills; the offline edition is one file.
HOSTED_MARKER = '<!--HOSTED-->\n'
HOSTED_HEAD = ('<link rel="manifest" href="manifest.webmanifest">\n'
               '<link rel="apple-touch-icon" href="icons/apple-touch-icon.png">\n')


def hosted_payload(revision, worker=True):
    """What the hosted page starts from: its first data file, the data revision and its service worker."""
    payload = {'bootstrap': 'data/bootstrap.json.gz', 'revision': revision}
    if worker:
        payload['worker'] = SERVICE_WORKER
    return payload


def data_revision(folder):
    """The identity of the data the hosted page loads: a hash of every file under dist/data.

    Each file counts by its name and its bytes as published. The page asks for a data
    file as <path>?data=<revision>, and a browser that has kept one under a revision is
    not asked for it again, so a change to any file has to give another revision. Read
    from the folder itself, once the last data file is written.
    """
    digest = hashlib.sha256()
    files = {path.relative_to(folder).as_posix(): path for path in folder.rglob('*') if path.is_file()}
    for name in sorted(files):
        digest.update(name.encode() + b'\0' + hashlib.sha256(files[name].read_bytes()).digest())
    return digest.hexdigest()[:16]


def write_install_files(dist, worker=True, root=ROOT):
    """Put the manifest, its icons and sw.js beside the hosted page.

    All are copied byte for byte: the icons are committed files (scripts/icons.py draws
    them), and the worker's text names no revision, so a data release leaves sw.js as it
    was. With `worker` false, sw.js is the worker that removes the earlier one.
    """
    shutil.copyfile(root / 'src/manifest.webmanifest', dist / 'manifest.webmanifest')
    (dist / 'icons').mkdir()
    for icon in sorted((root / 'src/icons').glob('*.png')):
        shutil.copyfile(icon, dist / 'icons' / icon.name)
    shutil.copyfile(root / 'src' / ('sw.js' if worker else 'sw-off.js'), dist / SERVICE_WORKER)


# The Records page's file. Not in ROUTE_ARCHIVES, so the bootstrap does not change; app.js names the path.
RECORDS = 'data/records.json.gz'


def match_list(matches):
    """Compact index for the Matches page, decoded by core.js expandMatchList.

    Each singles result becomes one row with shared event, name, source and
    region tables: what the list filters, searches and renders, plus correction
    evidence. data/matches.json.gz keeps the full records for CSV exports.
    """
    tables = {name: ([], {}) for name in ('events', 'names', 'sources', 'regions')}

    def index(name, value):
        values, positions = tables[name]
        key = json.dumps(value, ensure_ascii=False)
        if key not in positions:
            positions[key] = len(values)
            values.append(value)
        return positions[key]

    def refs(items):
        return [value for ref in items for value in (index('sources', ref['source']), ref.get('row'))]

    rows, corrections = [], {}
    for position, match in enumerate(matches):
        evidence = match.get('evidence') or [{'source': match['source'], 'row': match.get('row')}]
        if (evidence[0]['source'], evidence[0].get('row')) != (match['source'], match.get('row')):
            raise ValueError(f'Primary source must lead the evidence list: {match["id"]}')
        row = [match['date'], index('events', match['event']), match['p1'], match['p2'], *match['score'],
               *(index('names', name) for name in match['names']),
               index('regions', [match['region'], match.get('regions')]), refs(evidence)]
        if match.get('document_evidence'):
            row.append(refs(match['document_evidence']))
        if match.get('sheet_corrections'):
            corrections[str(position)] = match['sheet_corrections']
        rows.append(row)
    return {'schema': 1, **{name: values for name, (values, _) in tables.items()},
            'rows': rows, 'corrections': corrections}


def bootstrap_data(data):
    """Keep route-independent indexes while deferring fixture and audit records.

    The full catalog and offline archive retain their original data contract.
    This shallow projection never removes fields from their source objects.
    """
    result = {key: value for key, value in data.items() if key not in ('fixtures', 'doubles', 'issues', 'cup_draws', 'match_rankings', 'latest')}
    result['bootstrap_schema'] = BOOTSTRAP_SCHEMA
    result['archives'] = dict(ROUTE_ARCHIVES)
    result['sources'] = [{key: source[key] for key in ('id', 'url')} for source in data['sources']]
    coverage = data['coverage']
    result['coverage'] = {key: value for key, value in coverage.items()
                          if not isinstance(value, (dict, list)) or key == 'ranking_periods'}
    if 'match_sheets' in coverage:
        result['coverage']['match_sheets'] = {
            key: value for key, value in coverage['match_sheets'].items()
            if not isinstance(value, (dict, list)) or key == 'seasons'
        }
    return result


def stamp(data, version):
    """Give the catalog its data hash, then the number of the release that carries it.

    The hash comes first and so leaves the number out: a release that changes no
    data leaves dataset_sha256 as it was.
    """
    data['dataset_sha256'] = hashlib.sha256(encode(data)).hexdigest()
    if version:
        data['version'] = version
    return data


def attach_unaligned_rounds(data):
    """Name, on each league, the rounds coverage lists as unaligned: printed results with no fixtures.

    Coverage keeps them under `deferred`, which the lazy bootstrap leaves out, so
    the league page could not otherwise say that its computed table misses them.
    """
    urls = {s['id']: s['url'] for s in data['sources']}
    by_url = defaultdict(list)
    for event in data['events']:
        if event['kind'] == 'fixtures':
            for sid in event['sources']:
                by_url[urls[sid]].append(event)
    for item in data['coverage'].get('deferred', []):
        targets = by_url.get(item.get('url'), [])
        if item.get('reason') == 'unaligned_round' and len(targets) == 1:
            targets[0].setdefault('unaligned_rounds', []).append(
                {'round': item['label'].split(' · ', 1)[-1], 'printed_results': item.get('printed_results')})


def embed_fonts(css, folder=ROOT / 'src'):
    """Put each bundled font file into the stylesheet as a data URI.

    Both editions carry the typeface inside the page: the offline edition is one
    file, and the hosted page asks no other host for a font.
    """
    def data_uri(match):
        font = (folder / 'fonts' / match.group(1)).read_bytes()
        return f'url("data:font/woff2;base64,{base64.b64encode(font).decode()}")'
    return re.sub(r'url\("fonts/([a-z0-9-]+\.woff2)"\)', data_uri, css)


def explore_styles():
    """Package the interactive views separately from the initial hosted page."""
    folder = ROOT / 'src/play'
    notices = '\n'.join(path.read_text().splitlines()[0] for path in sorted((folder / 'fonts').glob('*-OFL.txt')))
    css = embed_fonts((folder / 'style.css').read_text(), folder)
    art = base64.b64encode((folder / 'quiz.webp').read_bytes()).decode()
    return (f'/* {notices}\nSIL Open Font License, Version 1.1 https://openfontlicense.org */\n'
            + css.replace('url("quiz.webp")', f'url("data:image/webp;base64,{art}")'))


def build():
    data = load()
    validate(data)
    attach_regions(data)
    attach_draws(data)
    data['match_rankings'] = match_ranking_context(data)
    data['player_redirects'] = json.loads((ROOT / 'data/player-redirects.json').read_text())
    stamp(data, read_version())
    data['ranking_index'] = 'https://www.pofepa.gr/piiotanualphakappaepsilonsigmaf-alphaxiiotaomicronlambdaomicrongammaetasigmaetasigmaf.html'
    # Derived after stamp(), so the data hash covers only the catalog itself.
    data['matches_by_month'] = sorted(Counter(m['date'][:7] for m in data['matches']).items())
    attach_unaligned_rounds(data)
    # The What's new page, from the record update.py keeps; only its teaser stays in the bootstrap.
    data['latest'] = latest_update.page(data, data['match_rankings'], latest_update.read_record(ROOT))
    data['latest_update'] = latest_update.teaser(data['latest'])
    # Unofficial records counted from the archive: in the offline edition, and in a file only #records loads.
    data['records'] = records_page(data, data['match_rankings'])
    html =(ROOT / 'src/template.html').read_text()
    for marker, filename in [('STYLE', 'style.css'), ('CORE', 'core.js'), ('EVIDENCE', 'evidence.js'), ('ATHLETES', 'athlete-stats.js'), ('APP', 'app.js')]:
        text = (ROOT / 'src' / filename).read_text()
        html = html.replace(f'/*{marker}*/', embed_fonts(text) if marker == 'STYLE' else text)
    hosted, html = html.replace(HOSTED_MARKER, HOSTED_HEAD, 1), html.replace(HOSTED_MARKER, '', 1)
    dist = ROOT / 'dist'
    if dist.exists():
        shutil.rmtree(dist)
    (dist / 'data').mkdir(parents=True)
    shutil.copytree(ROOT / 'data/cup-draws', dist / 'data/cup-draws')
    styles = explore_styles()
    save(styles, dist / 'data/play.json.gz')
    hosted = hosted.replace('/*PLAY*/', '')
    html = html.replace('/*PLAY*/', styles)
    offline = html.replace('/*DATA*/', encode({'compressed': base64.b64encode(gzip.compress(encode(data), mtime=0)).decode()}).decode())
    (ROOT / 'index.html').write_text(offline)
    (dist / 'offline.html').write_text(offline)
    save(data, dist / 'data/catalog.json.gz')
    save(data['matches'], dist / 'data/matches.json.gz')
    save(match_list(data['matches']), dist / MATCH_LIST)
    save(data['doubles'], dist / DOUBLES)
    save(club_singles(data['matches'], data['fixtures'], data['events']), dist / TEAM_PLAYERS)
    history, matches = defaultdict(list), defaultdict(list)
    event_matches = defaultdict(list)
    for match in data['matches']:
        for pid in (match['p1'], match['p2']):
            matches[pid].append(match)
        event_matches[match['event']].append(match)
    doubles, doubles_count = defaultdict(list), Counter(game['event'] for game in data['doubles'])
    for game in data['doubles']:
        for pid in filter(None, (pid for side in game['players'] for pid in side)):
            doubles[pid].append(game)
    for snapshot in data['snapshots']:
        for row in snapshot['rows']:
            history[row[0]].append([snapshot['id'], row])
    shards = defaultdict(dict)
    for player in data['players']:
        pid = player['id']
        bucket = int(hashlib.sha256(pid.encode()).hexdigest()[:8], 16) % 128
        player['archive'] = f'data/players-{bucket:03}.json.gz'
        player['stats'] = player_stats(matches[pid], pid)
        shards[bucket][pid] = dict(matches=matches[pid], history=history[pid],
            rank_comparisons={m['id']: data['match_rankings'][m['id']] for m in matches[pid] if m['id'] in data['match_rankings']})
        if doubles[pid]:
            shards[bucket][pid]['doubles'] = doubles[pid]
    for bucket, records in shards.items():
        save(records, dist / f'data/players-{bucket:03}.json.gz')
    for event in data['events']:
        event['match_count'] = len(event_matches[event['id']]) if event['kind'] == 'singles' else doubles_count[event['id']] if event['kind'] == 'doubles' else sum(f['event'] == event['id'] for f in data['fixtures'])
        if doubles_count[event['id']]:
            event['doubles_count'] = doubles_count[event['id']]
        if event['kind'] == 'singles':
            event['archive'] = f'data/{event["id"]}.json.gz'
            save(event_matches[event['id']], dist / event['archive'])
    latest = data['coverage']['ranking_periods'][-1]
    for snapshot in data['snapshots']:
        path = 'data/r-' + hashlib.sha256(snapshot['id'].encode()).hexdigest()[:16] + '.json.gz'
        snapshot['archive'] = path
        save(snapshot['rows'], dist / path)
        if not (snapshot['region'] == 'national' and snapshot['period'] == latest and snapshot['list'] in ('ΓΕΝΙΚΟΣ', 'BET 40-49')):
            del snapshot['rows']
    data['recent_matches'] = data['matches'][:6]
    data['matches'] = data['recent_matches']
    data['lazy'] = True
    save(data['fixtures'], dist / ROUTE_ARCHIVES['fixtures'])
    save({'sources': data['sources'], 'coverage': data['coverage']}, dist / ROUTE_ARCHIVES['about'])
    save(data['latest'], dist / ROUTE_ARCHIVES['latest'])
    save(data.pop('records'), dist / RECORDS)
    bootstrap = bootstrap_data(data)
    save(bootstrap, dist / 'data/bootstrap.json.gz')
    # Include the lazy-data schema and projection in cache identity, not only the catalog.
    revision = data_revision(dist / 'data')
    (dist / 'index.html').write_text(hosted.replace('/*DATA*/', encode(hosted_payload(revision, OFFLINE_WORKER)).decode()))
    write_install_files(dist, OFFLINE_WORKER)
    (dist / '.nojekyll').touch()
    (dist / 'coverage.json').write_bytes(encode(data['coverage']))
    (dist / 'provenance.json').write_bytes(encode({'dataset_sha256': data['dataset_sha256'], 'sources': data['sources']}))
    print(f'Built lazy archive: {data["coverage"]["matches"]:,} matches, {data["coverage"]["ranking_rows"]:,} ranking rows; bootstrap {(dist / "data/bootstrap.json.gz").stat().st_size:,} bytes.')


if __name__ == '__main__':
    build()
