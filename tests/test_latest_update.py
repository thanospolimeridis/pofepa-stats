"""What the latest update brought: the record update.py writes and the page build.py derives."""
import copy
from datetime import date, timedelta
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import latest_update  # noqa: E402
from latest_update import highlights, page, player_order, ranking_change, record, teaser  # noqa: E402


def match(mid, date, p1, p2, score, source='s-book', names=None):
    return {'id': mid, 'date': date, 'event': 'e-1', 'p1': p1, 'p2': p2, 'score': score, 'source': source,
            'names': names or [p1.upper(), p2.upper()]}


def snapshot(period, rows, lst='ΓΕΝΙΚΟΣ', region='national'):
    return {'id': f'{region}:{period}:{lst}', 'period': period, 'list': lst, 'region': region, 'rows': rows}


def catalog():
    return {
        'coverage': {'as_of': '2026-12-07', 'ranking_periods': ['2026-09', '2026-10'],
                     'workbook_inventory': [{'period': '2026-10', 'imported': True, 'source': 's-book',
                                             'filename': 'rl_10_2026.xlsx'},
                                            {'period': '2026-09', 'imported': True, 'source': 's-old'}]},
        'sources': [{'id': 's-book', 'retrieved_at': '2026-11-26T06:24:23+00:00'}],
        'fixtures': [{'id': 'f-1', 'event': 'e-2', 'home': 'A', 'away': 'B', 'score': [5, 2], 'status': 'reported',
                      'clubs': ['c-a', None]},
                     {'id': 'f-2', 'event': 'e-2', 'home': 'C', 'away': 'D', 'score': None, 'status': 'scheduled'}],
        'matches': [match('m-old', '2026-09-10', 'p-a', 'p-b', [3, 0], source='s-old'),
                    match('m-up', '2026-10-05', 'p-c', 'p-a', [3, 2]),     # p-c (#9) beats p-a (#2): gap 7
                    match('m-small', '2026-10-06', 'p-b', 'p-a', [3, 1]),  # p-b (#3) beats p-a (#2): gap 1
                    match('m-fav', '2026-10-07', 'p-a', 'p-b', [3, 0]),    # the better-placed player wins
                    match('m-new', '2026-10-08', 'p-d', 'p-c', [0, 3])],   # p-d's first match
        'snapshots': [snapshot('2026-09', [['p-a', 2, 50.0], ['p-b', 3, 40.0], ['p-c', 9, 9.0], ['p-x', 10, 8.0]]),
                      snapshot('2026-09', [['p-a', 1, 50.0]], lst='BET 40-49'),
                      snapshot('2026-10', [['p-a', 1, 60.0], ['p-b', 2, 45.0], ['p-c', 5, 20.0], ['p-d', None, 0.0],
                                           ['p-e', 7, 3.0]])],
    }


RANKINGS = {'m-up': {'snapshot': 'national:2026-09:ΓΕΝΙΚΟΣ', 'ranks': [9, 2]},
            'm-small': {'snapshot': 'national:2026-09:ΓΕΝΙΚΟΣ', 'ranks': [3, 2]},
            'm-fav': {'snapshot': 'national:2026-09:ΓΕΝΙΚΟΣ', 'ranks': [2, 3]},
            'm-new': {'snapshot': 'national:2026-09:ΓΕΝΙΚΟΣ', 'ranks': [0, 9]}}  # an unranked side: no comparison


