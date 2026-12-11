"""The Records page's data: unofficial records counted from the archive (scripts/records.py)."""
from itertools import product
from pathlib import Path
import random
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import records  # noqa: E402
from records import athletes, coverage, leaders, longest_win_range, page, scope_records  # noqa: E402
from latest_update import highlights, player_order  # noqa: E402
from dataset import encode  # noqa: E402


def match(mid, date, p1, p2, score, event='e-new', region='south', regions=None):
    return {'id': mid, 'date': date, 'event': event, 'p1': p1, 'p2': p2, 'score': score,
            'region': region, 'regions': regions or [region]}


def catalog(matches):
    return {'coverage': {'as_of': '2026-12-07'},
            'events': [{'id': 'e-old', 'season': '2024-2025'}, {'id': 'e-new', 'season': '2025-2026'}],
            'snapshots': [{'id': 'national:2025-09:ΓΕΝΙΚΟΣ', 'period': '2025-09'}],
            'matches': matches}


def days(*pairs):
    return [(f'2025-01-{i + 1:02}', wins, losses) for i, (wins, losses) in enumerate(pairs)]


class StreakTests(unittest.TestCase):
    """The same cases tests/athlete-stats.js checks for longestWinRange."""

    def test_known_ranges(self):
        pick = lambda d: (longest_win_range(d)['min'], longest_win_range(d)['max'])
        self.assertEqual(pick(days((5, 1))), (3, 5), 'five wins and one loss in a day: at least 3 in a row')
        self.assertEqual(pick(days((2, 0), (1, 1), (2, 0))), (3, 3))
        self.assertEqual(pick(days((2, 0), (2, 1), (2, 0))), (3, 4))
        self.assertEqual(longest_win_range(days((0, 3))), {'min': 0, 'max': 0, 'from': None, 'to': None})

    def test_range_is_exact_over_every_order_of_each_day(self):
        rng = random.Random(7)
        for _ in range(150):
            mix = days(*((rng.randint(0, 3), rng.randint(0, 2)) for _ in range(rng.randint(1, 4))))
            mix = [d for d in mix if d[1] or d[2]]
            orders = [sorted({''.join(p) for p in product('WL', repeat=w + l) if p.count('W') == w}) for _, w, l in mix]
            runs = [max(len(r) for r in ''.join(choice).split('L')) for choice in product(*orders)]
            result = longest_win_range(mix)
            self.assertEqual((result['min'], result['max']), (min(runs), max(runs)), mix)

    def test_dates_are_the_days_of_the_longest_possible_run(self):
        result = longest_win_range(days((1, 0), (0, 1), (2, 0), (3, 1), (1, 2), (4, 0)))
        # Best order: day 3's two wins, then day 4's three wins first: 5 in a row over days 3-4.
        self.assertEqual((result['max'], result['from'], result['to']), (5, '2025-01-03', '2025-01-04'))
        # A single mixed day runs from that day to itself; the earliest of equal runs is kept.
        self.assertEqual(longest_win_range(days((2, 1), (0, 1), (2, 1)))['from'], '2025-01-01')


class AthleteTests(unittest.TestCase):
    def setUp(self):
        self.matches = [
            match('m1', '2024-10-01', 'p-a', 'p-b', [3, 2], event='e-old'),
            match('m2', '2025-10-01', 'p-a', 'u-x', [3, 0]),
            match('m3', '2025-10-01', 'p-b', 'p-a', [3, 2]),
            match('m4', '2025-11-01', 'u-x', 'p-b', [3, 1]),
        ]

    def test_figures_follow_the_athlete_pages(self):
        figures = athletes(self.matches, {'e-old': '2024-2025', 'e-new': '2025-2026'})
        a = figures['p-a']
        self.assertEqual((a['played'], a['wins'], a['deciding'], a['deciding_wins']), (3, 2, 2, 1))
        self.assertEqual((a['first'], a['last'], a['seasons']), ('2024-10-01', '2025-10-01', ['2024-2025', '2025-2026']))
        self.assertEqual((a['streak']['min'], a['streak']['max']), (1, 2), 'a mixed day gives a range')

    def test_placeholders_hold_nothing_but_count_for_opponents(self):
        figures = athletes(self.matches, {})
        self.assertNotIn('u-x', figures)
        self.assertEqual(figures['p-b']['played'], 3, "a match against a placeholder counts for the athlete")
        rankings = {'m4': {'snapshot': 'national:2025-09:ΓΕΝΙΚΟΣ', 'ranks': [50, 2]},
                    'm3': {'snapshot': 'national:2025-09:ΓΕΝΙΚΟΣ', 'ranks': [9, 4]}}
        lists = scope_records(self.matches, {}, rankings, {}, {'matches': 1, 'deciding': 1})['lists']
        self.assertEqual([u['match'] for u in lists['upsets']['rows']], ['m3'], 'a placeholder never appears in an upset')


