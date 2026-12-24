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
Every run first checks that each source the catalog records is in capture/
with the bytes the catalog records; when it is not, the update stops and
`--repair` puts back the recorded copies kept in capture/replaced/.

The update stops, changing nothing, when:

- a merge meets a catalog value that differs from the earlier collection;
- a fixture keeps its id but its teams change (fixture ids are positional);
- singles, athletes or rankings change although no workbook did;
- the merged catalog fails validation, or the refresh scripts would still
  change it, or the unit tests fail.

On success it rewrites the figures that README.md and docs/SOURCES.md state,
regenerates data/competition-regions.json, records what the update added in
data/latest-update.json (scripts/latest_update.py), commits (with --commit), and only
then moves the staged sources into capture/ (keeping replaced bytes in
capture/replaced/). Any error before that puts the files back. A run stopped
while moving sources leaves .update/applied.json, and the next run finishes it,
or, when the catalog no longer records those sources, sets it aside in
.update-discarded-<time>/ for a person.

Some changes wait for a person instead of stopping the rest:

- a new version of a reviewed PDF or image (data/document-reviews.json and data/doubles-reviews.json pin
  each to its SHA-256) is held in capture/held/ for a fresh visual review;
- a competition page whose fixture rows now name other teams (fixture ids
  are positional, so a row was inserted, removed or renamed), or that no longer
  shows a published result or sheet, is held there too;
- a new workbook or season that could not be downloaded keeps the ranking
  index change waiting until it can;
- a ranking index that drops a workbook whose placeholder players or results
  reviewed match sheets name is held: a re-issued workbook gives those records
  new ids, which the reviews cannot follow on their own (a review re-pointed
  to them no longer matches the catalog's own sources, so it and the workbook
  are applied together by hand);
- published data the update loses or rewrites, and any change to a closed
  period (scripts/data_guard.py compares by content, not by id), is listed in
  its log and commit, so the weekly job does not publish it unreviewed.

Each held item is reported on every run until it is dealt with. So is a
competition page that prints more results than the parser reads from it: a
layout it does not know would otherwise look like no change. Individual
match sheets are not transcribed: new sheet links become pending reviews.
Publishing stays a release (README, "Deployment").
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
import os
import re
import tempfile
import uuid
from contextlib import contextmanager, ExitStack
import recovery
import subprocess
import sys
import time
from urllib.parse import urlparse
from urllib.request import Request, urlopen

from bs4 import BeautifulSoup

from catalog_delta import Conflict, merge, summary, unordered
import data_guard
from collect import (BASE, FETCH_ERRORS, RANKINGS, Cache, OverlayCache, SourceUnavailable, DecisionNeedsReview, clean,
                     parse_fixture_tables, unmarked, unread_results,
                     safe_url, sha, uid, write_atomic)
from competition_regions import manifest, regional_links, write_manifest
from dataset import load, save
from doc_figures import CLAIMS, sync
import latest_update
from season_sources import content_links, seasons, with_extras
from validate import sheet_score, validate
from workbooks import inventory

ROOT = Path(__file__).resolve().parents[1]
NEWS = 3
APPLIED = 'applied.json'  # in the staging folder: the update got past its tests
# The commit section the weekly job reads to hold a release (scripts/weekly_update.py).
REMOVED_HEADING = 'Needs a person before release:'
UPDATE_PATHS = ['data/catalog', 'data/competition-regions.json', latest_update.RECORD, *CLAIMS]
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
    return {'title': title, 'fixtures': fixtures, 'skipped': skipped, 'unread': unread_results(html, fixtures, skipped)}


def same_teams(a, b):
    """The same two teams, whatever footnote marks the page prints after them."""
    return all(unmarked(a[side]) == unmarked(b[side]) for side in ('home', 'away'))