class RecordTests(unittest.TestCase):
    def test_stable_and_reissued_identical_games_keep_multiplicity(self):
        before, after = catalog(), catalog()
        after['matches'].insert(0, dict(after['matches'][0], id='extra'))
        self.assertEqual(record(before, after)['matches'], ['extra'])
        after['matches'][1]['id'] = 'reissued'
        self.assertEqual(len(record(before, after)['matches']), 1)

    def test_repositioned_draw_and_repeat_pair_do_not_lose_multiplicity(self):
        before, after = catalog(), catalog()
        a = after['fixtures'][0]
        after['fixtures'] = [dict(a, away='E'), dict(a, id='moved'), dict(a, id='repeat')]
        self.assertEqual(record(before, after)['fixtures'], ['f-1', 'repeat'])

    def test_new_results_by_score_and_content(self):
        before = catalog()
        after = copy.deepcopy(before)
        after['coverage']['as_of'] = '2026-12-14'
        after['coverage']['ranking_periods'].append('2026-11')
        after['fixtures'][1].update(score=[3, 5], status='reported')
        # A re-issued workbook re-keys an old result: same content, so not new.
        after['matches'][0]['id'] = 'm-old-rekeyed'
        after['matches'].append(match('m-late', '2026-10-30', 'p-a', 'p-c', [3, 1]))
        self.assertEqual(record(before, after), {
            'as_of': '2026-12-14', 'previous_as_of': '2026-12-07', 'fixtures': ['f-2'], 'matches': ['m-late'],
            'ranking_periods': ['2026-11']})

    def test_placeholder_athletes_compare_by_name(self):
        before = {'coverage': {'as_of': 'x'}, 'matches': [match('m-1', '2026-10-01', 'u-1', 'p-a', [3, 0], names=['ΝΕΟΣ Α', 'A'])]}
        after = {'coverage': {'as_of': 'y'}, 'matches': [match('m-2', '2026-10-01', 'u-9', 'p-a', [3, 0], names=['ΝΕΟΣ Α', 'A'])]}
        self.assertEqual(record(before, after)['matches'], [])

    def test_the_committed_record_names_reported_fixtures_of_the_catalog(self):
        from dataset import load
        committed = latest_update.read_record()
        self.assertIsNotNone(committed, 'data/latest-update.json is committed')
        data = load()
        scored = {f['id'] for f in data['fixtures'] if f.get('score')}
        self.assertLessEqual(set(committed['fixtures']), scored)
        self.assertLessEqual(set(committed['matches']), {m['id'] for m in data['matches']})
        self.assertLessEqual(committed['as_of'], data['coverage']['as_of'])
        self.assertEqual(latest_update.encode_record(committed),
                         (ROOT / latest_update.RECORD).read_text(encoding='utf-8'), 'written as update.py writes it')


class HighlightTests(unittest.TestCase):
    def setUp(self):
        self.data = catalog()
        self.order = player_order(self.data['matches'])
        self.periods = {s['id']: s['period'] for s in self.data['snapshots']}

    def test_upsets_rank_by_gap_and_skip_wins_by_the_better_placed(self):
        h = highlights(self.data['matches'][1:], RANKINGS, self.order, self.periods)
        self.assertEqual([u['match'] for u in h['upsets']], ['m-up', 'm-small'])
        self.assertEqual(h['upsets'][0], {'match': 'm-up', 'date': '2026-10-05', 'event': 'e-1', 'winner': 'p-c',
                                          'loser': 'p-a', 'ranks': [9, 2], 'score': [3, 2], 'period': '2026-09'})
        self.assertEqual(h['upsets_total'], 2)

    def test_first_appearances_and_milestones(self):
        h = highlights(self.data['matches'][1:], RANKINGS, self.order, self.periods)
        self.assertEqual(h['debuts'], [{'player': 'p-c', 'date': '2026-10-05', 'match': 'm-up'},
                                       {'player': 'p-d', 'date': '2026-10-08', 'match': 'm-new'}])
        self.assertEqual(h['milestones'], [])
        days = [date(2026, 1, 1) + timedelta(days=n) for n in range(100)]
        many = [match(f'm-{n:03}', day.isoformat(), 'p-a', f'p-{n}', [3, 0]) for n, day in enumerate(days)]
        h = highlights(many[-1:], {}, player_order(many), {})
        self.assertEqual([(m['player'], m['count']) for m in h['milestones']], [('p-a', 100)])

    def test_comparable_matches_the_athlete_pages(self):
        self.assertTrue(latest_update.comparable({'snapshot': 's', 'ranks': [1, 2]}))
        for bad in (None, {}, {'snapshot': '', 'ranks': [1, 2]}, {'snapshot': 's', 'ranks': [1]},
                    {'snapshot': 's', 'ranks': [0, 2]}, {'snapshot': 's', 'ranks': [True, 2]},
                    {'snapshot': 's', 'ranks': [1.0, 2]}):
            self.assertFalse(latest_update.comparable(bad), bad)


