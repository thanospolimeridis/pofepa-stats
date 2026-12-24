"""The weekly job end to end, against throwaway repositories.

Git runs for real on a bare origin and two clones of it (the job's own clone and
the person's checkout). update.py, check_all.sh, release.py, gh and the site are
replaced by canned answers, and nothing touches ~/Library: logs, the lock, the
launchd plist and notifications all go to a temporary folder or a mock.
"""
import argparse
from datetime import datetime, timedelta
import gzip
import io
import json
import os
import plistlib
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import weekly_update  # noqa: E402
from weekly_update import DATA_SUBJECT, Stop  # noqa: E402

LIVE_PROBLEM = weekly_update.live_problem  # the tests below replace it in the job module

UPDATE_OUTPUT = ('Checked 96 sources, downloading 3 (seasons 2026-2027, 2025-2026).\n'
                 '  2026-2027 · Α1 ΚΑΤΗΓΟΡΙΑ ΑΤΤΙΚΗΣ 2026-2027 (changed): 3 new results\n'
                 '  Document 2026-2027 · Δ-Ε-ΣΤ (changed; held for a new visual review)\n'
                 'Team fixtures: 3 new results.\n')
# Git settings of the machine running the tests (signing, hooks, templates) stay out.
GIT_ENV = {'GIT_CONFIG_COUNT': '2', 'GIT_CONFIG_KEY_0': 'gc.auto', 'GIT_CONFIG_VALUE_0': '0',
           'GIT_CONFIG_KEY_1': 'maintenance.auto', 'GIT_CONFIG_VALUE_1': 'false', 'GIT_CONFIG_GLOBAL': os.devnull, 'GIT_CONFIG_NOSYSTEM': '1', 'GIT_AUTHOR_NAME': 'Test',
           'GIT_AUTHOR_EMAIL': 'test@example.invalid', 'GIT_COMMITTER_NAME': 'Test',
           'GIT_COMMITTER_EMAIL': 'test@example.invalid'}


def git(root, *args):
    result = subprocess.run(['git', *args], cwd=root, capture_output=True, text=True)
    assert result.returncode == 0, (args, result.stderr)
    return result.stdout.strip()


def commit(root, subject, name='notes.txt', text=None):
    path = Path(root) / name
    path.write_text((path.read_text() if path.exists() else '') + (text or subject) + '\n', encoding='utf-8')
    git(root, 'add', name)
    git(root, 'commit', '--quiet', '-m', subject)
    return git(root, 'rev-parse', 'HEAD')


def data_commit(root, day='2026-12-07', body=UPDATE_OUTPUT):
    commit(root, f'{DATA_SUBJECT}{day})', 'data.txt', day)
    git(root, 'commit', '--quiet', '--amend', '-m', f'{DATA_SUBJECT}{day})', '-m', body)


class Job(weekly_update.Run):
    """A Run whose non-git commands come from `answers`; git itself runs for real."""

    answers = {}

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.commands = []

    @staticmethod
    def key(args):
        args = [str(a) for a in args]
        if args[0] in (sys.executable, 'bash'):
            return args[1]
        if args[0] == 'gh':
            return 'gh ' + args[2]
        return None

    def run(self, *args, cwd=None, check=True, env=None, timeout=None):
        key = self.key(args)
        if key is None:
            return super().run(*args, cwd=cwd, check=check, env=env, timeout=timeout)
        self.commands.append([str(a) for a in args])
        code, output = self.answers[key](self, args)
        if check and code:
            raise Stop(f'{key} failed (exit {code})')
        return subprocess.CompletedProcess(args, code, output, '')


def site(version):
    """urlopen as the published site answers it: its catalog names this version."""
    return lambda *args, **kwargs: io.BytesIO(gzip.compress(json.dumps({'version': version, 'dataset_sha256': 'a' * 64}).encode()))


class Repositories(unittest.TestCase):
    """origin (bare, with develop, main and tag v0.1.0), the job clone and the person's checkout."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(shutil.rmtree, self.dir)
        for patch in (mock.patch.dict(os.environ, GIT_ENV),
                      mock.patch.object(weekly_update, 'LOGS', self.dir / 'logs'),
                      mock.patch.object(weekly_update, 'PLIST', self.dir / 'LaunchAgents' / 'job.plist'),
                      mock.patch.object(weekly_update, 'notify'),
                      mock.patch.object(weekly_update.time, 'sleep'),
                      mock.patch.object(weekly_update, 'live_problem', return_value=None),
                      mock.patch('sys.stdout', new_callable=io.StringIO)):  # Run.log prints as well
            patch.start()
            self.addCleanup(patch.stop)
        seed = self.dir / 'seed'
        seed.mkdir()
        (seed / '.gitignore').write_text('dist/\n')
        git(seed, 'init', '--quiet', '--initial-branch', 'develop')
        commit(seed, 'Start the archive', 'VERSION', '0.1.0')
        (seed / 'scripts/hooks').mkdir(parents=True)
        shutil.copyfile(ROOT / 'scripts/hooks/pre-push', seed / 'scripts/hooks/pre-push')
        git(seed, 'add', 'scripts/hooks/pre-push', '.gitignore')
        git(seed, 'commit', '--amend', '--no-edit', '-q')
        git(seed, 'tag', 'v0.1.0')
        git(seed, 'branch', 'main')
        self.origin = self.dir / 'origin.git'
        git(self.dir, 'clone', '--quiet', '--bare', str(seed), str(self.origin))
        # The local receive process can drop the caller's Git settings and
        # start detached maintenance while cleanup is removing the bare repo.
        git(self.origin, 'config', '--local', 'receive.autoGC', 'false')
        self.clone = self.clone_of('updater')
        self.main = self.clone_of('checkout')
        weekly_update.configure_clone(self.clone, self.main, install=True)
        # The final check passes unless a test says otherwise.
        Job.answers = {'scripts/data_guard.py': lambda job, args: (0, 'Nothing published in v0.1.0 is lost or rewritten.\n')}

    def clone_of(self, name):
        path = self.dir / name
        git(self.dir, 'clone', '--quiet', '--branch', 'develop', str(self.origin), str(path))
        return path

    def push_from(self, subject):
        """Someone else's commit on origin/develop."""
        other = self.dir / 'other'
        if not other.exists():
            self.clone_of('other')
        git(other, 'pull', '--quiet', '--ff-only')
        sha = commit(other, subject)
        git(other, 'push', '--quiet', 'origin', 'develop')
        return sha

    def job(self, **options):
        job = Job(self.clone, self.main, **options)
        self.addCleanup(job.log_file.close)
        return job

    def origin_head(self, branch='develop'):
        return git(self.origin, 'rev-parse', branch)


