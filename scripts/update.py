#!/usr/bin/env python3
"""Check the source site for new results and apply them to the catalog.

    python3 scripts/update.py --check    # report what is new; exit 3 when there is something
    python3 scripts/update.py            # check, and apply it if anything changed
    python3 scripts/update.py --commit   # ...and commit the data update on the current branch

The check is cheap. It reads the ranking index, the landing pages of the newest
seasons (two by default) and every competition page they link, and compares
what the parsers read from them with the cached copies. Page bytes change on
every site publish, so only a change in parsed content counts. Uploaded files
are compared by their ETag, which is the MD5 of the file, so a workbook or PDF
that did not change is never downloaded. Fetched copies go to a staging folder
(.update/), never into capture/, and are discarded when nothing changed.

Applying is accurate rather than incremental. Two complete offline
collections run side by side: one from capture/ as it is, which reproduces the
committed catalog, and one with the staged sources laid over it. Only the
difference between them is merged into data/catalog/ (scripts/catalog_delta.py),
so new workbooks, new competitions and re-identified athletes are handled
exactly as a full collection handles them, while the catalog keeps its order.
The update stops, changing nothing, when:

- a merge meets a catalog value that differs from the earlier collection;
- a fixture keeps its id but its teams change (fixture ids are positional);
- singles, athletes or rankings change although no workbook did;
- the cached copy of a changed source is not the one the catalog records;
- the merged catalog fails validation, or the refresh scripts would still
  change it, or the unit tests fail.

On success it rewrites the figures that README.md and docs/SOURCES.md state,
regenerates data/competition-regions.json, and only then moves the staged
sources into capture/ (keeping replaced bytes in capture/replaced/).

Two things are left for a person. A new version of a reviewed PDF or image
(data/document-reviews.json pins each to its SHA-256) is held in capture/held/
for a fresh visual review and reported on every run until it is reviewed; the
rest of the update goes ahead without it. Individual match sheets are not
transcribed: new sheet links become pending reviews. Publishing stays a
release (README, "Deployment").
"""
import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
import copy
from datetime import date, datetime, timezone
import fcntl
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import time
from urllib.parse import urlparse
from urllib.request import Request, urlopen

from bs4 import BeautifulSoup

from catalog_delta import Conflict, merge, summary, unordered
from collect import (BASE, FETCH_ERRORS, RANKINGS, Cache, OverlayCache, SourceUnavailable, clean, parse_fixture_tables,
                     safe_url, sha, uid, write_atomic)
from competition_regions import manifest, regional_links, write_manifest
from dataset import load, save
from doc_figures import CLAIMS, sync
from season_sources import content_links, seasons
from validate import validate
from workbooks import inventory

ROOT = Path(__file__).resolve().parents[1]
NEWS = 3
DOCUMENT_TYPES = ('.pdf', '.jpg', '.jpeg', '.png')
RESULT_TYPES = ('.html', *DOCUMENT_TYPES)


class Stop(RuntimeError):
    """The update cannot be applied safely; nothing was changed."""


def log(*parts):
    print(*parts, flush=True)


# ---------------------------------------------------------------- check

def head(url):
    """Response headers of a HEAD request, or None when the server refuses it."""
    request = Request(url, method='HEAD', headers={'User-Agent': 'pofepa-stats/0.1 (public sports archive)'})
    try:
        with urlopen(request, timeout=45) as response:
            if not safe_url(response.geturl()):
                raise ValueError(f'Source redirected to an unapproved URL: {url} -> {response.geturl()}')
            return response.headers  # case-insensitive lookups
    except FETCH_ERRORS:
        return None
    finally:
        time.sleep(.15)


def same_upload(url, path):
    """True when the site's ETag for an uploaded file is the cached file's MD5."""
    headers = head(url)
    etag = ((headers.get('ETag') if headers is not None else None) or '').strip('"')
    return len(etag) == 32 and etag == hashlib.md5(path.read_bytes()).hexdigest()


