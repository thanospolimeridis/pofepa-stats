"""scripts/data_guard.py: what counts as published data lost, rewritten, or changed in a closed period."""
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import data_guard  # noqa: E402
import dataset  # noqa: E402

GIT_ENV = {'GIT_AUTHOR_NAME': 'Test', 'GIT_AUTHOR_EMAIL': 'test@example.invalid',
           'GIT_COMMITTER_NAME': 'Test', 'GIT_COMMITTER_EMAIL': 'test@example.invalid'}


def match(mid, date, p1, p2, names, score, event='e-wb', origin=None):
    return {'id': mid, 'date': date, 'p1': p1, 'p2': p2, 'names': names, 'score': score, 'event': event,
            **({'origin': origin} if origin else {})}


def snapshot(period, rows, name='ΓΕΝΙΚΟΣ'):
    return {'id': f's-{period}-{name}', 'period': period, 'list': name, 'region': 'national', 'source': 's-wb',
            'rows': [[pid, rank, points, 'c-1', 'ANE', n + 2] for n, (pid, rank, points) in enumerate(rows)]}


def catalog():
    """Rankings from 2018-01 to 2026-10, an old season and the two open ones."""
    return {
        'players': [{'id': 'p-1', 'name': 'ΑΛΦΑ ΑΝΝΑ'}, {'id': 'p-2', 'name': 'ΒΗΤΑ ΒΑΣΩ'},
                    {'id': 'p-3', 'name': 'ΓΑΜΑ ΓΙΩΡΓΟΣ'}, {'id': 'u-old', 'name': 'ΔΕΛΤΑ ΖΑΚ'}],
        'matches': [
            match('m-2018', '2018-01-20', 'p-1', 'p-2', ['ΑΛΦΑ ΑΝΝΑ', 'ΒΗΤΑ ΒΑΣΩ'], [3, 1]),
            match('m-a', '2026-10-04', 'p-1', 'p-3', ['ΑΛΦΑ ΑΝΝΑ', 'ΓΑΜΑ ΓΙΩΡΓΟΣ'], [3, 0]),
            match('m-b', '2026-10-11', 'p-2', 'u-old', ['ΒΗΤΑ ΒΑΣΩ', 'ΔΕΛΤΑ ΖΑΚ'], [2, 3]),
            # A single imported from a reviewed sheet before any workbook carried it.
            match('m-sheet', '2026-10-29', 'p-3', 'p-1', ['ΓΑΜΑ ΓΙΩΡΓΟΣ', 'ΑΛΦΑ ΑΝΝΑ'], [3, 2], 'e-sheets', 'match_sheet'),
        ],
        'snapshots': [snapshot('2018-01', [('p-1', 1, 10.0), ('p-2', 2, 5.0)]),
                      snapshot('2026-10', [('p-1', 1, 20.0), ('p-2', 2, 15.0), ('p-3', 3, 1.0)])],
        'events': [{'id': 'e-old', 'name': 'Α1 2018', 'season': '2017-2018', 'kind': 'fixtures'},
                   {'id': 'e-prev', 'name': 'Α1 2025', 'season': '2025-2026', 'kind': 'fixtures'},
                   {'id': 'e-now', 'name': 'Α1 2026', 'season': '2026-2027', 'kind': 'fixtures'},
                   {'id': 'e-wb', 'name': 'Workbook', 'season': '2026-2027', 'kind': 'singles'},
                   {'id': 'e-sheets', 'name': 'Α1 · Φύλλα αγώνων', 'season': '2026-2027', 'kind': 'singles'}],
        'fixtures': [
            {'id': 'f-old', 'event': 'e-old', 'home': 'Χ', 'away': 'Ψ', 'score': [5, 1], 'status': 'reported', 'date': '2018-01-10'},
            {'id': 'f-1', 'event': 'e-now', 'home': 'ΑΚΤΩΡ', 'away': 'ΑΤΝ', 'score': [5, 3], 'status': 'reported', 'date': '2026-11-02'},
            {'id': 'f-2', 'event': 'e-now', 'home': 'ΠΡΟΟΔΟΣ', 'away': 'PLAYS7', 'score': None, 'status': 'scheduled', 'date': '2026-12-12'},
        ],
    }


