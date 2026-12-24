"""Doubles games: found among workbook rows, linked to athletes, guarded and checked."""
import copy
from collections import Counter
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import data_guard
import dataset
import doubles
from collect import OverlayCache, uid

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


class TournamentTest(unittest.TestCase):
    URL = 'https://www.pofepa.gr/uploads/5/7/2/5/5725823/dipla.pdf'

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        body = b'%PDF invented'
        self.path = Path(folder.name) / (uid('', self.URL) + '.pdf')
        self.path.write_bytes(body)
        self.cache = OverlayCache(folder.name, folder.name)
        pair = lambda *names: {'names': [n for n, _ in names], 'players': [i for _, i in names], 'links': ['entry_list' if i else '' for _, i in names]}
        self.document = {
            'url': self.URL, 'sha256': hashlib.sha256(body).hexdigest(), 'name': 'ΔΙΠΛΑ', 'season': '2012-2013', 'region': 'south',
            'competition_region': 'attica-south', 'categories': [{
                'category': 'men', 'date': '2013-06-16',
                'pairs': [pair(('ΖΗΚΟΣ', 'p-1'), ('ΚΟΡΔΟΥΤΗΣ', 'p-3')), pair(('ΓΙΑΛΟΥΡΗΣ', 'p-4'), ('ΑΓΝΩΣΤΟΣ', ''))],
                'groups': [{'group': 'Α', 'page': 1, 'games': [{'pairs': [0, 1], 'score': [3, 1]}]}],
                'knockout': [{'round': 'semi', 'page': 2, 'games': [{'pairs': [0, 1], 'winner': 0, 'status': 'walkover'}]},
                             {'round': 'final', 'page': 2, 'games': [{'pairs': [1, 0], 'winner': 1}]}]}]}

    def read(self, document=None):
        events = {}
        return doubles.import_reviews(self.cache, events, {p['id']: p for p in PLAYERS}, [document or self.document]), events

    def test_groups_and_knockouts_become_games_in_the_order_of_the_document(self):
        games, events = self.read()
        self.assertEqual([(g['stage'], g.get('group'), g['order'], g['score'], g.get('winner'), g.get('status'), g['evidence'][0]['page']) for g in games],
                         [('group', 'Α', 1, [3, 1], None, None, 1), ('semi', None, 2, None, 0, 'walkover', 2), ('final', None, 3, None, 1, None, 2)])
        self.assertEqual([(e['kind'], e['season']) for e in events.values()], [('doubles', '2012-2013')])
        self.assertEqual(len({g['id'] for g in games}), 3)
        self.assertEqual([doubles.outcome(g) for g in games], [[3, 1], ['walkover', ''], ['lost', 'won']])

    def test_a_changed_document_or_a_wrong_athlete_stops_the_collection(self):
        wrong = copy.deepcopy(self.document)
        wrong['categories'][0]['pairs'][0]['players'][0] = 'p-5'
        with self.assertRaisesRegex(ValueError, 'name another athlete'):
            self.read(wrong)
        unknown = copy.deepcopy(self.document)
        unknown['categories'][0]['pairs'][0]['players'][0] = 'p-999'
        with self.assertRaisesRegex(ValueError, 'name another athlete'):
            self.read(unknown)
        self.path.write_bytes(b'%PDF another')
        with self.assertRaisesRegex(ValueError, 'document changed'):
            self.read()

    def test_the_guard_names_a_lost_or_changed_tournament_game(self):
        games, events = self.read()
        base = {'players': PLAYERS, 'clubs': [], 'snapshots': [], 'fixtures': [], 'coverage': {}, 'matches': [], 'events': list(events.values())}
        old = {**base, 'doubles': games}
        self.assertEqual(data_guard.problems(old, old), [])
        self.assertTrue(any('result(s) gone or changed' in line for line in data_guard.problems(old, {**base, 'doubles': games[:-1]})))
        for i, change in ((0, {'score': [1, 3]}), (1, {'winner': 1}), (2, {'winner': 0})):
            turned = copy.deepcopy(old)
            turned['doubles'][i].update(change)
            self.assertTrue(any('result(s) gone or changed' in line for line in data_guard.problems(old, turned)), change)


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

    def test_the_reviewed_documents_hold_618_tournament_games(self):
        games = [g for g in self.data['doubles'] if 'category' in g]
        self.assertEqual(Counter('group' if g['stage'] == 'group' else 'knockout' for g in games), {'group': 440, 'knockout': 178})
        self.assertEqual(sum(g.get('status') == 'walkover' for g in games), 17)
        self.assertEqual(sum(g['score'] is None and 'status' not in g for g in games), 7)
        self.assertEqual(Counter(g['category'] for g in games), {'men': 273, 'random': 161, 'mixed': 115, 'women': 36, 'open': 33})

    def test_every_knockout_pair_won_its_earlier_game(self):
        # In each category a pair that lost a knockout game never plays a later one.
        for document in json.loads(doubles.REVIEWS.read_text()):
            for category in document['categories']:
                out = set()
                for stage in category['knockout']:
                    for game in stage['games']:
                        self.assertFalse(out & set(game['pairs']), (document['url'], category['category'], stage['round']))
                    for game in stage['games']:
                        winner = game['winner'] if 'winner' in game else int(game['score'][1] > game['score'][0])
                        out.add(game['pairs'][1 - winner])

    def test_brothers_play_together_as_two_people(self):
        game = next(g for g in self.data['doubles'] if g.get('printed') == ['ΖΗΚΟΣ Σ./ΖΗΚΟΣ Κ.', 'ΚΟΡΔΟΥΤΗΣ/ΓΙΑΛΟΥΡΗΣ'])
        names = {p['id']: p['name'] for p in self.data['players']}
        self.assertEqual(names[game['players'][0][0]], 'ΖΗΚΟΣ ΣΩΤΗΡΙΟΣ')
        self.assertNotEqual(*game['players'][0])


if __name__ == '__main__':
    unittest.main()