def page_view(path, url):
    """What collect.py reads from a competition page."""
    html = path.read_text()
    page = BeautifulSoup(html, 'html.parser')
    title = clean(page.title.get_text()).split(' - ΠΑΝΕΛ')[0] if page.title else ''
    skipped = []
    fixtures = parse_fixture_tables(html, uid('s-', url), url, uid('e-', url), skipped)
    return {'title': title, 'fixtures': fixtures, 'skipped': skipped}


def fixture_changes(before, after):
    """Counts of what changed on a competition page, by fixture id."""
    old, new = {f['id']: f for f in before}, {f['id']: f for f in after}
    counts = Counter(added=len(new.keys() - old.keys()), removed=len(old.keys() - new.keys()))
    for fid, fixture in new.items():
        previous = old.get(fid)
        if fixture['sheet_url'] and (previous is None or previous['sheet_url'] != fixture['sheet_url']):
            counts['sheet_links'] += 1
        if previous is None:
            counts['results'] += fixture['score'] is not None
            continue
        if (previous['home'], previous['away']) != (fixture['home'], fixture['away']):
            counts['teams_changed'] += 1
        elif previous['score'] != fixture['score']:
            counts['results' if previous['score'] is None else 'scores_changed'] += 1
        elif previous != fixture and previous['sheet_url'] == fixture['sheet_url']:
            counts['schedule_only'] += 1
    return {k: v for k, v in counts.items() if v}


def check(cache_dir, staging, newest_seasons=2, deep=False):
    """Fetch what can change, keep only what did, and describe it."""
    if staging.exists():
        shutil.rmtree(staging)
    overlay = staging / 'sources'
    overlay.mkdir(parents=True)
    base, live = Cache(cache_dir, offline=True), Cache(overlay)
    report = {'checked_at': datetime.now(timezone.utc).isoformat(timespec='seconds'), 'seasons': [],
              'changes': [], 'unavailable': [], 'requests': 0, 'downloads': 0}
    reviewed = {r['url'] for r in json.loads((ROOT / 'data/document-reviews.json').read_text())}

    def cached(url, filename=None):
        try:
            return base.get(url, filename)[1]
        except FileNotFoundError:
            return None

    def fetch(url, filename=None):
        report['requests'] += 1
        report['downloads'] += 1
        try:
            return live.get(url, filename)[1]
        except SourceUnavailable as error:
            report['unavailable'].append({'url': url, 'detail': str(error)})
            return None

    def discard(path):
        path.unlink()
        path.with_name(path.name + '.meta.json').unlink(missing_ok=True)

    def change(kind, url, label, old_path, **detail):
        report['changes'].append({'kind': kind, 'url': url, 'label': label, 'new': old_path is None, **detail})

    def compare_upload(kind, url, label, filename=None, **detail):
        old = cached(url, filename)
        if old is not None and urlparse(url).hostname in ('www.pofepa.gr', 'pofepa.gr'):
            report['requests'] += 1
            if same_upload(url, old):
                return
        new = fetch(url, filename)
        if new is None:
            return
        if old is not None and sha(old.read_bytes()) == sha(new.read_bytes()):
            discard(new)
            return
        # A reviewed document is pinned to its bytes: a new version is held
        # for a fresh visual review instead of stopping the whole update.
        held = kind == 'document' and old is not None and url in reviewed
        change(kind, url, label, old, **detail, **({'held': new.name} if held else {}))

    old_index, new_index = cached(RANKINGS, 'rankings.html'), fetch(RANKINGS, 'rankings.html')
    if new_index is None:
        raise Stop(f'The ranking index could not be fetched: {report["unavailable"][-1]["detail"]}')
    old_text, new_text = (old_index.read_text() if old_index else ''), new_index.read_text()
    old_books = inventory(old_text, BASE) if old_index else []
    books, menu = inventory(new_text, BASE), seasons(new_text, BASE)
    old_menu = seasons(old_text, BASE) if old_index else []
    if (old_books, old_menu) == (books, menu):
        discard(new_index)
    else:
        known = {b['url'] for b in old_books}
        change('index', RANKINGS, 'Ranking index', old_index,
               new_workbooks=[b['filename'] for b in books if b['url'] not in known],
               removed_workbooks=[b['filename'] for b in old_books if b['url'] not in {x['url'] for x in books}],
               new_seasons=[name for name, _ in menu if (name, _) not in old_menu])

    # Workbooks: every new one, recent ones (or all, with --deep) by ETag.
    latest = max(b['period'] for b in books)
    cutoff = f'{int(latest[:4]) - 1}{latest[4:]}'
    for book in books:
        if deep or book['period'] >= cutoff or cached(book['url'], book['filename']) is None:
            compare_upload('workbook', book['url'], f'{book["filename"]} ({book["period"]}, {book["region"]})',
                           book['filename'], period=book['period'], region=book['region'])

    active = [s for i, s in enumerate(menu) if i < newest_seasons or s not in old_menu]
    report['seasons'] = [name for name, _ in active]
    visited = set()
    for season, season_url in active:
        old_page, new_page = cached(season_url), fetch(season_url)
        if new_page is None:
            continue
        view = lambda p: (content_links(p.read_text(), season_url), regional_links(p.read_text(), season_url))
        links, regions = view(new_page)
        before = view(old_page) if old_page else ([], {})
        if before == (links, regions):
            discard(new_page)
        else:
            change('season', season_url, season, old_page,
                   new_links=[label for label, url in links if (label, url) not in before[0]],
                   removed_links=[label for label, url in before[0] if (label, url) not in links])
        for label, url in links:
            if not safe_url(url) or url in visited or not url.lower().endswith(RESULT_TYPES):
                continue
            visited.add(url)
            if not url.endswith('.html'):
                compare_upload('document', url, f'{season} · {label}', season=season)
                continue
            old, new = cached(url), fetch(url)
            if new is None:
                continue
            after = page_view(new, url)
            previous = page_view(old, url) if old else {'title': '', 'fixtures': [], 'skipped': []}
            if previous == after:
                discard(new)
                continue
            change('page', url, f'{season} · {after["title"] or label}', old, season=season,
                   fixtures=fixture_changes(previous['fixtures'], after['fixtures']),
                   title_changed=bool(old) and previous['title'] != after['title'],
                   skipped_rounds=[len(previous['skipped']), len(after['skipped'])] if previous['skipped'] != after['skipped'] else None)
    (staging / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=1) + '\n')
    return report


