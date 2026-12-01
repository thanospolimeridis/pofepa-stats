#!/usr/bin/env python3
"""The weekly data update: check pofepa.gr, apply what changed, and publish it.

    python3 scripts/weekly_update.py --install     clone the job's own checkout and schedule it (Mondays 08:00)
    python3 scripts/weekly_update.py --uninstall   remove the schedule; the clone and the logs stay
    python3 scripts/weekly_update.py --dry-run     what a run would find, without applying or pushing anything

The job runs in its own clone of the repository on `develop` (by default next to this
checkout, named pofepa-stats-updater), and reads and extends this checkout's capture/.
A run:

1. fast-forwards the clone to origin/develop and stops if it holds anything but its own data commits;
2. runs `scripts/update.py --commit` against the shared capture/;
3. runs every check (`scripts/check_all.sh`) and pushes `develop`;
4. cuts a patch release and publishes it, but only when every commit since the last release
   is a data update and none of them adds a competition or a season (those are minor releases,
   left to a person), then waits for the Publish run and reads the version back from the site;
5. fast-forwards this checkout's develop when it is on develop with no changes, so its
   capture/ and catalog stay together.

Every run writes a log and last-run.json to ~/Library/Logs/pofepa-stats/ and posts a
notification. A failed step leaves its commit unpushed in the clone; the next run checks
and pushes it before anything new.
"""
import argparse
from datetime import datetime
import fcntl
import gzip
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import time
import traceback
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
BRANCH = 'develop'
LABEL = 'local.pofepa-stats.weekly-update'
PLIST = Path.home() / 'Library/LaunchAgents' / f'{LABEL}.plist'
LOGS = Path.home() / 'Library/Logs/pofepa-stats'
CLONE_NAME = 'pofepa-stats-updater'
SITE = 'https://thanospolimeridis.github.io/pofepa-stats'
DATA_SUBJECT = 'Update data from the source site ('
RELEASE_SUBJECT = re.compile(r'Release \d+\.\d+\.\d+$')
# describe() in update.py writes one line per change; pages and season pages that are new
# mean a new competition or season, which is a minor release.
NEW_COMPETITION = re.compile(r'^  (?!Workbook |Document |Ranking index )(.+?) \(new\)', re.M)
PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'
KEEP_LOGS = 26


class Stop(Exception):
    """A run that ends early on purpose; the message is what the notification says."""


# ---------------------------------------------------------------- decisions

def leftover_problem(subjects):
    """Why unpushed commits in the clone cannot be carried forward, or None."""
    foreign = [s for s in subjects if not s.startswith(DATA_SUBJECT)]
    if foreign:
        return f'the job clone holds unpushed commits that are not data updates: {"; ".join(foreign)}'
    return None


def release_decision(commits):
    """(publish, reason) for the commits since the last release, as (subject, body) pairs."""
    if not commits:
        return False, 'nothing since the last release'
    others = [s for s, _ in commits if not s.startswith(DATA_SUBJECT) and not RELEASE_SUBJECT.match(s)]
    if others:
        return False, (f'develop also holds {len(others)} unreleased change(s) besides data updates '
                       f'({"; ".join(others[:3])}{"; …" if len(others) > 3 else ""}), so the release is yours to cut')
    added = sorted({name for _, body in commits for name in NEW_COMPETITION.findall(body)})
    if added:
        return False, f'new competition or season ({"; ".join(added)}) calls for a minor release, which is yours to cut'
    return True, 'only data updates since the last release'


def held_documents(output):
    """Labels of reviewed documents whose new copies wait for a new review."""
    return re.findall(r'^  Document (.+) \(changed; held', output, re.M)


def fixture_line(output):
    found = re.findall(r'^Team fixtures: (.+)\.$', output, re.M)
    return found[-1] if found else None


# ---------------------------------------------------------------- plumbing

