"""The data update's steps around check() and the merge: probing, reporting, safety checks and committing."""
from email.message import Message
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import collect  # noqa: E402
import update  # noqa: E402

BASE = collect.BASE
BOOK = BASE + 'uploads/5/7/2/5/5725823/rl_be_10-2026.xlsx'
LEAGUE = BASE + '2026-2027-a1.html'
CUP = 'http://files.ping-pong.gr/2026-2027/CUP.pdf'
GIT_ENV = {'GIT_CONFIG_GLOBAL': os.devnull, 'GIT_CONFIG_NOSYSTEM': '1', 'GIT_AUTHOR_NAME': 'Test',
           'GIT_AUTHOR_EMAIL': 'test@example.invalid', 'GIT_COMMITTER_NAME': 'Test',
           'GIT_COMMITTER_EMAIL': 'test@example.invalid'}


def report(*changes, unavailable=()):
    return {'requests': 5, 'downloads': 2, 'seasons': ['2026-2027'], 'changes': list(changes),
            'unavailable': list(unavailable)}


class Response:
    def __init__(self, url, etag):
        self.url, self.headers = url, Message()
        self.headers['ETag'] = etag

    def geturl(self):
        return self.url

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class HeadTests(unittest.TestCase):
    def setUp(self):
        patch = mock.patch.object(update.time, 'sleep')
        patch.start()
        self.addCleanup(patch.stop)
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)

    def test_an_upload_is_the_same_when_its_etag_is_the_cached_md5(self):
        cached = self.dir / 'book.xlsx'
        cached.write_bytes(b'workbook')
        md5 = hashlib.md5(b'workbook').hexdigest()
        with mock.patch.object(update, 'urlopen', return_value=Response(BOOK, f'"{md5}"')) as opened:
            self.assertTrue(update.same_upload(BOOK, cached))
        self.assertEqual(opened.call_args[0][0].get_method(), 'HEAD')
        for etag in ('"5f2a-63c1"', '"' + 'f' * 32 + '"'):  # nginx mtime-size, or a different file
            with mock.patch.object(update, 'urlopen', return_value=Response(BOOK, etag)):
                self.assertFalse(update.same_upload(BOOK, cached))

    def test_a_refused_head_request_means_download_it(self):
        cached = self.dir / 'book.xlsx'
        cached.write_bytes(b'workbook')
        with mock.patch.object(update, 'urlopen', side_effect=collect.URLError('refused')):
            self.assertIsNone(update.head(BOOK))
            self.assertFalse(update.same_upload(BOOK, cached))

    def test_a_redirect_off_the_approved_sites_is_an_error(self):
        with mock.patch.object(update, 'urlopen', return_value=Response('https://example.com/x.xlsx', '"x"')), \
                self.assertRaisesRegex(ValueError, 'unapproved URL'):
            update.head(BOOK)


class DescribeTests(unittest.TestCase):
    def test_every_kind_of_change_gets_one_line(self):
        text = update.describe(report(
            {'kind': 'index', 'new': False, 'label': 'Ranking index', 'new_workbooks': ['rl_be_11-2026.xlsx'],
             'removed_workbooks': [], 'new_seasons': ['2027-2028']},
            {'kind': 'season', 'new': False, 'label': '2026-2027', 'new_links': ['Α2', 'Β1'], 'removed_links': []},
            {'kind': 'page', 'new': False, 'label': '2026-2027 · Α1', 'fixtures': {}, 'skipped_rounds': [0, 2],
             'title_changed': True},
            {'kind': 'page', 'new': True, 'label': '2026-2027 · Α2', 'fixtures': {'results': 4, 'added': 6}},
            {'kind': 'workbook', 'new': True, 'label': 'rl_be_11-2026.xlsx (2026-11, ΑΤΤΙΚΗ)'},
            {'kind': 'document', 'new': False, 'label': '2026-2027 · Κύπελλο'},
            unavailable=[{'url': CUP, 'detail': 'HTTP Error 404'}]))
        self.assertEqual(text.splitlines(), [
            'Checked 5 sources, downloading 2 (seasons 2026-2027).',
            '  Ranking index (changed): new workbooks: rl_be_11-2026.xlsx; new seasons: 2027-2028',
            '  Season page 2026-2027 (changed): 2 new links',
            '  2026-2027 · Α1 (changed): unaligned rounds 0 -> 2, title changed',
            '  2026-2027 · Α2 (new): 4 new results, 6 new fixtures',
            '  Workbook rl_be_11-2026.xlsx (2026-11, ΑΤΤΙΚΗ) (new)',
            '  Document 2026-2027 · Κύπελλο (changed)',
            f'  Could not fetch {CUP}: HTTP Error 404',
            'Team fixtures: 4 new results, 6 new fixtures.',
        ])

    def test_changes_without_details_say_what_did_change(self):
        text = update.describe(report(
            {'kind': 'index', 'new': False, 'label': 'Ranking index', 'new_workbooks': [], 'removed_workbooks': [],
             'new_seasons': []},
            {'kind': 'season', 'new': False, 'label': '2026-2027', 'new_links': [], 'removed_links': []},
            {'kind': 'page', 'new': False, 'label': '2026-2027 · Α1', 'fixtures': {}}))
        self.assertIn('  Ranking index (changed): links rearranged', text)
        self.assertIn('  Season page 2026-2027 (changed): regional headings changed', text)
        self.assertIn('  2026-2027 · Α1 (changed): layout only', text)
        self.assertNotIn('Team fixtures', text)
        self.assertNotIn('Nothing new', text)


