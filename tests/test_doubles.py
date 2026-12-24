"""Doubles games: found among workbook rows, linked to athletes, guarded and checked."""
import copy
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import data_guard
import dataset
import doubles

PLAYERS = [
    {'id': 'p-1', 'name': 'ΖΗΚΟΣ ΣΩΤΗΡΙΟΣ'}, {'id': 'p-2', 'name': 'ΖΗΚΟΣ ΚΩΝΣΤΑΝΤΙΝΟΣ'}, {'id': 'p-3', 'name': 'ΚΟΡΔΟΥΤΗΣ ΙΩΑΝΝΗΣ'},
    {'id': 'p-4', 'name': 'ΓΙΑΛΟΥΡΗΣ ΛΟΥΚΑΣ'}, {'id': 'p-5', 'name': 'ΚΟΥΣΤΑΣ ΣΠΥΡΙΔΩΝ'}, {'id': 'p-6', 'name': 'ΖΩΡΖΟΣ ΙΑΚΩΒΟΣ'},
]


def single(p1, p2, names, clubs, day='2019-01-10', score=(3, 0), mid=None):
    return {'id': mid or f'm-{p1}{p2}{day}', 'date': day, 'event': 'e-1', 'region': 'south', 'regions': ['south'], 'p1': p1, 'p2': p2,
            'names': names, 'score': list(score), 'clubs': clubs, 'source': 's-1', 'row': 5, 'evidence': [{'source': 's-1', 'row': 5}]}


def pair_row(left, right, clubs=('c-A', 'c-B'), day='2019-03-01', **more):
    return single('u-' + left, 'u-' + right, [left, right], list(clubs), day, **more)


SEEN = [
    single('p-1', 'p-3', ['ΖΗΚΟΣ ΣΩΤΗΡΙΟΣ', 'ΚΟΡΔΟΥΤΗΣ ΙΩΑΝΝΗΣ'], ['c-A', 'c-B']),
    single('p-2', 'p-4', ['ΖΗΚΟΣ ΚΩΝΣΤΑΝΤΙΝΟΣ', 'ΓΙΑΛΟΥΡΗΣ ΛΟΥΚΑΣ'], ['c-A', 'c-B']),
    single('p-5', 'u-x', ['ΚΟΥΣΤΑΣ ΣΠΥΡΙΔΩΝ', 'ΚΟΥΣΤΑΣ ΣΠΥΡΟΣ'], ['c-C', 'c-C']),
    single('p-6', 'u-y', ['ΖΩΡΖΟΣ ΙΑΚΩΒΟΣ', 'ΖΩΡΖΟΣ ΙΩΑΝΝΗΣ'], ['c-C', 'c-C']),
]