FIXTURE_LABELS = {'results': 'new results', 'scores_changed': 'changed scores', 'sheet_links': 'new match-sheet links',
                  'schedule_only': 'schedule changes', 'added': 'new fixtures', 'removed': 'removed fixtures',
                  'teams_changed': 'changed teams'}


def counted(counts):
    return ', '.join(f'{counts[k]} {label}' for k, label in FIXTURE_LABELS.items() if counts.get(k))


def describe(report):
    lines = [f'Checked {report["requests"]} sources, downloading {report["downloads"]} '
             f'(seasons {", ".join(report["seasons"])}).']
    totals = Counter()
    for item in report['changes']:
        state = 'new' if item['new'] else 'changed'
        if item['kind'] == 'page':
            counts = item['fixtures']
            totals.update(counts)
            parts = [counted(counts)] if counts else []
            if item.get('skipped_rounds'):
                parts.append('unaligned rounds {} -> {}'.format(*item['skipped_rounds']))
            if item.get('title_changed'):
                parts.append('title changed')
            lines.append(f'  {item["label"]} ({state}): {", ".join(parts) or "layout only"}')
        elif item['kind'] == 'index':
            extra = [f'{k.replace("_", " ")}: {", ".join(v)}' for k, v in item.items() if k.startswith(('new_', 'removed_')) and v]
            lines.append(f'  Ranking index ({state}): {"; ".join(extra) or "links rearranged"}')
        elif item['kind'] == 'season':
            extra = [f'{len(v)} {k.replace("_", " ")}' for k, v in item.items() if k.endswith('_links') and v]
            lines.append(f'  Season page {item["label"]} ({state}): {", ".join(extra) or "regional headings changed"}')
        elif item.get('held'):
            lines.append(f'  Document {item["label"]} (changed; held for a new visual review)')
        else:
            lines.append(f'  {item["kind"].title()} {item["label"]} ({state})')
    for item in report['unavailable']:
        lines.append(f'  Could not fetch {item["url"]}: {item["detail"]}')
    if totals:
        lines.append(f'Team fixtures: {counted(totals)}.')
    if not applicable(report):
        lines.append('Nothing new to apply.')
    return '\n'.join(lines)