class ReadyTests(Repositories):
    def test_fast_forwards_to_origin(self):
        sha = self.push_from('Someone else’s fix')
        self.assertEqual(weekly_update.ready(self.job()), [])
        self.assertEqual(git(self.clone, 'rev-parse', 'HEAD'), sha)

    def test_carries_forward_data_commits_a_failed_run_left(self):
        data_commit(self.clone)
        self.assertEqual(weekly_update.ready(self.job()), [f'{DATA_SUBJECT}2026-12-07)'])

    def test_refuses_a_clone_that_is_not_ready(self):
        cases = {
            'not on develop': lambda: git(self.clone, 'switch', '--quiet', '-c', 'elsewhere'),
            'has uncommitted changes': lambda: (self.clone / 'VERSION').write_text('changed\n'),
            'not data updates': lambda: commit(self.clone, 'Local experiment'),
        }
        for expected, spoil in cases.items():
            with self.subTest(expected):
                self.setUp()
                spoil()
                with self.assertRaisesRegex(Stop, expected):
                    weekly_update.ready(self.job())

    def test_a_clone_that_diverged_from_origin_stops(self):
        self.push_from('Someone else’s fix')
        data_commit(self.clone)
        with self.assertRaisesRegex(Stop, 'diverged'):
            weekly_update.ready(self.job())

    def test_gives_up_when_origin_stays_unreachable(self):
        git(self.clone, 'remote', 'set-url', 'origin', str(self.dir / 'nowhere.git'))
        with self.assertRaisesRegex(Stop, 'could not reach GitHub') as raised:
            weekly_update.ready(self.job())
        self.assertEqual(weekly_update.time.sleep.call_count, 5)
        self.assertTrue(raised.exception.retry)  # a catch-up run tries again


class SinceReleaseTests(Repositories):
    def test_lists_subjects_and_bodies_since_the_newest_tag(self):
        data_commit(self.clone)
        commit(self.clone, 'Redesign the athlete page')
        tag, commits = weekly_update.since_release(self.job())
        self.assertEqual(tag, 'v0.1.0')
        self.assertEqual([s for s, _ in commits], ['Redesign the athlete page', f'{DATA_SUBJECT}2026-12-07)'])
        self.assertIn('Team fixtures: 3 new results.', commits[1][1])

    def test_a_failing_git_command_stops_the_run(self):
        with self.assertRaisesRegex(Stop, r'git rev-parse failed \(exit 128\)'):
            self.job().git('rev-parse', '--verify', 'no-such-branch')

    def test_a_command_out_of_time_stops_for_a_catch_up_run(self):
        with self.assertRaisesRegex(Stop, 'sleep did not finish within 1 s') as raised:
            self.job().run('sleep', '5', timeout=1)
        self.assertTrue(raised.exception.retry)

    def test_failing_git_network_commands_are_retried_and_others_are_not(self):
        job = self.job()
        git(self.clone, 'remote', 'set-url', 'origin', str(self.dir / 'nowhere.git'))
        with self.assertRaises(Stop) as pushed:
            job.git('push', '--quiet', 'origin', 'develop')
        with self.assertRaises(Stop) as local:
            job.git('rev-parse', '--verify', 'no-such-branch')
        self.assertEqual((pushed.exception.retry, local.exception.retry), (True, False))

    def test_every_log_line_says_when(self):
        job = self.job()
        job.git('rev-parse', 'HEAD')
        job.log('\nDone.')
        lines = Path(job.log_path).read_text().splitlines()
        self.assertRegex(lines[0], r'^\[\d\d:\d\d:\d\d\] \$ git rev-parse HEAD$')
        self.assertEqual(lines[-2], '')
        self.assertRegex(lines[-1], r'^\[\d\d:\d\d:\d\d\] Done\.$')

    def test_a_repository_without_releases_stops(self):
        git(self.clone, 'tag', '-d', 'v0.1.0')
        with self.assertRaisesRegex(Stop, 'no release tag'):
            weekly_update.since_release(self.job())


class SyncMainTests(Repositories):
    def test_fast_forwards_a_clean_develop(self):
        sha = self.push_from('New data')
        self.assertIsNone(weekly_update.sync_main(self.job()))
        self.assertEqual(git(self.main, 'rev-parse', 'HEAD'), sha)

    def test_leaves_an_up_to_date_or_ahead_develop_alone(self):
        self.assertIsNone(weekly_update.sync_main(self.job()))
        mine = commit(self.main, 'My own work')
        self.assertIsNone(weekly_update.sync_main(self.job()))
        self.assertEqual(git(self.main, 'rev-parse', 'HEAD'), mine)

    def test_reports_changes_it_must_not_overwrite(self):
        self.push_from('New data')
        (self.main / 'VERSION').write_text('editing\n')
        self.assertIn('uncommitted changes', weekly_update.sync_main(self.job()))
        git(self.main, 'checkout', '--', 'VERSION')
        commit(self.main, 'My own work')
        self.assertIn('diverged', weekly_update.sync_main(self.job()))

    def test_moves_develop_when_another_branch_is_checked_out(self):
        sha = self.push_from('New data')
        git(self.main, 'switch', '--quiet', '-c', 'feature')
        self.assertIsNone(weekly_update.sync_main(self.job()))
        self.assertEqual(git(self.main, 'rev-parse', 'develop'), sha)
        self.assertEqual(git(self.main, 'branch', '--show-current'), 'feature')

    def test_reports_a_develop_that_git_will_not_move(self):
        self.push_from('New data')
        git(self.main, 'switch', '--quiet', '-c', 'feature')
        git(self.main, 'worktree', 'add', '--quiet', str(self.dir / 'busy'), 'develop')
        self.assertIn('pull develop', weekly_update.sync_main(self.job()))


