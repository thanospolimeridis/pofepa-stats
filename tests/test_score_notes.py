"""Walkover and zeroing notes that league pages print beside a team score."""
from pathlib import Path
import re
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from collect import parse_fixture_tables, score_note  # noqa: E402

URL = 'https://www.pofepa.gr/league.html'
SCORE = re.compile(r'^(\d+)\s*[-–:]\s*(\d+)(?:\s|$)')


def note(result):
    return score_note(result, SCORE.match(result))


class ScoreNoteTests(unittest.TestCase):
    def test_every_printed_form_of_a_walkover_or_zeroing_is_kept(self):
        # The forms found on the cached league pages, 2009-10 to 2025-26.
        for printed in ('0-5 (α.α.)', '0-5 (α. α.)', '5-0 α/α', '5-0 (α/α)', '5-0 {α. α.)', '5-0 {α.α.)', '4-5 (μηδ.)',
                        '0-5 (μηδενισμός λόγω αντικανονικής συμμετοχής αθλητή)',
                        '5-4 λόγω αντικανονικής αλλαγής αθλητή, (4-5)'):
            with self.subTest(printed):
                self.assertEqual(note(printed), printed)

    def test_link_labels_are_dropped_and_scores_without_a_note_keep_none(self):
        self.assertEqual(note('0-5 (α. α.) [pic]'), '0-5 (α. α.)')
        for printed in ('5-3 [pic]', '5-3 [ pic ]', '3-0 [pic1] [pic2]', '5-1 αφίσα [pic]', '5-0 [video]', '5-0 *', '5-2'):
            with self.subTest(printed):
                self.assertIsNone(note(printed))
        self.assertIsNone(score_note('2/12', None))

    def test_all_three_page_layouts_keep_the_note(self):
        header = ('<h2>1η Αγωνιστική</h2><table><tr><th>Γηπεδούχος</th><th>Φιλοξενούμενος</th><th>Αποτέλεσμα</th></tr>'
                  '<tr><td>Α</td><td>Β</td><td>0-5 (α.α.)</td></tr><tr><td>Γ</td><td>Δ</td><td>5-3</td></tr></table>')
        rows = ('<h2>2η Αγωνιστική</h2><table><tr><td>Α</td><td>Γ</td><td>5-0 α/α [<a href="p.jpg">pic</a>]</td></tr>'
                '<tr><td>Β</td><td>Δ</td><td>5-1</td></tr></table>')
        columns = ('<h2>3η Αγωνιστική</h2><table><tr><td>Α<br>Β</td><td>-<br>-</td><td>Δ<br>Γ</td>'
                   '<td><a href="s.jpg">0-5</a> (α. α.) [<a href="p.jpg">pic</a>]<br>5-2</td></tr></table>')
        for layout, html, expected in (('header', header, ['0-5 (α.α.)', None]), ('rows', rows, ['5-0 α/α', None]),
                                       ('columns', columns, ['0-5 (α. α.)', None])):
            with self.subTest(layout):
                fixtures = parse_fixture_tables(f'<html><body>{html}</body></html>', 's-x', URL, 'e-x')
                self.assertEqual([f.get('score_text') for f in fixtures], expected)
                self.assertTrue(all(f['score'] for f in fixtures))


if __name__ == '__main__':
    unittest.main()
