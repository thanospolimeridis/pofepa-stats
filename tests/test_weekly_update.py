"""What the weekly job may publish on its own, and how it reads update.py's report."""
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from weekly_update import (DATA_SUBJECT, fixture_line, held_documents, leftover_problem, plist,  # noqa: E402
                           release_decision)

RESULTS = ('Checked 96 sources, downloading 74 (seasons 2026-2027, 2025-2026).\n'
           '  2026-2027 · Α1 ΚΑΤΗΓΟΡΙΑ ΑΤΤΙΚΗΣ 2026-2027 (changed): 3 sheet links, 3 results\n'
           '  Workbook 2026-11 ranking (new)\n'
           '  Document 2026-2027 · Δ-Ε-ΣΤ (changed; held for a new visual review)\n'
           'Team fixtures: 3 sheet links, 3 results.\n'
           'Held for review: http://files.ping-pong.gr/2026-2027/CUP-ATTIKI-DEST-2026-27.pdf\n')
NEW_COMPETITION = '  2026-2027 · ΚΥΠΕΛΛΟ ΚΡΗΤΗΣ 2026-2027 (new): 4 results\n'
NEW_SEASON = '  Season page 2027-2028 (new): 12 content links\n'


def data(day, body=RESULTS):
    return (f'{DATA_SUBJECT}{day})', body)


class ReleaseDecisionTests(unittest.TestCase):
    def test_data_updates_alone_are_published(self):
        publish, _ = release_decision([data('2026-12-07'), data('2026-12-14')])
        self.assertTrue(publish)

    def test_nothing_since_the_last_release_publishes_nothing(self):
        self.assertFalse(release_decision([])[0])

    def test_other_unreleased_work_on_develop_holds_the_release(self):
        publish, reason = release_decision([('Redesign the athlete page', ''), data('2026-12-07')])
        self.assertFalse(publish)
        self.assertIn('Redesign the athlete page', reason)

    def test_a_new_competition_or_season_is_left_for_a_minor_release(self):
        for added in (NEW_COMPETITION, NEW_SEASON):
            publish, reason = release_decision([data('2026-12-07', RESULTS + added)])
            self.assertFalse(publish)
            self.assertIn('minor', reason)

    def test_lost_or_rewritten_data_holds_the_release(self):
        body = (RESULTS + '\nCatalog: {}\n\nNeeds a person before release:\n'
                '  - lost or rewritten: 2 result(s) gone or changed: x\n  - closed period: ranking 2019-10 changed\n')
        publish, reason = release_decision([data('2026-12-07', body)])
        self.assertFalse(publish)
        self.assertIn('loses or rewrites published data, or changes a closed period (lost or rewritten: 2 result(s) '
                      'gone or changed: x; closed period: ranking 2019-10 changed)', reason)

    def test_the_earlier_removed_heading_still_holds_the_release(self):
        body = RESULTS + '\nCatalog: {}\n\nRemoved:\n  - 12 fixture(s) of Α1\n'
        self.assertFalse(release_decision([data('2026-12-07', body)])[0])

    def test_held_pages_count_with_held_documents(self):
        output = RESULTS + '  2026-2027 · Β ΚΑΤΗΓΟΡΙΑ (changed; held because 1 fixture row(s) now name other teams; look at the page by hand): 1 changed teams\n'
        self.assertEqual(held_documents(output), ['2026-2027 · Δ-Ε-ΣΤ', '2026-2027 · Β ΚΑΤΗΓΟΡΙΑ'])

    def test_a_new_document_held_for_review_counts_too(self):
        output = RESULTS + '  Document 2026-2027 · Δυτική Μακεδονία (new; held for a visual review)\n'
        self.assertEqual(held_documents(output), ['2026-2027 · Δ-Ε-ΣΤ', '2026-2027 · Δυτική Μακεδονία'])

    def test_a_held_ranking_index_counts_too(self):
        output = RESULTS + ('  Ranking index (changed; held because it drops rl_10_2026.xlsx, which reviewed match sheet(s) '
                            'YPG-MB2.jpg name players or results from; the reviews and the new workbook need a person): '
                            'new workbooks: rl_10_2026v2.xlsx; removed workbooks: rl_10_2026.xlsx\n')
        self.assertEqual(held_documents(output), ['2026-2027 · Δ-Ε-ΣΤ', 'Ranking index'])

    def test_a_new_monthly_workbook_is_an_ordinary_data_update(self):
        self.assertTrue(release_decision([data('2026-12-07', '  Workbook 2026-12 ranking (new)\n')])[0])


class LeftoverTests(unittest.TestCase):
    def test_unpushed_data_commits_are_carried_forward(self):
        self.assertIsNone(leftover_problem([data('2026-12-07')[0]]))
        self.assertIsNone(leftover_problem([]))

    def test_any_other_unpushed_commit_stops_the_job(self):
        self.assertIn('Local experiment', leftover_problem(['Local experiment', data('2026-12-07')[0]]))


class ReportTests(unittest.TestCase):
    def test_reads_held_documents_and_the_fixture_totals(self):
        self.assertEqual(held_documents(RESULTS), ['2026-2027 · Δ-Ε-ΣΤ'])
        self.assertEqual(fixture_line(RESULTS), '3 sheet links, 3 results')
        self.assertIsNone(fixture_line('Checked 96 sources.\nNothing new to apply.\n'))

    def test_schedule_runs_the_interpreter_itself_on_mondays(self):
        job = plist(Path('/main/.venv/bin/python'), Path('/clone'), Path('/main'), 8, 0)
        self.assertEqual(job['ProgramArguments'][:2], ['/main/.venv/bin/python', '/clone/scripts/weekly_update.py'])
        self.assertEqual(job['StartCalendarInterval'][0], {'Weekday': 1, 'Hour': 8, 'Minute': 0})
        self.assertEqual(job['ProgramArguments'][-1], '--scheduled')

    def test_schedule_adds_catch_up_runs_at_standard_priority(self):
        job = plist(Path('/main/.venv/bin/python'), Path('/clone'), Path('/main'), 8, 0)
        self.assertEqual(job['StartCalendarInterval'][1:], [{'Weekday': 1, 'Hour': 13, 'Minute': 0},
                                                            {'Weekday': 1, 'Hour': 19, 'Minute': 0},
                                                            {'Weekday': 2, 'Hour': 8, 'Minute': 0},
                                                            {'Weekday': 2, 'Hour': 19, 'Minute': 0}])
        self.assertEqual(job['ProcessType'], 'Standard')  # 'Background' ran it five times slower


if __name__ == '__main__':
    unittest.main()
