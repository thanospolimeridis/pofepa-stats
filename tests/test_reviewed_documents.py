"""Replaying a visual review against its document: hash pin, corrections, added rows and the checks on the result."""
import hashlib
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from collect import uid  # noqa: E402
import refresh_documents  # noqa: E402
import reviewed_documents  # noqa: E402
from reviewed_documents import extract_document, fixture_digest  # noqa: E402

PDF_URL = 'http://files.ping-pong.gr/2026-2027/CUP-TEST.pdf'
IMAGE_URL = 'http://files.ping-pong.gr/2014-2015/cup.jpg'
EVENT = 'e-test'


def parsed():
    """What the PDF parser reads: a clipped name, a matrix copy of one match and a duplicated page."""
    return [
        {'id': 'f-a', 'page': 1, 'home': 'ΑΚΤΩΡ', 'away': 'ΠΡΟΟΔ', 'winner': 'ΑΚΤΩΡ', 'score': [3, 1],
         'document_method': 'bracket'},
        {'id': 'f-b', 'page': 1, 'home': 'ΑΚΤΩΡ', 'away': 'ΠΡΟΟΔΟΣ', 'score': [3, 1], 'document_method': 'matrix'},
        {'id': 'f-c', 'page': 1, 'home': 'ΑΤΝ', 'away': 'PLAYS7', 'score': [0, 3], 'document_method': 'bracket'},
        {'id': 'f-d', 'page': 2, 'home': 'ΑΚΤΩΡ', 'away': 'ΑΤΝ', 'score': [3, 0], 'document_method': 'bracket'},
    ]