def fixture_changes(before, after):
    """Counts of what changed on a competition page, by fixture id.

    'withdrawn' counts rows that no longer show a score or a sheet link they had,
    unless a reviewed decision (data/fixture-decisions.json) voided them and keeps the score.
    """
    old, new = {f['id']: f for f in before}, {f['id']: f for f in after}
    counts = Counter(added=len(new.keys() - old.keys()), removed=len(old.keys() - new.keys()))
    shown = lambda f: f.get('score') or f.get('sheet_url')
    counts['withdrawn'] = sum(bool(shown(old[fid])) for fid in old.keys() - new.keys())
    for fid, fixture in new.items():
        previous = old.get(fid)
        if fixture['sheet_url'] and (previous is None or previous['sheet_url'] != fixture['sheet_url']):
            counts['sheet_links'] += 1
        if previous is None:
            counts['results'] += fixture['score'] is not None
            continue
        if not same_teams(previous, fixture):
            counts['teams_changed'] += 1
        elif (sheet_score(previous) and not sheet_score(fixture)
              or previous['sheet_url'] and not fixture['sheet_url']):
            counts['withdrawn'] += 1
        elif fixture.get('status') == 'void' != previous.get('status'):
            counts['voided'] += 1
        elif previous['score'] != fixture['score']:
            counts['results' if previous['score'] is None else 'scores_changed'] += 1
        elif previous != fixture and previous['sheet_url'] == fixture['sheet_url']:
            counts['schedule_only'] += 1
    return {k: v for k, v in counts.items() if v}


OWNER = '.pofepa-stage.json'


def staging_path(staging, cache):
    # Reject symlinks before resolving them, including links inside the project.
    # macOS /tmp and /var themselves can be aliases of /private paths.
    path = staging.resolve()
    roots = [ROOT.resolve(), cache.resolve(), Path.home().resolve()]
    if staging.is_symlink() or any(p.is_symlink() and str(p) not in ('/tmp', '/var') for p in staging.absolute().parents):
        raise Stop(f'Symbolic link in staging path: {staging}')
    if any(p.is_relative_to(path) for p in roots) or any(path.is_relative_to(p) for p in
           (roots[1], recovery.store_for(cache), *(roots[0] / n for n in
           ('.git', 'data', 'src', 'scripts', 'docs', 'tests', 'designs', 'capture', '.github')))):
        raise Stop(f'Protected staging path: {path}')
    return path


def owner(staging, cache):
    staging_path(staging, cache)
    marker = staging / OWNER
    try:
        if marker.is_symlink():
            raise ValueError()
        record = json.loads(marker.read_text())
        if (record['root'] != str(ROOT.resolve()) or record['path'] != str(staging.resolve())
                or record['cache'] != str(cache.resolve()) or not re.fullmatch('[a-f0-9]{32}', record['id'])):
            raise ValueError()
        return record
    except (OSError, KeyError, TypeError, ValueError):
        raise Stop(f'Unrecognized staging directory, left untouched: {staging}') from None


def stage_files(staging):
    files = {}
    for path in staging.rglob('*'):
        if path.is_symlink() or not (path.is_file() or path == staging / 'sources' and path.is_dir()):
            raise Stop(f'Unexpected staging entry: {path}')
        if path.is_file() and path != staging / OWNER:
            if path.parent == staging and path.name not in {
                APPLIED, 'report.json', 'control.json', 'control.log', 'new.json', 'new.log', 'merged.json'
            }:
                raise Stop(f'Unexpected staging file, left untouched: {path}')
            files[path.relative_to(staging).as_posix()] = recovery.digest(path)
    return files


def output_hashes():
    """Only the files produced by this run may be committed during recovery."""
    hashes = {}
    for name in UPDATE_PATHS:
        path = ROOT / name
        for item in path.rglob('*') if path.is_dir() else [path]:
            if item.is_symlink():
                raise Stop(f'Unexpected symlink in update output: {item}')
            if item.is_file():
                hashes[item.relative_to(ROOT).as_posix()] = recovery.digest(item)
    return hashes


def seal(staging, cache):
    record = owner(staging, cache)
    record['files'] = stage_files(staging)
    if (staging / APPLIED).exists():
        record['outputs'] = output_hashes()
    with (staging / (OWNER + '.new')).open('x') as pending:
        json.dump(record, pending)
    Path(pending.name).replace(staging / OWNER)


def verify_stage(staging, cache):
    record = owner(staging, cache)
    if record.get('files') != stage_files(staging):
        raise Stop(f'Incomplete or modified staging area, left untouched: {staging}')
    return record


def discard_stage(staging, cache):
    record = verify_stage(staging, cache)
    # Delete only the recorded files. A late arrival will prevent rmdir.
    for name in record['files']:
        (staging / name).unlink()
    if (staging / 'sources').exists():
        (staging / 'sources').rmdir()
    (staging / OWNER).unlink()
    staging.rmdir()


