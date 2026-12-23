"""Destructive paths are exercised only in isolated files and test repositories."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import recovery
import update


class ProtectionTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.cache = self.root / 'capture'
        self.stage = self.root / '.update'
        for folder in ('capture/held', 'capture/replaced', 'data', 'designs'):
            (self.root / folder).mkdir(parents=True)
        for name in ('capture/one', 'capture/held/two', 'capture/replaced/three', 'data/a', 'VERSION', 'designs/one'):
            (self.root / name).write_text(name)
        mock = patch.object(update, 'ROOT', self.root)
        mock.start()
        self.addCleanup(mock.stop)

    def snapshot(self):
        with patch.object(subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, 'abc\n')):
            return recovery.create(self.root, self.cache)

    def test_round_trip_versions_and_deduplication(self):
        manifest = self.snapshot()
        (self.cache / 'one').write_text('v2')
        newer = self.snapshot()
        self.assertEqual(len(list((manifest.parent / 'objects').iterdir())), 7)
        target = self.root / 'restore'
        self.assertEqual(recovery.verify(manifest, target)['commit'], 'abc')
        self.assertEqual((target / 'capture/one').read_text(), 'capture/one')
        self.assertEqual(len(recovery.verify(newer)['files']), 6)
        with self.assertRaises(FileExistsError):
            recovery.verify(newer, target)
        self.assertEqual((target / 'capture/one').read_text(), 'capture/one')

    def test_corrupt_store_stops_backup_and_restore(self):
        manifest = self.snapshot()
        obj = next((manifest.parent / 'objects').iterdir())
        obj.chmod(0o600)
        obj.write_text('broken')
        with self.assertRaisesRegex(ValueError, 'Damaged'):
            recovery.verify(manifest)
        with self.assertRaisesRegex(ValueError, 'Damaged'):
            self.snapshot()
        manifest.chmod(0o600)
        manifest.write_text('{}')
        with self.assertRaisesRegex(ValueError, 'manifest'):
            recovery.verify(manifest)
        with patch.object(recovery, 'create', side_effect=OSError('full')), self.assertRaises(update.Stop):
            update.backup(self.cache)

    def test_links_and_overlapping_store(self):
        with self.assertRaises(ValueError):
            recovery.create(self.root, self.cache, self.cache / 'copies')
        (self.cache / 'link').symlink_to(self.root / 'VERSION')
        with self.assertRaisesRegex(ValueError, 'symbolic'):
            self.snapshot()

    def test_protected_paths_and_foreign_work_survive(self):
        link = self.root / 'link'
        link.symlink_to(self.cache, target_is_directory=True)
        foreign = self.root / 'foreign'
        foreign.mkdir()
        (foreign / 'keep').write_text('mine')
        for path in (self.root, self.root.parent, Path.home(), self.cache, self.cache / 'held',
                     self.root / 'data/catalog', self.root / '.git', link, link / 'child', foreign):
            with self.subTest(path=path), self.assertRaises(update.Stop):
                update.check(self.cache, path)
        self.assertEqual((foreign / 'keep').read_text(), 'mine')
        self.assertEqual((self.cache / 'one').read_text(), 'capture/one')

    def test_stage_receipt_is_bound_to_files_and_location(self):
        update.start_stage(self.stage, self.cache)
        entry = self.stage / update.APPLIED
        entry.write_text('{}')
        update.seal(self.stage, self.cache)
        with self.assertRaises(update.Stop):
            update.start_stage(self.stage, self.cache)
        (self.stage / 'unexpected').write_text('keep me')
        with self.assertRaises(update.Stop):
            update.finish(self.stage, self.cache)
        self.assertTrue(entry.exists())
        marker = self.stage / update.OWNER
        state = json.loads(marker.read_text())
        marker.write_text(json.dumps({**state, 'path': '/elsewhere'}))
        with self.assertRaises(update.Stop):
            update.owner(self.stage, self.cache)

    def test_read_only_cache_lock(self):
        with update.locked_cache(self.cache, inspect=True):
            with self.assertRaises(SystemExit):
                with update.locked_cache(self.cache):
                    self.fail()
        self.assertFalse((self.cache / '.update.lock').exists())

    def test_check_cannot_repair_or_commit(self):
        for other in ('--repair', '--commit'):
            with patch.object(sys, 'argv', ['update.py', '--check', other]), self.assertRaises(SystemExit):
                update.main()
