"""Rounds whose columns sit partly in a nested Weebly table, and fixture-team validation."""
from pathlib import Path
import sys
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import collect
from collect import order_deferred, parse_fixture_tables, unaligned_rounds, unread_results
from validate import bye, fixture_side_ok

URL = 'https://www.pofepa.gr/league.html'
# Reduced from 2024-2025-e2.html round 14: home column beside a nested table
# holding the separator, away and score columns.
HOME_BESIDE_NESTED = '''<h2>14η Αγωνιστική (7-13/4/2025)</h2>
<table class="wsite-multicol-table"><tbody><tr>
  <td><div class="paragraph">RED LIONS 2<br>BEER PONGERS<br/>SPIN DOCTORS</br></div></td>
  <td><div><div class="wsite-multicol"><table class="wsite-multicol-table"><tbody><tr>
    <td><div class="paragraph">-<br/>-<br/>​-</div></td>
    <td><div class="paragraph">SPINFINITY 1<br/>ΑΡΗΣ ΝΙΚΑΙΑΣ<br/>ΤΡ.ΕΛΛΑ BLOCK</div></td>
    <td><div class="paragraph"><a href="/FA24-25/RL2-SF1.jpg">5-1</a> [<a href="/FA24-25/RL2-SF1p.jpg">pic</a>]<br/><a href="/FA24-25/BPG-AML.jpg">5-1</a><br/>2-5<br/></div></td>
  </tr></tbody></table></div></div></td>
</tr></tbody></table>'''
# Reduced from 2025-26-kmaka.html round 2: home and separator columns beside a
# nested table holding the away and score columns.
HOME_AND_DASH_BESIDE_NESTED = '''<h2>2η Αγωνιστική (10-16/11/2025)</h2>
<table class="wsite-multicol-table"><tbody><tr>
  <td><div class="paragraph">RED BLADES<br/>POLYGYROS TT</div></td>
  <td><div class="paragraph">-<br/>-</div></td>
  <td><div><table class="wsite-multicol-table"><tbody><tr>
    <td><div class="paragraph">ΚΙΛΚΙΣΦΑΙΡΙΣΗ<br/>SPEEDPONG</div></td>
    <td><div class="paragraph"><a href="/FA25-26/RBL-KLS.jpg">5-1</a><br/><a href="/FA25-26/PLG-SPG.jpg">5-0</a></div></td>
  </tr></tbody></table></div></td>
</tr></tbody></table>'''


def results(html):
    return [(f['home'], f['away'], f['score']) for f in parse_fixture_tables(html, 'source', URL, 'event')]


