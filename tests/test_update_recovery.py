"""The update stopped at any point: capture/ and the catalog stay together, or the run says why.

Each test interrupts one write (the catalog, the region manifest, the README
figures, the tests, the commit, moving sources into capture/) and runs the
update again. Every outcome must be one of two things: the update finishes
with capture/ holding exactly the sources the catalog records, or it stops
saying why with nothing half-applied.
"""
import copy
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
import dataset  # noqa: E402
import update  # noqa: E402

LEAGUE = collect.BASE + '2026-2027-a1.html'
CUP = collect.BASE + '2026-2027-cup.html'
NAME = collect.uid('', LEAGUE) + '.html'
CUP_NAME = collect.uid('', CUP) + '.html'
OLD, NEW, CUP_BYTES = b'<html>old page</html>', b'<html>new page</html>', b'<html>cup</html>'
GIT_ENV = {'GIT_CONFIG_GLOBAL': os.devnull, 'GIT_CONFIG_NOSYSTEM': '1', 'GIT_AUTHOR_NAME': 'Test',
           'GIT_AUTHOR_EMAIL': 'test@example.invalid', 'GIT_COMMITTER_NAME': 'Test',
           'GIT_COMMITTER_EMAIL': 'test@example.invalid'}


def source(url, body):
    return {'id': collect.uid('s-', url), 'url': url, 'sha256': collect.sha(body), 'bytes': len(body),
            'retrieved_at': '2026-11-30T00:00:00+00:00'}


def catalog(page=OLD, score=None, fixtures=2):
    rows = [{'id': f'f-{n}', 'event': 'e-1', 'home': f'H{n}', 'away': f'A{n}', 'score': score if n == 0 else None,
             'sheet_url': None} for n in range(fixtures)]
    return {'sources': [source(LEAGUE, page), source(CUP, CUP_BYTES)], 'events': [{'id': 'e-1', 'name': 'Α1'}],
            'fixtures': rows, 'players': [], 'snapshots': [], 'matches': [], 'issues': [], 'clubs': [],
            'coverage': {'as_of': '2026-11-30', 'workbook_inventory': [], 'deferred': []}}


PAGE = {'kind': 'page', 'url': LEAGUE, 'label': '2026-2027 · Α1', 'new': False, 'fixtures': {'results': 1}}


def found(*changes):
    return {'requests': 3, 'downloads': 1, 'seasons': ['2026-2027'], 'changes': list(changes), 'unavailable': []}


class Pool:
    """ProcessPoolExecutor, run in this process so patches apply."""
    def __init__(self, *args):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def submit(self, fn, *args):
        """Run the job now; an ordinary error comes out of result(), as from a worker process."""
        try:
            fn(*args)
        except Exception as error:
            def result(error=error):
                raise error
            return mock.Mock(result=result)
        return mock.Mock(result=lambda: None)


class Stopped(BaseException):
    """An interruption that no `except Exception` catches, like a kill or Ctrl-C."""