class ExtractDocumentTests(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        self.pdf = self.dir / 'cup.pdf'
        self.pdf.write_bytes(b'%PDF reviewed bytes')
        patch = mock.patch.object(reviewed_documents, 'extract_pdf',
                                  side_effect=lambda *args: (parsed(), {'pages': 2, 'unmatched_brackets': 1}))
        patch.start()
        self.addCleanup(patch.stop)

    def review(self, **fields):
        return {'url': PDF_URL, 'sha256': hashlib.sha256(self.pdf.read_bytes()).hexdigest(), 'status': 'reviewed',
                'reviewed_at': '2026-11-26', **fields}

    def extract(self, review, path=None):
        return extract_document(path or self.pdf, uid('s-', PDF_URL), EVENT, uid, [review] if review else [])

    def test_a_document_without_a_review_is_pending(self):
        fixtures, info = self.extract(None)
        self.assertEqual(len(fixtures), 4)
        self.assertEqual(info, {'pages': 2, 'unmatched_brackets': 1, 'review_status': 'pending'})

    def test_a_document_that_changed_since_its_review_is_refused(self):
        review = self.review()
        self.pdf.write_bytes(b'%PDF republished')
        with self.assertRaisesRegex(ValueError, 'changed since visual review'):
            self.extract(review)

    def test_a_transcribed_document_gives_only_the_rows_read_by_eye(self):
        rows = [{'page': 2, 'round': 'Τελικός', 'home': 'ΑΚΤΩΡ', 'away': 'ΑΤΝ', 'score': [4, 0], 'score_text': '4-0 α/α', 'date': '2018-06-24'},
                {'page': 2, 'round': 'Μικρός τελικός', 'home': 'ΧΑΝΙΑ', 'away': 'PLAYS7', 'score': [1, 4]}]
        review = self.review(transcribed=True, pages=30, additional_fixtures=rows, expected_fixtures=2)
        with mock.patch.object(reviewed_documents, 'page_count', return_value=30):
            fixtures, info = self.extract(review)
        reviewed_documents.extract_pdf.assert_not_called()
        self.assertEqual([(f['round'], f['home'], f['away'], f['score']) for f in fixtures],
                         [('Τελικός', 'ΑΚΤΩΡ', 'ΑΤΝ', [4, 0]), ('Μικρός τελικός', 'ΧΑΝΙΑ', 'PLAYS7', [1, 4])])
        self.assertEqual((fixtures[0]['score_text'], fixtures[0]['date'], fixtures[0]['document_method']),
                         ('4-0 α/α', '2018-06-24', 'visual_transcription'))
        self.assertEqual((info['pages'], info['result_pages'], info['fixtures']), (30, [2], 2))
        with mock.patch.object(reviewed_documents, 'page_count', return_value=31), self.assertRaisesRegex(ValueError, 'page count'):
            self.extract(review)

    def test_the_review_corrects_names_drops_repeats_and_adds_what_the_parser_missed(self):
        review = self.review(
            name_corrections={'ΠΡΟΟΔ': 'ΠΡΟΟΔΟΣ'}, duplicate_pages=[2],
            additional_fixtures=[{'page': 1, 'home': 'PLAYS7', 'away': 'ΑΤΝ', 'score': [3, 0]},
                                 {'page': 1, 'home': 'ΧΑΝΙΑ', 'away': 'ΗΡΑΚΛΕΙΟ', 'score': [3, 2]}],
            issues=['Page 2 repeats page 1.'], notes='Checked by eye.')
        fixtures, info = self.extract(review)
        self.assertEqual([f['id'] for f in fixtures], ['f-a', 'f-c', uid('f-', f'{EVENT}:review:1')])
        clipped = fixtures[0]
        self.assertEqual((clipped['away'], clipped['source_text']), ('ΠΡΟΟΔΟΣ', {'away': 'ΠΡΟΟΔ'}))
        self.assertTrue(fixtures[1]['visually_confirmed'])
        added = fixtures[2]
        self.assertEqual({k: added[k] for k in ('event', 'status', 'round', 'source', 'document_method', 'home', 'score')},
                         {'event': EVENT, 'status': 'reported', 'round': 'PDF · 1', 'source': uid('s-', PDF_URL),
                          'document_method': 'visual_transcription', 'home': 'ΧΑΝΙΑ', 'score': [3, 2]})
        self.assertEqual(info, {'pages': 2, 'review_status': 'reviewed', 'review_issues': ['Page 2 repeats page 1.'],
                                'review_notes': 'Checked by eye.', 'reviewed_at': '2026-11-26', 'fixtures': 3})

    def test_the_reviewed_count_and_digest_pin_the_result(self):
        digest = fixture_digest(self.extract(self.review(duplicate_pages=[2]))[0])
        self.assertEqual(len(self.extract(self.review(duplicate_pages=[2], expected_fixtures=3, fixture_digest=digest))[0]), 3)
        with self.assertRaisesRegex(ValueError, 'Reviewed fixture count changed: .* 3 != 2'):
            self.extract(self.review(duplicate_pages=[2], expected_fixtures=2))
        with self.assertRaisesRegex(ValueError, 'Reviewed names/scores changed'):
            self.extract(self.review(fixture_digest=digest))

    def test_an_image_is_transcribed_by_hand_only(self):
        image = self.dir / 'cup.jpg'
        image.write_bytes(b'\xff\xd8 jpeg')
        review = {'url': IMAGE_URL, 'sha256': hashlib.sha256(image.read_bytes()).hexdigest(), 'status': 'reviewed',
                  'reviewed_at': '2026-11-26', 'additional_fixtures': [{'home': 'ΜΥΤΙΛΗΝΗ', 'away': 'ΧΙΟΣ', 'score': [3, 1]}]}
        fixtures, info = extract_document(image, uid('s-', IMAGE_URL), EVENT, uid, [review])
        reviewed_documents.extract_pdf.assert_not_called()
        self.assertEqual([(f['round'], f['home']) for f in fixtures], [('Κύπελλο Βορείου Αιγαίου', 'ΜΥΤΙΛΗΝΗ')])
        self.assertEqual(info['pages'], 1)

    def test_the_digest_ignores_order_and_record_details(self):
        rows = parsed()
        self.assertEqual(fixture_digest(rows), fixture_digest([{**f, 'id': 'other'} for f in reversed(rows)]))
        self.assertNotEqual(fixture_digest(rows), fixture_digest(rows[1:]))


class CorroborationTests(unittest.TestCase):
    """A transcribed singles rubber must agree with the workbook match it names."""

    def data(self, **match):
        fixture = {'id': 'f-1', 'source': 's-img', 'date': '2015-03-01', 'clubs': ['c-a', 'c-b'], 'rubbers': [
            {'kind': 'singles', 'row': 4, 'match': 'm-1', 'score': [3, 1]},
            {'kind': 'doubles', 'row': 5, 'score': [3, 2]},
            {'kind': 'singles', 'row': 6, 'match': 'm-2', 'score': [0, 3], 'status': 'walkover'},
        ]}
        return {'fixtures': [fixture], 'matches': [
            {'id': 'm-1', 'date': '2015-03-01', 'score': [3, 1], 'clubs': ['c-a', 'c-b'], 'p1': 'p-1', 'p2': 'p-2', **match}]}

    def test_agreeing_rubbers_gain_their_players_and_the_match_its_evidence(self):
        data = self.data()
        refresh_documents.corroborate_singles(data)
        refresh_documents.corroborate_singles(data)  # repeated runs add nothing
        self.assertEqual(data['fixtures'][0]['rubbers'][0]['players'], ['p-1', 'p-2'])
        self.assertEqual(data['matches'][0]['document_evidence'], [{'source': 's-img', 'row': 4, 'fixture': 'f-1'}])
        self.assertNotIn('players', data['fixtures'][0]['rubbers'][2])

    def test_a_disagreeing_rubber_stops(self):
        for field, value in (('date', '2015-03-08'), ('score', [3, 2]), ('clubs', ['c-a', 'c-c'])):
            with self.subTest(field), self.assertRaisesRegex(ValueError, 'does not match its workbook'):
                refresh_documents.corroborate_singles(self.data(**{field: value}))

    def test_sheets_imported_from_match_sheets_are_left_alone(self):
        data = self.data(score=[1, 3])
        data['fixtures'][0]['match_sheet_source'] = 's-sheet'
        refresh_documents.corroborate_singles(data)
        self.assertNotIn('document_evidence', data['matches'][0])


class RefreshTests(unittest.TestCase):
    def test_a_document_that_cannot_be_fetched_stays_deferred(self):
        import collect
        directory = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, directory)
        season = collect.BASE + '2026-2027.html'
        pages = {collect.RANKINGS: '<html><body><ul><li><a href="/results.html">Αποτελεσματα</a>'
                                   '<a href="/2026-2027.html">2026-2027</a></li></ul></body></html>',
                 season: f'<html><body><div id="wsite-content"><a href="{PDF_URL}">Κύπελλο</a></div></body></html>'}

        class Unreachable:
            sources = {}

            def get(self, url, filename=None):
                if url == PDF_URL:
                    raise collect.SourceUnavailable(f'{url}: down')
                path = directory / uid('', url)
                path.write_text(pages[url])
                return uid('s-', url), path
        deferred = {'label': 'Κύπελλο', 'url': PDF_URL, 'reason': 'source_unavailable', 'detail': 'down'}
        data = {'events': [], 'clubs': [], 'players': [], 'matches': [], 'snapshots': [], 'fixtures': [], 'sources': [],
                'coverage': {'deferred': [deferred]}}
        with mock.patch.object(refresh_documents, 'validate'):
            refresh_documents.refresh(data, Unreachable())
        self.assertEqual(data['coverage']['deferred'], [deferred])
        self.assertEqual(data['coverage']['document_reviews'], [])


if __name__ == '__main__':
    unittest.main()
