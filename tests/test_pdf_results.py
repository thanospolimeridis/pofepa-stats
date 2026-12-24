"""Reading team results from PDFs: ruled tables, printed text rows and repaired fonts."""
import io
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

from fontTools.fontBuilder import FontBuilder
from fontTools.ttLib.tables._g_l_y_f import Glyph
import pymupdf

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from collect import uid  # noqa: E402
import pdf_results  # noqa: E402
from pdf_results import extract_pdf, font_repairs, table_rows  # noqa: E402


class PdfCase(unittest.TestCase):
    def pdf(self, write=lambda page: None):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        path = Path(directory.name) / 'fixture.pdf'
        with pymupdf.open() as document:
            write(document.new_page(width=600, height=600))
            document.save(path)
        return path


def grid(page, rows, widths, top=50):
    """Draw a fully ruled table, one text per cell."""
    xs = [30]
    for width in widths:
        xs.append(xs[-1] + width)
    ys = [top + 25 * i for i in range(len(rows) + 1)]
    for x in xs:
        page.draw_line((x, ys[0]), (x, ys[-1]))
    for y in ys:
        page.draw_line((xs[0], y), (xs[-1], y))
    for ri, row in enumerate(rows):
        for ci, cell in enumerate(row):
            page.insert_text((xs[ci] + 4, ys[ri] + 17), cell, fontsize=9)