def applicable(report):
    return [item for item in report['changes'] if not item.get('held')]


def hold(report, staging, cache_dir):
    """Keep held documents in capture/held/ for review, out of the update."""
    overlay, folder = staging / 'sources', cache_dir / 'held'
    for item in report['changes']:
        if item.get('held'):
            folder.mkdir(exist_ok=True)
            for name in (item['held'], item['held'] + '.meta.json'):
                if (overlay / name).exists():
                    (overlay / name).replace(folder / name)
            item['held'] = str(folder / item['held'])


# ---------------------------------------------------------------- apply

def collect_into(cache_dir, overlay, as_of, output, unavailable):
    """One complete offline collection, saved as JSON (runs in a worker process)."""
    import contextlib
    from collect import collect
    cache = OverlayCache(cache_dir, overlay, unavailable) if overlay else Cache(Path(cache_dir), offline=True)
    with open(Path(output).with_suffix('.log'), 'w') as stream, contextlib.redirect_stdout(stream):
        data = collect(cache, date.fromisoformat(as_of))
        validate(data)
    save(data, Path(output))


def cache_reader(cache_dir, overlay):
    def read(filename):
        newer = overlay / filename
        return (newer if newer.exists() else cache_dir / filename).read_bytes()
    return read


def preflight(catalog, report, cache_dir):
    """The cached copy of every changed source must be the one the catalog records."""
    recorded = {s['url']: s['sha256'] for s in catalog['sources']}
    for item in applicable(report):
        if item['new'] or item['url'] not in recorded:
            continue
        filename = 'rankings.html' if item['url'] == RANKINGS else None
        if item['kind'] == 'workbook':
            filename = urlparse(item['url']).path.rsplit('/', 1)[-1]
        _, path = Cache(cache_dir, offline=True).get(item['url'], filename)
        if sha(path.read_bytes()) != recorded[item['url']]:
            raise Stop(f'The cached copy of {item["url"]} is not the one data/catalog records. '
                       'Another refresh may be in progress, or capture/ and the catalog are out of step.')


def guard(control, new, report, reviews):
    kinds = {c['kind'] for c in applicable(report)}
    if 'workbook' not in kinds:
        for table in ('players', 'snapshots', 'matches', 'issues'):
            if control[table] != new[table]:
                raise Stop(f'{table} changed although no workbook did; look at this by hand.')
    old = {f['id']: f for f in control['fixtures']}
    moved, cited = [], []
    for fixture in new['fixtures']:
        previous = old.get(fixture['id'])
        if previous is None:
            continue
        if (previous['home'], previous['away']) != (fixture['home'], fixture['away']):
            moved.append(f'{fixture["id"]}: {previous["home"]} – {previous["away"]} -> {fixture["home"]} – {fixture["away"]}')
        elif fixture['id'] in reviews and previous['score'] != fixture['score']:
            cited.append(f'{fixture["id"]}: {previous["score"]} -> {fixture["score"]}')
    if moved:
        raise Stop('Fixture ids are positional and these now name other teams (a row was inserted or removed '
                   'on the page); look at them by hand:\n  ' + '\n  '.join(moved[:20]))
    if cited:
        raise Stop('Fixtures with reviewed or unavailable match sheets changed score:\n  ' + '\n  '.join(cited[:20]))