class NestedFixtureTableTests(unittest.TestCase):
    def test_home_column_beside_nested_away_and_scores(self):
        rows = parse_fixture_tables(HOME_BESIDE_NESTED, 'source', URL, 'event')
        self.assertEqual([(f['home'], f['away'], f['score']) for f in rows], [
            ('RED LIONS 2', 'SPINFINITY 1', [5, 1]),
            ('BEER PONGERS', 'ΑΡΗΣ ΝΙΚΑΙΑΣ', [5, 1]),
            ('SPIN DOCTORS', 'ΤΡ.ΕΛΛΑ BLOCK', [2, 5]),
        ])
        self.assertEqual([f['sheet_url'] for f in rows], [
            'https://www.pofepa.gr/FA24-25/RL2-SF1.jpg', 'https://www.pofepa.gr/FA24-25/BPG-AML.jpg', ''])
        self.assertEqual({f['round'] for f in rows}, {'14η Αγωνιστική (7-13/4/2025)'})
        # IDs follow the outer table's position, as for any other round table.
        self.assertEqual([(f['table'], f['row']) for f in rows], [(0, 1), (0, 2), (0, 3)])

    def test_home_and_separator_beside_nested_away_and_scores(self):
        self.assertEqual(results(HOME_AND_DASH_BESIDE_NESTED), [
            ('RED BLADES', 'ΚΙΛΚΙΣΦΑΙΡΙΣΗ', [5, 1]),
            ('POLYGYROS TT', 'SPEEDPONG', [5, 0]),
        ])

    def test_nested_rows_never_become_a_merged_fixture(self):
        for html in (HOME_BESIDE_NESTED, HOME_AND_DASH_BESIDE_NESTED):
            for home, away, _ in results(html):
                self.assertNotIn('-', home.split())
                self.assertNotIn('-', away.split())

    def test_misaligned_nested_round_is_skipped_not_guessed(self):
        broken = HOME_BESIDE_NESTED.replace('SPIN DOCTORS</br>', '</br>')
        self.assertEqual(results(broken), [])

    def test_a_skipped_round_is_reported_once_with_its_printed_results(self):
        broken = HOME_BESIDE_NESTED.replace('SPIN DOCTORS</br>', '</br>')
        skipped = []
        self.assertEqual(parse_fixture_tables(broken, 'source', URL, 'event', skipped), [])
        self.assertEqual(skipped, [{'table': 0, 'round': '14η Αγωνιστική (7-13/4/2025)', 'printed_results': 3}])
        self.assertEqual(unaligned_rounds('Ε ΚΑΤΗΓΟΡΙΑ', URL, skipped), [{
            'label': 'Ε ΚΑΤΗΓΟΡΙΑ · 14η Αγωνιστική (7-13/4/2025)', 'url': URL, 'reason': 'unaligned_round',
            'table': 0, 'printed_results': 3}])

    def test_a_round_without_results_is_reported_with_none_printed(self):
        # Reduced from 2019-20-a1.html: rounds listed for spring 2020 with an empty score column.
        html = '<h2>9η Αγωνιστική (16-22/3/2020)</h2><table><tr><td>A<br>B</td><td>-<br>-</td><td>C<br>D</td><td></td></tr></table>'
        skipped = []
        self.assertEqual(parse_fixture_tables(html, 'source', URL, 'event', skipped), [])
        self.assertEqual(skipped, [{'table': 0, 'round': '9η Αγωνιστική (16-22/3/2020)', 'printed_results': 0}])

    def test_aligned_rounds_and_other_tables_are_not_reported(self):
        layout = '<table><tr><td>Κείμενο</td><td></td><td>Εικόνα</td><td>Σύνδεσμος</td></tr></table>'
        for html in (HOME_BESIDE_NESTED, HOME_AND_DASH_BESIDE_NESTED, layout):
            skipped = []
            parse_fixture_tables(html, 'source', URL, 'event', skipped)
            self.assertEqual(skipped, [])

    def test_deferred_order_lists_whole_sources_before_rounds(self):
        entries = [{'url': 'b', 'reason': 'unaligned_round', 'table': 2}, {'url': 'z', 'reason': 'source_unavailable'},
                   {'url': 'a', 'reason': 'unaligned_round', 'table': 9}, {'url': 'b', 'reason': 'unaligned_round', 'table': 1},
                   {'url': 'c', 'reason': 'document_source_conflict'}]
        self.assertEqual([(d['url'], d.get('table')) for d in order_deferred(entries)],
                         [('z', None), ('c', None), ('a', 9), ('b', 1), ('b', 2)])

    def test_text_beside_a_nested_table_keeps_the_cell_whole(self):
        # A cell with its own text is not expanded, so its parts cannot shift columns.
        mixed = HOME_BESIDE_NESTED.replace('<div><div class="wsite-multicol">', '<div>Σημείωση<div class="wsite-multicol">')
        self.assertEqual(results(mixed), [])


