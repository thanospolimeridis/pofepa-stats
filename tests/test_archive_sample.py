"""Pinned records from closed seasons and ranking months must stay in the catalog exactly as they were.

The sample (tests/data/archive-sample.json) holds one workbook result and one
ranked row per closed year, and one team result per closed season, drawn from
records no weekly update looks at. An update that loses or rewrites any of them
fails the tests and is not applied. Re-pin it only on purpose:
`python3 scripts/data_guard.py --write-sample`.
"""
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import data_guard  # noqa: E402
import dataset  # noqa: E402


class ArchiveSampleTests(unittest.TestCase):
    def test_every_pinned_record_is_still_in_the_catalog(self):
        self.assertTrue(data_guard.SAMPLE.exists(), f'{data_guard.SAMPLE} is missing')
        pinned = json.loads(data_guard.SAMPLE.read_text(encoding='utf-8'))
        for kind in ('results', 'ranking_rows', 'team_results'):
            self.assertGreaterEqual(len(pinned.get(kind, [])), 10, f'the sample holds too few {kind}')
        self.assertEqual(data_guard.missing_from(dataset.load(), pinned), [])


if __name__ == '__main__':
    unittest.main()