class Recovery(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        self.root, self.cache, self.staging = self.dir / 'repo', self.dir / 'capture', self.dir / 'repo/.update'
        (self.root / 'data').mkdir(parents=True)
        (self.root / 'docs').mkdir()
        self.cache.mkdir()
        (self.cache / NAME).write_bytes(OLD)
        (self.cache / CUP_NAME).write_bytes(CUP_BYTES)
        dataset.save(catalog(), self.root / 'data/catalog')
        (self.root / 'README.md').write_text('readme\n')
        (self.root / 'docs/SOURCES.md').write_text('sources\n')
        (self.root / 'data/competition-regions.json').write_text('{}\n')
        for name in ('match-sheet-reviews.json', 'match-sheet-unavailable.json'):
            (self.root / 'data' / name).write_text('{}\n')
        self.git('init', '-q')
        self.git('add', '-A')
        self.git('commit', '-qm', 'start')
        self.new = catalog(page=NEW, score=[5, 2])
        self.report = found(PAGE)
        patches = [
            mock.patch.dict(os.environ, GIT_ENV),
            mock.patch.object(update, 'ROOT', self.root),
            mock.patch.object(dataset, 'CATALOG', self.root / 'data/catalog'),
            mock.patch.object(update, 'ProcessPoolExecutor', Pool),
            mock.patch.object(update, 'collect_into', side_effect=self.collect_into),
            mock.patch.object(update, 'validate'),
            mock.patch.object(update, 'unchanged_by_refreshes'),
            mock.patch.object(update, 'manifest', return_value=({'regions': 1}, [])),
            mock.patch.object(update, 'write_manifest', side_effect=self.write_manifest),
            mock.patch.object(update, 'sync', side_effect=lambda name, text, data: text + 'figures\n'),
            mock.patch.object(update, 'check', side_effect=self.check),
        ]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)

    def git(self, *args):
        return subprocess.run(['git', *args], cwd=self.root, capture_output=True, text=True, check=True,
                              env={**os.environ, **GIT_ENV}).stdout

    def collect_into(self, cache_dir, overlay, as_of, output, unavailable):
        overlay = Path(overlay)
        data = self.new if (overlay / NAME).exists() else catalog()
        dataset.save(data, Path(output))

    def write_manifest(self, regions):
        (self.root / 'data/competition-regions.json').write_text(json.dumps(regions) + '\n')

    def check(self, cache_dir, staging, *args):
        """What check() leaves: the new copy staged, the report returned."""
        update.start_stage(staging, cache_dir)
        (staging / 'sources').mkdir(parents=True)
        if any(c['url'] == LEAGUE for c in self.report['changes']):
            (staging / 'sources' / NAME).write_bytes(NEW)
        return copy.deepcopy(self.report)

    def main(self, *options):
        argv = ['update.py', '--cache', str(self.cache), '--staging', str(self.staging), '--no-tests', *options]
        with mock.patch.object(sys, 'argv', argv), mock.patch('sys.stdout', new_callable=io.StringIO) as out:
            code = update.main()
        return code, out.getvalue()

    # -- the state every outcome is judged by

    def in_step(self):
        return update.out_of_step(dataset.load(), self.cache) == []

    def untouched(self):
        """Nothing applied: the committed catalog, the old bytes, no changes, no marker."""
        self.assertEqual(dataset.load(), catalog())
        self.assertFalse((self.root / 'data/latest-update.json').exists(), 'an update put back leaves no record')
        self.assertEqual((self.cache / NAME).read_bytes(), OLD)
        self.assertEqual(self.git('status', '--porcelain', '--untracked-files=no'), '')
        self.assertFalse((self.staging / update.APPLIED).exists())
        self.assertTrue(self.in_step())

    def applied(self):
        self.assertEqual(dataset.load(), self.new)
        self.assertEqual((self.cache / NAME).read_bytes(), NEW)
        self.assertEqual(self.git('status', '--porcelain', '--untracked-files=no'), '')
        self.assertIn('Update data from the source site', self.git('log', '-1', '--format=%s'))
        self.assertFalse(self.staging.exists())
        self.assertTrue(self.in_step())