class TableRowTests(PdfCase):
    def read(self, *tables):
        def write(page):
            for i, (rows, widths) in enumerate(tables):
                grid(page, rows, widths, top=50 + 200 * i)
        records, warnings = table_rows(self.pdf(write), 's-1', 'e-1', uid)
        return [(r['home'], r['away'], r['score'], r['document_method']) for r in records], warnings

    def test_a_score_printed_in_only_one_half_of_the_grid_is_read_from_either_half(self):
        rows, warnings = self.read(([['A/A', 'TEAMS', '1', '2', '3'],
                                     ['1', 'NORTH', '', '4-1', ''],
                                     ['2', 'SOUTH', '', '', ''],
                                     ['3', 'WEST', '4-2', '', '']], [35, 120, 45, 45, 45]))
        # 3 v 1 is printed only below the diagonal, from WEST's side: 4-2 to WEST.
        self.assertEqual(rows, [('NORTH', 'SOUTH', [4, 1], 'matrix'), ('NORTH', 'WEST', [2, 4], 'matrix')])
        self.assertEqual(warnings, [])

    def test_two_halves_of_a_grid_that_disagree_give_a_warning_and_no_result(self):
        rows, warnings = self.read(([['A/A', 'TEAMS', '1', '2'],
                                     ['1', 'NORTH', '', '4-1'],
                                     ['2', 'SOUTH', '2-4', '']], [35, 120, 45, 45]))
        self.assertEqual(rows, [])
        self.assertEqual(warnings, [{'page': 1, 'table': 1, 'reason': 'conflicting_matrix_scores', 'pair': ['1', '2']}])

    def test_a_grid_headed_by_team_names_is_read_like_a_numbered_one(self):
        rows, _ = self.read(([['', 'NORTH', 'SOUTH', 'WEST'],
                              ['NORTH', '', '4-1', '4-3'],
                              ['SOUTH', '1-4', '', '0-4'],
                              ['WEST', '3-4', '4-0', '']], [80, 80, 80, 80]))
        self.assertEqual(rows, [('NORTH', 'SOUTH', [4, 1], 'matrix'), ('NORTH', 'WEST', [4, 3], 'matrix'),
                                ('SOUTH', 'WEST', [0, 4], 'matrix')])

    def test_a_grid_repeating_a_draw_number_is_not_read(self):
        # An outer border around two groups: number 1 is a different team in each.
        rows, warnings = self.read(([['A/A', 'TEAMS', '1', '2'],
                                     ['1', 'NORTH', '', '4-1'],
                                     ['2', 'SOUTH', '1-4', ''],
                                     ['1', 'EAST', '', '4-0'],
                                     ['2', 'WEST', '0-4', '']], [35, 120, 45, 45]))
        self.assertEqual((rows, warnings), ([], []))

    def test_a_fixture_list_replaces_the_same_pair_from_the_grid(self):
        rows, _ = self.read(([['A/A', 'TEAMS', '1', '2', '3'],
                              ['1', 'NORTH', '', '4-1', '4-2'],
                              ['2', 'SOUTH', '1-4', '', ''],
                              ['3', 'WEST', '2-4', '', '']], [35, 120, 45, 45, 45]),
                            ([['1-2', 'GROUP A', '4-1']], [40, 200, 50]))
        # The list names only draw numbers; the teams come from the grid above it.
        self.assertEqual(rows, [('NORTH', 'SOUTH', [4, 1], 'fixture_table'), ('NORTH', 'WEST', [4, 2], 'matrix')])

    def test_a_list_naming_draw_numbers_no_grid_explains_is_skipped(self):
        rows, _ = self.read(([['1-2', 'GROUP A', '4-1'], ['3-4', 'GROUP A', '4-0']], [40, 200, 50]))
        self.assertEqual(rows, [])

    def test_the_layouts_of_a_fixture_row(self):
        for name, row, widths in (
                ('no header or draw numbers', ['1', 'NORTH', 'SOUTH', '4-1'], [30, 120, 120, 50]),
                ('teams in separate cells', ['9', '1-2', 'NORTH', 'SOUTH', '4-1'], [30, 40, 120, 120, 50]),
                ('teams in one cell', ['1-2', 'NORTH - SOUTH', '4-1'], [40, 200, 50]),
                ('score in two cells', ['1-2', 'NORTH - SOUTH', '4', '1'], [40, 200, 30, 30])):
            with self.subTest(name):
                rows, _ = self.read(([row, [''] * len(row)], widths))
                self.assertEqual(rows, [('NORTH', 'SOUTH', [4, 1], 'fixture_table')])

    def test_a_pair_label_before_the_teams_is_not_part_of_the_name(self):
        rows, _ = self.read(([['1-2', '(A1-B2) NORTH - SOUTH', '4-1'], ['', '', '']], [40, 220, 50]))
        self.assertEqual(rows, [('NORTH', 'SOUTH', [4, 1], 'fixture_table')])

    def test_byes_unplayed_and_self_pairs_are_not_results(self):
        for row in (['1', 'NORTH', 'BYE', '4-0'], ['1', 'XXX', 'SOUTH', '0-4'], ['1', 'NORTH', 'NORTH', '4-1'],
                    ['1', 'NORTH', 'SOUTH', '']):
            with self.subTest(row):
                self.assertEqual(self.read(([row, [''] * 4], [30, 120, 120, 50]))[0], [])

    def test_a_row_keeps_where_it_was_printed(self):
        path = self.pdf(lambda page: grid(page, [['1', 'NORTH', 'SOUTH', '4-1'], ['2', 'EAST', 'WEST', '2-4']], [30, 120, 120, 50]))
        records, _ = table_rows(path, 's-1', 'e-1', uid)
        self.assertEqual([(r['page'], r['table'], r['row'], r['score_text']) for r in records], [(1, 1, 1, '4-1'), (1, 1, 2, '2-4')])
        self.assertLess(records[0]['bbox'][1], records[1]['bbox'][1])
        self.assertEqual(len({r['id'] for r in records}), 2)