class LeaderTests(unittest.TestCase):
    def test_shared_ranks_and_ties_beyond_the_list(self):
        entries = [{'player': f'p-{i:02}', 'n': n} for i, n in enumerate([9, 7, 7, 5] + [3] * 10)]
        result = leaders(entries, lambda e: e['n'], lambda e: (-e['n'], e['player']), lambda e: {'player': e['player']})
        self.assertEqual([r['rank'] for r in result['rows']], [1, 2, 2, 4, 5, 5, 5, 5, 5, 5])
        self.assertEqual((result['more_tied'], result['eligible']), (4, 14))

    def test_minimums_and_rates(self):
        matches = [match(f'm{i}', f'2025-10-{i + 1:02}', 'p-few', 'p-many', [3, 0]) for i in range(3)]
        matches += [match(f'n{i}', f'2025-11-{i + 1:02}', 'p-many', 'p-other', [3, 2]) for i in range(5)]
        lists = scope_records(matches, {}, {}, {}, {'matches': 4, 'deciding': 5})['lists']
        self.assertEqual([r['player'] for r in lists['win_rate']['rows']], ['p-many', 'p-other'], 'p-few is under the minimum')
        self.assertEqual(lists['win_rate']['rows'][0], {'rank': 1, 'player': 'p-many', 'wins': 5, 'played': 8})
        self.assertEqual(lists['deciding_rate']['rows'][0], {'rank': 1, 'player': 'p-many', 'wins': 5, 'deciding': 5})
        self.assertEqual(lists['deciding_wins']['rows'][0]['player'], 'p-many')
        self.assertEqual(lists['streak']['rows'][0], {'rank': 1, 'player': 'p-many', 'min': 5, 'max': 5,
                                                      'from': '2025-11-01', 'to': '2025-11-05'})


class UpsetTests(unittest.TestCase):
    def test_same_upsets_as_the_whats_new_page(self):
        rng = random.Random(3)
        ids = [f'p-{i}' for i in range(8)]
        matches, rankings = [], {}
        for i in range(60):
            a, b = rng.sample(ids, 2)
            m = match(f'm-{i:02}', f'2025-10-{1 + i % 28:02}', a, b, rng.choice([[3, 0], [1, 3], [3, 2]]))
            matches.append(m)
            if i % 7:
                rankings[m['id']] = {'snapshot': 'national:2025-09:ΓΕΝΙΚΟΣ', 'ranks': rng.sample(range(1, 400), 2)}
        periods = {'national:2025-09:ΓΕΝΙΚΟΣ': '2025-09'}
        expected = highlights(matches, rankings, player_order(matches), periods)
        result = scope_records(matches, {}, rankings, periods, {'matches': 1, 'deciding': 1})['lists']['upsets']
        self.assertEqual(result['eligible'], expected['upsets_total'])
        self.assertEqual([{k: v for k, v in r.items() if k != 'rank'} for r in result['rows']], expected['upsets'])
        gaps = [r['ranks'][0] - r['ranks'][1] for r in result['rows']]
        self.assertEqual(gaps, sorted(gaps, reverse=True))