def start_stage(staging, cache):
    staging_path(staging, cache)
    if staging.exists():
        record = owner(staging, cache)
        if (staging / APPLIED).exists():
            raise Stop(f'An interrupted update is waiting in {staging}')
        # A previous failed check may contain useful diagnostics. Never recursively clear it.
        aside = staging.with_name(staging.name + '-discarded-' + record['id'])
        if aside.exists():
            raise Stop(f'Already exists: {aside}')
        staging.rename(aside)
        log(f'Kept previous staging directory in {aside}')
    staging.mkdir(parents=True, mode=0o700)
    (staging / OWNER).write_text(json.dumps(dict(root=str(ROOT.resolve()), cache=str(cache.resolve()),
                                               path=str(staging.resolve()), id=uuid.uuid4().hex)))


def backup(cache):
    try:
        manifest = recovery.create(ROOT, cache)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        raise Stop(f'Cannot verify recovery snapshot: {error}') from error
    log(f'Verified recovery snapshot: {manifest}')


@contextmanager
def locked_cache(cache, inspect=False):
    # A directory lock coordinates readers on a fresh archive without creating a file.
    # The existing file lock also excludes older updater versions.
    try:
        with ExitStack() as stack:
            fd = os.open(cache, os.O_RDONLY | os.O_DIRECTORY)
            stack.callback(os.close, fd)
            lock = cache / '.update.lock'
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if not inspect or lock.exists():
                stream = stack.enter_context(lock.open('rb' if inspect else 'ab'))
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
            yield
    except BlockingIOError:
        sys.exit('Another update is using this cache; try again when it has finished.')


def check(cache_dir, staging, newest_seasons=2, deep=False, catalog=None):
    """Fetch what can change, keep only what did, and describe it."""
    start_stage(staging, cache_dir)
    overlay = staging / 'sources'
    overlay.mkdir(parents=True)
    base, live = Cache(cache_dir, offline=True), Cache(overlay)
    report = {'checked_at': datetime.now(timezone.utc).isoformat(timespec='seconds'), 'seasons': [],
              'changes': [], 'unavailable': [], 'unread': [], 'requests': 0, 'downloads': 0}
    reviewed = {r['url'] for name in ('document-reviews.json', 'doubles-reviews.json') for r in json.loads((ROOT / 'data' / name).read_text())}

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
        # for a fresh visual review instead of stopping the whole update. A new
        # document no one has reviewed is held too: its machine reading of the
        # results is not published unchecked.
        held = kind == 'document' and (url in reviewed) == (old is not None)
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
        for label, url in with_extras(links, season):
            if not safe_url(url) or url in visited or not url.lower().endswith(RESULT_TYPES):
                continue
            visited.add(url)
            if not url.endswith('.html'):
                compare_upload('document', url, f'{season} · {label}', season=season)
                continue
            old, new = cached(url), fetch(url)
            if new is None:
                continue
            try:
                after = page_view(new, url)
            except DecisionNeedsReview as error:
                change('page', url, f'{season} · {label}', old, season=season, fixtures={},
                       needs_decision=str(error), held=new.name)
                continue
            # Results in a layout the parser does not know would look like no change at
            # all, so they are named on every run, whether or not the page changed.
            if after['unread']:
                report['unread'].append({'url': url, 'label': f'{season} · {after["title"] or label}', 'count': after['unread']})
            previous = page_view(old, url) if old else {'title': '', 'fixtures': [], 'skipped': [], 'unread': 0}
            if previous == after:
                discard(new)
                continue
            counts = fixture_changes(previous['fixtures'], after['fixtures'])
            # Fixture ids are positional: a row that now names other teams means
            # rows moved. A withdrawn result is one readers have already seen.
            # Such a page waits for a person; the rest goes ahead.
            held = {'held': new.name} if counts.get('teams_changed') or counts.get('withdrawn') else {}
            change('page', url, f'{season} · {after["title"] or label}', old, season=season, fixtures=counts,
                   title_changed=bool(old) and previous['title'] != after['title'],
                   skipped_rounds=[len(previous['skipped']), len(after['skipped'])] if previous['skipped'] != after['skipped'] else None,
                   **held)
    withhold_index(report, overlay, base, books, menu)
    withhold_for_reviews(report, overlay, old_books, books, catalog)
    (staging / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=1) + '\n')
    return report