class ApplyInterruptedTests(Recovery):
    """A failure while the catalog, manifest, figures or tests are written puts everything back."""

    def interrupt(self, target, error):
        with mock.patch.object(*target, side_effect=error):
            with self.assertRaises(type(error)):
                self.main('--commit')
        self.untouched()
        self.report = found()
        self.assertEqual(self.main('--commit')[0], 0)  # the next run starts clean
        self.untouched()

    def test_while_saving_the_catalog(self):
        def save(data, path):
            if Path(path) == self.root / 'data/catalog' and data == self.new:
                dataset.save(data, path)  # written, and then the process is stopped
                raise Stopped('killed right after saving')
            return dataset.save(data, path)
        with mock.patch.object(update, 'save', side_effect=save):
            with self.assertRaises(Stopped):
                self.main('--commit')
        self.untouched()

    def test_while_writing_the_region_manifest(self):
        self.interrupt((update, 'write_manifest'), OSError('disk full'))

    def test_while_writing_the_figures(self):
        self.interrupt((update, 'sync'), ValueError('README.md: sentence not found'))

    def test_when_interrupted_outright(self):
        self.interrupt((update, 'sync'), Stopped('Ctrl-C'))

    def test_when_the_tests_fail(self):
        failing = mock.Mock(returncode=1, stderr='FAILED (failures=1)')
        argv = ['update.py', '--cache', str(self.cache), '--staging', str(self.staging), '--commit']
        real_run = subprocess.run
        with mock.patch.object(update.subprocess, 'run', wraps=real_run) as run:
            run.side_effect = lambda args, **kw: failing if 'unittest' in args else real_run(args, **kw)
            with mock.patch.object(sys, 'argv', argv), mock.patch('sys.stdout', new_callable=io.StringIO) as out:
                self.assertEqual(update.main(), 1)
        self.assertIn('The unit tests fail', out.getvalue())
        self.untouched()


    def test_when_only_the_new_sources_fail_to_collect(self):
        real = self.collect_into

        def collect_into(cache_dir, overlay, as_of, output, unavailable):
            if Path(output).name == 'new.json':
                raise KeyError('u-ded023a5b8bec5dd')  # a reviewed sheet names a record the new sources lack
            return real(cache_dir, overlay, as_of, output, unavailable)
        update.collect_into.side_effect = collect_into
        code, out = self.main('--commit')
        self.assertEqual(code, 1)
        self.assertIn("Stopped: Collecting with the new sources failed (KeyError: 'u-ded023a5b8bec5dd'), although the "
                      "catalog's own sources collect; nothing was applied. New or changed: 2026-2027 · Α1.", out)
        self.untouched()

    def test_when_the_catalogs_own_sources_fail_to_collect(self):
        update.collect_into.side_effect = OSError('capture/ unreadable')
        code, out = self.main('--commit')
        self.assertEqual(code, 1)
        self.assertIn("Stopped: Collecting the catalog's own sources failed (OSError: capture/ unreadable)", out)
        self.untouched()