class RunTests(Repositories):
    """run(): every way a run can end."""

    def updates(self, code=0, commit_data=True, output=UPDATE_OUTPUT):
        def answer(job, args):
            if commit_data and '--commit' in args:
                data_commit(job.clone)
            return code, output
        Job.answers['scripts/update.py'] = answer

    def checks(self, code=0, spoil=False):
        def answer(job, args):
            (job.clone / 'dist').mkdir(exist_ok=True)
            (job.clone / 'dist/provenance.json').write_text(json.dumps({'dataset_sha256': 'a' * 64}))
            if spoil:
                (job.clone / 'VERSION').write_text('rebuilt\n')
            return code, 'All checks passed.'
        Job.answers['scripts/check_all.sh'] = answer

    def releases(self, tag=True):
        def answer(job, args):
            (job.clone / 'VERSION').write_text('0.1.1\n')
            git(job.clone, 'commit', '--quiet', '-am', 'Release 0.1.1')
            if tag:
                git(job.clone, 'tag', '--annotate', 'v0.1.1', '-m', 'Release 0.1.1')
            return 0, ''
        Job.answers['scripts/release.py'] = answer

    def publish_runs(self, started=True, passed=True):
        Job.answers['gh list'] = lambda job, args: (0, json.dumps(
            [{'databaseId': 41, 'headSha': 'f' * 40}] + ([{'databaseId': 42, 'headSha': git(job.clone, 'rev-parse', 'HEAD')}]
                                                         if started else [])))
        Job.answers['gh watch'] = lambda job, args: (0 if passed else 1, '')

    def run_job(self, **options):
        job = self.job(**options)
        status = {}
        return weekly_update.run(job, status), status, job

    def test_nothing_new(self):
        self.updates(commit_data=False, output='Nothing new to apply.\n')
        message, status, job = self.run_job()
        self.assertEqual(message, 'Nothing new on pofepa.gr.')
        self.assertEqual(status['outcome'], 'nothing new')
        self.assertNotIn('scripts/check_all.sh', [c[1] for c in job.commands])

    def test_data_updates_alone_are_checked_pushed_and_published(self):
        self.updates()
        self.checks()
        self.releases()
        self.publish_runs()
        with mock.patch.object(weekly_update.urllib.request, 'urlopen', side_effect=site('0.1.1')) as opened:
            message, status, job = self.run_job()
        self.assertEqual(message, 'Published 0.1.1: 3 new results.')
        self.assertEqual(status['outcome'], 'published')
        self.assertEqual(status['held'], ['2026-2027 · Δ-Ε-ΣΤ'])
        head = git(self.clone, 'rev-parse', 'HEAD')
        self.assertEqual(self.origin_head('develop'), head)
        self.assertEqual(self.origin_head('main'), head)
        self.assertEqual(git(self.origin, 'rev-parse', 'v0.1.1^{commit}'), head)
        self.assertIn('?v=0.1.1', opened.call_args[0][0])
        update_call = next(c for c in job.commands if c[1] == 'scripts/update.py')
        self.assertEqual(update_call[-1], '--commit')
        self.assertIn(str(self.main / 'capture'), update_call)

    def test_other_unreleased_work_is_pushed_but_not_published(self):
        self.push_from('Redesign the athlete page')
        self.updates()
        self.checks()
        message, status, _ = self.run_job()
        self.assertIn('Pushed to develop, not published', message)
        self.assertIn('Redesign the athlete page', message)
        self.assertEqual(status['outcome'], 'pushed to develop; release held')
        self.assertEqual(self.origin_head(), git(self.clone, 'rev-parse', 'HEAD'))
        self.assertNotEqual(self.origin_head('main'), self.origin_head())

    def test_no_push_applies_and_checks_only(self):
        before = self.origin_head()
        self.updates()
        self.checks()
        message, status, job = self.run_job(no_push=True)
        self.assertIn('not pushed (--no-push). Would publish: only data updates since the last release.', message)
        self.assertIn('scripts/data_guard.py', [c[1] for c in job.commands])  # a trial reaches the final check too
        self.assertEqual(status['outcome'], 'checked, not pushed')
        self.assertEqual(self.origin_head(), before)

    def test_preview_keeps_all_edits_tags_and_remote_tracking_refs(self):
        commit(self.clone, 'Release 0.1.1', 'README.md', 'original')
        git(self.clone, 'tag', 'v0.1.1')
        (self.clone / 'README.md').write_text('staged')
        git(self.clone, 'add', 'README.md')
        (self.clone / 'README.md').write_text('unstaged')
        (self.clone / 'private').write_text('preserved')
        self.push_from('Diverging remote')
        self.updates(commit_data=False, output='Nothing new to apply.\n')
        def state():
            return (git(self.clone, 'show-ref'), git(self.clone, 'diff'), git(self.clone, 'diff', '--cached'),
                    (self.clone / 'private').read_text())
        before = state()
        self.run_job(dry_run=True)
        self.assertEqual(state(), before)

    def test_wrong_checkout_or_remote_is_rejected(self):
        with self.assertRaisesRegex(Stop, 'separate'):
            weekly_update.configure_clone(self.main, self.main)
        git(self.clone, 'remote', 'set-url', '--push', 'origin', 'wrong')
        with self.assertRaisesRegex(Stop, 'remote'):
            self.run_job()

    def test_dry_run_reports_without_applying(self):
        before = self.origin_head()
        self.updates(code=3, commit_data=False)
        message, _, job = self.run_job(dry_run=True)
        self.assertEqual(message, 'Dry run: something new to apply; 3 new results. '
                                  'Would publish: only data updates since the last release.')
        self.assertEqual(next(c for c in job.commands if c[1] == 'scripts/update.py')[-1], '--check')
        self.assertEqual(self.origin_head(), before)
        self.assertTrue(job.log_path.name.endswith('-dry-run.log'))

    def test_dry_run_with_nothing_new(self):
        self.updates(code=0, commit_data=False, output='Nothing new to apply.\n')
        message, _, _ = self.run_job(dry_run=True)
        self.assertEqual(message, 'Dry run: nothing new. Would not publish: nothing since the last release.')

    def test_an_update_that_stops_names_its_last_line(self):
        self.updates(code=1, commit_data=False, output='Checked 96 sources.\n\nStopped: the ranking index could not be fetched\n')
        with self.assertRaisesRegex(Stop, 'update.py stopped: Stopped: the ranking index') as raised:
            self.run_job()
        self.assertTrue(raised.exception.retry)  # pofepa.gr may answer later
        self.updates(code=1, commit_data=False, output='')
        with self.assertRaisesRegex(Stop, 'update.py stopped: exit 1'):
            self.run_job()
        self.updates(code=1, commit_data=False, output='Stopped: The unit tests fail with the updated data\n'
                                                       '<sys>:0: DeprecationWarning: builtin type swigvarlink\n')
        with self.assertRaisesRegex(Stop, 'update.py stopped: Stopped: The unit tests fail') as raised:
            self.run_job()
        self.assertFalse(raised.exception.retry)  # waits for a person

    def test_failing_or_untidy_checks_push_nothing(self):
        before = self.origin_head()
        self.updates()
        self.checks(code=1)
        with self.assertRaisesRegex(Stop, 'check_all.sh failed'):
            self.run_job()
        self.assertEqual(self.origin_head(), before)
        self.setUp()
        before = self.origin_head()
        self.updates()
        self.checks(spoil=True)
        with self.assertRaisesRegex(Stop, 'left tracked files changed'):
            self.run_job()
        self.assertEqual(self.origin_head(), before)

    def test_publish_problems_stop_the_run_after_the_push(self):
        cases = [
            ('no Publish run started', dict(started=False), site('0.1.1')),
            ('Publish run failed: https://github.com/thanospolimeridis/pofepa-stats/actions/runs/42',
             dict(passed=False), site('0.1.1')),
            ('the site does not show it yet', {}, site('0.1.0')),
        ]
        for expected, runs, response in cases:
            with self.subTest(expected):
                self.setUp()
                self.updates()
                self.checks()
                self.releases()
                self.publish_runs(**runs)
                status = {}
                with mock.patch.object(weekly_update.urllib.request, 'urlopen', side_effect=response), \
                        self.assertRaisesRegex(Stop, expected):
                    weekly_update.run(self.job(), status)
                self.assertEqual(status['version'], '0.1.1')
                self.assertEqual(status['outcome'], 'publish problem')
                self.assertEqual(self.origin_head('main'), git(self.clone, 'rev-parse', 'HEAD'))

    def test_an_unreadable_site_is_retried_then_reported(self):
        self.updates()
        self.checks()
        self.releases()
        self.publish_runs()
        with mock.patch.object(weekly_update.urllib.request, 'urlopen', side_effect=OSError('timed out')), \
                self.assertRaisesRegex(Stop, 'does not show it yet'):
            weekly_update.run(self.job(), {})
        log = next((self.dir / 'logs').glob('*.log')).read_text()
        self.assertEqual(log.count('Reading the live catalog: timed out'), 10)

    def test_a_release_that_is_not_tagged_is_not_pushed(self):
        self.updates()
        self.checks()
        self.releases(tag=False)
        with self.assertRaisesRegex(Stop, 'release 0.1.1 is not tagged at HEAD'):
            weekly_update.run(self.job(), {})
        self.assertNotEqual(self.origin_head('main'), git(self.clone, 'rev-parse', 'HEAD'))