def withhold_index(report, overlay, base, books, menu):
    """Keep a ranking index change waiting while a workbook or season it adds could not be fetched.

    Applied without them, the next collection would read a link to a source
    that is in neither the cache nor the staging folder and stop.
    """
    failed = {u['url'] for u in report['unavailable']}
    missing = [b['filename'] for b in books if b['url'] in failed and not (overlay / b['filename']).exists()
               and not base.file(b['filename']).exists()]
    missing += [name for name, url in menu if url in failed and not base.file(uid('', url) + Path(urlparse(url).path).suffix).exists()]
    index = next((c for c in report['changes'] if c['kind'] == 'index'), None)
    if not missing or index is None:
        return
    unstage_index(report, overlay, books, index)
    report['waiting'] = missing


def unstage_index(report, overlay, books, index, keep_index=False):
    """Take a ranking index change, and the new workbooks only it links, out of the update."""
    dependent = {b['url'] for b in books if b['filename'] in index['new_workbooks']}
    items = [c for c in report['changes'] if c['kind'] == 'workbook' and c['url'] in dependent]
    if keep_index:
        # Keep the new bytes for comparison alongside the held ranking index.
        for item in items:
            item.update(held=item['url'].rsplit('/', 1)[-1], waiting_for_index=True)
        return
    for item in [index, *items]:
        report['changes'].remove(item)
        name = 'rankings.html' if item is index else item['url'].rsplit('/', 1)[-1]
        for path in (overlay / name, overlay / (name + '.meta.json')):
            path.unlink(missing_ok=True)


def pinned_by_reviews():
    """Catalog ids the reviewed match sheets name (players and identity matches), with the sheets naming each."""
    pins, path = {}, ROOT / 'data/match-sheet-reviews.json'
    for url, review in (json.loads(path.read_text()) if path.exists() else {}).items():
        for correction in review.get('corrections', []):
            pins.setdefault(correction['match'], set()).add(url)
            for state in ('before', 'after'):
                for side in ('p1', 'p2'):
                    pid = correction.get(state, {}).get(side, '')
                    if pid.startswith('u-'):
                        pins.setdefault(pid, set()).add(url)
        for person in review.get('players', {}).values():
            for key in ('id', 'identity_match'):
                if person.get(key):
                    pins.setdefault(person[key], set()).add(url)
    return pins


def withhold_for_reviews(report, overlay, old_books, books, catalog):
    """Hold a ranking index change that drops a workbook reviewed match sheets still name records from.

    Placeholder players (u-) and workbook results (m-) take their ids from the
    workbook's source, so a re-issued workbook (rl_10_2026.xlsx replaced by
    rl_10_2026v2.xlsx) gives them new ids and a review pinned to the old ones
    can no longer be imported. Which new record a review means is a person's
    call; until then the old index stays and the rest of the update goes ahead.
    """
    index = next((c for c in report['changes'] if c['kind'] == 'index'), None)
    removed = set(index['removed_workbooks']) if index else set()
    changed = {c['url']: c for c in report['changes'] if c['kind'] == 'workbook' and not c['new']}
    books_by_url = {b['url']: b['filename'] for b in old_books}
    if not removed and not changed:
        return
    pins = pinned_by_reviews()
    if not pins:
        return
    catalog = catalog if catalog is not None else load()
    source_of = {s['id']: s['url'] for s in catalog['sources']}
    affected = {}
    def inspect(match):
        url = source_of.get(match['source'])
        if url not in books_by_url or (url not in changed and books_by_url[url] not in removed):
            return
        for record in (match['id'], *(p for p in (match['p1'], match['p2']) if p.startswith('u-'))):
            if record in pins:
                affected.setdefault(url, {})[record] = sorted(pins[record])
    for match in catalog['matches']:
        inspect(match)
        for entry in match.get('sheet_corrections', []):
            inspect(entry['match'])
    for fixture in catalog.get('fixtures', []):
        for entry in fixture.get('excluded_workbook_results', []):
            inspect(entry['match'])
    leaving = {}
    for url, records in affected.items():
        name = books_by_url[url]
        if url in changed:
            changed[url].update(held=name, held_records=records,
                                held_sheets=sorted({s for sheets in records.values() for s in sheets}))
        if name in removed:
            leaving[name] = records
    if leaving:
        unstage_index(report, overlay, books, index, keep_index=True)
        index.update(held='rankings.html', held_workbooks=sorted(leaving), held_records=leaving,
                     held_sheets=sorted({s for rec in leaving.values() for sheets in rec.values() for s in sheets}))