class Run:
    def __init__(self, clone, main, dry_run=False, no_push=False, cache=None):
        self.clone, self.main, self.dry_run, self.no_push = clone, main, dry_run, no_push
        self.cache = cache or main / 'capture'
        LOGS.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now().strftime('%Y-%m-%d-%H%M')
        self.log_path = LOGS / f'{stamp}{"-dry-run" if dry_run else ""}.log'
        self.log_file = open(self.log_path, 'a', encoding='utf-8')
        self.env = {**os.environ, 'PATH': PATH + ':' + os.environ.get('PATH', ''), 'PYTHONUTF8': '1',
                    'LANG': 'en_US.UTF-8', 'PYTHON': sys.executable, 'GIT_TERMINAL_PROMPT': '0'}

    def log(self, *parts):
        text = ' '.join(str(p) for p in parts)
        print(text, flush=True)
        self.log_file.write(text + '\n')
        self.log_file.flush()

    def run(self, *args, cwd=None, check=True, env=None, timeout=None):
        self.log('$', ' '.join(str(a) for a in args))
        result = subprocess.run([str(a) for a in args], cwd=cwd or self.clone, capture_output=True, text=True,
                                env={**self.env, **(env or {})}, timeout=timeout)
        output = (result.stdout + result.stderr).rstrip()
        if output:
            self.log(output)
        if check and result.returncode:
            raise Stop(f'{args[0] if args[0] != "git" else "git " + str(args[1])} failed (exit {result.returncode})')
        return result

    def git(self, *args, cwd=None, check=True):
        return self.run('git', *args, cwd=cwd, check=check).stdout.strip()

    def quiet_git(self, *args, cwd=None):
        result = subprocess.run(['git', *args], cwd=cwd or self.clone, capture_output=True, text=True, env=self.env)
        return result.stdout.strip() if result.returncode == 0 else None


def notify(title, text):
    script = ['-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title (item 2 of argv)', '-e', 'end run']
    subprocess.run(['osascript', *script, text[:230], title], capture_output=True)


# ---------------------------------------------------------------- the run

def ready(job):
    """Bring the clone to origin/develop plus any data commits a failed run left; return those."""
    clone = job.clone
    if job.quiet_git('branch', '--show-current') != BRANCH:
        raise Stop(f'the job clone {clone} is not on {BRANCH}')
    if job.quiet_git('status', '--porcelain', '--untracked-files=no'):
        raise Stop(f'the job clone {clone} has uncommitted changes')
    for attempt in range(6):  # the network can lag a wake from sleep
        if job.run('git', 'fetch', '--quiet', '--tags', 'origin', check=False).returncode == 0:
            break
        if attempt == 5:
            raise Stop('could not reach GitHub')
        time.sleep(60)
    if job.quiet_git('merge-base', '--is-ancestor', 'HEAD', f'origin/{BRANCH}') is not None:
        job.git('merge', '--ff-only', '--quiet', f'origin/{BRANCH}')
    elif job.quiet_git('merge-base', '--is-ancestor', f'origin/{BRANCH}', 'HEAD') is None:
        raise Stop(f'the job clone and origin/{BRANCH} have diverged')
    leftover = job.git('log', '--format=%s', f'origin/{BRANCH}..HEAD').splitlines()
    problem = leftover_problem(leftover)
    if problem:
        raise Stop(problem)
    if leftover:
        job.log(f'Carrying forward {len(leftover)} unpushed data commit(s) from an earlier run.')
    return leftover


def since_release(job):
    tags = job.git('tag', '--list', 'v*', '--sort=-v:refname').splitlines()
    if not tags:
        raise Stop('no release tag to count from')
    raw = job.git('log', '--no-merges', '--format=%s%x1f%b%x1e', f'{tags[0]}..HEAD')
    commits = []
    for record in raw.split('\x1e'):
        if record.strip():
            subject, _, body = record.strip('\n').partition('\x1f')
            commits.append((subject, body))
    return tags[0], commits


def publish(job):
    """Cut the patch release, push it to main and wait for the site to show it."""
    job.run(sys.executable, 'scripts/release.py', 'patch')
    version = (job.clone / 'VERSION').read_text(encoding='utf-8').strip()
    head = job.git('rev-parse', 'HEAD')
    if job.quiet_git('rev-parse', '--verify', f'refs/tags/v{version}^{{commit}}') != head:
        raise Stop(f'release {version} is not tagged at HEAD')
    job.run('git', 'push', '--atomic', 'origin', BRANCH, f'{BRANCH}:main', f'v{version}', env={'PUBLISH': '1'})
    run_id = None
    for _ in range(36):
        result = job.run('gh', 'run', 'list', '--workflow', 'publish.yml', '--branch', 'main', '--limit', '5',
                         '--json', 'databaseId,headSha', check=False)
        found = [r['databaseId'] for r in json.loads(result.stdout or '[]') if r['headSha'] == head]
        if found:
            run_id = found[0]
            break
        time.sleep(10)
    if run_id is None:
        return version, f'{version} was pushed, but no Publish run started for it'
    watched = job.run('gh', 'run', 'watch', str(run_id), '--exit-status', '--interval', '30', check=False, timeout=1800)
    if watched.returncode:
        return version, f'{version} was pushed, but its Publish run failed: https://github.com/thanospolimeridis/pofepa-stats/actions/runs/{run_id}'
    for _ in range(10):
        try:
            with urllib.request.urlopen(f'{SITE}/data/catalog.json.gz?v={version}', timeout=60) as response:
                live = json.loads(gzip.decompress(response.read())).get('version')
            if live == version:
                return version, None
        except Exception as error:  # noqa: BLE001 - reported below if it never succeeds
            job.log(f'Reading the live catalog: {error}')
        time.sleep(30)
    return version, f'{version} was published, but the site does not show it yet'