class FinishInterruptedTests(Recovery):
    """Past its tests, an update is committed and then moved into capture/; the next run finishes either."""

    def test_an_uninterrupted_update(self):
        code, out = self.main('--commit')
        self.assertEqual(code, 0, out)
        self.applied()
        # What the update added is recorded for the What's new page, in the update's own commit.
        record = json.loads((self.root / 'data/latest-update.json').read_text())
        self.assertEqual(record, {'as_of': '2026-11-30', 'previous_as_of': '2026-11-30', 'fixtures': ['f-0'],
                                  'matches': [], 'ranking_periods': []})
        self.assertIn('data/latest-update.json', self.git('show', '--name-only', '--format=', 'HEAD').split())

    def test_a_put_back_update_restores_the_earlier_record(self):
        earlier = '{"as_of": "2026-11-23"}\n'
        (self.root / 'data/latest-update.json').write_text(earlier)
        self.git('add', '-A')
        self.git('commit', '-qm', 'earlier record')
        with mock.patch.object(update, 'sync', side_effect=ValueError('README.md: sentence not found')):
            with self.assertRaises(ValueError):
                self.main('--commit')
        self.assertEqual((self.root / 'data/latest-update.json').read_text(), earlier)
        self.assertEqual(self.git('status', '--porcelain', '--untracked-files=no'), '')

    def test_interrupted_before_the_commit(self):
        with mock.patch.object(update, 'commit', side_effect=Stopped('killed')):
            with self.assertRaises(Stopped):
                self.main('--commit')
        self.assertTrue((self.staging / update.APPLIED).exists())
        self.assertEqual((self.cache / NAME).read_bytes(), OLD)  # capture/ waits for the commit
        self.report = found()
        code, out = self.main('--commit')
        self.assertEqual(code, 0, out)
        self.assertIn('Finished an interrupted update: committed it and moved 1 fetched sources', out)
        self.applied()

    def test_interrupted_while_moving_sources(self):
        (self.cache / CUP_NAME).write_bytes(CUP_BYTES)
        self.new['sources'][1] = source(CUP, b'<html>cup v2</html>')
        real = self.check

        def check(*args):
            report = real(*args)
            if report['changes']:
                (self.staging / 'sources' / CUP_NAME).write_bytes(b'<html>cup v2</html>')
            return report
        update.check.side_effect = check
        calls = []

        def write(path, body):
            calls.append(path)
            if len(calls) == 2:
                raise Stopped('killed between two sources')
            return collect.write_atomic(path, body)
        with mock.patch.object(update, 'write_atomic', side_effect=write):
            with self.assertRaises(Stopped):
                self.main('--commit')
        self.assertFalse(self.in_step())  # half moved...
        self.report = found()
        code, out = self.main('--commit')  # ...and finished by the next run
        self.assertEqual(code, 0, out)
        self.assertIn('Finished an interrupted update', out)
        self.assertEqual((self.cache / CUP_NAME).read_bytes(), b'<html>cup v2</html>')
        self.applied()

    def test_a_catalog_edited_since_gets_the_sources_but_not_the_update_commit(self):
        with mock.patch.object(update, 'commit', side_effect=Stopped('killed')):
            with self.assertRaises(Stopped):
                self.main('--commit')
        edited = dataset.load()
        edited['coverage']['note'] = 'a hand edit'  # the same sources, another change
        dataset.save(edited, self.root / 'data/catalog')
        self.report = found()
        code, out = self.main('--commit')
        self.assertEqual(code, 0, out)
        self.assertIn('so it was not committed', out)
        self.assertEqual((self.cache / NAME).read_bytes(), NEW)
        self.assertTrue(self.in_step())
        self.assertNotIn('Update data from the source site', self.git('log', '-1', '--format=%s'))

    def test_a_later_readme_edit_is_never_swept_into_recovery(self):
        with mock.patch.object(update, 'commit', side_effect=Stopped('killed')):
            with self.assertRaises(Stopped):
                self.main('--commit')
        note = self.root / 'README.md'
        note.write_text('work in progress')
        code, out = self.main('--commit')
        self.assertEqual(code, 0)
        self.assertIn('not committed', out)
        self.assertTrue(self.in_step())
        self.assertEqual(note.read_text(), 'work in progress')
        self.assertEqual(self.git('log', '-1', '--format=%s').strip(), 'start')

    def test_unrelated_changes_are_left_alone_before_a_new_commit(self):
        (self.root / 'README.md').write_text('my notes')
        code, out = self.main('--commit')
        self.assertEqual(code, 1)
        self.assertIn('Uncommitted update files', out)
        self.assertFalse(self.staging.exists())
        self.assertEqual((self.root / 'README.md').read_text(), 'my notes')

    def test_a_check_only_run_does_not_touch_a_waiting_update(self):
        with mock.patch.object(update, 'commit', side_effect=Stopped('killed')):
            with self.assertRaises(Stopped):
                self.main('--commit')
        code, out = self.main('--check')
        self.assertEqual(code, 1)
        self.assertIn('An interrupted update is waiting', out)
        self.assertTrue((self.staging / update.APPLIED).exists())

    def test_a_put_back_catalog_discards_the_waiting_update_and_the_check_catches_the_rest(self):
        real = collect.write_atomic

        def write(path, body):
            if Path(path).name == NAME:
                real(path, body)
                raise Stopped('killed after one source')
            return real(path, body)
        with mock.patch.object(update, 'write_atomic', side_effect=write):
            with self.assertRaises(Stopped):
                self.main('--commit')
        # Someone resets the branch to before the commit, as `git reset --hard` would.
        self.git('reset', '-q', '--hard', 'HEAD~1')
        self.report = found()
        code, out = self.main('--commit')
        self.assertEqual(code, 1)
        self.assertIn('Set aside an interrupted update', out)
        aside = list(self.root.glob('.update-discarded-*'))
        self.assertEqual(len(aside), 1)
        self.assertTrue((aside[0] / update.APPLIED).exists())  # kept for a person, not deleted
        self.assertIn('capture/ does not hold the sources data/catalog records', out)
        self.assertIn('--repair', out)
        code, out = self.main('--repair')
        self.assertEqual(code, 0, out)
        self.assertIn('Put back 1 recorded source(s)', out)
        self.untouched()