def unchanged_by_refreshes(data, cache):
    """The refresh scripts, run on the merged catalog, must find nothing to change."""
    from import_match_sheets import ISSUES, discover
    import refresh_documents
    import refresh_html_fixtures
    issues = json.loads(ISSUES.read_text())
    checks = [
        ('refresh_html_fixtures', lambda d: refresh_html_fixtures.refresh(d, cache, copy.deepcopy(issues))),
        ('refresh_documents', lambda d: refresh_documents.refresh(d, cache)),
        ('import_match_sheets --discover', lambda d: discover(d, cache)),
    ]
    for name, run in checks:
        trial = copy.deepcopy(data)
        run(trial)
        if trial != data:
            raise Stop(f'{name} would still change the merged catalog: {summary(data, trial)}')


def promote(overlay, cache_dir):
    """Move staged sources into the cache, keeping replaced bytes as Cache does."""
    moved = 0
    for path in sorted(overlay.iterdir()):
        if path.name.endswith('.meta.json'):
            continue
        target, meta = cache_dir / path.name, path.with_name(path.name + '.meta.json')
        target_meta = target.with_name(target.name + '.meta.json')
        if target.exists() and target.read_bytes() != path.read_bytes():
            previous = target.read_bytes()
            kept = cache_dir / 'replaced' / f'{target.name}.{sha(previous)[:12]}'
            kept.parent.mkdir(exist_ok=True)
            if not kept.exists():
                write_atomic(kept, previous)
                if target_meta.exists():
                    write_atomic(kept.with_name(kept.name + '.meta.json'), target_meta.read_bytes())
        write_atomic(target, path.read_bytes())
        if meta.exists():
            write_atomic(target_meta, meta.read_bytes())
        moved += 1
    return moved


def apply(report, cache_dir, staging, as_of, run_tests=True):
    overlay = staging / 'sources'
    catalog = load()
    preflight(catalog, report, cache_dir)
    unavailable = [u['url'] for u in report['unavailable']]
    log(f'Collecting twice (from {catalog["coverage"]["as_of"]} sources, and with the new ones), about two minutes...')
    with ProcessPoolExecutor(2) as pool:
        jobs = [pool.submit(collect_into, str(cache_dir), None, catalog['coverage']['as_of'], str(staging / 'control.json'), []),
                pool.submit(collect_into, str(cache_dir), str(overlay), as_of, str(staging / 'new.json'), unavailable)]
        for job in jobs:
            job.result()
    control, new = load(staging / 'control.json'), load(staging / 'new.json')
    cited = {r['fixture'] for name in ('match-sheet-reviews.json', 'match-sheet-unavailable.json')
             for r in json.loads((ROOT / 'data' / name).read_text()).values()}
    guard(control, new, report, cited)
    delta = summary(control, new)
    try:
        merged = merge(catalog, control, new)
        # Applying the catalog's own differences to the new collection must
        # arrive at the same records: the merge does not depend on its order.
        # (Record order follows the catalog, so it is not compared.)
        if unordered(merge(new, control, catalog)) != unordered(merged):
            raise Stop('The merge depends on the order it is applied in; look at it by hand.')
    except Conflict as error:
        raise Stop(f'Merge conflict: {error}') from error
    validate(merged)
    save(merged, staging / 'merged.json')
    cache = OverlayCache(cache_dir, overlay, unavailable)
    unchanged_by_refreshes(merged, cache)
    regions, unclassified = manifest(merged, cache_reader(cache_dir, overlay))

    documents = {name: (ROOT / name).read_text(encoding='utf-8') for name in [*CLAIMS, 'data/competition-regions.json']}
    save(merged, ROOT / 'data/catalog')
    write_manifest(regions)
    for name in CLAIMS:
        (ROOT / name).write_text(sync(name, documents[name], merged), encoding='utf-8')
    if run_tests:
        log('Running the unit tests...')
        result = subprocess.run([sys.executable, '-m', 'unittest', 'discover', '-s', 'tests'], cwd=ROOT,
                                capture_output=True, text=True)
        if result.returncode:
            # Put everything back, so the next run starts from the same state.
            save(catalog, ROOT / 'data/catalog')
            for name, text in documents.items():
                (ROOT / name).write_text(text, encoding='utf-8')
            raise Stop('The unit tests fail with the updated data, so nothing was applied. The merged catalog '
                       f'is in {staging / "merged.json"} for inspection.\n' + result.stderr[-4000:])
    moved = promote(overlay, cache_dir)
    shutil.rmtree(staging)
    return delta, moved, unclassified