class OrdinaryMonthTests(unittest.TestCase):
    def test_a_new_month_and_new_results_are_quiet_even_when_ids_and_events_move(self):
        before, after = catalog(), catalog()
        # The November workbook carries the sheet-imported single under its own competition and id,
        # gives the placeholder athlete a new id, and the sheet-only event and placeholder disappear.
        after['matches'][3] = match('m-wb-29', '2026-10-29', 'p-1', 'p-3', ['ΑΛΦΑ ΑΝΝΑ', 'ΓΑΜΑ ΓΙΩΡΓΟΣ'], [2, 3])
        after['matches'][2] = match('m-b2', '2026-10-11', 'p-2', 'u-new', ['ΒΗΤΑ ΒΑΣΩ', 'ΔΕΛΤΑ ΖΑΚ'], [2, 3])
        after['players'][3] = {'id': 'u-new', 'name': 'ΔΕΛΤΑ ΖΑΚ'}
        after['events'] = after['events'][:4]
        after['matches'].append(match('m-new', '2026-11-08', 'p-2', 'p-3', ['ΒΗΤΑ ΒΑΣΩ', 'ΓΑΜΑ ΓΙΩΡΓΟΣ'], [3, 0]))
        after['snapshots'].append(snapshot('2026-11', [('p-1', 1, 22.0), ('p-3', 2, 4.0)]))
        # A team result arrives and a fixture is rescheduled.
        after['fixtures'][2].update(score=[2, 5], status='reported')
        after['fixtures'][1]['date'] = '2026-11-03'
        self.assertEqual(data_guard.problems(before, after), [])


class LostTests(unittest.TestCase):
    def setUp(self):
        self.before, self.after = catalog(), catalog()

    def test_a_dropped_or_corrected_result_is_listed(self):
        self.after['matches'][2]['score'] = [3, 2]  # was 2-3
        del self.after['matches'][1]
        found = data_guard.lost(self.before, self.after)
        self.assertEqual(found, ['2 result(s) gone or changed: 2026-10-04 ΑΛΦΑ ΑΝΝΑ – ΓΑΜΑ ΓΙΩΡΓΟΣ 3-0; '
                                 '2026-10-11 ΔΕΛΤΑ ΖΑΚ – ΒΗΤΑ ΒΑΣΩ 3-2'])

    def test_a_changed_or_vanished_team_result_is_listed(self):
        self.after['fixtures'][1]['score'] = [4, 5]
        self.assertEqual(data_guard.lost(self.before, self.after),
                         ['1 team result(s) gone or changed: Α1 2026: ΑΚΤΩΡ – ΑΤΝ 5-3 (now 4-5)'])
        del self.after['fixtures'][1]
        self.assertIn('(now gone)', data_guard.lost(self.before, self.after)[0])

    def test_a_footnote_mark_on_a_published_team_result_is_not_a_loss(self):
        self.after['fixtures'][1]['away'] = 'ΑΤΝ (*)'
        self.assertEqual(data_guard.lost(self.before, self.after), [])
        self.after['fixtures'][1].update(score=None, status='scheduled')
        self.assertIn('ΑΚΤΩΡ – ΑΤΝ 5-3 (now gone)', data_guard.lost(self.before, self.after)[0])

    def test_a_vanished_competition_is_listed_once(self):
        self.after['events'] = [e for e in self.after['events'] if e['id'] != 'e-now']
        self.after['fixtures'] = [f for f in self.after['fixtures'] if f['event'] != 'e-now']
        self.assertEqual(data_guard.lost(self.before, self.after), ['1 competition(s) gone: Α1 2026 (2026-2027)'])

    def test_ranking_rows_gone_or_changed_are_counted_per_list(self):
        rows = self.after['snapshots'][1]['rows']
        rows[0][2] = 21.0
        del rows[2]
        self.assertEqual(data_guard.lost(self.before, self.after),
                         ['ranking 2026-10 ΓΕΝΙΚΟΣ (national): 1 row(s) changed, 1 row(s) gone'])

    def test_a_moved_source_row_number_is_not_a_change(self):
        for row in self.after['snapshots'][1]['rows']:
            row[5] += 10
        self.assertEqual(data_guard.lost(self.before, self.after), [])

    def test_a_registered_athlete_gone_is_listed_and_a_placeholder_is_not(self):
        self.after['players'] = [p for p in self.after['players'] if p['id'] not in ('p-3', 'u-old')]
        self.assertEqual(data_guard.lost(self.before, self.after), ['1 athlete(s) gone: ΓΑΜΑ ΓΙΩΡΓΟΣ (p-3)'])

    def test_duplicate_ranking_values_keep_all_occurrences(self):
        for d in (self.before, self.after):
            rows = d['snapshots'][0]['rows']
            rows.append([*rows[0][:5], 302])
            rows.append([rows[0][0], 352, *rows[0][2:5], 303])
        current = self.after['snapshots'][0]['rows']
        current.reverse()
        self.assertFalse(data_guard.problems(self.before, self.after))
        current[-1][2] += 1
        self.assertTrue(data_guard.lost(self.before, self.after))
        self.assertTrue(data_guard.closed_changes(self.before, self.after))
        current.pop()
        self.assertTrue(data_guard.lost(self.before, self.after))

    def test_forfeits_and_scoreless_decisions(self):
        self.before['fixtures'][1]['score_text'] = '5-3 (α.α.)'
        self.assertTrue(data_guard.lost(self.before, self.after))
        self.after['fixtures'][1]['score_text'] = '5-3 α / α'
        self.assertFalse(data_guard.lost(self.before, self.after))
        self.before['fixtures'][2]['schedule_note'] = 'μηδενισμός'
        self.assertTrue(data_guard.lost(self.before, self.after))

    def test_examples_are_capped(self):
        self.before['matches'] = [match(f'm-{n}', f'2026-10-{n + 1:02d}', 'p-1', 'p-2', ['Α', 'Β'], [3, 0])
                                  for n in range(12)]
        self.after['matches'] = []
        line = data_guard.lost(self.before, self.after)[0]
        self.assertTrue(line.startswith('12 result(s) gone or changed: '))
        self.assertTrue(line.endswith(' and 4 more'))