FIXTURE_LABELS = {'results': 'new results', 'scores_changed': 'changed scores', 'sheet_links': 'new match-sheet links',
                  'schedule_only': 'schedule changes', 'added': 'new fixtures', 'removed': 'removed fixtures',
                  'teams_changed': 'changed teams', 'voided': 'fixtures voided by a reviewed decision', 'withdrawn': 'withdrawn results or sheets'}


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
            if not item.get('held'):
                totals.update(counts)
            parts = [counted(counts)] if counts else []
            if item.get('held'):
                why = [text for text in (
                    counts.get('teams_changed') and f'{counts["teams_changed"]} fixture row(s) now name other teams',
                    counts.get('withdrawn') and f'{counts["withdrawn"]} row(s) no longer show a published result or sheet',
                    item.get('needs_decision') and 'its reviewed decision no longer matches the page') if text]
                lines.append(f'  {item["label"]} (changed; held because {" and ".join(why)}; look at the page by hand)'
                             + (f': {", ".join(parts)}' if parts else ''))
                continue
            if item.get('skipped_rounds'):
                parts.append('unaligned rounds {} -> {}'.format(*item['skipped_rounds']))
            if item.get('title_changed'):
                parts.append('title changed')
            lines.append(f'  {item["label"]} ({state}): {", ".join(parts) or "layout only"}')
        elif item['kind'] == 'index':
            extra = [f'{k.replace("_", " ")}: {", ".join(v)}' for k, v in item.items() if k.startswith(('new_', 'removed_')) and v]
            if item.get('held'):
                sheets = ', '.join(url.rsplit('/', 1)[-1] for url in item['held_sheets'])
                lines.append(f'  Ranking index (changed; held because it drops {", ".join(item["held_workbooks"])}, which '
                             f'reviewed match sheet(s) {sheets} name players or results from; the reviews and the new '
                             f'workbook need a person): {"; ".join(extra)}')
                continue
            lines.append(f'  Ranking index ({state}): {"; ".join(extra) or "links rearranged"}')
        elif item['kind'] == 'season':
            extra = [f'{len(v)} {k.replace("_", " ")}' for k, v in item.items() if k.endswith('_links') and v]
            lines.append(f'  Season page {item["label"]} ({state}): {", ".join(extra) or "regional headings changed"}')
        elif item.get('waiting_for_index'):
            lines.append(f'  Workbook {item["label"]} ({state}; held with the ranking index)')
        elif item['kind'] == 'workbook' and item.get('held'):
            lines.append(f'  Workbook {item["label"]} (changed; held for review of {len(item["held_records"])} '
                         f'referenced records in {len(item["held_sheets"])} sheets)')
        elif item.get('held'):
            lines.append(f'  Document {item["label"]} ({state}; held for a {"new " if state == "changed" else ""}visual review)')
        else:
            lines.append(f'  {item["kind"].title()} {item["label"]} ({state})')
    for item in report.get('unread', []):
        lines.append(f'  Not read: {item["label"]} prints {item["count"]} result(s) the parser does not read ({item["url"]})')
    for item in report['unavailable']:
        lines.append(f'  Could not fetch {item["url"]}: {item["detail"]}')
    if report.get('waiting'):
        lines.append(f'  Ranking index change waiting for {", ".join(report["waiting"])}, which could not be fetched.')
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
            if folder.is_symlink() or Path(item['held']).name != item['held']:
                raise Stop('Unsafe held source location')
            folder.mkdir(exist_ok=True)
            for name in (item['held'], item['held'] + '.meta.json'):
                if (overlay / name).exists():
                    (overlay / name).replace(folder / name)
            item['held'] = str(folder / item['held'])


# ---------------------------------------------------------------- capture/ and the catalog

def cache_name(url, books):
    """The file in capture/ that holds a catalog source."""
    if url == RANKINGS:
        return 'rankings.html'
    return books.get(url) or uid('', url) + Path(urlparse(url).path).suffix


def out_of_step(catalog, cache_dir):
    """Sources the catalog records whose cached copy is missing or holds other bytes."""
    books = {b['url']: b['filename'] for b in catalog['coverage'].get('workbook_inventory', [])}
    problems = []
    for source in catalog['sources']:
        name = cache_name(source['url'], books)
        path = cache_dir / name
        if not path.exists():
            problems.append((source, name, 'missing'))
        elif sha(path.read_bytes()) != source['sha256']:
            problems.append((source, name, 'other bytes'))
    return problems