def sync_main(job):
    """Fast-forward the main checkout's develop so its capture/ and catalog move together.

    Only a fast-forward, and only of a develop with no changes; anything else is reported.
    """
    main = job.main
    job.run('git', 'fetch', '--quiet', 'origin', cwd=main, check=False)
    local, remote = job.quiet_git('rev-parse', BRANCH, cwd=main), job.quiet_git('rev-parse', f'origin/{BRANCH}', cwd=main)
    if not local or local == remote or job.quiet_git('merge-base', '--is-ancestor', remote, local, cwd=main) is not None:
        return None  # up to date, or ahead with someone's own commits
    if job.quiet_git('merge-base', '--is-ancestor', local, remote, cwd=main) is None:
        return f'{BRANCH} in {main} has diverged from origin; merge origin/{BRANCH} there before running an update'
    if job.quiet_git('branch', '--show-current', cwd=main) == BRANCH:
        if job.quiet_git('status', '--porcelain', '--untracked-files=no', cwd=main) == '':
            job.git('merge', '--ff-only', '--quiet', f'origin/{BRANCH}', cwd=main)
            return None
        return f'{BRANCH} in {main} has uncommitted changes; pull {BRANCH} there once they are committed'
    # Not checked out here: move the branch itself, which git refuses unless it is a fast-forward
    # and the branch is not checked out in another worktree.
    if job.run('git', 'fetch', '--quiet', 'origin', f'{BRANCH}:{BRANCH}', cwd=main, check=False).returncode:
        return f'pull {BRANCH} in {main} before running an update there'
    return None


def run(job, status):
    """Do the run, recording what happened in status; return the notification text."""
    ready(job)
    status['start'] = job.git('rev-parse', '--short', 'HEAD')
    update = [sys.executable, 'scripts/update.py', '--cache', job.cache]
    result = job.run(*update, '--check' if job.dry_run else '--commit', check=False, timeout=3600)
    output = result.stdout + result.stderr
    fixtures = fixture_line(output)
    status.update(held=held_documents(output), fixtures=fixtures)
    if result.returncode not in ((0, 3) if job.dry_run else (0,)):
        lines = [line for line in output.splitlines() if line.strip()]
        raise Stop(f'update.py stopped: {lines[-1] if lines else "exit " + str(result.returncode)}')
    if job.dry_run:
        tag, commits = since_release(job)
        publish_ok, reason = release_decision(commits + ([(DATA_SUBJECT + 'dry run)', output)] if result.returncode == 3 else []))
        job.run('git', 'push', '--dry-run', 'origin', BRANCH)
        news = 'something new to apply' if result.returncode == 3 else 'nothing new'
        return f'Dry run: {news}{"; " + fixtures if fixtures else ""}. Would {"publish" if publish_ok else "not publish"}: {reason}.'
    pending = job.git('log', '--format=%s', f'origin/{BRANCH}..HEAD').splitlines()
    if not pending:
        status['outcome'] = 'nothing new'
        return 'Nothing new on pofepa.gr.'
    job.run('bash', 'scripts/check_all.sh', timeout=3600)
    if job.quiet_git('status', '--porcelain', '--untracked-files=no'):
        raise Stop('the checks left tracked files changed in the job clone')
    if job.no_push:
        status['outcome'] = 'checked, not pushed'
        return f'Applied and checked {len(pending)} commit(s); not pushed (--no-push).'
    job.git('push', '--quiet', 'origin', BRANCH)
    status['pushed'] = job.git('rev-parse', '--short', 'HEAD')
    tag, commits = since_release(job)
    publish_ok, reason = release_decision(commits)
    summary = fixtures or 'new data'
    if not publish_ok:
        status['outcome'] = 'pushed to develop; release held'
        return f'{summary}. Pushed to develop, not published: {reason}.'
    version, problem = publish(job)
    status.update(version=version, outcome='published' if not problem else 'publish problem')
    if problem:
        raise Stop(problem)
    return f'Published {version}: {summary}.'