class PageTests(unittest.TestCase):
    def setUp(self):
        rng = random.Random(11)
        ids = [f'p-{i}' for i in range(12)] + ['u-1']
        self.matches = []
        for i in range(400):
            a, b = rng.sample(ids, 2)
            event = 'e-new' if i % 3 else 'e-old'
            region = rng.choice(['south', 'north'])
            self.matches.append(match(f'm-{i:03}', f'{2024 + (i % 3 == 0)}-{1 + i % 12:02}-{1 + i % 27:02}',
                                      a, b, rng.choice([[3, 0], [3, 1], [3, 2], [2, 3], [0, 3]]), event, region,
                                      ['north', 'south'] if i % 10 == 0 else None))
        self.rankings = {m['id']: {'snapshot': 'national:2025-09:ΓΕΝΙΚΟΣ', 'ranks': [1 + i % 40, 1 + (i * 7) % 40]}
                         for i, m in enumerate(self.matches)}

    def test_input_order_never_changes_the_output(self):
        built = encode(page(catalog(self.matches), self.rankings))
        shuffled = list(self.matches)
        random.Random(5).shuffle(shuffled)
        self.assertEqual(encode(page(catalog(shuffled), self.rankings)), built)

    def test_scopes_and_coverage(self):
        result = page(catalog(self.matches), self.rankings)
        self.assertEqual(result['season'], '2025-2026', 'the newest season with matches')
        season = result['scopes']['season']
        self.assertEqual(season['matches'], sum(m['event'] == 'e-new' for m in self.matches))
        self.assertNotIn('span', season['lists'], 'careers are all-time only')
        self.assertIn('span', result['scopes']['all']['lists'])
        self.assertEqual(result['minimums'], records.MINIMUMS)
        for lst in result['scopes']['all']['lists'].values():
            self.assertLessEqual(len(lst['rows']), records.TOP)
        holders = {r.get('player') for s in result['scopes'].values() for lst in s['lists'].values() for r in lst['rows']}
        self.assertFalse({h for h in holders if h and h.startswith('u-')})
        c = coverage(catalog(self.matches))
        self.assertEqual(c['matches'], 400)
        self.assertEqual(c['placeholders'], 1)
        self.assertEqual({r['region'] for r in c['regions']}, {'south', 'north'})
        self.assertEqual(sum(n for _, n in c['years']), 400)
        self.assertEqual(sum(r['matches'] for r in c['regions']), 400, 'each match counts once')
        south = [m['date'] for m in self.matches if m['region'] == 'south']
        self.assertEqual(next(r for r in c['regions'] if r['region'] == 'south')['first'], min(south))

    def test_span_and_seasons(self):
        lists = page(catalog(self.matches), self.rankings)['scopes']['all']['lists']
        top = lists['span']['rows'][0]
        own = sorted(m['date'] for m in self.matches if top['player'] in (m['p1'], m['p2']))
        self.assertEqual((top['first'], top['last']), (own[0], own[-1]))
        self.assertEqual(lists['seasons']['rows'][0]['seasons'], 2)

    def test_divisions(self):
        self.assertEqual([records.division(c) for c in ('BET 40-49', 'ANE 70+', 'ΓΥΝ ΑΝΕ', 'ΓΥΝ BET', 'ΓΥΝ', '', None)],
                         ['BET', 'ANE', 'ANE', 'BET', None, None, None])
        data = catalog(self.matches)
        data['players'] = [{'id': f'p-{i}', 'category': ['BET 50-59', 'ΓΥΝ ΑΝΕ', ''][i % 3]} for i in range(12)]
        of = {p['id']: records.division(p['category']) for p in data['players']}
        result = page(data, self.rankings)
        self.assertEqual(list(result['divisions']), ['BET', 'ANE'])
        for name, scopes in result['divisions'].items():
            for scope, own in scopes.items():
                overall = result['scopes'][scope]
                self.assertEqual(own['matches'], overall['matches'], 'every match counts')
                self.assertEqual(own['athletes'], sum(1 for pid, d in of.items() if d == name), name)
                self.assertEqual(list(own['lists']), list(overall['lists']))
                self.assertTrue(own['lists']['played']['rows'] and own['lists']['upsets']['rows'], name + ' ' + scope)
                for key, lst in own['lists'].items():
                    holder = 'winner' if key == 'upsets' else 'player'
                    self.assertTrue(all(of.get(r[holder]) == name for r in lst['rows']), f'{name} {scope} {key}')
                    # Whole-career figures: an overall holder of this division keeps the same row, rank aside.
                    mine = {r[holder] if key != 'upsets' else r['match']: r for r in lst['rows']}
                    for row in overall['lists'][key]['rows']:
                        if of.get(row[holder]) == name and (row[holder] if key != 'upsets' else row['match']) in mine:
                            other = mine[row[holder] if key != 'upsets' else row['match']]
                            self.assertEqual({k: v for k, v in row.items() if k != 'rank'},
                                             {k: v for k, v in other.items() if k != 'rank'})
        self.assertEqual(page(catalog(self.matches), self.rankings)['divisions']['BET']['all']['lists']['played']['rows'], [],
                         'no category, no division')


if __name__ == '__main__':
    unittest.main()
