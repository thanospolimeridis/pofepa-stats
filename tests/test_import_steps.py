"""The separate import commands, run on small invented catalogs in a temporary folder."""
import copy
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

import pymupdf

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from collect import SourceUnavailable, parse_fixture_tables  # noqa: E402
import cup_draws  # noqa: E402
import download_match_sheets  # noqa: E402
import import_match_sheets  # noqa: E402
import refresh_documents  # noqa: E402

LEAGUE = 'https://www.pofepa.gr/2011-12-league.html'
SHEETS = 'http://files.ping-pong.gr/TEST/'


class FolderCase(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.dir = Path(directory.name)
        (self.dir / 'capture').mkdir()

    def patch(self, module, **values):
        for name, value in values.items():
            patch = mock.patch.object(module, name, value)
            patch.start()
            self.addCleanup(patch.stop)

    def run_main(self, module, *arguments):
        with mock.patch.object(sys, 'argv', ['command', *arguments]), mock.patch('builtins.print') as printed:
            module.main()
        return ' '.join(str(call.args[0]) for call in printed.call_args_list)


class DiscoverTests(FolderCase):
    """Linking old score sheets never changes a fixture the catalog already has."""
    def page(self, first='5-1', sheets=True, rows=2):
        scores = [first, '2-5'][:rows]
        cells = ''.join(f'<tr><td>{home}</td><td>{away}</td><td>'
                        + (f'<a href="{SHEETS}{home}.jpg">{score}</a>' if sheets else score) + '</td></tr>'
                        for home, away, score in zip('AB', 'CD', scores))
        return f'<h2>1η Αγωνιστική</h2><table><tr><th>Γηπεδούχος</th><th>Φιλοξενούμενος</th><th>Αποτέλεσμα</th></tr>{cells}</table>'

    def setUp(self):
        super().setUp()
        self.path = self.dir / 'league.html'
        self.data = {'sources': [{'id': 's-1', 'url': LEAGUE}, {'id': 's-2', 'url': SHEETS + 'cup.pdf'}],
                     'events': [{'id': 'e-0', 'kind': 'singles', 'sources': []}, {'id': 'e-1', 'kind': 'fixtures', 'sources': ['s-1']},
                                {'id': 'e-2', 'kind': 'fixtures', 'sources': ['s-2']}],
                     'fixtures': parse_fixture_tables(self.page(sheets=False), 's-1', LEAGUE, 'e-1')}

    def discover(self, page):
        self.path.write_text(page)
        cache = mock.Mock(**{'get.return_value': ('s-1', self.path)})
        import_match_sheets.discover(self.data, cache)
        cache.get.assert_called_once_with(LEAGUE)  # PDFs and singles have no fixture page

    def test_only_the_links_are_added(self):
        before = copy.deepcopy(self.data['fixtures'])
        self.discover(self.page())
        self.assertEqual([f['sheet_url'] for f in self.data['fixtures']], [SHEETS + 'A.jpg', SHEETS + 'B.jpg'])
        self.assertEqual([{**f, 'sheet_url': ''} for f in self.data['fixtures']], before)

    def test_a_page_with_other_rows_or_results_is_refused(self):
        for message, page in (('row alignment', self.page(rows=1)), ('changed a result', self.page(first='5-0'))):
            with self.subTest(message), self.assertRaisesRegex(ValueError, message):
                self.discover(page)

    def test_the_command_looks_for_links_only_when_asked(self):
        data = {'coverage': {'match_sheets': {'imported': 3, 'issues': []}}}
        steps = mock.Mock()
        self.patch(import_match_sheets, ROOT=self.dir, load=lambda: data, discover=steps.discover,
                   import_reviews=steps.import_reviews, save=steps.save)
        out = self.dir / 'catalog'
        self.assertEqual(self.run_main(import_match_sheets, '--offline', '--output', str(out)), '{"imported": 3}')
        self.assertEqual([c[0] for c in steps.mock_calls], ['import_reviews', 'save'])
        self.assertTrue(steps.import_reviews.call_args.args[1].offline)
        steps.save.assert_called_once_with(data, out)
        steps.reset_mock()
        self.run_main(import_match_sheets, '--offline', '--discover', '--output', str(out))
        self.assertEqual([c[0] for c in steps.mock_calls], ['discover', 'import_reviews', 'save'])


class DownloadTests(FolderCase):
    def download(self, *arguments):
        fixture = lambda event, name: {'event': event, 'sheet_url': name and SHEETS + name}
        data = {'events': [{'id': 'e-old', 'season': '2025-2026'}, {'id': 'e-new', 'season': '2026-2027'}, {'id': 'e-next', 'season': '2027-2028'}],
                'fixtures': [fixture('e-old', 'old.jpg'), fixture('e-new', 'b.jpg'), fixture('e-new', 'a.jpg'),
                             fixture('e-new', 'a.jpg'), fixture('e-new', ''), fixture('e-next', '')]}

        class Cache:
            def __init__(self, directory):
                self.dir, self.sources = directory, {}

            def get(self, url):
                if url.endswith('b.jpg'):
                    raise SourceUnavailable('HTTP 404')
                self.sources['s-a'] = {'id': 's-a', 'url': url}
                return 's-a', self.dir / 'a.jpg'

        self.patch(download_match_sheets, ROOT=self.dir, load=lambda: data, Cache=Cache)
        printed = self.run_main(download_match_sheets, *arguments)
        report, = (self.dir / 'capture').glob('*.json')
        return report.name, json.loads(report.read_text()), printed

    def test_each_sheet_of_the_latest_season_with_sheets_is_fetched_once(self):
        name, report, printed = self.download()
        self.assertEqual(name, 'match-sheet-downloads-2026-2027.json')
        self.assertEqual(report, [{'url': SHEETS + 'a.jpg', 'path': str(self.dir / 'capture/a.jpg'), 'source': {'id': 's-a', 'url': SHEETS + 'a.jpg'}},
                                  {'url': SHEETS + 'b.jpg', 'error': 'HTTP 404'}])
        self.assertIn('2 sheets; 1 unavailable', printed)

    def test_a_season_can_be_named(self):
        name, report, _ = self.download('--season', '2025-2026')
        self.assertEqual((name, [r['url'] for r in report]), ('match-sheet-downloads-2025-2026.json', [SHEETS + 'old.jpg']))


class CupDrawTests(FolderCase):
    URL = SHEETS + 'CUP.pdf'

    def setUp(self):
        super().setUp()
        with pymupdf.open() as document:
            for size in ((300, 200), (200, 300)):
                document.new_page(width=size[0], height=size[1]).insert_text((20, 40), 'NORTH')
            document[0].insert_link({'kind': pymupdf.LINK_URI, 'from': pymupdf.Rect(20, 30, 60, 45), 'uri': SHEETS + 'a.jpg'})
            document[0].insert_link({'kind': pymupdf.LINK_URI, 'from': pymupdf.Rect(20, 60, 60, 75), 'uri': 'mailto:a@example.org'})
            body = document.tobytes()
        self.path = self.dir / 'capture' / (hashlib.sha256(self.URL.encode()).hexdigest()[:16] + '.pdf')
        self.path.write_bytes(body)
        self.data = {'sources': [{'id': 's-1', 'url': self.URL, 'sha256': hashlib.sha256(body).hexdigest()}, {'id': 's-2', 'url': LEAGUE}],
                     'events': [{'id': 'e-cup', 'competition_type': 'cup', 'sources': ['s-1']},
                                {'id': 'e-page', 'competition_type': 'cup', 'sources': ['s-2']},
                                {'id': 'e-league', 'competition_type': 'league', 'sources': ['s-1']}]}
        self.patch(cup_draws, ROOT=self.dir, ASSETS=self.dir / 'data/cup-draws', load=lambda: self.data, attach_regions=lambda data: None)

    def test_each_page_of_a_cup_pdf_is_packaged_and_read_back(self):
        with mock.patch('builtins.print') as printed:
            cup_draws.generate()
        self.assertEqual(printed.call_args.args[0], 'Packaged 2 source pages across 1 cup draws.')
        self.assertEqual([p.name for p in cup_draws.ASSETS.iterdir()], ['e-cup.json.gz'])
        cup_draws.attach_draws(self.data)
        draw = self.data['cup_draws']['e-cup']
        self.assertEqual([(p['page'], p['width'], p['height']) for p in draw['pages']], [(1, 300, 200), (2, 200, 300)])
        self.assertEqual([[link['url'] for link in p['links']] for p in draw['pages']], [[SHEETS + 'a.jpg'], []])
        self.assertTrue(all('<svg' in p['svg'] and '<text' not in p['svg'] for p in draw['pages']))

    def test_only_the_cup_pages_of_a_shared_file_are_packaged(self):
        self.data['coverage'] = {'document_reviews': [{'source': 's-1', 'result_pages': [2]}]}
        cup_draws.generate(self.dir / 'capture')
        cup_draws.attach_draws(self.data)
        self.assertEqual([p['page'] for p in self.data['cup_draws']['e-cup']['pages']], [2])

    def test_a_pdf_that_differs_from_the_imported_one_is_refused(self):
        self.path.write_bytes(self.path.read_bytes() + b' ')
        with self.assertRaisesRegex(ValueError, 'differ from imported results'):
            cup_draws.generate()
        self.assertEqual(list(cup_draws.ASSETS.iterdir()), [])


class RefreshDocumentsTests(FolderCase):
    def test_the_command_saves_only_what_the_refresh_returned(self):
        data = {'coverage': {'document_reviews': [{}], 'reported_fixtures': 1200}}
        steps = mock.Mock(**{'refresh.return_value': data})
        self.patch(refresh_documents, ROOT=self.dir, load=lambda: 'catalog', refresh=steps.refresh, save=steps.save)
        printed = self.run_main(refresh_documents, '--offline', '--cache', str(self.dir / 'capture'))
        self.assertEqual(printed, 'Reviewed 1 documents; 1,200 reported team results.')
        self.assertEqual(steps.refresh.call_args.args[0], 'catalog')
        self.assertTrue(steps.refresh.call_args.args[1].offline)
        steps.save.assert_called_once_with(data, self.dir / 'data/catalog')


if __name__ == '__main__':
    unittest.main()
