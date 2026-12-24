"""One whole collection over small invented workbooks and season pages."""
from datetime import date
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import collect  # noqa: E402
import season_sources  # noqa: E402

SITE = 'https://www.pofepa.gr/'
SEASON = SITE + '2026-2027.html'
EMPTY_SEASON = SITE + '2010-2011.html'
NIKOS, GIORGOS = 'ΑΛΦΑ ΝΙΚΟΣ', 'ΒΗΤΑ ΓΙΩΡΓΟΣ'
DAY = '03/03/2019'


class Sheet:
    def __init__(self, title, rows):
        self.title, self.rows = title, rows

    def iter_rows(self, values_only=True):
        return iter(self.rows)


class Book(list):
    def close(self):
        pass


def ranking(*players, title='ΓΕΝΙΚΟΣ', registered=True):
    """Players as (registration, name, team); older lists print no registration."""
    header = ('Θέση', 'Ονοματεπώνυμο', 'Βαθμοί', 'Κατηγορία', 'Ομάδα') + (('ΔΑΙ',) if registered else ())
    return Sheet(title, [header] + [(i, name, 100.0 - i, 'ANE 18-39', team) + ((dai,) if registered else ())
                                    for i, (dai, name, team) in enumerate(players, 1)])


def result(first=NIKOS, second=GIORGOS, a=3, b=1, day=DAY, teams=('ΑΚΤΩΡ', 'ΓΛΥΦΑΔΑ'), event="Γ' ΑΤΤΙΚΗΣ"):
    return (day, first, second, a, b, *teams, event, None)


BOTH = ((11, NIKOS, 'ΑΚΤΩΡ'), (22, GIORGOS, 'ΓΛΥΦΑΔΑ'))