class RecoveryTests(RunTests):
    """A run after one that failed part-way picks up where it stopped."""

    def test_a_release_whose_push_failed_is_resumed_without_recutting(self):
        self.updates()
        self.checks()
        self.releases()
        self.publish_runs()
        with mock.patch.object(weekly_update, 'push_release', side_effect=Stop('push failed')):
            with self.assertRaisesRegex(Stop, 'push failed'):
                self.run_job()
        head = git(self.clone, 'rev-parse', 'HEAD')
        self.updates(commit_data=False, output='Nothing new to apply.\n')
        with mock.patch.object(weekly_update.urllib.request, 'urlopen', side_effect=site('0.1.1')):
            _, status, job = self.run_job()
        self.assertEqual(status['recovered'], '0.1.1')
        self.assertEqual(self.origin_head('main'), head)
        self.assertFalse(weekly_update.publish_record(job).exists())
        self.assertNotIn('scripts/release.py', [c[1] for c in job.commands])

    def test_deploy_failure_retries_only_the_matching_failed_run_once(self):
        self.updates()
        self.checks()
        self.releases()
        self.publish_runs(passed=False)
        with self.assertRaisesRegex(Stop, 'Publish run failed'):
            self.run_job()
        head = self.origin_head('main')
        Job.answers['gh list'] = lambda *_: (0, json.dumps([dict(headSha=head, databaseId=42, conclusion='failure')]))
        Job.answers['gh rerun'] = lambda *_: (0, '')
        with self.assertRaisesRegex(Stop, 'Publish run failed'):
            self.run_job()
        with self.assertRaisesRegex(Stop, 'failed again'):
            self.run_job()
        self.assertEqual(self.origin_head('main'), head)

    def test_a_release_already_on_github_is_not_dropped(self):
        data_commit(self.clone)
        git(self.clone, 'push', '--quiet', 'origin', 'develop')
        (self.clone / 'VERSION').write_text('0.1.1\n')
        git(self.clone, 'commit', '--quiet', '-am', 'Release 0.1.1')
        git(self.clone, 'tag', '--annotate', 'v0.1.1', '-m', 'Release 0.1.1')
        git(self.clone, 'push', '--quiet', 'origin', 'v0.1.1')
        with self.assertRaisesRegex(Stop, 'not data updates'):
            self.run_job()

    def test_data_a_failed_publish_left_on_develop_is_published_by_a_quiet_run(self):
        self.checks()
        data_commit(self.clone)
        git(self.clone, 'push', '--quiet', 'origin', 'develop')
        self.updates(commit_data=False, output='Nothing new to apply.\n')
        self.releases()
        self.publish_runs()
        with mock.patch.object(weekly_update.urllib.request, 'urlopen', side_effect=site('0.1.1')):
            message, status, job = self.run_job()
        self.assertEqual(message, 'Published 0.1.1: data an earlier run could not publish.')
        self.assertIn('scripts/check_all.sh', [c[1] for c in job.commands])  # gate an unpublished update too

    def test_a_quiet_run_says_what_keeps_data_unpublished(self):
        data_commit(self.clone, body=UPDATE_OUTPUT + '\nRemoved:\n  - source https://www.pofepa.gr/x.html\n')
        git(self.clone, 'push', '--quiet', 'origin', 'develop')
        self.updates(commit_data=False, output='Nothing new to apply.\n')
        message, status, _ = self.run_job()
        self.assertTrue(message.startswith('Nothing new on pofepa.gr. Data on develop is not yet published: the update loses or rewrites'))

    def test_removed_records_are_pushed_but_not_published(self):
        def answer(job, args):
            data_commit(job.clone, body=UPDATE_OUTPUT + '\nRemoved:\n  - 3 fixture(s) of Α1\n')
            return 0, UPDATE_OUTPUT
        Job.answers['scripts/update.py'] = answer
        self.checks()
        message, status, _ = self.run_job()
        self.assertIn('Pushed to develop, not published: the update loses or rewrites published data, or changes a '
                      'closed period (3 fixture(s) of Α1)', message)
        self.assertEqual(self.origin_head('main'), git(self.origin, 'rev-parse', 'v0.1.0'))

    def test_the_final_check_has_the_last_word_before_publishing(self):
        refusals = {
            'found published data lost or rewritten, or a closed period changed (lost or rewritten: 2 result(s) gone':
                lambda job, args: (1, 'Compared with v0.1.0, ...\n  - lost or rewritten: 2 result(s) gone or changed: x\n'),
            'failed (no catalog)': lambda job, args: (2, ''),
        }
        for reason, answer in refusals.items():
            with self.subTest(reason):
                Job.answers['scripts/data_guard.py'] = answer
                self.updates()
                self.checks()
                message, status, job = self.run_job()
                self.assertIn('Pushed to develop, not published: the final check against v0.1.0 ', message)
                self.assertIn(reason if 'failed' not in reason else 'failed', message)
                self.assertEqual(self.origin_head(), git(self.clone, 'rev-parse', 'HEAD'))  # develop is pushed
                self.assertEqual(self.origin_head('main'), git(self.origin, 'rev-parse', 'v0.1.0'))  # main is not
                self.assertEqual(git(self.clone, 'tag', '--list', 'v0.1.1'), '')  # and no release was cut
                guard = next(c for c in job.commands if c[1] == 'scripts/data_guard.py')
                self.assertEqual(guard[2:], ['--against', 'v0.1.0'])

    def test_a_final_check_that_cannot_run_publishes_nothing(self):
        def broken(job, args):
            raise OSError('no python')
        Job.answers['scripts/data_guard.py'] = broken
        self.updates()
        self.checks()
        message, _, _ = self.run_job()
        self.assertIn('not published: the final check against v0.1.0 could not run (no python)', message)
        self.assertEqual(self.origin_head('main'), git(self.origin, 'rev-parse', 'v0.1.0'))

    def test_data_changes_without_a_receipt_are_preserved(self):
        (self.clone / 'README.md').write_text('figures from a stopped update\n')
        git(self.clone, 'add', 'README.md')
        git(self.clone, 'commit', '--quiet', '-m', 'Add README')
        git(self.clone, 'push', '--quiet', 'origin', 'develop')
        (self.clone / 'README.md').write_text('half-written figures\n')
        self.updates(commit_data=False, output='Nothing new to apply.\n')
        with self.assertRaisesRegex(Stop, 'preserved for inspection'):
            self.run_job()
        self.assertEqual((self.clone / 'README.md').read_text(), 'half-written figures\n')

    def test_an_update_past_its_tests_is_left_for_update_py_to_finish(self):
        (self.clone / 'README.md').write_text('committed\n')
        git(self.clone, 'add', 'README.md')
        git(self.clone, 'commit', '--quiet', '-m', 'Add README')
        (self.clone / 'README.md').write_text('updated figures\n')
        (self.clone / '.update').mkdir()
        (self.clone / '.update' / 'applied.json').write_text('{}')
        (self.clone / '.git/info/exclude').write_text('.update/\n')
        weekly_update.tidy(self.job())
        self.assertEqual((self.clone / 'README.md').read_text(), 'updated figures\n')

    def test_other_uncommitted_changes_stop_the_run(self):
        (self.clone / 'VERSION').write_text('edited by hand\n')
        with self.assertRaisesRegex(Stop, 'uncommitted changes besides data: VERSION'):
            self.run_job()

    def test_a_newer_version_of_the_job_restarts_the_run(self):
        with mock.patch.object(weekly_update, 'SCRIPT_BYTES', b'an older version'), \
                mock.patch.dict(os.environ, {weekly_update.RESTARTED: ''}):  # not left over from a job running these tests
            with self.assertRaises(weekly_update.Restart):
                weekly_update.ready(self.job())
            with mock.patch.dict(os.environ, {weekly_update.RESTARTED: '1'}):
                weekly_update.ready(self.job())  # already restarted once: go on

    def test_commands_the_job_runs_do_not_inherit_its_restart_marker(self):
        with mock.patch.dict(os.environ, {weekly_update.RESTARTED: '1'}):
            self.assertNotIn(weekly_update.RESTARTED, self.job().env)

    def test_the_restart_runs_the_new_script_in_place(self):
        args = argparse.Namespace(main=self.main, dry_run=False, no_push=False, cache=None)
        with mock.patch.object(weekly_update, 'ROOT', self.clone), mock.patch.object(weekly_update, 'Run', Job), \
                mock.patch.object(weekly_update, 'run', side_effect=weekly_update.Restart), \
                mock.patch.object(weekly_update.os, 'execve') as execve, \
                mock.patch.object(weekly_update, 'keep_awake'):
            weekly_update.main_entry(args)
        program, argv, env = execve.call_args[0]
        self.assertEqual(argv[1], str(weekly_update.SCRIPT))
        self.assertEqual(env[weekly_update.RESTARTED], '1')


    def test_the_run_keeps_the_mac_awake_while_it_lasts(self):
        args = argparse.Namespace(main=self.main, dry_run=False, no_push=False, cache=None)
        with mock.patch.object(weekly_update, 'ROOT', self.clone), mock.patch.object(weekly_update, 'Run', Job), \
                mock.patch.object(weekly_update, 'run', return_value='Nothing new on pofepa.gr.'), \
                mock.patch.object(weekly_update, 'sync_main', return_value=None), \
                mock.patch.object(weekly_update, 'notify'), \
                mock.patch.object(weekly_update.subprocess, 'Popen') as popen:
            weekly_update.main_entry(args)
        self.assertEqual(popen.call_args[0][0], [weekly_update.CAFFEINATE, '-i', '-s', '-w', str(os.getpid())])

    def test_a_restarted_run_takes_the_assertion_too_and_a_missing_caffeinate_is_no_problem(self):
        # The version a fast-forward replaced may predate keep_awake.
        with mock.patch.object(weekly_update.subprocess, 'Popen') as popen, \
                mock.patch.dict(os.environ, {weekly_update.RESTARTED: '1'}):
            weekly_update.keep_awake()
        popen.assert_called_once()
        with mock.patch.object(weekly_update.subprocess, 'Popen', side_effect=FileNotFoundError):
            self.assertIsNone(weekly_update.keep_awake())