def main_entry(args):
    clone = ROOT
    main = (args.main or ROOT).resolve()
    job = Run(clone, main, dry_run=args.dry_run, no_push=args.no_push, cache=args.cache)
    title = 'POFEPA Stats update'
    lock_file = open(LOGS / '.lock', 'w')
    try:
        fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        job.log('Another weekly update is running.')
        return 0
    status = {'started': datetime.now().isoformat(timespec='seconds'), 'dry_run': job.dry_run, 'log': str(job.log_path)}
    code = 0
    try:
        message = run(job, status)
    except Stop as error:
        message, code = f'Needs a look: {error}.', 1
        status['outcome'] = 'stopped'
    except Exception as error:  # noqa: BLE001 - a scheduled job must always report
        job.log(traceback.format_exc())
        message, code = f'Failed: {type(error).__name__}: {error}', 2
        status['outcome'] = 'failed'
    if not job.dry_run:
        try:
            problem = sync_main(job)
        except Exception as error:  # noqa: BLE001
            problem = f'could not update {main}: {error}'
        if problem:
            message += f' Also: {problem}.'
    held = status.get('held') or []
    if held:
        message += f' {len(held)} reviewed document(s) held for a new review.'
    status.update(finished=datetime.now().isoformat(timespec='seconds'), message=message, exit=code)
    job.log('\n' + message)
    (LOGS / 'last-run.json').write_text(json.dumps(status, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    notify(title, message)
    for old in sorted(LOGS.glob('*.log'))[:-KEEP_LOGS]:
        old.unlink()
    return code


# ---------------------------------------------------------------- install

def plist(python, clone, main, hour, minute):
    return {
        'Label': LABEL,
        # The interpreter is the program itself, not a shell: macOS grants Documents access per program.
        'ProgramArguments': [str(python), str(clone / 'scripts/weekly_update.py'), '--main', str(main)],
        'StartCalendarInterval': {'Weekday': 1, 'Hour': hour, 'Minute': minute},
        'EnvironmentVariables': {'PATH': PATH, 'PYTHONUTF8': '1', 'LANG': 'en_US.UTF-8'},
        'StandardOutPath': str(LOGS / 'launchd.log'),
        'StandardErrorPath': str(LOGS / 'launchd.log'),
        'ProcessType': 'Background',
    }


def install(args):
    main = ROOT
    clone = (args.clone or main.parent / CLONE_NAME).resolve()
    python = main / '.venv/bin/python'
    if not python.exists():
        raise SystemExit(f'Expected the project virtual environment at {python}')
    if not clone.exists():
        url = subprocess.run(['git', 'remote', 'get-url', 'origin'], cwd=main, capture_output=True, text=True, check=True).stdout.strip()
        subprocess.run(['git', 'clone', '--quiet', '--branch', BRANCH, url, str(clone)], check=True)
    if not (clone / 'scripts/weekly_update.py').exists():
        raise SystemExit(f'{clone} has no scripts/weekly_update.py; push it to {BRANCH} and pull the clone first.')
    LOGS.mkdir(parents=True, exist_ok=True)
    PLIST.parent.mkdir(parents=True, exist_ok=True)
    PLIST.write_bytes(plistlib.dumps(plist(python, clone, main, args.hour, args.minute)))
    domain = f'gui/{os.getuid()}'
    subprocess.run(['launchctl', 'bootout', f'{domain}/{LABEL}'], capture_output=True)
    subprocess.run(['launchctl', 'bootstrap', domain, str(PLIST)], check=True)
    print(f'Scheduled every Monday at {args.hour:02d}:{args.minute:02d}: {PLIST}')
    print(f'Job clone: {clone}\nLogs: {LOGS}')


def uninstall():
    subprocess.run(['launchctl', 'bootout', f'gui/{os.getuid()}/{LABEL}'], capture_output=True)
    PLIST.unlink(missing_ok=True)
    print(f'Removed the schedule. The job clone and the logs in {LOGS} were left in place.')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--install', action='store_true', help='create the job clone if needed and schedule the job')
    parser.add_argument('--uninstall', action='store_true', help='remove the schedule')
    parser.add_argument('--dry-run', action='store_true', help='check the site and the setup; apply and push nothing')
    parser.add_argument('--no-push', action='store_true', help='apply and run the checks, but push nothing')
    parser.add_argument('--main', type=Path, help='the checkout whose capture/ the job uses (default: this one)')
    parser.add_argument('--cache', type=Path, help='a different capture/ to use (for trials)')
    parser.add_argument('--clone', type=Path, help=f'where --install puts the job clone (default: ../{CLONE_NAME})')
    parser.add_argument('--hour', type=int, default=8)
    parser.add_argument('--minute', type=int, default=0)
    args = parser.parse_args()
    if args.install:
        install(args)
    elif args.uninstall:
        uninstall()
    else:
        return main_entry(args)
    return 0


if __name__ == '__main__':
    sys.exit(main())