class ClosedPeriodTests(unittest.TestCase):
    def setUp(self):
        self.before, self.after = catalog(), catalog()

    def test_the_scope_follows_what_the_weekly_check_visits(self):
        self.assertEqual(data_guard.closed_scope(self.before), ('2025-10', {'2026-2027', '2025-2026'}))

    def test_an_added_result_in_a_closed_month_is_a_change(self):
        self.after['matches'].append(match('m-late', '2019-03-01', 'p-1', 'p-3', ['ΑΛΦΑ ΑΝΝΑ', 'ΓΑΜΑ ΓΙΩΡΓΟΣ'], [3, 1]))
        self.assertEqual(data_guard.closed_changes(self.before, self.after),
                         ['1 result(s) before 2025-10 added: 2019-03-01 ΑΛΦΑ ΑΝΝΑ – ΓΑΜΑ ΓΙΩΡΓΟΣ 3-1'])
        self.assertEqual(data_guard.lost(self.before, self.after), [])  # nothing lost, yet a person looks

    def test_a_closed_ranking_month_or_season_must_not_change(self):
        self.after['snapshots'][0]['rows'][1][2] = 6.0
        self.after['fixtures'][0]['score'] = [4, 5]
        self.assertEqual(data_guard.closed_changes(self.before, self.after), [
            'ranking 2018-01 ΓΕΝΙΚΟΣ (national) is closed but 1 row(s) changed',
            '1 closed-season fixture(s) gone or changed: Α1 2018: Χ – Ψ 5-1',
            '1 closed-season fixture(s) added: Α1 2018: Χ – Ψ 4-5'])

    def test_open_periods_are_not_closed(self):
        self.after['fixtures'][2].update(score=[2, 5], status='reported')
        self.after['matches'].append(match('m-new', '2026-11-08', 'p-2', 'p-3', ['ΒΗΤΑ ΒΑΣΩ', 'ΓΑΜΑ ΓΙΩΡΓΟΣ'], [3, 0]))
        self.assertEqual(data_guard.closed_changes(self.before, self.after), [])