class LiveSiteTests(Repositories):
    """live_problem(): does the site show the release that main holds?"""

    def problem(self, **urlopen):
        with mock.patch.object(weekly_update.urllib.request, 'urlopen', **urlopen):
            return LIVE_PROBLEM(self.job())

    def test_a_site_showing_the_release_on_main_is_fine(self):
        self.assertIsNone(self.problem(side_effect=site('0.1.0')))

    def test_a_site_behind_main_is_named(self):
        self.assertEqual(self.problem(side_effect=site('0.0.9')), 'the live site shows 0.0.9, but main is at 0.1.0')

    def test_an_unreadable_site_is_said_not_raised(self):
        self.assertIn('could not read the live site', self.problem(side_effect=OSError('timed out')))


class MainEntryTests(Repositories):
    """main_entry(): the lock, the record of the run, the notification and the log folder."""

    def setUp(self):
        super().setUp()
        for patch in (mock.patch.object(weekly_update, 'ROOT', self.clone),
                      mock.patch.object(weekly_update, 'Run', Job)):
            patch.start()
            self.addCleanup(patch.stop)

    def enter(self, **options):
        args = argparse.Namespace(**{'main': self.main, 'dry_run': False, 'no_push': False, 'cache': None, **options})
        with mock.patch.object(weekly_update, 'open', create=True, side_effect=self.track(open)):
            code = weekly_update.main_entry(args)
        target = 'last-preview.json' if args.dry_run else 'last-run.json'
        return code, json.loads((self.dir / 'logs' / target).read_text())

    def track(self, opener):
        def tracked(*args, **kwargs):
            stream = opener(*args, **kwargs)
            self.addCleanup(stream.close)
            return stream
        return tracked

    def test_a_quiet_week_is_recorded_and_announced(self):
        Job.answers['scripts/update.py'] = lambda job, args: (0, 'Nothing new to apply.\n')
        code, status = self.enter()
        self.assertEqual(code, 0)
        self.assertEqual(status['outcome'], 'nothing new')
        self.assertEqual(status['message'], 'Nothing new on pofepa.gr.')
        self.assertEqual(status['exit'], 0)
        weekly_update.notify.assert_called_once_with('POFEPA Stats update', 'Nothing new on pofepa.gr.')

    def test_a_stopped_run_exits_one_and_leaves_the_checkout_untouched(self):
        sha = git(self.main, 'rev-parse', 'HEAD')
        self.push_from('New data')
        commit(self.clone, 'Local experiment')
        git(self.clone, 'reset', '--quiet', '--soft', 'HEAD~1')  # an uncommitted change stops ready()
        code, status = self.enter()
        self.assertEqual(code, 1)
        self.assertEqual(status['outcome'], 'stopped')
        self.assertTrue(status['message'].startswith('Needs a look: the job clone'))
        self.assertEqual(git(self.main, 'rev-parse', 'HEAD'), sha)

    def test_an_unexpected_error_exits_two_with_its_traceback_in_the_log(self):
        def broken(job, args):
            raise KeyError('surprise')
        Job.answers['scripts/update.py'] = broken
        code, status = self.enter()
        self.assertEqual(code, 2)
        self.assertEqual(status['outcome'], 'failed')
        self.assertEqual(status['message'], "Failed: KeyError: 'surprise' A catch-up run tries again.")
        self.assertTrue(status['retry'])
        self.assertIn('Traceback', Path(status['log']).read_text())

    def test_held_documents_and_checkout_problems_join_the_message(self):
        Job.answers['scripts/update.py'] = lambda job, args: (0, UPDATE_OUTPUT)
        self.push_from('New data')
        commit(self.main, 'My own work')
        code, status = self.enter()
        self.assertEqual(code, 0)
        self.assertIn('Also: develop in', status['message'])
        self.assertIn('has diverged from origin', status['message'])
        self.assertTrue(status['message'].endswith('Held for a person: 1 (2026-2027 · Δ-Ε-ΣΤ).'))

    def test_a_failing_sync_is_reported_not_raised(self):
        Job.answers['scripts/update.py'] = lambda job, args: (0, 'Nothing new to apply.\n')
        with mock.patch.object(weekly_update, 'sync_main', side_effect=OSError('disk full')):
            code, status = self.enter()
        self.assertEqual(code, 0)
        self.assertIn(f'Also: could not update {self.main}: disk full.', status['message'])

    def test_a_dry_run_leaves_the_checkout_alone(self):
        self.push_from('New data')
        self.record(datetime.now())
        original = (self.dir / 'logs/last-run.json').read_bytes()
        before = git(self.main, 'rev-parse', 'HEAD')
        Job.answers['scripts/update.py'] = lambda job, args: (0, 'Nothing new to apply.\n')
        code, status = self.enter(dry_run=True)
        self.assertEqual(code, 0)
        self.assertTrue(status['dry_run'])
        self.assertEqual((self.dir / 'logs/last-run.json').read_bytes(), original)
        self.assertEqual(git(self.clone, 'rev-parse', 'HEAD'), before)
        self.assertEqual(git(self.main, 'rev-parse', 'HEAD'), before)

    def test_only_the_newest_logs_are_kept(self):
        logs = self.dir / 'logs'
        logs.mkdir()
        for n in range(30):
            (logs / f'2026-01-{n + 1:02d}-0800.log').write_text('old\n')
        Job.answers['scripts/update.py'] = lambda job, args: (0, 'Nothing new to apply.\n')
        self.enter()
        kept = sorted(p.name for p in logs.glob('*.log'))
        self.assertEqual(len(kept), weekly_update.KEEP_LOGS)
        self.assertNotIn('2026-01-01-0800.log', kept)

    def test_sources_that_could_not_be_fetched_join_the_message(self):
        timed_out = '  Could not fetch https://www.pofepa.gr/uploads/rl_11_2026.xlsx: https://www.pofepa.gr/uploads/rl_11_2026.xlsx: The read operation timed out\n'
        gone = '  Could not fetch https://www.pofepa.gr/gone.html: https://www.pofepa.gr/gone.html: HTTP Error 404: Not Found\n'
        Job.answers['scripts/update.py'] = lambda job, args: (0, timed_out + gone + 'Nothing new to apply.\n')
        code, status = self.enter()
        self.assertEqual(code, 0)
        self.assertEqual(status['message'], 'Nothing new on pofepa.gr. Could not fetch: 2 (rl_11_2026.xlsx; gone.html). '
                                            'A catch-up run tries again.')
        self.assertEqual(status['unfetched'], ['https://www.pofepa.gr/uploads/rl_11_2026.xlsx', 'https://www.pofepa.gr/gone.html'])
        self.assertTrue(status['retry'])
        Job.answers['scripts/update.py'] = lambda job, args: (0, gone + 'Nothing new to apply.\n')
        code, status = self.enter()
        self.assertEqual(status['message'], 'Nothing new on pofepa.gr. Could not fetch: 1 (gone.html).')
        self.assertFalse(status['retry'])  # a missing page will not come back by trying again

    def test_a_page_the_parser_does_not_read_in_full_joins_the_message(self):
        line = ('  Not read: 2026-2027 · ΑΝΑΤΟΛΙΚΗ ΜΑΚΕΔΟΝΙΑ prints 15 result(s) the parser does not read '
                '(https://www.pofepa.gr/2026-27-a-mak-d.html)\n')
        Job.answers['scripts/update.py'] = lambda job, args: (0, line + 'Nothing new to apply.\n')
        code, status = self.enter()
        self.assertEqual(code, 0)
        self.assertEqual(status['message'], 'Nothing new on pofepa.gr. Needs a parser fix, results are missing: 1 page(s) '
                                            '(2026-2027 · ΑΝΑΤΟΛΙΚΗ ΜΑΚΕΔΟΝΙΑ prints 15 result(s)).')

    def record(self, started, **fields):
        (self.dir / 'logs').mkdir(exist_ok=True)
        status = {'started': started.isoformat(timespec='seconds'), 'dry_run': False, 'retry': False, **fields}
        (self.dir / 'logs/last-run.json').write_text(json.dumps(status))

    def test_a_catch_up_run_does_nothing_once_the_week_has_succeeded(self):
        self.record(datetime.now())
        before = (self.dir / 'logs/last-run.json').read_text()
        args = argparse.Namespace(main=self.main, dry_run=False, no_push=False, cache=None, scheduled=True)
        self.assertEqual(weekly_update.main_entry(args), 0)
        self.assertEqual((self.dir / 'logs/last-run.json').read_text(), before)
        self.assertEqual(list((self.dir / 'logs').glob('*.log')), [])
        weekly_update.notify.assert_not_called()

    def test_a_catch_up_run_goes_ahead_when_there_is_something_to_try_again(self):
        Job.answers['scripts/update.py'] = lambda job, args: (0, 'Nothing new to apply.\n')
        for fields in ({'retry': True}, {'dry_run': True}, {'retry': None}):
            with self.subTest(fields):
                self.record(datetime.now(), **fields)
                code, status = self.enter(scheduled=True)
                self.assertEqual(status['message'], 'Nothing new on pofepa.gr.')
                self.assertIs(status['retry'], False)

    def test_the_week_starts_on_monday(self):
        monday = datetime(2026, 12, 14, 8, 0)
        for started, done in ((monday, True), (monday - timedelta(minutes=481), False), (monday + timedelta(days=1), True)):
            with self.subTest(started):
                self.record(started)
                self.assertEqual(weekly_update.done_this_week(monday + timedelta(days=1, hours=11)), done)
        (self.dir / 'logs/last-run.json').write_text('not json')
        self.assertFalse(weekly_update.done_this_week())

    def hold_lock(self, started):
        (self.dir / 'logs').mkdir(exist_ok=True)
        holder = open(self.dir / 'logs' / '.lock', 'w')
        self.addCleanup(holder.close)
        holder.write(json.dumps({'pid': 4242, 'started': started.isoformat(timespec='seconds')}))
        holder.flush()
        weekly_update.fcntl.flock(holder, weekly_update.fcntl.LOCK_EX)
        args = argparse.Namespace(main=self.main, dry_run=False, no_push=False, cache=None)
        with mock.patch.object(weekly_update, 'open', create=True, side_effect=self.track(open)):
            return weekly_update.main_entry(args)

    def test_a_run_that_holds_the_lock_for_hours_is_reported(self):
        self.assertEqual(self.hold_lock(datetime.now() - timedelta(hours=4)), 1)
        text = weekly_update.notify.call_args[0][1]
        self.assertIn('is still running', text)
        self.assertIn('process 4242', text)
        self.assertFalse((self.dir / 'logs/last-run.json').exists())

    def test_a_run_that_started_recently_is_left_to_finish(self):
        self.assertEqual(self.hold_lock(datetime.now() - timedelta(minutes=30)), 0)
        weekly_update.notify.assert_not_called()

    def test_the_lock_names_the_run_that_holds_it(self):
        Job.answers['scripts/update.py'] = lambda job, args: (0, 'Nothing new to apply.\n')
        self.enter()
        holder = json.loads((self.dir / 'logs/.lock').read_text())
        self.assertEqual(holder['pid'], os.getpid())
        self.assertLess(datetime.now() - datetime.fromisoformat(holder['started']), timedelta(minutes=5))

    def test_a_second_run_waits_for_the_first(self):
        (self.dir / 'logs').mkdir()
        holder = open(self.dir / 'logs' / '.lock', 'w')
        self.addCleanup(holder.close)
        weekly_update.fcntl.flock(holder, weekly_update.fcntl.LOCK_EX)
        args = argparse.Namespace(main=self.main, dry_run=False, no_push=False, cache=None)
        with mock.patch.object(weekly_update, 'open', create=True, side_effect=self.track(open)):
            self.assertEqual(weekly_update.main_entry(args), 0)
        self.assertFalse((self.dir / 'logs/last-run.json').exists())
        weekly_update.notify.assert_not_called()