class UnavailableSourceTests(Recovery):
    def test_both_collections_defer_what_the_catalog_deferred(self):
        recorded = catalog()
        recorded['coverage']['deferred'] = [{'url': CUP, 'reason': 'source_unavailable', 'label': 'Κύπελλο'}]
        dataset.save(recorded, self.root / 'data/catalog')
        self.git('commit', '-qam', 'cup deferred')
        self.new['coverage']['deferred'] = recorded['coverage']['deferred']
        self.report['unavailable'] = [{'url': LEAGUE + '?x', 'detail': 'down'}]
        self.main('--commit')
        calls = {Path(c.args[3]).name: c.args[4] for c in update.collect_into.call_args_list}
        self.assertEqual(calls['control.json'], [CUP])
        self.assertEqual(calls['new.json'], sorted([CUP, LEAGUE + '?x']))


class ConsistencyTests(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        (self.dir / NAME).write_bytes(OLD)
        (self.dir / CUP_NAME).write_bytes(CUP_BYTES)

    def test_a_cache_holding_what_the_catalog_records_is_in_step(self):
        self.assertEqual(update.out_of_step(catalog(), self.dir), [])
        update.require_in_step(catalog(), self.dir)

    def test_missing_or_different_copies_stop_the_update(self):
        (self.dir / NAME).write_bytes(NEW)
        (self.dir / CUP_NAME).unlink()
        states = [(s['url'], state) for s, _, state in update.out_of_step(catalog(), self.dir)]
        self.assertEqual(states, [(LEAGUE, 'other bytes'), (CUP, 'missing')])
        with self.assertRaisesRegex(update.Stop, r'\(2\):\n  .*a1.html \(other bytes\)\n  .*cup.html \(missing\)'):
            update.require_in_step(catalog(), self.dir)

    def test_workbooks_and_the_ranking_index_are_found_by_their_names(self):
        book = collect.BASE + 'uploads/rl_10_2026.xlsx'
        data = catalog()
        data['sources'] += [source(book, b'xlsx'), source(collect.RANKINGS, b'index')]
        data['coverage']['workbook_inventory'] = [{'url': book, 'filename': 'rl_10_2026.xlsx'}]
        (self.dir / 'rl_10_2026.xlsx').write_bytes(b'xlsx')
        (self.dir / 'rankings.html').write_bytes(b'index')
        self.assertEqual(update.out_of_step(data, self.dir), [])

    def test_repair_puts_back_the_recorded_copy_and_keeps_the_newer_one(self):
        replaced = self.dir / 'replaced'
        replaced.mkdir()
        (replaced / f'{NAME}.{collect.sha(OLD)[:12]}').write_bytes(OLD)
        (self.dir / NAME).write_bytes(NEW)
        (self.dir / CUP_NAME).unlink()
        restored, unrepairable = update.repair(catalog(), self.dir)
        self.assertEqual(restored, [LEAGUE])
        self.assertEqual(len(unrepairable), 1)
        self.assertIn('cup.html (missing; no recorded copy', unrepairable[0])
        self.assertEqual((self.dir / NAME).read_bytes(), OLD)
        self.assertEqual((replaced / f'{NAME}.{collect.sha(NEW)[:12]}').read_bytes(), NEW)


class RemovalTests(unittest.TestCase):
    """update.removals() is scripts/data_guard.py's verdict (tests/test_data_guard.py has the details)."""

    def test_a_lost_team_result_is_listed_and_a_new_one_is_not(self):
        before = catalog(score=[5, 3])
        self.assertEqual(update.removals(before, catalog(score=None)), [
            'lost or rewritten: 1 team result(s) gone or changed: e-1: H0 – A0 5-3 (now gone)',
            'fewer team results: 1 -> 0'])
        self.assertEqual(update.removals(catalog(score=None), before), [])
        self.assertEqual(update.removals(before, before), [])


if __name__ == '__main__':
    unittest.main()