def require_in_step(catalog, cache_dir):
    problems = out_of_step(catalog, cache_dir)
    if problems:
        listed = '\n  '.join(f'{source["url"]} ({state})' for source, _, state in problems[:10])
        raise Stop(f'capture/ does not hold the sources data/catalog records ({len(problems)}):\n  {listed}\n'
                   'An earlier update may have stopped part-way, or this checkout is behind the branch that moved '
                   'capture/. Bring the checkout up to date, discard uncommitted data changes from an interrupted '
                   'update, or run update.py --repair to put back the recorded copies.')


def repair(catalog, cache_dir):
    """Put back the recorded copy of each out-of-step source from capture/replaced/.

    The copy it replaces is kept there too, so nothing is lost; the next check
    finds the site's newer version again.
    """
    restored, unrepairable = [], []
    for source, name, state in out_of_step(catalog, cache_dir):
        kept = cache_dir / 'replaced' / f'{name}.{source["sha256"][:12]}'
        if not kept.exists() or sha(kept.read_bytes()) != source['sha256']:
            unrepairable.append(f'{source["url"]} ({state}; no recorded copy in capture/replaced/)')
            continue
        target = cache_dir / name
        meta, target_meta = kept.with_name(kept.name + '.meta.json'), target.with_name(target.name + '.meta.json')
        if target.exists():
            current = target.read_bytes()
            aside = cache_dir / 'replaced' / f'{name}.{sha(current)[:12]}'
            if not aside.exists():
                write_atomic(aside, current)
                if target_meta.exists():
                    write_atomic(aside.with_name(aside.name + '.meta.json'), target_meta.read_bytes())
        write_atomic(target, kept.read_bytes())
        if meta.exists():
            write_atomic(target_meta, meta.read_bytes())
        restored.append(source['url'])
    return restored, unrepairable


def removals(control, new):
    """What the new collection loses, rewrites or changes in closed periods, by content (scripts/data_guard.py)."""
    return data_guard.problems(control, new)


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
        for table in ('players', 'snapshots', 'matches', 'doubles', 'issues'):
            if control.get(table) != new.get(table):
                raise Stop(f'{table} changed although no workbook did; look at this by hand.')
    old = {f['id']: f for f in control['fixtures']}
    moved, cited = [], []
    for fixture in new['fixtures']:
        previous = old.get(fixture['id'])
        if previous is None:
            continue
        if not same_teams(previous, fixture):
            moved.append(f'{fixture["id"]}: {previous["home"]} – {previous["away"]} -> {fixture["home"]} – {fixture["away"]}')
        elif fixture['id'] in reviews and sheet_score(previous) != sheet_score(fixture):
            cited.append(f'{fixture["id"]}: {sheet_score(previous)} -> {sheet_score(fixture)}')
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


def recorded_unavailable(catalog):
    """Linked sources the catalog lists as not fetched; collecting again must defer them too."""
    return [d['url'] for d in catalog['coverage'].get('deferred', []) if d.get('reason') == 'source_unavailable']