class InstallTests(unittest.TestCase):
    """--install and --uninstall, with launchctl and git replaced."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp()).resolve()
        self.addCleanup(shutil.rmtree, self.dir)
        self.main = self.dir / 'pofepa-stats'
        (self.main / '.venv/bin').mkdir(parents=True)
        (self.main / '.venv/bin/python').touch()
        self.plist = self.dir / 'LaunchAgents' / 'job.plist'
        self.calls = []
        for patch in (mock.patch.object(weekly_update, 'configure_clone'),
                      mock.patch.object(weekly_update, 'ROOT', self.main),
                      mock.patch.object(weekly_update, 'LOGS', self.dir / 'logs'),
                      mock.patch.object(weekly_update, 'PLIST', self.plist),
                      mock.patch.object(weekly_update.subprocess, 'run', side_effect=self.subprocess)):
            patch.start()
            self.addCleanup(patch.stop)

    def subprocess(self, args, **kwargs):
        self.calls.append(args)
        if args[:2] == ['git', 'clone']:
            (Path(args[-1]) / 'scripts').mkdir(parents=True)
            (Path(args[-1]) / 'scripts/weekly_update.py').touch()
        output = {'rev-parse': 'develop\n', 'status': ''}.get(args[1], 'git@example.invalid:pofepa-stats.git\n')
        return subprocess.CompletedProcess(args, 0, output, '')

    def install(self, **options):
        args = argparse.Namespace(clone=options.get('clone'), hour=options.get('hour', 8), minute=options.get('minute', 0))
        with mock.patch('sys.stdout', new_callable=io.StringIO) as out:
            weekly_update.install(args)
        return out.getvalue()

    def test_install_clones_the_job_and_schedules_it(self):
        out = self.install(hour=7, minute=30)
        clone = self.dir / weekly_update.CLONE_NAME
        self.assertIn(['git', 'clone', '--quiet', '--branch', 'develop', 'git@example.invalid:pofepa-stats.git', str(clone)],
                      self.calls)
        job = plistlib.loads(self.plist.read_bytes())
        self.assertEqual(job['ProgramArguments'],
                         [str(self.main / '.venv/bin/python'), str(clone / 'scripts/weekly_update.py'), '--main', str(self.main),
                          '--scheduled'])
        self.assertEqual(job['StartCalendarInterval'][0], {'Weekday': 1, 'Hour': 7, 'Minute': 30})
        self.assertEqual([c[:2] for c in self.calls[-2:]], [['launchctl', 'bootout'], ['launchctl', 'bootstrap']])
        self.assertIn('Scheduled every Monday at 07:30, with catch-up runs Monday 13:00, Monday 19:00, Tuesday 08:00', out)
        self.assertTrue((self.dir / 'logs').is_dir())

    def test_install_reuses_an_existing_clone(self):
        clone = self.dir / 'elsewhere'
        (clone / 'scripts').mkdir(parents=True)
        (clone / 'scripts/weekly_update.py').touch()
        self.install(clone=clone)
        self.assertFalse(any(c[:2] == ['git', 'clone'] for c in self.calls))
        self.assertIn(['git', 'merge', '--ff-only', '--quiet', 'origin/develop'], self.calls)

    def test_install_refuses_without_the_venv_or_the_script(self):
        empty = self.dir / 'empty-clone'
        empty.mkdir()
        with self.assertRaisesRegex(SystemExit, 'has no scripts/weekly_update.py'):
            self.install(clone=empty)
        (self.main / '.venv/bin/python').unlink()
        with self.assertRaisesRegex(SystemExit, 'virtual environment'):
            self.install()
        self.assertFalse(self.plist.exists())

    def test_uninstall_removes_the_schedule_and_keeps_the_logs(self):
        self.plist.parent.mkdir()
        self.plist.write_text('plist')
        with mock.patch('sys.stdout', new_callable=io.StringIO) as out:
            weekly_update.uninstall()
            weekly_update.uninstall()  # twice is harmless
        self.assertFalse(self.plist.exists())
        self.assertEqual(self.calls[0][:2], ['launchctl', 'bootout'])
        self.assertIn('were left in place', out.getvalue())

    def test_notify_hands_the_text_to_osascript_as_arguments(self):
        weekly_update.notify('Title', 'x' * 300)
        args = self.calls[-1]
        self.assertEqual(args[0], 'osascript')
        self.assertEqual(args[-2:], ['x' * 230, 'Title'])


class InstallCloneTests(Repositories):
    """--install with an existing job clone, in real repositories; launchctl replaced."""

    def setUp(self):
        super().setUp()
        (self.main / '.venv/bin').mkdir(parents=True)
        (self.main / '.venv/bin/python').touch()
        (self.clone / 'scripts').mkdir(exist_ok=True)
        run = subprocess.run
        for patch in (mock.patch.object(weekly_update, 'ROOT', self.main),
                      mock.patch.object(weekly_update.subprocess, 'run',
                                        side_effect=lambda args, **kw: subprocess.CompletedProcess(args, 0, '', '')
                                        if args[0] == 'launchctl' else run(args, **kw))):
            patch.start()
            self.addCleanup(patch.stop)

    def install(self):
        weekly_update.install(argparse.Namespace(clone=self.clone, hour=8, minute=0))

    def test_an_existing_clone_is_brought_up_to_date(self):
        head = self.push_from('New job code')
        (self.clone / 'scripts/weekly_update.py').touch()
        self.install()
        self.assertEqual(git(self.clone, 'rev-parse', 'HEAD'), head)
        self.assertTrue(weekly_update.PLIST.exists())

    def test_a_clone_that_cannot_be_fast_forwarded_is_left_alone(self):
        (self.clone / 'scripts/weekly_update.py').touch()
        cases = {
            'not develop': lambda: git(self.clone, 'checkout', '--quiet', '-b', 'trial'),
            'has uncommitted changes': lambda: (self.clone / 'VERSION').write_text('9.9.9\n'),
            'has commits origin/develop lacks': lambda: (commit(self.clone, 'Local only'), self.push_from('Elsewhere')),
        }
        for message, setup in cases.items():
            with self.subTest(message):
                before = git(self.clone, 'rev-parse', 'HEAD')
                setup()
                with self.assertRaisesRegex(SystemExit, {'not develop': 'is on trial'}.get(message, message)):
                    self.install()
                self.assertFalse(weekly_update.PLIST.exists())
                git(self.clone, 'checkout', '--quiet', '--force', 'develop')
                git(self.clone, 'reset', '--quiet', '--hard', before)


class CommandLineTests(unittest.TestCase):
    def dispatch(self, *argv):
        with mock.patch.object(sys, 'argv', ['weekly_update.py', *argv]), \
                mock.patch.object(weekly_update, 'install') as install, \
                mock.patch.object(weekly_update, 'uninstall') as uninstall, \
                mock.patch.object(weekly_update, 'main_entry', return_value=5) as entry:
            code = weekly_update.main()
        return code, install, uninstall, entry

    def test_options_choose_what_runs(self):
        code, install, _, entry = self.dispatch('--install', '--hour', '6')
        self.assertEqual((code, install.call_args[0][0].hour), (0, 6))
        entry.assert_not_called()
        code, _, uninstall, _ = self.dispatch('--uninstall')
        self.assertEqual(code, 0)
        uninstall.assert_called_once_with()
        code, _, _, entry = self.dispatch('--dry-run', '--cache', '/tmp/capture')
        self.assertEqual(code, 5)
        self.assertTrue(entry.call_args[0][0].dry_run)
        self.assertEqual(entry.call_args[0][0].cache, Path('/tmp/capture'))


if __name__ == '__main__':
    unittest.main()
