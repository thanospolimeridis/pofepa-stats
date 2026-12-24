"""A reviewed decision about a team applies to its page only while the page still matches it."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import collect  # noqa: E402
from collect import DecisionNeedsReview, parse_fixture_tables  # noqa: E402
from validate import VOIDING  # noqa: E402

URL = 'https://www.pofepa.gr/2026-27-test.html'
NOTICE = '* Η ομάδα ΔΟΚΙΜΗ αποβάλλεται από το πρωτάθλημα.'
SHEET = 'http://files.ping-pong.gr/TEST/A-D.jpg'
UNPLAYED = [('ΑΚΤΩΡ', 'ΔΟΚΙΜΗ *', ''), ('ΦΑΕΘΩΝ', 'ΑΚΤΩΡ', '5-2'), ('ΔΟΚΙΜΗ *', 'ΦΑΕΘΩΝ', '')]


def page(rows, notice=NOTICE):
    body = ''.join(f'<tr><td>{home}</td><td>{away}</td><td>{result}</td><td></td></tr>' for home, away, result in rows)
    return ('<h2>1η Αγωνιστική</h2><table><tr><th>Γηπεδούχος</th><th>Φιλοξενούμενος</th><th>Αποτέλεσμα</th>'
            f'<th>Προθεσμία</th></tr>{body}</table><p>{notice}</p>')


class FixtureDecisionTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.decisions = Path(directory.name) / 'data/fixture-decisions.json'
        self.decisions.parent.mkdir()
        patch = mock.patch.object(collect, 'ROOT', Path(directory.name))
        patch.start()
        self.addCleanup(patch.stop)
        self.decide(None)
        self.ids = [f['id'] for f in self.parse(UNPLAYED)]
        self.rule = {'printed': 'ΔΟΚΙΜΗ *', 'team': 'ΔΟΚΙΜΗ', 'notice': NOTICE, 'decision': 'expelled',
                     'prior': {}, 'fixtures': [self.ids[0], self.ids[2]]}

    def decide(self, rule, url=URL):
        self.decisions.write_text(json.dumps({url: rule} if rule else {}))

    def parse(self, rows, notice=NOTICE):
        return parse_fixture_tables(page(rows, notice), 's-1', URL, 'e-1')

    def test_a_team_that_is_out_loses_its_mark_and_its_fixtures_are_void(self):
        self.assertIn('expelled', VOIDING)
        for decision in sorted(VOIDING):
            with self.subTest(decision):
                self.decide({**self.rule, 'decision': decision})
                first, other, last = self.parse(UNPLAYED)
                self.assertEqual((first['away'], first['status'], first['administrative_status'], first['source_text']),
                                 ('ΔΟΚΙΜΗ', 'void', decision, {'away': 'ΔΟΚΙΜΗ *'}))
                self.assertEqual((last['home'], last['status']), ('ΔΟΚΙΜΗ', 'void'))
                self.assertEqual((other['status'], other['score']), ('reported', [5, 2]))
                self.assertNotIn('administrative_status', other)

    def test_a_result_from_before_the_expulsion_is_kept_beside_the_void_fixture(self):
        prior = {'home': 'ΑΚΤΩΡ', 'away': 'ΔΟΚΙΜΗ', 'score': [5, 1], 'sheet_url': SHEET}
        self.decide({**self.rule, 'prior': {self.ids[0]: prior}})
        first = self.parse(UNPLAYED)[0]
        self.assertEqual((first['status'], first['score'], first['original_result'], first['sheet_url']),
                         ('void', None, prior, SHEET))

    def test_a_result_from_before_the_expulsion_must_be_between_the_same_teams(self):
        prior = {'home': 'ΦΑΕΘΩΝ', 'away': 'ΔΟΚΙΜΗ', 'score': [5, 1], 'sheet_url': SHEET}
        self.decide({**self.rule, 'prior': {self.ids[0]: prior}})
        with self.assertRaisesRegex(DecisionNeedsReview, 'no longer matches'):
            self.parse(UNPLAYED)

    def test_a_result_or_sheet_printed_for_an_expelled_team_needs_review(self):
        self.decide(self.rule)
        for result in ('5-1', f'<a href="{SHEET}">φύλλο</a>'):
            with self.subTest(result), self.assertRaisesRegex(DecisionNeedsReview, 'Unexpected result'):
                self.parse([('ΑΚΤΩΡ', 'ΔΟΚΙΜΗ *', result), *UNPLAYED[1:]])

    def test_a_short_line_up_changes_the_name_but_keeps_the_result(self):
        rows = [('ΑΚΤΩΡ', 'ΔΟΚΙΜΗ *', '5-1'), *UNPLAYED[1:]]
        self.decide({**self.rule, 'decision': 'short_lineup'})
        first = self.parse(rows)[0]
        self.assertEqual((first['away'], first['score'], first['status'], first['administrative_status']),
                         ('ΔΟΚΙΜΗ', [5, 1], 'reported', 'short_lineup'))

    def test_an_edition_from_before_the_decision_is_read_as_printed(self):
        self.decide(self.rule)
        rows = [(home.replace(' *', ''), away.replace(' *', ''), result) for home, away, result in UNPLAYED]
        self.assertEqual([f['status'] for f in self.parse(rows, notice='')], ['scheduled', 'reported', 'scheduled'])

    def test_a_page_that_no_longer_matches_its_decision_needs_review(self):
        unmarked = [('ΑΚΤΩΡ', 'ΔΟΚΙΜΗ', ''), *UNPLAYED[1:]]
        for name, rows, notice in (
                ('the notice is gone', UNPLAYED, ''),
                ('one fixture lost its mark', unmarked, NOTICE),
                ('another fixture is marked', [*UNPLAYED, ('ΔΟΚΙΜΗ *', 'SWORD', '')], NOTICE),
                ('only the notice is left', [UNPLAYED[1]], NOTICE)):
            self.decide(self.rule)
            with self.subTest(name), self.assertRaisesRegex(DecisionNeedsReview, 'needs review'):
                self.parse(rows, notice)

    def test_a_decision_never_reaches_another_page(self):
        self.decide(self.rule, url='https://www.pofepa.gr/2026-27-other.html')
        self.assertEqual(self.parse(UNPLAYED)[0]['away'], 'ΔΟΚΙΜΗ *')


if __name__ == '__main__':
    unittest.main()