class PairTest(unittest.TestCase):
    def test_a_pair_is_two_surnames(self):
        for text, expected in {
            'ΚΟΡΔΟΥΤΗΣ/ΓΙΑΛΟΥΡΗΣ': ['ΚΟΡΔΟΥΤΗΣ', 'ΓΙΑΛΟΥΡΗΣ'],
            'ΑΘΑΝΑΣΟΠΟΥΛΟΣ Β./ ΜΑΡΓΚΑΣ Κ.': ['ΑΘΑΝΑΣΟΠΟΥΛΟΣ Β.', 'ΜΑΡΓΚΑΣ Κ.'],
            'ZBI / ΠΑΠΑΝΤΩΝΙΟΥ': ['ZBI', 'ΠΑΠΑΝΤΩΝΙΟΥ'],
            'ΣΤΕΡΓΙΟΥ-ΑΓΟΡΑΣΤΑΚΗΣ': ['ΣΤΕΡΓΙΟΥ', 'ΑΓΟΡΑΣΤΑΚΗΣ'],
            'ΠΕΤΡΙΔΗΣ ΚΩΝ/ΝΟΣ του Π./ΖΑΠΑΡΤΑΣ': ['ΠΕΤΡΙΔΗΣ ΚΩΝ/ΝΟΣ του Π.', 'ΖΑΠΑΡΤΑΣ'],
        }.items():
            self.assertEqual(doubles.pair(text), expected, text)

    def test_one_athlete_is_no_pair(self):
        for text in ('ΤΟΜΑΡΑΣ ΚΩΝ/ΝΟΣ', 'ΕΛΕΥΘΕΡΙΑΔΗΣ ΑΛΕΞ/ΔΡΟΣ', 'ΕΛΕΥΘΕΡΙΑΔΗΣ ΑΛΕΞ/ΡΟΣ', 'ΣΙΔΗΡΟΠΟΥΛΟΣ ΚΩΝ/ΝΤΙΝΟΣ',
                     'ΣΟΥΓΙΟΥΛΤΖΟΓΛΟΥ ΝΙΚΟΛΑΟΣ-ΕΡΡΙΚΟΣ', 'ΠΑΠΑΔΗΜΗΤΡΙΟΥ ΜΙΧΑΗΛ - ΙΑΣΩΝ', 'ΚΟΡΔΟΥΤΗΣ', 'Α/Β', ''):
            self.assertIsNone(doubles.pair(text), text)

    def test_doubles_need_a_pair_on_both_sides_and_no_recognised_athlete(self):
        self.assertTrue(doubles.is_doubles(pair_row('ΑΑΑΑ/ΒΒΒΒ', 'ΓΓΓΓ-ΔΔΔΔ')))
        self.assertFalse(doubles.is_doubles(pair_row('ΜΑΥΡΟΜΜΑΤΗΣ ΙΩΣΗΦ / ΣΠΥΡΙΔΩΝ', 'ΑΛΑΤΙΝΗΣ ΑΣΤΕΡΙΟΣ')))
        self.assertFalse(doubles.is_doubles(pair_row('ΤΟΜΑΡΑΣ ΚΩΝ/ΝΟΣ', 'ΛΙΟΓΑΣ ΚΩΝ/ΝΟΣ')))
        self.assertFalse(doubles.is_doubles({**pair_row('ΑΑΑΑ/ΒΒΒΒ', 'ΓΓΓΓ/ΔΔΔΔ'), 'p1': 'p-1'}))


class LinkTest(unittest.TestCase):
    def split(self, *rows):
        return doubles.split([*SEEN, *rows], PLAYERS, [])[1]

    def test_the_row_moves_whole(self):
        row = pair_row('ΖΗΚΟΣ Σ./ΖΗΚΟΣ Κ.', 'ΚΟΡΔΟΥΤΗΣ/ΓΙΑΛΟΥΡΗΣ', score=(1, 3))
        singles, games = doubles.split([*SEEN, row], PLAYERS, [])
        self.assertEqual(singles, SEEN)
        self.assertEqual(games[0]['players'], [['p-1', 'p-2'], ['p-3', 'p-4']])
        again = doubles.as_row(games[0])
        self.assertEqual({k: again[k] for k in row}, row, 'Nothing of the source row is lost')

    def test_brothers_need_an_initial_and_never_partner_themselves(self):
        game, = self.split(pair_row('ΖΗΚΟΣ/ΑΓΝΩΣΤΟΣ', 'ΚΟΡΔΟΥΤΗΣ/ΚΟΡΔΟΥΤΗΣ'))
        self.assertEqual(game['players'], [['', ''], ['', '']])
        self.assertEqual(game['links'], [['', ''], ['', '']])

    def test_another_spelling_is_the_same_person_another_first_name_is_not(self):
        game, = self.split(pair_row('ΚΟΥΣΤΑΣ/ΖΩΡΖΟΣ', 'ΚΟΡΔΟΥΤΗΣ/ΓΙΑΛΟΥΡΗΣ', clubs=('c-C', 'c-B')))
        self.assertEqual(game['players'][0], ['p-5', ''])

    def test_the_team_decides_before_the_season_and_years_apart_link_nobody(self):
        game, = self.split(pair_row('ΚΟΡΔΟΥΤΗΣ/ΖΗΚΟΣ', 'ΓΙΑΛΟΥΡΗΣ/ΑΛΛΟΣ', clubs=('c-Z', 'c-B')))
        self.assertEqual((game['players'][0], game['links'][0]), (['p-3', ''], [doubles.SEASON, '']))
        self.assertEqual(game['links'][1], [doubles.TEAM, ''])
        old, = self.split(pair_row('ΚΟΡΔΟΥΤΗΣ/ΓΙΑΛΟΥΡΗΣ', 'ΖΗΚΟΣ Σ./ΖΗΚΟΣ Κ.', day='2015-03-01'))
        self.assertEqual(old['players'], [['', ''], ['', '']])


