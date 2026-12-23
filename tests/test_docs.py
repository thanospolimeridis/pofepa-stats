"""Figures stated in README.md and docs/SOURCES.md must match the committed catalog.

When the data changes, this fails with the sentence to update instead of
letting the documentation drift; scripts/update.py rewrites these figures
itself (scripts/doc_figures.py holds the sentences). (Page counts and build sizes need the raw
cache or a build, so they are not checked here.)
"""
from pathlib import Path
import json
import re
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from dataset import load  # noqa: E402
from doc_figures import CLAIMS, NUMBER, RANKING_SPAN, SINGLES_FLOOR, facts, ranking_span, sync, value  # noqa: E402


class DocumentedFiguresTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = load()
        cls.facts = facts(cls.data)
        cls.matches = cls.data['coverage']['matches']
        cls.docs = {name: (ROOT / name).read_text(encoding='utf-8') for name in CLAIMS}

    def claim(self, name, pattern, fact):
        found = re.search(pattern.replace('{n}', NUMBER), self.docs[name])
        self.assertIsNotNone(found, f'{name}: sentence not found for {fact} ({pattern})')
        self.assertEqual(value(found.group(1)), self.facts[fact],
                         f'{name} says {found.group(1)} for {fact}, but the catalog has {self.facts[fact]:,}: "{found.group(0)}"')

    def test_readme_figures(self):
        for pattern, fact in CLAIMS['README.md']:
            with self.subTest(fact=fact):
                self.claim('README.md', pattern, fact)

    def test_readme_ranges(self):
        floor = value(re.search(SINGLES_FLOOR, self.docs['README.md']).group(1))
        self.assertTrue(floor <= self.matches < floor + 1000, f'README says over {floor:,} singles; the catalog has {self.matches:,}')
        self.assertIn(f'**{ranking_span(self.data)}**', self.docs['README.md'], 'README ranking-month span')
        self.assertRegex(self.docs['README.md'], RANKING_SPAN)

    def test_sources_figures(self):
        for pattern, fact in CLAIMS['docs/SOURCES.md']:
            with self.subTest(fact=fact):
                self.claim('docs/SOURCES.md', pattern, fact)

    def test_sync_keeps_correct_documents_unchanged(self):
        for name, text in self.docs.items():
            with self.subTest(document=name):
                self.assertEqual(sync(name, text, self.data), text)

    def test_sync_sets_changed_figures_in_their_written_style(self):
        data = json.loads(json.dumps(self.data['coverage']))
        data['match_sheets']['linked'] += 1000
        data['match_sheets']['imported_sheets'] += 1
        data['document_reviews'][0]['fixtures'] = data['document_reviews'][0].get('fixtures', 0) + 1
        data['matches'] += 2500
        data['ranking_periods'] = [*data['ranking_periods'], '2026-11']
        changed = {'coverage': data}
        readme = sync('README.md', self.docs['README.md'], changed)
        self.assertIn(f"**{data['match_sheets']['linked']:,} match-sheet links**", readme)
        self.assertIn(f"**{data['match_sheets']['imported_sheets']} sheets from the", readme)
        self.assertIn(f"Reviewed documents supply {self.facts['document_results'] + 1:,} team results", readme)
        self.assertIn(f"over **{data['matches'] // 1000 * 1000:,} completed singles", readme)
        self.assertIn('–November 2026**', readme)
        with self.assertRaisesRegex(ValueError, 'sentence not found'):
            sync('README.md', 'no figures here', changed)


if __name__ == '__main__':
    unittest.main()