class MisdatedTests(unittest.TestCase):
    def check(self, day, held=False):
        before, after = catalog(), catalog()
        new = {**match('m-new', day, 'p-1', 'p-2', ['ΑΛΦΑ ΑΝΝΑ', 'ΒΗΤΑ ΒΑΣΩ'], [3, 0]), 'evidence': [{'source': 's-wb', 'row': 7}]}
        after['matches'].append(new)
        if held:
            before['matches'].append(new)
        after['coverage'] = {'workbook_inventory': [{'source': 's-wb', 'filename': 'rl_10_2026.xlsx', 'period': '2026-10'},
                                                    {'filename': 'rl_1_2010.xls', 'period': '2010-01', 'imported': False}]}
        return data_guard.misdated(before, after), data_guard.problems(before, after)

    def test_a_mistyped_year_is_named_and_keeps_the_update_from_being_published(self):
        for day in ('2025-10-12', '2027-10-12', '2026-01-10', '2026-12-10'):
            lines, problems = self.check(day)
            self.assertEqual(lines, [f"1 new result(s) dated far from their workbook's month: {day} ΑΛΦΑ ΑΝΝΑ – ΒΗΤΑ ΒΑΣΩ 3-0 in rl_10_2026.xlsx"])
            self.assertIn(f'date to check: {lines[0]}', problems)

    def test_late_results_and_the_first_days_of_the_next_month_are_ordinary(self):
        for day in ('2026-10-12', '2026-11-01', '2026-09-28', '2026-04-20'):
            self.assertEqual(self.check(day), ([], []))

    def test_only_results_the_archive_did_not_hold_are_checked(self):
        self.assertEqual(self.check('2025-10-12', held=True)[0], [])


class RepeatedTests(unittest.TestCase):
    """A team match entered twice, as the workbooks of 2022 and the sheets of November 2026 were."""
    NAMES = [('ΑΛΦΑ ΑΝΝΑ', 'ΒΗΤΑ ΒΑΣΩ'), ('ΓΑΜΑ ΓΗ', 'ΔΕΛΤΑ ΔΩΡΑ'), ('ΑΛΦΑ ΑΝΝΑ', 'ΔΕΛΤΑ ΔΩΡΑ'), ('ΓΑΜΑ ΓΗ', 'ΒΗΤΑ ΒΑΣΩ')]
    SCORES = [[3, 0], [1, 3], [3, 2], [0, 3]]

    def tie(self, day, source='s-1', clubs=('c-1', 'c-2'), scores=None, swap=False):
        out = []
        for n, (names, score) in enumerate(zip(self.NAMES, scores or self.SCORES)):
            names, score, sides = (names[::-1], score[::-1], clubs[::-1]) if swap else (names, score, clubs)
            out.append({**match(f'm-{day}-{source}-{swap}-{n}', day, '', '', list(names), list(score)), 'clubs': list(sides), 'source': source})
        return out

    def check(self, old, new):
        before, after = catalog(), catalog()
        before['matches'] += old
        after['matches'] += old + new
        lines = data_guard.repeated(before, after)
        self.assertEqual([p for p in data_guard.problems(before, after) if p.startswith('entered twice')], [f'entered twice: {l}' for l in lines])
        return lines

    def test_a_late_result_listed_again_is_named(self):
        lines = self.check(self.tie('2026-10-28'), self.tie('2026-11-01', 's-2'))
        self.assertEqual(len(lines), 1)
        self.assertIn('4 game(s) also entered on 2026-10-28', lines[0])

    def test_a_team_spelled_otherwise_or_one_other_score_does_not_hide_it(self):
        self.assertTrue(self.check(self.tie('2026-10-28'), self.tie('2026-11-01', clubs=('c-1', 'c-9'))))
        self.assertTrue(self.check(self.tie('2026-10-28'), self.tie('2026-11-01', scores=[[3, 1], *self.SCORES[1:]])))

    def test_the_same_day_from_another_source_is_named_whichever_side_is_first(self):
        self.assertTrue(self.check(self.tie('2026-11-17'), self.tie('2026-11-17', 's-2', swap=True)))

    def test_the_same_games_from_a_second_source_are_named(self):
        # As in November 2026: only the provisional athlete's id differed, so every name and score agreed.
        self.assertEqual(len(self.check(self.tie('2026-11-17'), self.tie('2026-11-17', 's-2'))), 1)

    def test_return_legs_and_other_results_are_ordinary(self):
        held = self.tie('2026-10-28')
        self.assertEqual(self.check(held, self.tie('2026-11-20', 's-2', swap=True)), [])
        self.assertEqual(self.check(held, self.tie('2026-10-28', swap=True)), [])
        self.assertEqual(self.check(held, self.tie('2026-11-20', scores=[[0, 3], [3, 1], [3, 2], [3, 0]])), [])

    def test_only_a_new_result_raises_it(self):
        self.assertEqual(self.check(self.tie('2026-10-28') + self.tie('2026-11-01', 's-2'), []), [])