class TextRowTests(PdfCase):
    """Rows pdftotext lays out as a line: names, a gap, then the score."""
    def read(self, *lines):
        with mock.patch.object(pdf_results.subprocess, 'check_output', return_value='\n'.join(lines) + '\f'):
            return extract_pdf(self.pdf(), 's-1', 'e-1', uid)

    def test_what_is_printed_before_the_teams_is_dropped(self):
        for prefix in ('1-2  ', '18:30 1-2  ', 'Α1 - Β2 : ', 'Ημιτελικός : ', 'Προκριματικός αγώνας : ',
                       '(Α1-Β2) ', 'Α1 - Β2 ', 'ΟΜ Α1 - Β2 : ', '12/3, ώρα 18:30 '):
            with self.subTest(prefix):
                fixtures, _ = self.read(f'{prefix}ΑΚΤΩΡ - ΦΑΕΘΩΝ          4-1')
                self.assertEqual([(f['home'], f['away'], f['score']) for f in fixtures], [('ΑΚΤΩΡ', 'ΦΑΕΘΩΝ', [4, 1])])

    def test_what_is_printed_after_the_teams_is_dropped(self):
        for row, score in (('ΑΚΤΩΡ - ΦΑΕΘΩΝ  12/3, 18:30       4-1', [4, 1]), ('ΑΚΤΩΡ - ΦΑΕΘΩΝ        4   1', [4, 1]),
                           ('ΑΚΤΩΡ - ΦΑΕΘΩΝ       5-0 α.α.', [5, 0])):
            with self.subTest(row):
                fixtures, _ = self.read(row)
                self.assertEqual([(f['home'], f['away'], f['score']) for f in fixtures], [('ΑΚΤΩΡ', 'ΦΑΕΘΩΝ', score)])

    def test_finals_are_marked_as_placement_matches(self):
        fixtures, info = self.read('ΤΕΛΙΚΟΣ : ΑΚΤΩΡ - ΦΑΕΘΩΝ        4-1', 'Μικρός τελικός : SWORD - ΓΛΥΦΑΔΑ        2-4')
        self.assertEqual([(f['home'], f['away'], f['round'], f['placement']) for f in fixtures],
                         [('ΑΚΤΩΡ', 'ΦΑΕΘΩΝ', 'Τελική φάση', True), ('SWORD', 'ΓΛΥΦΑΔΑ', 'Μικρός τελικός', True)])
        self.assertTrue(info['has_bracket'])

    def test_a_repeated_line_counts_once_but_a_final_between_the_same_teams_counts_again(self):
        group = '1-2  ΑΚΤΩΡ - ΦΑΕΘΩΝ        4-1'
        fixtures, _ = self.read(group, group, 'ΤΕΛΙΚΟΣ : ΑΚΤΩΡ - ΦΑΕΘΩΝ        4-1')
        self.assertEqual([bool(f.get('placement')) for f in fixtures], [False, True])

    def test_byes_and_empty_draw_slots_are_not_results(self):
        fixtures, info = self.read('1-2  ΑΚΤΩΡ - BYE        4-0', 'Α1 - Β2        4-1', 'ΑΚΤΩΡ        4-1')
        self.assertEqual(fixtures, [])
        self.assertEqual((info['pages'], info['bracket_candidates'], info['has_bracket']), (1, 0, False))

    def test_a_changed_name_keeps_the_printed_one(self):
        fixtures, _ = self.read('1-2  ΑΚΤΩΡ - ΦΑΕΘΩΝ *        4-1')
        self.assertEqual((fixtures[0]['away'], fixtures[0]['source_text']), ('ΦΑΕΘΩΝ', {'away': 'ΦΑΕΘΩΝ *'}))


def font(characters):
    """A TrueType font whose glyph n+1 draws characters[n]."""
    names = ['.notdef'] + [f'g{i}' for i in range(len(characters))]
    builder = FontBuilder(1000, isTTF=True)
    builder.setupGlyphOrder(names)
    builder.setupCharacterMap({ord(c): name for c, name in zip(characters, names[1:])})
    builder.setupGlyf({name: Glyph() for name in names})
    builder.setupHorizontalMetrics({name: (500, 0) for name in names})
    builder.setupHorizontalHeader()
    builder.setupPost()
    data = io.BytesIO()
    builder.save(data)
    return data.getvalue()