def apply(report, cache_dir, staging, as_of, run_tests=True):
    """Merge the staged sources into the catalog; return (delta, unclassified, removed).

    Nothing is moved into capture/ here: that is finish(), after the commit.
    """
    overlay = staging / 'sources'
    catalog = load()
    preflight(catalog, report, cache_dir)
    before = recorded_unavailable(catalog)
    # A new document held for review is not in capture/: the collection defers it, as it
    # does a source it could not fetch, and the next run holds it again.
    held_new = {c['url'] for c in report['changes'] if c.get('held') and c['new'] and c['kind'] == 'document'}
    unavailable = sorted({u['url'] for u in report['unavailable']} | set(before) | held_new)
    log(f'Collecting twice (from {catalog["coverage"]["as_of"]} sources, and with the new ones), about two minutes...')
    with ProcessPoolExecutor(2) as pool:
        # The earlier collection reads capture/ alone, deferring what the catalog deferred.
        jobs = [pool.submit(collect_into, str(cache_dir), str(staging / 'no-overlay'), catalog['coverage']['as_of'],
                            str(staging / 'control.json'), before),
                pool.submit(collect_into, str(cache_dir), str(overlay), as_of, str(staging / 'new.json'), unavailable)]
        # The catalog's own sources must collect: a failure there is the code,
        # the reviews in data/ or capture/, not the site.
        try:
            jobs[0].result()
        except Exception as error:
            raise Stop(f'Collecting the catalog\'s own sources failed ({type(error).__name__}: {error}): the code, '
                       f'data/match-sheet-*.json or capture/ no longer match the catalog; nothing was applied. '
                       f'The logs are in {staging}.') from error
        try:
            jobs[1].result()
        except Exception as error:
            changed = ', '.join(item['label'] for item in applicable(report))
            raise Stop(f'Collecting with the new sources failed ({type(error).__name__}: {error}), although the '
                       f'catalog\'s own sources collect; nothing was applied. New or changed: {changed}. The logs are '
                       f'in {staging}.') from error
    control, new = load(staging / 'control.json'), load(staging / 'new.json')
    cited = {r['fixture'] for name in ('match-sheet-reviews.json', 'match-sheet-unavailable.json')
             for r in json.loads((ROOT / 'data' / name).read_text()).values()}
    guard(control, new, report, cited)
    delta, removed = summary(control, new), removals(control, new)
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
    # What this update added, for the site's What's new page; replaced by each update.
    record, record_path = latest_update.record(control, new), ROOT / latest_update.RECORD
    earlier_record = record_path.read_text(encoding='utf-8') if record_path.exists() else None
    try:
        save(merged, ROOT / 'data/catalog')
        write_manifest(regions)
        record_path.write_text(latest_update.encode_record(record), encoding='utf-8')
        for name in CLAIMS:
            (ROOT / name).write_text(sync(name, documents[name], merged), encoding='utf-8')
        if run_tests:
            log('Running the unit tests...')
            result = subprocess.run([sys.executable, '-m', 'unittest', 'discover', '-s', 'tests'], cwd=ROOT,
                                    capture_output=True, text=True)
            if result.returncode:
                raise Stop('The unit tests fail with the updated data, so nothing was applied. The merged catalog '
                           f'is in {staging / "merged.json"} for inspection.\n' + result.stderr[-4000:])
    except BaseException:
        # Any failure, an interruption included, puts everything back: capture/ is untouched until finish().
        save(catalog, ROOT / 'data/catalog')
        for name, text in documents.items():
            (ROOT / name).write_text(text, encoding='utf-8')
        if earlier_record is None:
            record_path.unlink(missing_ok=True)
        else:
            record_path.write_text(earlier_record, encoding='utf-8')
        raise
    (staging / APPLIED).write_text(json.dumps({'report': report, 'delta': delta, 'removed': removed},
                                              ensure_ascii=False) + '\n', encoding='utf-8')
    seal(staging, cache_dir)
    return delta, unclassified, removed


def finish(staging, cache_dir):
    """Move the staged sources into capture/; safe to repeat after an interruption."""
    verify_stage(staging, cache_dir)
    moved = promote(staging / 'sources', cache_dir) if (staging / 'sources').exists() else 0
    discard_stage(staging, cache_dir)
    return moved


def resume(staging, cache_dir, commit_it):
    """Finish an update that got past its tests but stopped before capture/ was complete.

    Returns a description of what was done, or None when nothing was waiting.
    """
    if not (staging / APPLIED).exists():
        return None
    sealed = verify_stage(staging, cache_dir)
    record = json.loads((staging / APPLIED).read_text(encoding='utf-8'))
    catalog, merged = load(), load(staging / 'merged.json')
    recorded = lambda data: {s['url']: s['sha256'] for s in data['sources']}
    if recorded(catalog) != recorded(merged):
        # The catalog was put back or changed since: the staged sources are not
        # the ones it records. Kept aside for a person, not deleted.
        aside = staging.with_name(f'{staging.name}-discarded-{datetime.now():%Y%m%dT%H%M%S}')
        staging.rename(aside)
        return (f'Set aside an interrupted update whose sources the catalog no longer records: {aside} '
                f'(delete it once you have looked).')
    # The same sources: moving them in puts capture/ in step with the catalog.
    # Only the update's own catalog is committed under the update's message.
    intact = catalog == merged and sealed.get('outputs') == output_hashes()
    committed = commit_it and intact and commit(record['report'], record['delta'], record.get('removed', []))
    moved = finish(staging, cache_dir)
    note = '' if intact or not commit_it else ' The update has other changes since, so it was not committed.'
    return (f'Finished an interrupted update: {"committed it and " if committed else ""}'
            f'moved {moved} fetched sources into {cache_dir}.{note}')