class ShrunkTests(unittest.TestCase):
    def test_fewer_records_are_reported_by_table(self):
        before, after = catalog(), catalog()
        after['matches'] = after['matches'][:1]
        self.assertEqual(data_guard.shrunk(before, after), ['results: 4 -> 1'])
        self.assertEqual(data_guard.shrunk(after, before), [])


class SampleTests(unittest.TestCase):
    def test_the_sample_holds_only_closed_registered_workbook_records(self):
        data = catalog()
        data['matches'].append(match('m-2019-sheet', '2019-05-05', 'p-1', 'p-2', ['Α', 'Β'], [3, 0], origin='match_sheet'))
        data['matches'].append(match('m-2019-u', '2019-06-06', 'p-1', 'u-old', ['Α', 'Δ'], [3, 0]))
        pinned = data_guard.sample(data)
        self.assertEqual(pinned['results'], [['2018-01-20', 'p-1', 'p-2', [3, 1]]])
        self.assertEqual(pinned['ranking_rows'], [[['2018-01', 'ΓΕΝΙΚΟΣ', 'national', 'p-1'], [1, 10.0, 'c-1', 'ANE']]])
        self.assertEqual(pinned['team_results'], [['e-old', 'Χ', 'Ψ', [5, 1]]])
        self.assertEqual(data_guard.missing_from(data, json.loads(json.dumps(pinned))), [])
        data['matches'][0]['score'] = [3, 2]
        data['snapshots'][0]['rows'][0][2] = 11.0
        data['fixtures'][0]['score'] = [5, 2]
        self.assertEqual(len(data_guard.missing_from(data, pinned)), 3)


class CommandTests(unittest.TestCase):
    """The command against a release tag, in a throwaway repository."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        for patch in (mock.patch.dict(os.environ, GIT_ENV), mock.patch.object(data_guard, 'ROOT', self.dir),
                      mock.patch.object(dataset, 'CATALOG', self.dir / 'data/catalog')):
            patch.start()
            self.addCleanup(patch.stop)
        self.git('init', '-q')
        dataset.save(catalog(), self.dir / 'data/catalog')
        self.git('add', '-A')
        self.git('commit', '-qm', 'Release 0.1.0')
        self.git('tag', 'v0.1.0')

    def git(self, *args):
        subprocess.run(['git', *args], cwd=self.dir, check=True, capture_output=True)

    def main(self, *args):
        with mock.patch.object(sys, 'argv', ['data_guard.py', *args]), \
                mock.patch('sys.stdout', new_callable=io.StringIO) as out:
            return data_guard.main(), out.getvalue()

    def test_new_data_passes_and_lost_data_is_refused(self):
        data = catalog()
        data['matches'].append(match('m-new', '2026-11-08', 'p-2', 'p-3', ['ΒΗΤΑ ΒΑΣΩ', 'ΓΑΜΑ ΓΙΩΡΓΟΣ'], [3, 0]))
        dataset.save(data, self.dir / 'data/catalog')
        code, out = self.main()
        self.assertEqual((code, out.strip()), (0, 'Nothing published in v0.1.0 is lost or rewritten, and no closed period changed.'))
        del data['matches'][0]
        dataset.save(data, self.dir / 'data/catalog')
        code, out = self.main('--against', 'v0.1.0')
        self.assertEqual(code, 1)
        self.assertIn('  - closed period: 1 result(s) before 2025-10 gone or changed: 2018-01-20 ΑΛΦΑ ΑΝΝΑ – ΒΗΤΑ ΒΑΣΩ 3-1', out)
        self.assertIn('  - lost or rewritten: 1 result(s) gone or changed', out)

    def test_an_unknown_release_cannot_be_compared(self):
        result = subprocess.run([sys.executable, str(ROOT / 'scripts/data_guard.py'), '--against', 'v9.9.9'],
                                cwd=ROOT, capture_output=True, text=True)
        self.assertEqual(result.returncode, 2)
        self.assertIn('Could not compare the catalogs', result.stderr)


if __name__ == '__main__':
    unittest.main()