class FakePage:
    def __init__(self, text, spans, fonts):
        self.text, self.spans, self.fonts = text, spans, fonts

    def get_text(self):
        return self.text

    def get_fonts(self):
        return self.fonts

    def get_texttrace(self):
        return self.spans


class FakeDocument:
    def __init__(self, fonts):
        self.fonts = fonts

    def extract_font(self, xref):
        return 'name', 'ttf', 'TrueType', self.fonts[xref]


class FontRepairTests(unittest.TestCase):
    """U+03A2 is no character: a PDF printing it maps its glyphs to the wrong text."""
    LETTERS = 'ΑΘΗΝΣ '

    def span(self, printed, extracted, name='Arial'):
        return {'font': name, 'chars': [(ord(e), self.LETTERS.index(p) + 1) for p, e in zip(printed, extracted)]}

    def repair(self, printed, extracted, fonts=None, listed=None):
        fonts = {7: font(self.LETTERS)} if fonts is None else fonts
        page = FakePage(extracted, [self.span(printed, extracted)], listed or [(7, 'ttf', 'TrueType', 'ABCDEF+Arial', 'F1', '')])
        return font_repairs(FakeDocument(fonts), page)

    def test_a_name_is_read_from_the_glyphs_that_were_drawn(self):
        repair = self.repair('ΑΘΗΝΑΣ', 'ΑΘΗΝΑ\u03a2')
        self.assertEqual(repair('ΑΘΗΝΑ\u03a2 4-1'), 'ΑΘΗΝΑΣ 4-1')

    def test_only_the_wrong_words_change(self):
        repair = self.repair('ΑΘΗΝΑ ΝΑΣ', 'ΑΘΗΝΑ ΝΑ\u03a2')
        self.assertEqual(repair('ΑΘΗΝΑ ΝΑ\u03a2'), 'ΑΘΗΝΑ ΝΑΣ')
        self.assertEqual(repair('SWORD'), 'SWORD')

    def test_a_longer_word_is_not_repaired_as_the_shorter_one_inside_it(self):
        fonts = [(7, 'ttf', 'TrueType', 'ABCDEF+Arial', 'F1', '')]
        page = FakePage('\u03a2', [self.span('ΝΑΣ', 'ΝΑ\u03a2'), self.span('ΝΑΣΗΣ', 'ΝΑ\u03a2Θ\u03a2')], fonts)
        self.assertEqual(font_repairs(FakeDocument({7: font(self.LETTERS)}), page)('ΝΑ\u03a2Θ\u03a2'), 'ΝΑΣΗΣ')

    def test_text_is_left_alone_when_nothing_can_be_repaired(self):
        broken = 'ΑΘΗΝΑ\u03a2'
        for name, repair in (
                ('a page without the mark', self.repair('ΑΘΗΝΑΣ', 'ΑΘΗΝΑΝ')),
                ('a font of another kind', self.repair('ΑΘΗΝΑΣ', broken, listed=[(7, 'cff', 'Type1', 'Arial', 'F1', '')])),
                ('an unreadable font', self.repair('ΑΘΗΝΑΣ', broken, fonts={7: b'not a font'}))):
            with self.subTest(name):
                self.assertEqual(repair(broken), broken)

    def test_extracted_results_carry_the_repaired_name_and_the_printed_one(self):
        def repairs(document, page):
            return lambda text: text.replace('\u03a2', 'Σ')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'fixture.pdf'
            with pymupdf.open() as document:
                document.new_page()
                document.save(path)
            with mock.patch.object(pdf_results, 'font_repairs', repairs), \
                 mock.patch.object(pdf_results.subprocess, 'check_output', return_value='1-2  ΑΘΗΝΑ\u03a2 - ΑΚΤΩΡ      4-1'):
                fixtures, _ = extract_pdf(path, 's-1', 'e-1', uid)
        self.assertEqual((fixtures[0]['home'], fixtures[0]['source_text']), ('ΑΘΗΝΑΣ', {'home': 'ΑΘΗΝΑ\u03a2'}))


if __name__ == '__main__':
    unittest.main()