HEADED = '''<h2>1η Αγωνιστική (1/11/2026)</h2><table>
<tr><td>Ομάδα Α</td><td>Ομάδα Χ</td><td>Τόπος</td><td>Αποτέλεσμα</td></tr>
<tr><td>ΑΕΤΟΙ</td><td>ΚΕΝΤΑΥΡΟΙ</td><td>ΚΟΜΟΤΗΝΗ</td><td><a href="/FA26-27/AET-KEN.jpg">5-0</a></td></tr>
<tr><td>ΜΑΧΗΤΕΣ</td><td>ANTTIKES</td><td>ΞΑΝΘΗ</td><td>-</td></tr></table>'''
PLAYOFF = '''<h2>PLAY OFFs (στις αντίθετες έδρες)</h2><table>
<tr><td>1η αγωνιστική (17-24/4/2023)</td><td></td><td></td><td></td></tr>
<tr><td>ΦΟΙΝΙΚΕΣ</td><td>-</td><td>ΒΙΛΛΕΑΡΔΟΥΙΝΟΙ</td><td>5-0</td></tr>
<tr><td>ΙΦΙΤΟΣ</td><td>-</td><td>ΓΑΛΗΝΗ</td><td>0-5 α/α</td></tr></table>'''


class RoundTableLayoutTests(unittest.TestCase):
    def test_the_result_is_read_under_its_own_heading_and_never_the_venue(self):
        played, open_ = parse_fixture_tables(HEADED, 'source', URL, 'event')
        self.assertEqual((played['home'], played['away'], played['score'], played['schedule_note']), ('ΑΕΤΟΙ', 'ΚΕΝΤΑΥΡΟΙ', [5, 0], ''))
        self.assertEqual(played['sheet_url'], 'https://www.pofepa.gr/FA26-27/AET-KEN.jpg')
        self.assertEqual((open_['score'], open_['schedule_note']), (None, 'ΞΑΝΘΗ'), 'an open fixture keeps its venue')
        self.assertEqual([f['row'] for f in (played, open_)], [2, 3], 'the heading keeps its row number, so ids do not move')

    def test_a_play_off_puts_a_dash_between_the_teams_under_a_row_naming_the_round(self):
        rows = parse_fixture_tables(PLAYOFF, 'source', URL, 'event')
        self.assertEqual([(f['home'], f['away'], f['score']) for f in rows], [('ΦΟΙΝΙΚΕΣ', 'ΒΙΛΛΕΑΡΔΟΥΙΝΟΙ', [5, 0]), ('ΙΦΙΤΟΣ', 'ΓΑΛΗΝΗ', [0, 5])])
        self.assertEqual({f['round'] for f in rows}, {'PLAY OFFs · 1η αγωνιστική (17-24/4/2023)'})
        self.assertEqual(rows[1]['score_text'], '0-5 α/α')

    def test_a_round_is_also_headed_first_or_second_leg(self):
        page = '<h2>{}</h2><table><tr><td>Α</td><td>Β</td><td>5-1</td></tr><tr><td>Γ</td><td>Δ</td><td>10/1. ΙΩΑΝΝΙΝΑ</td></tr></table>'
        self.assertEqual(results(page.format('1ος Γύρος (ΙΩΑΝΝΙΝΑ 15/11/2026)')), [('Α', 'Β', [5, 1]), ('Γ', 'Δ', None)])
        self.assertEqual(results(page.format('Χορηγοί')), [])

    def test_a_sheet_link_after_an_invisible_character_is_kept(self):
        page = ('<h2>1η Αγωνιστική</h2><table><tr><td>Α<br>Β</td><td>-<br>-</td><td>Γ<br>Δ</td>'
                '<td><a href="/FA/A-G.jpg">\u200b5-4</a><br><a href="/FA/B-D.jpg">5-0</a></td></tr></table>')
        self.assertEqual([f['sheet_url'] for f in parse_fixture_tables(page, 'source', URL, 'event')],
                         ['https://www.pofepa.gr/FA/A-G.jpg', 'https://www.pofepa.gr/FA/B-D.jpg'])