def changed_paths():
    paths = ['data/catalog', 'data/competition-regions.json', *CLAIMS]
    status = subprocess.run(['git', 'status', '--porcelain', '--', *paths], cwd=ROOT, capture_output=True, text=True, check=True)
    return paths if status.stdout.strip() else []


def commit(report, delta):
    staged = subprocess.run(['git', 'diff', '--cached', '--name-only'], cwd=ROOT, capture_output=True, text=True, check=True)
    if staged.stdout.strip():
        raise Stop('Other changes are already staged; commit or unstage them first.')
    paths = changed_paths()
    if not paths:
        return False
    totals = Counter()
    for item in report['changes']:
        totals.update(item.get('fixtures', {}))
    body = [describe(report), '', 'Catalog: ' + json.dumps(delta, ensure_ascii=False)]
    subject = f'Update data from the source site ({date.today().isoformat()})'
    subprocess.run(['git', 'add', '-A', '--', *paths], cwd=ROOT, check=True)
    subprocess.run(['git', 'commit', '-q', '-m', subject, '-m', '\n'.join(body)], cwd=ROOT, check=True)
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--check', action='store_true', help='report what changed; apply nothing (exit 3 when something did)')
    parser.add_argument('--commit', action='store_true', help='commit the data update on the current branch')
    parser.add_argument('--seasons', type=int, default=2, help='how many of the newest seasons to check (default 2)')
    parser.add_argument('--all-seasons', action='store_true', help='check every season, not only the newest')
    parser.add_argument('--deep', action='store_true', help='also check every workbook, not only the last twelve months')
    parser.add_argument('--no-tests', action='store_true', help='skip the unit tests before moving sources into capture/')
    parser.add_argument('--as-of', default=date.today().isoformat())
    parser.add_argument('--cache', type=Path, default=ROOT / 'capture')
    parser.add_argument('--staging', type=Path, default=ROOT / '.update')
    args = parser.parse_args()
    cache_dir = args.cache.resolve()
    with open(cache_dir / '.update.lock', 'w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            sys.exit('Another update is using this cache; try again when it has finished.')
        try:
            report = check(cache_dir, args.staging, 10 ** 6 if args.all_seasons else args.seasons, args.deep)
            log(describe(report))
            if args.check:
                return NEWS if applicable(report) else 0
            hold(report, args.staging, cache_dir)
            for item in report['changes']:
                if item.get('held'):
                    log(f'Held for review: {item["url"]}\n  new copy: {item["held"]}')
            if not applicable(report):
                shutil.rmtree(args.staging)
                return 0
            delta, moved, unclassified = apply(report, cache_dir, args.staging, args.as_of, not args.no_tests)
        except Stop as error:
            log(f'\nStopped: {error}')
            return 1
    log(f'\nApplied: {json.dumps(delta, ensure_ascii=False)}')
    log(f'Moved {moved} fetched sources into {cache_dir}.')
    added = {item['url'] for item in report['changes'] if item['new']}
    for url in unclassified:
        if url in added:
            log(f'New competition without a regional heading on its season page: {url}')
    if args.commit:
        log('Committed.' if commit(report, delta) else 'Nothing to commit.')
    else:
        log('Review with git diff, then commit data/catalog, data/competition-regions.json, README.md and docs/SOURCES.md.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
