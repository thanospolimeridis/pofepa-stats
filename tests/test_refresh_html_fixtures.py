"""Re-reading cached league pages: what is kept, what is replaced, and what is never touched."""
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
sys.path.insert(0, str(ROOT / 'tests'))
from collect import parse_fixture_tables, uid  # noqa: E402
import refresh_html_fixtures  # noqa: E402
from test_update import league_page  # noqa: E402

LEAGUE = 'https://www.pofepa.gr/2026-2027-a1.html'
CUP = 'http://files.ping-pong.gr/2026-2027/CUP.pdf'
SHEET = 'http://files.ping-pong.gr/2026-2027/sheet-1.jpg'
OLD_ROWS = [('ΑΚΤΩΡ', 'PLAYS7', '5-2'), ('ΠΡΟΟΔΟΣ', 'ΑΤΝ', '2/12'), ('ΧΧΧ', 'ΑΣΤΕΡΑΣ', '')]


class Cache:
    """The one cached page the refresh reads."""

    def __init__(self, path):
        self.path = path

    def get(self, url):
        assert url == LEAGUE, url
        return uid('s-', url), self.path


class RefreshTests(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        self.reviews, self.unavailable = {}, {}
        for name in ('reviews', 'unavailable'):
            (self.dir / f'{name}.json').write_text('{}')
        self.page = self.dir / 'league.html'
        self.page.write_text(league_page(OLD_ROWS))
        self.imported = []
        for patch in (mock.patch.object(refresh_html_fixtures, 'MANIFEST', self.dir / 'reviews.json'),
                      mock.patch.object(refresh_html_fixtures, 'UNAVAILABLE', self.dir / 'unavailable.json'),
                      mock.patch.object(refresh_html_fixtures, 'import_reviews',
                                        side_effect=lambda data, cache, **files: self.imported.append(files)),
                      mock.patch.object(refresh_html_fixtures, 'validate')):
            patch.start()
            self.addCleanup(patch.stop)
        self.data = self.catalog()

    def catalog(self):
        """A catalog built from the old page, beside a PDF cup that the refresh must leave alone."""
        league, cup = uid('s-', LEAGUE), uid('s-', CUP)
        fixtures = parse_fixture_tables(league_page(OLD_ROWS), league, LEAGUE, 'e-league')
        clubs = {}
        for fixture in fixtures:
            fixture['clubs'] = []
            for name in (fixture['home'], fixture['away']):
                cid = '' if name == 'ΧΧΧ' else uid('c-', name)
                fixture['clubs'].append(cid)
                if cid:
                    clubs[cid] = {'id': cid, 'name': name}
        cup_fixture = {'id': 'f-cup', 'event': 'e-cup', 'home': 'ΑΚΤΩΡ', 'away': 'ΠΑΛΙΟΣ', 'score': [3, 0],
                       'status': 'reported', 'source': cup, 'clubs': [uid('c-', 'ΑΚΤΩΡ'), 'c-old']}
        clubs['c-old'] = {'id': 'c-old', 'name': 'ΠΑΛΙΟΣ'}
        clubs['c-gone'] = {'id': 'c-gone', 'name': 'Nobody refers to me'}
        return {
            'sources': [{'id': league, 'url': LEAGUE}, {'id': cup, 'url': CUP}],
            'events': [{'id': 'e-league', 'kind': 'fixtures', 'name': 'Α1', 'sources': [league]},
                       {'id': 'e-cup', 'kind': 'fixtures', 'name': 'Κύπελλο', 'sources': [cup]}],
            'fixtures': [*fixtures, cup_fixture],
            'clubs': list(clubs.values()), 'players': [], 'matches': [], 'snapshots': [],
            'coverage': {'deferred': [{'label': 'Α1 · old', 'url': LEAGUE, 'reason': 'unaligned_round', 'table': 0,
                                       'printed_results': 2},
                                      {'label': 'Β1', 'url': 'https://www.pofepa.gr/b1.html', 'reason': 'empty_source'}]},
        }

    def write(self, name, value):
        (self.dir / f'{name}.json').write_text(json.dumps(value))

    def refresh(self, issues=None):
        return refresh_html_fixtures.refresh(self.data, Cache(self.page), issues if issues is not None else {})

    def test_an_unchanged_page_changes_nothing(self):
        before = json.loads(json.dumps(self.data))
        summary = self.refresh()
        self.assertEqual(summary, {'events': 0, 'added': 0, 'changed': 0, 'noted': 0})
        self.assertEqual(self.data['fixtures'], before['fixtures'])
        self.assertEqual(self.data['coverage']['deferred'], before['coverage']['deferred'][1:])
        self.assertEqual(self.data['coverage']['fixtures'], 4)
        self.assertEqual(self.data['coverage']['reported_fixtures'], 2)
        self.assertEqual(self.imported, [{'reviews': {}, 'issues': {}, 'unavailable': {}}])
        refresh_html_fixtures.validate.assert_called_once_with(self.data)

    def test_parser_output_replaces_changed_rows_and_unchanged_records_keep_their_extras(self):
        kept = self.data['fixtures'][0]
        kept['rubbers'] = [{'kind': 'singles'}]  # match-sheet detail that a re-read must keep
        self.page.write_text(league_page([*OLD_ROWS[:1], ('ΠΡΟΟΔΟΣ', 'ΑΤΝ', '4-5'), OLD_ROWS[2], ('ΝΕΟΣ', 'PLAYS7', '')]))
        summary = self.refresh()
        self.assertEqual(summary, {'events': 1, 'added': 1, 'changed': 1, 'noted': 0})
        fixtures = self.data['fixtures']
        self.assertIs(fixtures[0], kept)
        self.assertEqual([f['event'] for f in fixtures], ['e-league'] * 4 + ['e-cup'])
        self.assertEqual(fixtures[1]['score'], [4, 5])
        self.assertEqual(fixtures[2]['clubs'], ['', uid('c-', 'ΑΣΤΕΡΑΣ')])  # a bye has no club
        self.assertEqual(fixtures[3]['clubs'], [uid('c-', 'ΝΕΟΣ'), uid('c-', 'PLAYS7')])
        clubs = {c['id'] for c in self.data['clubs']}
        self.assertIn(uid('c-', 'ΝΕΟΣ'), clubs)
        self.assertIn('c-old', clubs)  # the untouched cup still refers to it
        self.assertNotIn('c-gone', clubs)
        self.assertEqual(self.data['coverage']['reported_fixtures'], 3)

    def test_a_walkover_note_beside_an_unchanged_score_is_added_in_place(self):
        noted = self.data['fixtures'][0]  # ΑΚΤΩΡ – PLAYS7 5-2
        noted['rubbers'] = [{'kind': 'singles'}]  # match-sheet detail: the note changes no protected field
        self.write('reviews', {SHEET: {'fixture': noted['id']}})
        self.page.write_text(league_page([('ΑΚΤΩΡ', 'PLAYS7', '5-2 (α.α.) [<a href="x.jpg">pic</a>]'), *OLD_ROWS[1:]]))
        summary = self.refresh()
        self.assertEqual(summary, {'events': 1, 'added': 0, 'changed': 0, 'noted': 1})
        fixture = self.data['fixtures'][0]
        self.assertEqual(fixture['score_text'], '5-2 (α.α.)')
        self.assertEqual({k: v for k, v in fixture.items() if k != 'score_text'}, noted)
        self.page.write_text(league_page(OLD_ROWS))
        self.assertEqual(self.refresh()['noted'], 1)
        self.assertNotIn('score_text', self.data['fixtures'][0], 'A note the page drops is dropped')
        self.assertEqual(self.refresh(), {'events': 0, 'added': 0, 'changed': 0, 'noted': 0})

    def test_fixtures_with_match_sheet_results_are_never_changed_or_dropped(self):
        changed = self.data['fixtures'][1]  # ΠΡΟΟΔΟΣ – ΑΤΝ, still unplayed in the catalog
        cases = {
            'a review cites it': lambda: self.write('reviews', {SHEET: {'fixture': changed['id']}}),
            'its sheet is unavailable': lambda: self.write('unavailable', {SHEET: {'fixture': changed['id']}}),
            'it carries a match-sheet date': lambda: changed.update(date='2026-12-01'),
        }
        self.page.write_text(league_page([OLD_ROWS[0], ('ΠΡΟΟΔΟΣ', 'ΑΤΝ', '4-5'), OLD_ROWS[2]]))
        for case, protect in cases.items():
            with self.subTest(case):
                self.write('reviews', {})
                self.write('unavailable', {})
                changed.pop('date', None)
                protect()
                with self.assertRaisesRegex(ValueError, f'Refusing to change a fixture with match-sheet results: {changed["id"]}'):
                    self.refresh()
        self.write('reviews', {})
        changed.pop('date', None)
        self.data['fixtures'][2]['rubbers'] = [{'kind': 'singles'}]  # the bye row, which the page no longer prints
        self.page.write_text(league_page(OLD_ROWS[:2]))
        with self.assertRaisesRegex(ValueError, 'Refusing to change'):
            self.refresh()

    def test_held_sheets_follow_the_one_fixture_that_links_them(self):
        linked = [OLD_ROWS[0], ('ΠΡΟΟΔΟΣ', 'ΑΤΝ', f'<a href="{SHEET}">4-5</a>'), OLD_ROWS[2]]
        self.page.write_text(league_page(linked))
        issues = {SHEET: {'fixture': 'f-stale', 'reason': 'illegible'}}
        self.refresh(issues)
        self.assertEqual(issues[SHEET]['fixture'], self.data['fixtures'][1]['id'])
        self.assertEqual(self.imported[-1]['issues'], issues)
        self.data = self.catalog()
        self.page.write_text(league_page(OLD_ROWS))
        with self.assertRaisesRegex(ValueError, f'Held match sheet is not linked by exactly one fixture: {SHEET}'):
            self.refresh({SHEET: {'fixture': 'f-stale'}})


if __name__ == '__main__':
    unittest.main()