class GuardTest(unittest.TestCase):
    def setUp(self):
        self.row = pair_row('ΖΗΚΟΣ Σ./ΖΗΚΟΣ Κ.', 'ΚΟΡΔΟΥΤΗΣ/ΓΙΑΛΟΥΡΗΣ')
        base = {'players': PLAYERS, 'clubs': [], 'snapshots': [], 'fixtures': [], 'coverage': {},
                'events': [{'id': 'e-1', 'name': 'Κύπελλο', 'season': '2018-2019', 'kind': 'singles'}]}
        self.old = {**base, 'matches': [*SEEN, self.row]}
        singles, games = doubles.split(self.old['matches'], PLAYERS, [])
        self.new = {**base, 'matches': singles, 'doubles': games}

    def test_a_moved_game_is_named_and_not_lost(self):
        lines = data_guard.problems(self.old, self.new)
        self.assertEqual(len(lines), 1, lines)
        self.assertIn('moved: 1 singles result(s) now listed as doubles: 2019-03-01', lines[0])
        self.assertEqual(data_guard.problems(self.new, self.new), [])

    def test_a_lost_or_changed_game_is_named(self):
        self.assertTrue(any('result(s) gone or changed' in line for line in data_guard.problems(self.new, {**self.new, 'doubles': []})))
        changed = copy.deepcopy(self.new)
        changed['doubles'][0]['score'] = [2, 3]
        self.assertTrue(any('result(s) gone or changed' in line for line in data_guard.problems(self.new, changed)))

    def test_a_player_linked_to_somebody_else_is_named(self):
        changed = copy.deepcopy(self.new)
        changed['doubles'][0]['players'][0][0] = 'p-5'
        self.assertEqual(sum('no longer linked to the same athlete' in line for line in data_guard.problems(self.new, changed)), 1)


class ArchiveTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = dataset.load()

    def test_no_pair_is_left_among_singles_or_athletes(self):
        self.assertFalse([m['names'] for m in self.data['matches'] if doubles.is_doubles(m)])
        self.assertFalse([p['name'] for p in self.data['players'] if p['id'].startswith('u-') and '/' in p['name'] and doubles.pair(p['name'])
                          and p['name'] not in ('ΜΑΥΡΟΜΜΑΤΗΣ ΙΩΣΗΦ / ΣΠΥΡΙΔΩΝ', 'ΜΠΕΡΤΣΑΣ ΤΡΙΑΝΤΑΦΥΛΛΟΣ/ΑΛΕΞΙΟΣ')])

    def test_the_workbooks_hold_943_doubles(self):
        games = [g for g in self.data['doubles'] if g.get('printed')]
        self.assertEqual(len(games), 943)
        self.assertEqual({g['date'][:4] for g in games}, {str(y) for y in range(2012, 2020)})

    def test_brothers_play_together_as_two_people(self):
        game = next(g for g in self.data['doubles'] if g.get('printed') == ['ΖΗΚΟΣ Σ./ΖΗΚΟΣ Κ.', 'ΚΟΡΔΟΥΤΗΣ/ΓΙΑΛΟΥΡΗΣ'])
        names = {p['id']: p['name'] for p in self.data['players']}
        self.assertEqual(names[game['players'][0][0]], 'ΖΗΚΟΣ ΣΩΤΗΡΙΟΣ')
        self.assertNotEqual(*game['players'][0])


if __name__ == '__main__':
    unittest.main()