def changed_paths():
    status = subprocess.run(['git', 'status', '--porcelain', '--', *UPDATE_PATHS], cwd=ROOT, capture_output=True, text=True, check=True)
    # git add refuses a path that is nowhere, such as the update record in a copy that has never had one.
    return [path for path in UPDATE_PATHS if (ROOT / path).exists()] if status.stdout.strip() else []


def commit(report, delta, removed=()):
    staged = subprocess.run(['git', 'diff', '--cached', '--name-only'], cwd=ROOT, capture_output=True, text=True, check=True)
    # The update's own files may already be staged by a run stopped before its commit.
    other = [name for name in staged.stdout.splitlines()
             if not any(name == path or name.startswith(path + '/') for path in UPDATE_PATHS)]
    if other:
        raise Stop(f'Other changes are already staged ({", ".join(other[:3])}); commit or unstage them first.')
    paths = changed_paths()
    if not paths:
        return False
    totals = Counter()
    for item in report['changes']:
        totals.update(item.get('fixtures', {}))
    body = [describe(report), '', 'Catalog: ' + json.dumps(delta, ensure_ascii=False)]
    if removed:
        body += ['', REMOVED_HEADING, *(f'  - {line}' for line in removed)]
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
    parser.add_argument('--repair', action='store_true', help='put back the recorded copies of out-of-step sources in capture/')
    args = parser.parse_args()
    cache_dir = args.cache.resolve()
    if args.check and (args.repair or args.commit):
        parser.error('--check cannot be combined with --repair or --commit')
    with locked_cache(cache_dir, args.check):
        try:
            args.staging = staging_path(args.staging, cache_dir)
            if args.repair:
                backup(cache_dir)
                restored, unrepairable = repair(load(), cache_dir)
                log(f'Put back {len(restored)} recorded source(s) in {cache_dir}.')
                for line in unrepairable:
                    log(f'  Cannot repair: {line}')
                return 1 if unrepairable else 0
            if (args.staging / APPLIED).exists() and args.check:
                raise Stop(f'An interrupted update is waiting in {args.staging}; run update.py without --check to finish it.')
            if args.check:
                catalog = load()
                require_in_step(catalog, cache_dir)
                with tempfile.TemporaryDirectory(prefix='pofepa-inspect-') as tmp:
                    report = check(cache_dir, Path(tmp) / 'stage', 10 ** 6 if args.all_seasons else args.seasons,
                                   args.deep, catalog)
                    log(describe(report))
                    return NEWS if applicable(report) else 0
            finished = resume(args.staging, cache_dir, args.commit)
            if finished:
                log(finished)
            if args.commit and changed_paths():
                if finished:
                    log('The working files have edits. Stopping before checking for further changes.')
                    return 0
                raise Stop('Uncommitted update files would be included in this commit. Inspect them first.')
            catalog = load()
            require_in_step(catalog, cache_dir)
            report = check(cache_dir, args.staging, 10 ** 6 if args.all_seasons else args.seasons, args.deep, catalog)
            log(describe(report))
            if report['changes']:
                backup(cache_dir)
            hold(report, args.staging, cache_dir)
            for item in report['changes']:
                if item.get('held'):
                    log(f'Held for review: {item["url"]}\n  new copy: {item["held"]}')
            if not applicable(report):
                seal(args.staging, cache_dir)
                discard_stage(args.staging, cache_dir)
                return 0
            delta, unclassified, removed = apply(report, cache_dir, args.staging, args.as_of, not args.no_tests)
        except Stop as error:
            log(f'\nStopped: {error}')
            return 1
        log(f'\nApplied: {json.dumps(delta, ensure_ascii=False)}')
        if removed:
            log('Published data this update loses or rewrites, or closed periods it changes '
                '(the weekly job will not publish it on its own):\n  ' + '\n  '.join(removed))
        added = {item['url'] for item in report['changes'] if item['new']}
        for url in unclassified:
            if url in added:
                log(f'New competition without a regional heading on its season page: {url}')
        # Commit first, then move the sources: a run stopped in between is finished by resume().
        if args.commit:
            log('Committed.' if commit(report, delta, removed) else 'Nothing to commit.')
        moved = finish(args.staging, cache_dir)
        log(f'Moved {moved} fetched sources into {cache_dir}.')
        if not args.commit:
            log('Review with git diff, then commit data/catalog, data/competition-regions.json, README.md and docs/SOURCES.md.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