class PageTests(unittest.TestCase):
    def test_ranking_entries_and_exits_against_the_nearest_earlier_general_list(self):
        change = ranking_change(catalog())
        self.assertEqual((change['period'], change['previous']), ('2026-10', '2026-09'))
        self.assertEqual(change['entries'], [['p-e', 7, 3.0], ['p-d', None, 0.0]])
        self.assertEqual(change['exits'], [['p-x', 10, 8.0]])
        self.assertEqual((change['entries_total'], change['exits_total']), (2, 1))

    def test_an_update_with_team_results_only(self):
        data = catalog()
        update = {'as_of': '2026-12-07', 'previous_as_of': '2026-12-05', 'fixtures': ['f-1', 'f-gone'],
                  'matches': [], 'ranking_periods': []}
        result = page(data, RANKINGS, update)
        self.assertTrue(result['update']['current'])
        self.assertEqual(result['update']['unmatched'], 1)
        self.assertEqual(result['update']['fixtures'], [{'id': 'f-1', 'event': 'e-2', 'home': 'A', 'away': 'B',
                                                         'score': [5, 2], 'clubs': ['c-a', None], 'date': ''}])
        self.assertIsNone(result['update']['singles'])
        self.assertEqual(result['workbook']['period'], '2026-10')
        self.assertEqual(result['workbook']['files'], [{'source': 's-book', 'filename': 'rl_10_2026.xlsx',
                                                        'retrieved': '2026-11-26'}])
        self.assertEqual(result['workbook']['matches'], 4)
        self.assertNotIn('in_update', result['workbook'])
        self.assertNotIn('match_ids', result['workbook'])
        self.assertEqual(teaser(result), {'as_of': '2026-12-07', 'current': True, 'fixtures': 1, 'matches': 0,
                                          'ranking_periods': []})

    def test_an_update_that_brought_the_workbook_and_a_later_change(self):
        data = catalog()
        data['coverage']['as_of'] = '2026-12-09'
        update = {'as_of': '2026-12-07', 'fixtures': [], 'ranking_periods': ['2026-10'],
                  'matches': ['m-up', 'm-small', 'm-fav', 'm-new']}
        result = page(data, RANKINGS, update)
        self.assertFalse(result['update']['current'])
        self.assertTrue(result['workbook']['in_update'])
        self.assertEqual(result['update']['singles']['upsets_total'], 2)
        self.assertEqual(teaser(result)['matches'], 4)

    def test_a_workbook_partly_archived_before_its_update(self):
        # Results already imported from match sheets are not new when the workbook brings them again.
        data = catalog()
        update = {'as_of': '2026-12-07', 'fixtures': [], 'ranking_periods': ['2026-10'], 'matches': ['m-new']}
        result = page(data, RANKINGS, update)
        self.assertTrue(result['workbook']['in_update'])
        self.assertEqual((result['update']['singles']['matches'], result['workbook']['matches']), (1, 4))
        update['ranking_periods'] = []  # the same results, without the month: a separate block
        self.assertNotIn('in_update', page(data, RANKINGS, update)['workbook'])

    def test_without_a_record(self):
        result = page(catalog(), RANKINGS, None)
        self.assertIsNone(result['update'])
        self.assertIsNone(teaser(result))
        self.assertEqual(json.loads(json.dumps(result)), result, 'plain JSON')


if __name__ == '__main__':
    unittest.main()