class CacheTests(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        self.cache, self.overlay = self.dir / 'capture', self.dir / 'sources'
        self.cache.mkdir()
        self.overlay.mkdir()

    def store(self, folder, url, body, filename=None):
        name = filename or collect.uid('', url) + Path(url.split('//', 1)[1]).suffix
        (folder / name).write_bytes(body)
        (folder / (name + '.meta.json')).write_text(json.dumps({'url': url}))
        return name

    def test_the_reader_prefers_the_newer_copy(self):
        name = self.store(self.cache, LEAGUE, b'old')
        other = self.store(self.cache, CUP, b'pdf')
        self.store(self.overlay, LEAGUE, b'new')
        read = update.cache_reader(self.cache, self.overlay)
        self.assertEqual((read(name), read(other)), (b'new', b'pdf'))

    def test_preflight_wants_the_cached_copy_the_catalog_records(self):
        self.store(self.cache, LEAGUE, b'league v1')
        self.store(self.cache, BOOK, b'workbook v1', 'rl_be_10-2026.xlsx')
        catalog = {'sources': [{'url': LEAGUE, 'sha256': collect.sha(b'league v1')},
                               {'url': BOOK, 'sha256': collect.sha(b'workbook v1')}]}
        changes = report({'kind': 'page', 'url': LEAGUE, 'new': False},
                         {'kind': 'workbook', 'url': BOOK, 'new': False},
                         {'kind': 'page', 'url': BASE + 'new.html', 'new': True},
                         {'kind': 'document', 'url': CUP, 'new': False, 'held': 'x.pdf'})
        update.preflight(catalog, changes, self.cache)
        self.store(self.cache, BOOK, b'workbook v2', 'rl_be_10-2026.xlsx')
        with self.assertRaisesRegex(update.Stop, f'cached copy of {BOOK} is not the one'):
            update.preflight(catalog, changes, self.cache)

    def test_held_documents_move_to_capture_held(self):
        self.store(self.overlay, CUP, b'%PDF v2', 'cup.pdf')
        changes = report({'kind': 'document', 'url': CUP, 'new': False, 'held': 'cup.pdf'},
                         {'kind': 'page', 'url': LEAGUE, 'new': False, 'fixtures': {}})
        update.hold(changes, self.dir, self.cache)
        self.assertEqual((self.cache / 'held/cup.pdf').read_bytes(), b'%PDF v2')
        self.assertTrue((self.cache / 'held/cup.pdf.meta.json').exists())
        self.assertFalse((self.overlay / 'cup.pdf').exists())
        self.assertEqual(changes['changes'][0]['held'], str(self.cache / 'held/cup.pdf'))


class RefreshAgreementTests(unittest.TestCase):
    """The merged catalog must already be what the three refresh scripts would make of it."""

    def setUp(self):
        import import_match_sheets
        import refresh_documents
        import refresh_html_fixtures
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        issues = self.dir / 'issues.json'
        issues.write_text('[]')
        self.calls = []
        for patch in (mock.patch.object(import_match_sheets, 'ISSUES', issues),
                      mock.patch.object(refresh_html_fixtures, 'refresh', side_effect=self.called('html')),
                      mock.patch.object(refresh_documents, 'refresh', side_effect=self.called('documents')),
                      mock.patch.object(import_match_sheets, 'discover', side_effect=self.called('discover'))):
            patch.start()
            self.addCleanup(patch.stop)
        self.changes = None

    def called(self, name):
        def refresh(data, cache, *rest):
            self.calls.append(name)
            if name == self.changes:
                data['fixtures'].append({'id': 'f-new'})
        return refresh

    def test_nothing_left_to_refresh_passes(self):
        data = {'fixtures': [{'id': 'f-1'}]}
        update.unchanged_by_refreshes(data, cache=None)
        self.assertEqual(self.calls, ['html', 'documents', 'discover'])
        self.assertEqual(data, {'fixtures': [{'id': 'f-1'}]})

    def test_a_refresh_that_would_change_it_stops_and_says_which(self):
        self.changes = 'documents'
        data = {'fixtures': [{'id': 'f-1'}]}
        with self.assertRaisesRegex(update.Stop, r"refresh_documents would still change the merged catalog: .*'added': 1"):
            update.unchanged_by_refreshes(data, cache=None)
        self.assertEqual(data, {'fixtures': [{'id': 'f-1'}]})  # each trial works on a copy


class CommitTests(unittest.TestCase):
    """commit() in a throwaway repository standing in for the project."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        for patch in (mock.patch.dict(os.environ, GIT_ENV), mock.patch.object(update, 'ROOT', self.dir)):
            patch.start()
            self.addCleanup(patch.stop)
        self.git('init', '--quiet', '--initial-branch', 'develop')
        for name in ('data/catalog/coverage.json', 'data/competition-regions.json', 'README.md', 'docs/SOURCES.md',
                     'notes.txt'):
            (self.dir / name).parent.mkdir(parents=True, exist_ok=True)
            (self.dir / name).write_text('v1\n')
        self.git('add', '-A')
        self.git('commit', '--quiet', '-m', 'Start')
        self.report = report({'kind': 'page', 'new': False, 'label': '2026-2027 · Α1', 'fixtures': {'results': 3}})

    def git(self, *args):
        return subprocess.run(['git', *args], cwd=self.dir, capture_output=True, text=True, check=True).stdout.strip()

    def test_nothing_changed_commits_nothing(self):
        self.assertFalse(update.commit(self.report, {}))
        self.assertEqual(self.git('rev-list', '--count', 'HEAD'), '1')

    def test_commits_only_the_data_with_the_report_as_its_body(self):
        (self.dir / 'data/catalog/coverage.json').write_text('v2\n')
        (self.dir / 'data/catalog/fixtures.json').write_text('new\n')
        (self.dir / 'notes.txt').write_text('someone else’s edit\n')
        self.assertTrue(update.commit(self.report, {'fixtures': {'added': 3}}))
        subject, _, body = self.git('log', '-1', '--format=%s%n%b').partition('\n')
        self.assertRegex(subject, r'^Update data from the source site \(\d{4}-\d{2}-\d{2}\)$')
        self.assertIn('  2026-2027 · Α1 (changed): 3 new results', body)
        self.assertIn('Catalog: {"fixtures": {"added": 3}}', body)
        self.assertEqual(sorted(self.git('show', '--name-only', '--format=', 'HEAD').split()),
                         ['data/catalog/coverage.json', 'data/catalog/fixtures.json'])
        self.assertEqual(self.git('status', '--porcelain'), 'M notes.txt')

    def test_other_staged_changes_stop_it(self):
        (self.dir / 'notes.txt').write_text('staged\n')
        self.git('add', 'notes.txt')
        (self.dir / 'README.md').write_text('v2\n')
        with self.assertRaisesRegex(update.Stop, 'already staged'):
            update.commit(self.report, {})


    def test_its_own_files_already_staged_by_a_stopped_run_are_committed(self):
        (self.dir / 'data/catalog/coverage.json').write_text('v2\n')
        (self.dir / 'README.md').write_text('v2\n')
        self.git('add', 'data/catalog', 'README.md')  # and then the run was stopped before `git commit`
        self.assertTrue(update.commit(self.report, {}))
        self.assertEqual(sorted(self.git('show', '--name-only', '--format=', 'HEAD').split()),
                         ['README.md', 'data/catalog/coverage.json'])
        self.assertEqual(self.git('status', '--porcelain'), '')

class MainTests(unittest.TestCase):
    """main(): the exit codes and what each outcome says, with check() and apply() replaced."""

    PAGE = {'kind': 'page', 'new': False, 'url': LEAGUE, 'label': '2026-2027 · Α1', 'fixtures': {'results': 1}}
    NEW_PAGE = {**PAGE, 'new': True, 'url': BASE + '2026-2027-a2.html', 'label': '2026-2027 · Α2'}
    HELD = {'kind': 'document', 'new': False, 'url': CUP, 'label': '2026-2027 · Κύπελλο', 'held': 'cup.pdf'}

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        self.cache, self.staging = self.dir / 'capture', self.dir / '.update'
        self.cache.mkdir()
        self.found = report()
        self.applied = []
        self.order = []
        def inspect(cache, stage, *args):
            update.start_stage(stage, cache)
            return self.found
        for patch in (mock.patch.object(update, 'check', side_effect=inspect),
                      mock.patch.object(update, 'backup'),
                      mock.patch.object(update, 'changed_paths', return_value=[]),
                      mock.patch.object(update, 'apply', side_effect=self.apply),
                      mock.patch.object(update, 'commit', side_effect=lambda *a: self.order.append('commit') or True),
                      mock.patch.object(update, 'finish', side_effect=lambda *a: self.order.append('finish') or 2),
                      mock.patch.object(update, 'require_in_step'), mock.patch.object(update, 'load')):
            patch.start()
            self.addCleanup(patch.stop)

    def apply(self, found, cache_dir, staging, as_of, run_tests):
        self.applied.append(run_tests)
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return self.outcome

    outcome = ({'fixtures': {'changed': 1}}, [], [])

    def main(self, *options):
        argv = ['update.py', '--cache', str(self.cache), '--staging', str(self.staging), *options]
        with mock.patch.object(sys, 'argv', argv), mock.patch('sys.stdout', new_callable=io.StringIO) as out:
            code = update.main()
        return code, out.getvalue()

    def test_check_exits_three_when_something_can_be_applied(self):
        self.assertEqual(self.main('--check')[0], 0)
        self.found = report(self.HELD)
        self.assertEqual(self.main('--check')[0], 0)  # a held document alone is nothing to apply
        self.found = report(self.PAGE)
        code, out = self.main('--check')
        self.assertEqual(code, update.NEWS)
        self.assertIn('2026-2027 · Α1 (changed): 1 new results', out)
        self.assertEqual(self.applied, [])

    def test_preview_keeps_held_sources_and_any_previous_stage(self):
        self.staging.mkdir()
        (self.staging / 'notes').write_text('still needed')
        self.found = report(self.HELD)
        with mock.patch.object(update, 'hold') as hold:
            self.assertEqual(self.main('--check')[0], 0)
            hold.assert_not_called()
        self.assertEqual((self.staging / 'notes').read_text(), 'still needed')
        self.assertEqual(list(self.cache.iterdir()), [])

    def test_nothing_to_apply_clears_the_staging_folder(self):
        self.found = report(self.HELD)
        with mock.patch.object(update, 'hold') as hold:
            code, out = self.main()
        self.assertEqual(code, 0)
        hold.assert_called_once()
        self.assertIn(f'Held for review: {CUP}', out)
        self.assertFalse(self.staging.exists())
        self.assertEqual(self.applied, [])

    def test_applying_reports_what_moved_and_commits_when_asked(self):
        self.found = report(self.PAGE, self.NEW_PAGE)
        self.outcome = ({'fixtures': {'changed': 1}}, [self.NEW_PAGE['url'], LEAGUE], [])
        code, out = self.main('--commit', '--no-tests')
        self.assertEqual(code, 0)
        self.assertEqual(self.applied, [False])
        self.assertIn('Applied: {"fixtures": {"changed": 1}}', out)
        self.assertIn(f'Moved 2 fetched sources into {self.cache.resolve()}.', out)
        self.assertIn(f'New competition without a regional heading on its season page: {self.NEW_PAGE["url"]}', out)
        self.assertEqual(out.count('New competition without'), 1)  # only pages the update added
        self.assertIn('Committed.', out)
        self.assertEqual(self.order, ['commit', 'finish'])  # capture/ moves only after the commit
        update.commit.side_effect = lambda *a: False
        self.assertIn('Nothing to commit.', self.main('--commit')[1])
        self.assertEqual(self.applied[-1], True)

    def test_removals_are_listed(self):
        self.found = report(self.PAGE)
        self.outcome = ({'fixtures': {'removed': 3}}, [], ['3 fixture(s) of Α1'])
        code, out = self.main('--commit')
        self.assertEqual(code, 0)
        self.assertIn('Published data this update loses or rewrites, or closed periods it changes (the weekly job will '
                      'not publish it on its own):\n  3 fixture(s) of Α1', out)

    def test_without_commit_it_says_what_to_review(self):
        self.found = report(self.PAGE)
        code, out = self.main()
        self.assertEqual(code, 0)
        self.assertIn('Review with git diff', out)
        update.commit.assert_not_called()
        self.assertEqual(self.order, ['finish'])

    def test_a_stop_exits_one_and_says_why(self):
        self.found = report(self.PAGE)
        self.outcome = update.Stop('Merge conflict: fixtures')
        code, out = self.main('--commit')
        self.assertEqual(code, 1)
        self.assertIn('Stopped: Merge conflict: fixtures', out)
        update.commit.assert_not_called()

    def test_a_second_update_on_the_same_cache_is_refused(self):
        import fcntl
        holder = open(self.cache / '.update.lock', 'w')
        self.addCleanup(holder.close)
        fcntl.flock(holder, fcntl.LOCK_EX)
        with self.assertRaisesRegex(SystemExit, 'Another update is using this cache'):
            self.main('--check')


if __name__ == '__main__':
    unittest.main()