class UnreadResultTests(unittest.TestCase):
    def unread(self, page):
        skipped = []
        return unread_results(page, parse_fixture_tables(page, 'source', URL, 'event', skipped), skipped)

    def test_a_page_read_in_full_has_none(self):
        for page in (HEADED, PLAYOFF, HOME_BESIDE_NESTED, HOME_AND_DASH_BESIDE_NESTED):
            self.assertEqual(self.unread(page), 0)

    def test_an_unknown_layout_is_counted_but_dates_and_misaligned_rounds_are_not(self):
        self.assertEqual(self.unread(HEADED.replace('1η Αγωνιστική (1/11/2026)', 'Αποτελέσματα')), 1)
        dates = '<h2>Χ</h2><table><tr><td>7-8/11/2026</td><td>10-16/2/2025</td><td>12:30</td><td>2022-23</td></tr></table>'
        self.assertEqual(self.unread(dates), 0)
        skipped_round = '<h2>1η Αγωνιστική</h2><table><tr><td>Α<br>Β</td><td>-<br>-</td><td>Γ</td><td>5-4<br>5-0</td></tr></table>'
        self.assertEqual(self.unread(skipped_round), 0, 'already listed as an unaligned round')


class ReviewedAlignmentTests(unittest.TestCase):
    PAGE = ('<h2>1η Αγωνιστική</h2><table><tr><td>Α Β<br>Γ</td><td>-<br>-<br>-</td><td>Δ<br>Ε<br>Ζ</td>'
            '<td>5-4<br>[pic]<br>5-0<br>-</td></tr></table>')

    def read(self, page, home):
        entry = {URL: [{'table': 0, 'home': home, 'away': ['Δ', 'Ε', 'Ζ']}]}
        with mock.patch.dict(collect.ROUND_ALIGNMENTS, entry):
            return results(page)

    def test_the_entry_only_adds_line_breaks_to_the_printed_text(self):
        self.assertEqual(self.read(self.PAGE, ['Α', 'Β', 'Γ']), [('Α', 'Δ', [5, 4]), ('Β', 'Ε', [5, 0]), ('Γ', 'Ζ', None)])
        self.assertEqual(self.read(self.PAGE, ['Α', 'Χ', 'Γ']), [], 'a name the page does not print')
        self.assertEqual(self.read(self.PAGE.replace('5-0', '5-0<br>5-1'), ['Α', 'Β', 'Γ']), [], 'one result too many')


class FixtureTeamValidationTests(unittest.TestCase):
    def test_teams_need_a_letter_and_a_club(self):
        clubs = {'c-1'}
        self.assertTrue(fixture_side_ok('ΑΡΗΣ ΝΙΚΑΙΑΣ', 'c-1', clubs))
        self.assertTrue(fixture_side_ok('25ο', 'c-1', clubs))
        self.assertFalse(fixture_side_ok('- - - -', 'c-1', clubs), 'Merged separator column is not a team')
        self.assertFalse(fixture_side_ok('ΑΡΗΣ ΝΙΚΑΙΑΣ', '', clubs))

    def test_bye_is_a_bare_dash_without_a_club(self):
        clubs = {'c-dash'}
        self.assertTrue(fixture_side_ok('-', '', clubs))
        self.assertFalse(fixture_side_ok('-', 'c-dash', clubs), 'A bye has no club')

    def test_a_row_of_x_is_a_bye_in_either_alphabet(self):
        clubs = {'c-x'}
        for name in ('XXX', 'ΧΧΧ', 'ΧΧΧΧ', 'xxx', ' ΧΧΧ ', '—', '–'):
            self.assertTrue(bye(name), name)
            self.assertTrue(fixture_side_ok(name, '', clubs), name)
            self.assertFalse(fixture_side_ok(name, 'c-x', clubs), 'A bye has no club')

    def test_real_team_names_are_not_byes(self):
        # "ΑΝΕΥ ΑΓΩΝΟΣ" plays in the 2025-26 East Macedonia & Thrace league.
        for name in ('ΑΝΕΥ ΑΓΩΝΟΣ', 'X', 'ΧΑΝΘΗ', 'XXL', 'ΑΕΚ', '25ο', 'A-B', ''):
            self.assertFalse(bye(name), name)
        self.assertTrue(fixture_side_ok('ΑΝΕΥ ΑΓΩΝΟΣ', 'c-1', {'c-1'}))
        self.assertFalse(fixture_side_ok('ΑΝΕΥ ΑΓΩΝΟΣ', '', {'c-1'}))


if __name__ == '__main__':
    unittest.main()