class CollectCase(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.dir = Path(directory.name)
        self.pages, self.sources = {collect.RANKINGS: '<html></html>'}, {}

    def get(self, url, filename=None):  # the collection's cache is this test
        path = self.dir / (filename or collect.uid('', url) + Path(url).suffix)
        path.write_text(self.pages.get(url, ''))
        sid = collect.uid('s-', url)
        self.sources[sid] = {'id': sid, 'url': url}
        return sid, path

    def run_collect(self, books=(), seasons=()):
        """books: (period, region, sheets) in any order."""
        inventory = [{'url': f'{SITE}uploads/{region}-{period}.xlsx', 'filename': f'{region}-{period}.xlsx',
                      'period': period, 'region': region, 'labels': [], 'imported': False} for period, region, _ in books]
        by_name = {item['filename']: Book(sheets) for item, (_, _, sheets) in zip(inventory, books)}
        with mock.patch.object(collect, 'workbook_inventory', return_value=inventory), \
             mock.patch.object(collect, 'open_book', side_effect=lambda path: by_name[path.name]), \
             mock.patch.object(collect, 'seasons', return_value=list(seasons)), \
             mock.patch.object(collect, 'doubles_tournaments', return_value=[]), \
             mock.patch('import_match_sheets.import_reviews'):  # replaying the reviews needs the real catalog
            return collect.collect(self, date(2026, 11, 26))


class ResultTests(CollectCase):
    def one_book(self, *results, players=BOTH):
        return self.run_collect([('2019-03', 'attica', [ranking(*players), Sheet('ΑΠΟΤΕΛΕΣΜΑΤΑ', list(results))])])

    def test_a_result_row_becomes_a_match_between_the_registered_players(self):
        data = self.one_book(result())
        match, = data['matches']
        self.assertEqual((match['p1'], match['p2'], match['score'], match['date'], match['region']),
                         ('p-11', 'p-22', [3, 1], '2019-03-03', 'attica'))
        self.assertEqual(match['identity'], ['exact_name_and_team'] * 2)
        self.assertEqual(data['issues'], [])

    def test_a_row_that_is_not_a_played_match_is_left_out_with_its_reason(self):
        for reason, row in (
                ('walkover_mark', result(event='α/α')),
                ('nonstandard_score', result(a=2, b=1)),
                ('bonus', result(second='BONUS')),
                ('future_result', result(day='27/11/2026')),
                ('date_outside_workbook_year', result(day='03/03/2015')),
                ('invalid_participants', result(second='Βήτα Γιώργος', first=GIORGOS)),
                ('invalid_participants', result(event=None))):
            with self.subTest(reason, row=row):
                data = self.one_book(result(), row)
                self.assertEqual(len(data['matches']), 1)
                self.assertEqual([(i['reason'], i['row']) for i in data['issues']], [(reason, 2)])
                self.assertEqual(data['coverage']['excluded_rows'], {reason: 1})

    def test_the_season_comes_from_the_competition_name_or_else_the_date(self):
        data = self.one_book(result(event='ΚΥΠΕΛΛΟ 2017-18'), result(event='OPEN'), result(event='OPEN', day='15/09/2019'))
        self.assertEqual(sorted((e['name'], e['season']) for e in data['events']),
                         [('OPEN', '2018-2019'), ('OPEN', '2019-2020'), ('ΚΥΠΕΛΛΟ 2017-18', '2017-2018')])

    def test_a_player_missing_from_the_ranking_is_provisional(self):
        data = self.one_book(result(second='ΝΕΟΣ ΠΑΙΚΤΗΣ'))
        newcomer = next(p for p in data['players'] if p['name'] == 'ΝΕΟΣ ΠΑΙΚΤΗΣ')
        self.assertTrue(newcomer['provisional'])
        self.assertEqual(data['matches'][0]['p2'], newcomer['id'])
        self.assertEqual(data['matches'][0]['identity'], ['exact_name_and_team', 'name_not_found'])
        self.assertEqual(data['coverage']['provisional_players'], 1)

    def test_a_result_for_another_team_finds_the_only_player_of_that_name(self):
        match, = self.one_book(result(teams=('ΦΑΕΘΩΝ', 'ΓΛΥΦΑΔΑ')))['matches']
        self.assertEqual((match['p1'], match['identity'][0]), ('p-11', 'unique_name_team_differs'))

    def test_two_players_of_one_name_are_told_apart_by_team_or_not_at_all(self):
        players = (*BOTH, (33, NIKOS, 'ΦΑΕΘΩΝ'))
        first, second = sorted(self.one_book(result(), result(teams=('SWORD', 'ΓΛΥΦΑΔΑ')), players=players)['matches'],
                               key=lambda m: m['row'])
        self.assertEqual(first['p1'], 'p-11')
        self.assertTrue(second['p1'].startswith('u-'))
        self.assertEqual(second['identity'][0], 'team_mismatch')


class OverlapTests(CollectCase):
    def two_books(self, attica, crete):
        return self.run_collect([('2019-03', region, [ranking(*BOTH), Sheet('ΑΠΟΤΕΛΕΣΜΑΤΑ', rows)])
                                 for region, rows in (('attica', attica), ('crete', crete))])

    def test_a_result_printed_in_two_workbooks_counts_once_and_keeps_both(self):
        data = self.two_books([result()], [result()])
        match, = data['matches']
        self.assertEqual(match['regions'], ['attica', 'crete'])
        self.assertEqual([e['region'] for e in match['evidence']], ['attica', 'crete'])
        self.assertEqual([i['reason'] for i in data['issues']], ['overlapping_source_result'])
        self.assertEqual(data['events'][0]['region'], 'multi')

    def test_it_is_the_same_result_when_the_players_are_printed_the_other_way_round(self):
        swapped = result(GIORGOS, NIKOS, 1, 3, teams=('ΓΛΥΦΑΔΑ', 'ΑΚΤΩΡ'))
        self.assertEqual(len(self.two_books([result()], [swapped])['matches']), 1)

    def test_another_score_is_another_match(self):
        self.assertEqual(len(self.two_books([result()], [result(b=2)])['matches']), 2)

    def test_two_equal_games_in_one_workbook_are_two_matches(self):
        # The second workbook repeats both, and adds a third of its own.
        data = self.two_books([result(), result()], [result()] * 3)
        self.assertEqual(sorted(len(m['evidence']) for m in data['matches']), [1, 2, 2])


class IdentityTests(CollectCase):
    """Lists from before registration numbers join a later player only on clear evidence."""
    def history(self, old, modern=BOTH):
        data = self.run_collect([('2019-03', 'attica', [ranking(*modern)]),
                                 ('2012-03', 'attica', [ranking(*((None, *p) for p in old), registered=False)])])
        rows = next(s for s in data['snapshots'] if s['period'] == '2012-03')['rows']
        return [row[0] for row in rows], {p['id']: p for p in data['players']}

    def test_an_old_entry_joins_the_only_registered_player_of_that_name(self):
        ids, players = self.history([(NIKOS, 'ΑΚΤΩΡ'), (GIORGOS, 'ΦΑΕΘΩΝ')])
        self.assertEqual(ids, ['p-11', 'p-22'])
        self.assertEqual([players[i]['historical_identity'] for i in ids],
                         ['historical_exact_name_and_team', 'historical_unique_name'])

    def test_an_old_entry_with_no_later_registration_stays_its_own_player(self):
        (pid,), players = self.history([('ΓΑΜΑ ΠΕΤΡΟΣ', 'ΑΚΤΩΡ')])
        self.assertTrue(pid.startswith('h-'))
        self.assertEqual((players[pid]['registration'], players[pid]['historical_identity']), ('', 'historical_unregistered'))

    def test_two_people_of_one_name_in_a_list_are_never_joined_to_a_player(self):
        ids, players = self.history([(NIKOS, 'ΑΚΤΩΡ'), (NIKOS, 'ΦΑΕΘΩΝ')])
        self.assertEqual(len(set(ids)), 2)
        self.assertNotIn('p-11', ids)
        self.assertEqual({players[i]['historical_identity'] for i in ids}, {'historical_ambiguous_name'})

    def test_a_registration_printed_with_two_names_is_kept_as_two_players(self):
        data = self.run_collect([('2019-03', 'attica', [ranking((11, NIKOS, 'ΑΚΤΩΡ'))]),
                                 ('2019-04', 'attica', [ranking((11, 'ΑΛΦΑ ΝΙΚΟΛΑΟΣ', 'ΑΚΤΩΡ'))])])
        self.assertEqual(len(data['players']), 2)
        self.assertTrue(all(p['identity_conflict'] for p in data['players']))
        self.assertEqual(data['coverage']['identity_conflicts'],
                         [{'registration': '11', 'names': sorted([NIKOS, 'ΑΛΦΑ ΝΙΚΟΛΑΟΣ'])}])

    def test_a_player_listed_twice_in_one_ranking_is_reported(self):
        data = self.run_collect([('2019-03', 'attica', [ranking(*BOTH), ranking(BOTH[0], BOTH[0], title='ANE 18-39')])])
        self.assertEqual([(i['reason'], i['sheet'], i['player'], i['count']) for i in data['issues']],
                         [('repeated_source_ranking', 'ANE 18-39', 'p-11', 2)])

    def test_a_damaged_ranking_row_stops_the_collection(self):
        header = ('Θέση', 'Ονοματεπώνυμο', 'Βαθμοί', 'Κατηγορία', 'Ομάδα', 'ΔΑΙ')
        for message, rows in (('Unrecognized ranking header', [('Θέση', 'Όνομα')]),
                              ('Missing identity', [header, (1, None, 9.0, 'ANE', 'ΑΚΤΩΡ', 11)]),
                              ('Invalid ranking', [header, (1, NIKOS, 'εννέα', 'ANE', 'ΑΚΤΩΡ', 11)])):
            with self.subTest(message), self.assertRaisesRegex(ValueError, message):
                self.run_collect([('2019-03', 'attica', [Sheet('ΓΕΝΙΚΟΣ', rows)])])


class SeasonPageTests(CollectCase):
    LEAGUE = SITE + 'invented-league.html'
    CUP = SITE + 'cup.pdf'

    def collect_links(self, *links, regions=None, seasons=None):
        self.pages[SEASON] = '<div id="wsite-content">' + ''.join(f'<a href="{url}">{label}</a>' for label, url in links) + '</div>'
        with mock.patch.object(collect, 'regional_links', return_value=regions or {}):
            return self.run_collect(seasons=seasons or [('2026-2027', SEASON)])

    def test_a_league_page_becomes_a_competition_with_its_fixtures(self):
        self.pages[self.LEAGUE] = ('<title>Α1 ΚΑΤΗΓΟΡΙΑ - ΠΑΝΕΛΛΑΔΙΚΗ</title><h2>1η Αγωνιστική</h2><table><tr><th>Γηπεδούχος</th>'
                                   '<th>Φιλοξενούμενος</th><th>Αποτέλεσμα</th></tr><tr><td>ΑΚΤΩΡ</td><td>ΦΑΕΘΩΝ</td><td>5-2</td></tr></table>')
        data = self.collect_links(('Α1', self.LEAGUE), ('Α1 ξανά', self.LEAGUE),
                                  regions={self.LEAGUE: {'region': 'national', 'competition_type': 'league'}})
        event, = data['events']
        self.assertEqual((event['name'], event['season'], event['competition_region'], event['competition_type']),
                         ('Α1 ΚΑΤΗΓΟΡΙΑ', '2026-2027', 'national', 'league'))
        fixture, = data['fixtures']
        names = {c['id']: c['name'] for c in data['clubs']}
        self.assertEqual(([names[c] for c in fixture['clubs']], fixture['score']), (['ΑΚΤΩΡ', 'ΦΑΕΘΩΝ'], [5, 2]))
        self.assertEqual(data['coverage']['deferred'], [])

    def test_a_reviewed_source_no_season_page_links_joins_its_season(self):
        page = ('<title>Παλιό κύπελλο</title><h2>1η Αγωνιστική</h2><table><tr><th>Γηπεδούχος</th><th>Φιλοξενούμενος</th>'
                '<th>Αποτέλεσμα</th></tr><tr><td>ΑΚΤΩΡ</td><td>ΦΑΕΘΩΝ</td><td>5-2</td></tr></table>')
        self.pages[self.LEAGUE] = page
        extra = {'url': self.LEAGUE, 'season': '2001-2002', 'label': 'Παλιό κύπελλο', 'region': 'crete', 'competition_type': 'cup'}
        with mock.patch.object(season_sources, 'EXTRA_SOURCES', [extra]), mock.patch.object(collect, 'EXTRA_SOURCES', [extra]):
            data = self.collect_links(seasons=[('2026-2027', SEASON), ('2001-2002', EMPTY_SEASON)])
            linked = season_sources.with_extras([('Κύπελλο', self.LEAGUE)], '2001-2002')
        event, = data['events']
        self.assertEqual((event['season'], event['competition_region'], event['competition_type']), ('2001-2002', 'crete', 'cup'))
        self.assertEqual(len(data['fixtures']), 1)
        self.assertEqual(linked, [('Κύπελλο', self.LEAGUE)], 'a season page that links it after all is enough')

    def test_what_cannot_be_read_is_listed_with_its_reason(self):
        self.pages[self.LEAGUE] = '<title>Ανακοίνωση</title><p>Θα ανακοινωθεί</p>'
        waiting = {'review_status': 'pending', 'review_issues': ['not reviewed']}
        with mock.patch.object(collect, 'extract_document', return_value=([], waiting)):
            data = self.collect_links(('Α1', self.LEAGUE), ('Δήλωση', SITE + 'form.docx'), ('Κύπελλο', self.CUP),
                                      ('Αλλού', 'https://elsewhere.example/a.html'),
                                      seasons=[('2026-2027', SEASON), ('2001-2002', EMPTY_SEASON)])
        self.assertEqual([(d['label'], d['reason']) for d in data['coverage']['deferred']],
                         [('Ανακοίνωση', 'no_supported_fixture_table'), ('Δήλωση', 'invalid_result_link'),
                          ('Κύπελλο', 'document_pending'), ('2001-2002', 'no_linked_results')])
        self.assertNotIn('https://elsewhere.example/a.html', {s['url'] for s in data['sources']})


class CommandTests(unittest.TestCase):
    def main(self, *arguments):
        with mock.patch.object(sys, 'argv', ['collect.py', *arguments]):
            collect.main()

    def test_the_catalog_is_checked_before_it_is_written(self):
        with tempfile.TemporaryDirectory() as directory, mock.patch.object(collect, 'collect', return_value={'coverage': {}}), \
             mock.patch('validate.validate', side_effect=ValueError('broken catalog')), mock.patch('dataset.save') as save:
            with self.assertRaisesRegex(ValueError, 'broken catalog'):
                self.main('--offline', '--cache', directory, '--output', directory + '/catalog')
        save.assert_not_called()

    def test_the_options_choose_the_day_the_cache_and_the_output(self):
        data = {'coverage': {'matches': 1, 'deferred': []}}
        with tempfile.TemporaryDirectory() as directory, mock.patch.object(collect, 'collect', return_value=data) as run, \
             mock.patch('validate.validate'), mock.patch('dataset.save') as save, mock.patch('builtins.print') as printed:
            self.main('--offline', '--as-of', '2026-11-26', '--cache', directory, '--output', directory + '/new/catalog')
        cache, day = run.call_args.args
        self.assertEqual((cache.offline, day), (True, date(2026, 11, 26)))
        save.assert_called_once_with(data, Path(directory) / 'new/catalog')
        self.assertNotIn('deferred', printed.call_args.args[0])

    def test_offline_and_refresh_exclude_each_other(self):
        with mock.patch('sys.stderr'), self.assertRaises(SystemExit):
            self.main('--offline', '--refresh')


if __name__ == '__main__':
    unittest.main()
