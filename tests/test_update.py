"""The data update: what the check notices, and how the merge applies it."""
from email.message import Message
import hashlib
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import collect  # noqa: E402
from catalog_delta import Conflict, merge, summary, unordered  # noqa: E402
import update  # noqa: E402

BASE = collect.BASE
INDEX = collect.RANKINGS
SEASON = BASE + '2026-2027.html'
OLD_SEASON = BASE + '2025-2026.html'
LEAGUE = BASE + '2026-2027-a1.html'
CUP = 'http://files.ping-pong.gr/2026-2027/CUP.pdf'
BOOK = BASE + 'uploads/5/7/2/5/5725823/rl_be_10-2026.xlsx'


def index_page(books, stamp='1'):
    links = ''.join(f'<a href="{url}">{label}</a>' for url, label in books)
    return (f'<html><head><link href="/files/main_style.css?{stamp}"></head><body>'
            '<ul><li><a href="/results.html">Αποτελεσματα</a><a href="/2026-2027.html">2026-2027</a>'
            '<a href="/2025-2026.html">2025-2026</a></li></ul>'
            f'<div id="wsite-content"><h2>ΠΑΝΕΛΛΑΔΙΚΑ</h2>{links}</div></body></html>')


def season_page(links, stamp='1'):
    anchors = ''.join(f'<a href="{url}">{label}</a>' for url, label in links)
    return f'<html><head><link href="?{stamp}"></head><body><div id="wsite-content">{anchors}</div></body></html>'


def league_page(rows, stamp='1'):
    body = ''.join(f'<tr><td>{home}</td><td>{away}</td><td>{result}</td><td></td></tr>' for home, away, result in rows)
    return (f'<html><head><title>Α1 ΚΑΤΗΓΟΡΙΑ - ΠΑΝΕΛ</title><link href="?{stamp}"></head><body><h2>1η Αγωνιστική</h2>'
            f'<table><tr><th>Γηπεδούχος</th><th>Φιλοξενούμενος</th><th>Αποτέλεσμα</th><th>Προθεσμία</th></tr>{body}</table>'
            '</body></html>')


class MergeTests(unittest.TestCase):
    def setUp(self):
        # The catalog keeps its own order and one field a collection lacks.
        self.ours = {'t': [{'id': 'a', 'v': 1, 'region': 'kept'}, {'id': 'c', 'v': 3}, {'id': 'b', 'v': 2}],
                     'coverage': {'n': 3, 'deferred': ['x', 'catalog only']}, 'schema': 1}
        self.base = {'t': [{'id': 'a', 'v': 1}, {'id': 'b', 'v': 2}, {'id': 'c', 'v': 3}],
                     'coverage': {'n': 3, 'deferred': ['x', 'collection only']}, 'schema': 1}

    def test_nothing_new_keeps_the_catalog_as_it_is(self):
        self.assertIs(merge(self.ours, self.base, json.loads(json.dumps(self.base))), self.ours)

    def test_changes_are_applied_field_by_field_and_new_records_follow_their_neighbour(self):
        theirs = {'t': [{'id': 'a', 'v': 10}, {'id': 'n1', 'v': 0}, {'id': 'b', 'v': 2}, {'id': 'n2', 'v': 0}],
                  'coverage': {'n': 4, 'deferred': ['x', 'collection only', 'y']}, 'schema': 1}
        merged = merge(self.ours, self.base, theirs)
        self.assertEqual(merged['t'], [{'id': 'a', 'v': 10, 'region': 'kept'}, {'id': 'n1', 'v': 0},
                                       {'id': 'b', 'v': 2}, {'id': 'n2', 'v': 0}])
        self.assertEqual(merged['coverage'], {'n': 4, 'deferred': ['x', 'y', 'catalog only']})
        self.assertEqual(unordered(merge(theirs, self.base, self.ours)), unordered(merged))
        self.assertEqual(summary(self.base, theirs), {'t': {'added': 2, 'removed': 1, 'changed': 1}, 'coverage': 'changed'})

    def test_a_change_the_catalog_already_has_is_kept(self):
        self.assertEqual(merge({'v': 2, 'x': 1}, {'v': 1}, {'v': 2}), {'v': 2, 'x': 1})

    def test_runs_of_new_records_stay_together_in_order(self):
        base = [{'id': f'm{i}'} for i in range(3)]
        theirs = [{'id': 'new0'}, base[0], *({'id': f'x{i}'} for i in range(2000)), base[1], base[2]]
        merged = merge(base, base, theirs)
        self.assertEqual(merged, theirs)

    def test_lists_without_ids_are_merged_by_content_and_count(self):
        ours, base = ['a', 'b', 'b'], ['a', 'b', 'b']
        self.assertEqual(merge(ours, base, ['a', 'b']), ['a', 'b'])
        self.assertEqual(merge(['z', 'a', 'b'], ['a', 'b'], ['a', 'b', 'b']), ['z', 'a', 'b', 'b'])

    def test_a_change_meeting_a_different_catalog_value_stops(self):
        cases = [
            ({'v': 5}, {'v': 1}, {'v': 2}),
            ([{'id': 'a', 'v': 5}], [{'id': 'a', 'v': 1}], []),
            ([], [{'id': 'a', 'v': 1}], [{'id': 'a', 'v': 2}]),
            ([{'id': 'a', 'v': 1}], [], [{'id': 'a', 'v': 2}]),
        ]
        for ours, base, theirs in cases:
            with self.subTest(ours=ours), self.assertRaises(Conflict):
                merge(ours, base, theirs)


class ChangeTests(unittest.TestCase):
    def test_fixture_changes_are_counted_by_kind(self):
        row = {'home': 'A', 'away': 'B', 'score': None, 'sheet_url': '', 'schedule_note': '1/12', 'deadline': ''}
        before = [{'id': 'f1', **row}, {'id': 'f2', **row}, {'id': 'f3', **row}, {'id': 'f4', **row},
                  {'id': 'f5', **row, 'score': [5, 2]}, {'id': 'gone', **row}]
        after = [{'id': 'f1', **row, 'score': [5, 1], 'sheet_url': 'http://files.ping-pong.gr/s.jpg', 'schedule_note': ''},
                 {'id': 'f2', **row, 'schedule_note': '8/12'}, {'id': 'f3', **row, 'away': 'C'}, {'id': 'f4', **row},
                 {'id': 'f5', **row, 'score': [2, 5]}, {'id': 'f6', **row, 'score': [3, 5]}]
        self.assertEqual(update.fixture_changes(before, after), {
            'added': 1, 'removed': 1, 'results': 2, 'sheet_links': 1, 'schedule_only': 1, 'teams_changed': 1,
            'scores_changed': 1})

    def test_a_footnote_mark_is_not_another_team_but_a_withdrawn_result_is_counted(self):
        row = {'home': 'A', 'away': 'B', 'score': None, 'sheet_url': '', 'schedule_note': '', 'deadline': ''}
        shown = {**row, 'score': [5, 1], 'sheet_url': 'http://files.ping-pong.gr/s.jpg'}
        for mark in (' *', ' **', '*', ' (-)', ' (*)'):
            with self.subTest(mark=mark):
                changes = lambda old, new: update.fixture_changes([{'id': 'f', **old}], [{'id': 'f', **new, 'away': 'B' + mark}])
                self.assertEqual(changes(row, {**row, 'score': [5, 0]}), {'results': 1})
                self.assertEqual(changes(row, row), {'schedule_only': 1})
                self.assertEqual(changes(shown, shown), {'schedule_only': 1})
                self.assertEqual(changes(shown, row), {'withdrawn': 1})
                self.assertEqual(changes(shown, {**shown, 'sheet_url': ''}), {'withdrawn': 1})
                # A reviewed decision voided it: the page need not wait again.
                void = {**row, 'status': 'void', 'sheet_url': shown['sheet_url'], 'original_result': {'score': [5, 1]}}
                self.assertEqual(changes(shown, void), {'voided': 1})
                self.assertEqual(changes(row, {**row, 'status': 'void'}), {'voided': 1})
                self.assertEqual(changes(void, void), {'schedule_only': 1})
                # A decision that leaves out a result the page had still waits.
                self.assertEqual(changes(shown, {**row, 'status': 'void'}), {'withdrawn': 1})
        # A name that only contains a mark's characters, or another number, is another team.
        for other in ('B 2', 'B-', 'B (2)', 'B * C'):
            self.assertEqual(update.fixture_changes([{'id': 'f', **row}], [{'id': 'f', **row, 'away': other}]), {'teams_changed': 1})
        self.assertEqual(update.fixture_changes([{'id': 'f', **shown}], []), {'removed': 1, 'withdrawn': 1})

    def test_a_stray_dash_after_a_team_is_not_part_of_its_name(self):
        html = league_page([('ΠΑΝΘΗΡΕΣ -', 'ΒΕΤΕΡΑΝΟΙ ΚΕΦΑΛΟΝΙΑΣ - ΙΘΑΚΗΣ', '3-1'), ('-', 'ΑΕΚ –', '')])
        rows = [(f['home'], f['away']) for f in collect.parse_fixture_tables(html, 's', LEAGUE, 'e')]
        self.assertEqual(rows, [('ΠΑΝΘΗΡΕΣ', 'ΒΕΤΕΡΑΝΟΙ ΚΕΦΑΛΟΝΙΑΣ - ΙΘΑΚΗΣ'), ('-', 'ΑΕΚ')])

    def test_a_reviewed_misprint_is_corrected_in_its_row_alone(self):
        parse = lambda *rows: collect.parse_fixture_tables(league_page(rows), 's', LEAGUE, 'e')
        printed = [('ΑΛΦΑ', 'ΒΗΤΑ', '5-2'), ('ΓΑΜΑ', 'ΑΛΦΑ', ''), ('ΓΑΜΑ', 'ΒΗΤΑ', '')]
        plain = parse(*printed)
        rule = {LEAGUE: [{'fixture': plain[1]['id'], 'printed': 'ΓΑΜΑ', 'team': 'ΓΑΜΜΑ'}]}
        with mock.patch.object(collect, 'TEAM_NAME_CORRECTIONS', rule):
            fixed = parse(*printed)
            self.assertEqual(fixed[1], {**plain[1], 'home': 'ΓΑΜΜΑ', 'source_text': {'home': 'ΓΑΜΑ'}})
            self.assertEqual([fixed[0], fixed[2]], [plain[0], plain[2]])
            # The page puts it right, or moves the row: the entry does nothing.
            for row in (('ΓΑΜΜΑ', 'ΑΛΦΑ', ''), ('ΔΕΛΤΑ', 'ΑΛΦΑ', '')):
                now = parse(printed[0], row, printed[2])[1]
                self.assertEqual((now['home'], 'source_text' in now), (row[0], False))
            self.assertEqual(update.fixture_changes(fixed, parse(printed[0], ('ΓΑΜΜΑ', 'ΑΛΦΑ', ''), printed[2])), {'schedule_only': 1})

    def test_a_withdrawn_team_is_voided_only_as_its_decision_was_reviewed(self):
        def parse(rows, notice='* Η ομάδα Β αποσύρθηκε.'):
            return collect.parse_fixture_tables(league_page(rows) + f'<p>{notice}</p>', 's', LEAGUE, 'e')
        out = [('Α', 'Β *', '-'), ('Β *', 'Γ', '1/12'), ('Α', 'Γ', '5-2')]
        ids = [f['id'] for f in parse(out)]
        prior = {'home': 'Α', 'away': 'Β', 'score': [5, 1], 'sheet_url': 'http://files.ping-pong.gr/s.jpg', 'sha256': '0' * 64}
        rule = {LEAGUE: {'printed': 'Β *', 'team': 'Β', 'notice': '* Η ομάδα Β αποσύρθηκε.', 'decision': 'withdrawn',
                         'prior': {ids[0]: prior}, 'fixtures': ids[:2]}}
        with mock.patch.object(collect.Path, 'read_text', return_value=json.dumps(rule)):
            first, second, other = parse(out)
            self.assertEqual((first['status'], first['score'], first['away'], first['original_result'], first['sheet_url']),
                             ('void', None, 'Β', prior, prior['sheet_url']))
            self.assertEqual((second['status'], second['administrative_status'], 'original_result' in second), ('void', 'withdrawn', False))
            self.assertEqual((other['status'], other['score']), ('reported', [5, 2]))
            for rows, notice in (([*out[:2], ('Β *', 'Γ', '')], '* Η ομάδα Β αποσύρθηκε.'), (out, ''),
                                 ([('Α', 'Β *', '5-1'), *out[1:]], '* Η ομάδα Β αποσύρθηκε.')):
                with self.subTest(rows=rows, notice=notice), self.assertRaises(update.DecisionNeedsReview):
                    parse(rows, notice)

    def test_guard_stops_when_a_fixture_id_names_other_teams(self):
        control = {t: [] for t in ('players', 'snapshots', 'matches', 'issues')}
        fixture = {'id': 'f1', 'home': 'A', 'away': 'B', 'score': None}
        report = {'changes': [{'kind': 'page'}]}
        update.guard({**control, 'fixtures': [fixture]}, {**control, 'fixtures': [{**fixture, 'score': [5, 0]}]}, report, set())
        update.guard({**control, 'fixtures': [fixture]}, {**control, 'fixtures': [{**fixture, 'away': 'B (*)'}]}, report, set())
        with self.assertRaisesRegex(update.Stop, 'positional'):
            update.guard({**control, 'fixtures': [fixture]}, {**control, 'fixtures': [{**fixture, 'away': 'C'}]}, report, set())
        with self.assertRaisesRegex(update.Stop, 'reviewed or unavailable'):
            update.guard({**control, 'fixtures': [fixture]}, {**control, 'fixtures': [{**fixture, 'score': [5, 0]}]}, report, {'f1'})
        # A reviewed decision that voids a result and keeps its score leaves the sheet's review standing.
        shown = {**fixture, 'score': [5, 0]}
        void = lambda *score: {**fixture, 'status': 'void', 'original_result': {'score': list(score)}}
        update.guard({**control, 'fixtures': [shown]}, {**control, 'fixtures': [void(5, 0)]}, report, {'f1'})
        with self.assertRaisesRegex(update.Stop, 'reviewed or unavailable'):
            update.guard({**control, 'fixtures': [shown]}, {**control, 'fixtures': [void(5, 1)]}, report, {'f1'})
        with self.assertRaisesRegex(update.Stop, 'no workbook'):
            update.guard({**control, 'fixtures': []}, {**control, 'matches': [{'id': 'm'}], 'fixtures': []}, report, set())


class CheckTests(unittest.TestCase):
    """check() against a small fake site, with capture/ as it was."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)
        self.cache, self.staging = self.dir / 'capture', self.dir / '.update'
        self.cache.mkdir()
        self.book = b'workbook bytes'
        self.cup = b'%PDF cup v1'
        self.site = {
            INDEX: index_page([(BOOK, 'ΟΚΤ/2026')]),
            SEASON: season_page([(LEAGUE, 'Α1'), (CUP, 'Κύπελλο')]),
            OLD_SEASON: season_page([]),
            LEAGUE: league_page([('ΑΚΤΩΡ', 'PLAYS7', '1/12'), ('ΠΡΟΟΔΟΣ', 'ΑΤΝ', '2/12')]),
            CUP: self.cup,
            BOOK: self.book,
        }
        for url, body in self.site.items():
            filename = 'rankings.html' if url == INDEX else ('rl_be_10-2026.xlsx' if url == BOOK else None)
            name = filename or collect.uid('', url) + Path(url.split('//', 1)[1]).suffix
            (self.cache / name).write_bytes(body if isinstance(body, bytes) else body.encode())
            (self.cache / (name + '.meta.json')).write_text(json.dumps({'url': url, 'retrieved_at': '2026-11-26T00:00:00+00:00'}))
        self.fetched = []
        patches = [
            mock.patch.object(collect.Cache, 'fetch', side_effect=self.fetch),
            mock.patch.object(update, 'head', side_effect=self.head),
            mock.patch.object(collect.time, 'sleep'),
            mock.patch.object(update, 'ROOT', self.dir),
        ]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)
        (self.dir / 'data').mkdir()
        (self.dir / 'data/document-reviews.json').write_text(json.dumps([{'url': CUP}]))
        (self.dir / 'data/doubles-reviews.json').write_text('[]')

    def fetch(self, url):
        self.fetched.append(url)
        body = self.site[url]
        return body if isinstance(body, bytes) else body.encode()

    def head(self, url):
        headers = Message()  # what urllib returns: header names in any case
        headers['etag'] = '"' + hashlib.md5(self.site[url]).hexdigest() + '"'
        return headers

    def check(self):
        return update.check(self.cache, self.staging)

    def staged(self):
        return sorted(p.name for p in (self.staging / 'sources').iterdir() if not p.name.endswith('.meta.json'))

    def test_a_republished_site_with_no_new_content_is_nothing_new(self):
        for url in (INDEX, SEASON, LEAGUE):
            self.site[url] = self.site[url].replace('?1', '?2')
        report = self.check()
        self.assertEqual(report['changes'], [])
        self.assertEqual(self.staged(), [])
        self.assertNotIn(BOOK, self.fetched)  # its ETag matched the cached copy
        self.assertEqual(report['downloads'], report['requests'] - 1)
        self.assertIn('Nothing new to apply.', update.describe(report))

    def test_new_results_and_documents_are_staged_and_described(self):
        self.site[LEAGUE] = league_page([('ΑΚΤΩΡ', 'PLAYS7', '<a href="http://files.ping-pong.gr/s.jpg">5-2</a>'),
                                         ('ΠΡΟΟΔΟΣ', 'ΑΤΝ', '9/12')], stamp='2')
        self.site[CUP] = b'%PDF cup v2'
        report = self.check()
        page = next(c for c in report['changes'] if c['kind'] == 'page')
        self.assertEqual(page['fixtures'], {'results': 1, 'sheet_links': 1, 'schedule_only': 1})
        cup = next(c for c in report['changes'] if c['kind'] == 'document')
        self.assertTrue(cup['held'])
        self.assertEqual(update.applicable(report), [page])
        self.assertEqual(len(self.staged()), 2)
        text = update.describe(report)
        self.assertIn('1 new results, 1 new match-sheet links, 1 schedule changes', text)
        self.assertIn('held for a new visual review', text)
        update.hold(report, self.staging, self.cache)
        self.assertEqual((self.cache / 'held' / Path(cup['held']).name).read_bytes(), b'%PDF cup v2')
        self.assertEqual(len(self.staged()), 1)
        self.assertEqual(json.loads((self.staging / 'report.json').read_text())['requests'], report['requests'])

    def test_results_in_an_unknown_layout_are_named_on_every_run(self):
        # A result the parser does not read is no change to what it reads, so without
        # this the page would look the same for ever (East Macedonia, autumn 2026).
        unknown = '<h2>Αποτελέσματα</h2><table><tr><td>Α</td><td>Β</td><td>5-1</td></tr><tr><td>Γ</td><td>Δ</td><td>5-2</td></tr></table>'
        self.site[LEAGUE] = self.site[LEAGUE] + unknown
        for _ in range(2):
            report = self.check()
            self.assertEqual([(u['url'], u['count']) for u in report['unread']], [(LEAGUE, 2)])
            self.assertRegex(update.describe(report), r'(?m)^  Not read: 2026-2027 · .+ prints 2 result\(s\) the parser does not read')
            name = collect.uid('', LEAGUE) + '.html'
            (self.cache / name).write_text(self.site[LEAGUE])  # the second run finds the page unchanged
        self.assertEqual(report['changes'], [])

    def test_a_new_version_of_a_reviewed_doubles_tournament_is_held(self):
        (self.dir / 'data/document-reviews.json').write_text('[]')
        (self.dir / 'data/doubles-reviews.json').write_text(json.dumps([{'url': CUP}]))
        self.site[CUP] = b'%PDF another version'
        document = next(c for c in self.check()['changes'] if c['kind'] == 'document')
        self.assertEqual((document['url'], document['new'], bool(document.get('held'))), (CUP, False, True))

    def test_a_new_document_no_one_has_reviewed_is_held_and_deferred(self):
        new_cup = 'http://files.ping-pong.gr/2026-2027/CUP-NEW-2026-27.pdf'
        self.site[SEASON] = season_page([(LEAGUE, 'Α1'), (CUP, 'Κύπελλο'), (new_cup, 'Νέο Κύπελλο')])
        self.site[new_cup] = b'%PDF unreviewed'
        report = self.check()
        cup = next(c for c in report['changes'] if c['kind'] == 'document')
        self.assertEqual((cup['url'], cup['new']), (new_cup, True))
        self.assertTrue(cup['held'])
        self.assertNotIn(cup, update.applicable(report))
        self.assertIn('Document 2026-2027 · Νέο Κύπελλο (new; held for a visual review)', update.describe(report))
        update.hold(report, self.staging, self.cache)
        self.assertEqual((self.cache / 'held' / Path(cup['held']).name).read_bytes(), b'%PDF unreviewed')
        self.assertFalse(any((self.staging / 'sources').glob('*.pdf')))
        # Once reviewed, the same new document goes ahead.
        (self.dir / 'data/document-reviews.json').write_text(json.dumps([{'url': CUP}, {'url': new_cup}]))
        cup = next(c for c in self.check()['changes'] if c['kind'] == 'document')
        self.assertFalse(cup.get('held'))

    def test_a_new_workbook_and_competition_are_found(self):
        new_book = BASE + 'uploads/5/7/2/5/5725823/rl_be_11-2026.xlsx'
        new_league = BASE + '2026-2027-a2.html'
        self.site[INDEX] = index_page([(BOOK, 'ΟΚΤ/2026'), (new_book, 'ΝΟΕ/2026')])
        self.site[SEASON] = season_page([(LEAGUE, 'Α1'), (new_league, 'Α2'), (CUP, 'Κύπελλο')])
        self.site[new_book] = b'november'
        self.site[new_league] = league_page([('Χ', 'Υ', '3-5')])
        report = self.check()
        kinds = {(c['kind'], c['new']) for c in report['changes']}
        self.assertEqual(kinds, {('index', False), ('workbook', True), ('season', False), ('page', True)})
        index = next(c for c in report['changes'] if c['kind'] == 'index')
        self.assertEqual(index['new_workbooks'], ['rl_be_11-2026.xlsx'])
        self.assertIn('rl_be_11-2026.xlsx', self.staged())

    def test_an_unreachable_page_is_reported_not_staged(self):
        def fetch(url):
            if url == LEAGUE:
                raise collect.URLError('down')
            return self.fetch(url)
        with mock.patch.object(collect.Cache, 'fetch', side_effect=fetch):
            report = self.check()
        self.assertEqual([u['url'] for u in report['unavailable']], [LEAGUE])
        self.assertEqual(report['changes'], [])

    def test_a_page_whose_rows_name_other_teams_is_held_and_the_rest_goes_ahead(self):
        other = BASE + '2026-2027-b.html'
        self.site[SEASON] = season_page([(LEAGUE, 'Α1'), (other, 'Β'), (CUP, 'Κύπελλο')])
        self.site[other] = league_page([('Χ', 'Υ', '3-5')])
        # A row inserted at the top: every later row's positional id now names other teams.
        self.site[LEAGUE] = league_page([('ΝΕΑ', 'ΟΜΑΔΑ', '1/12'), ('ΑΚΤΩΡ', 'PLAYS7', '5-2'), ('ΠΡΟΟΔΟΣ', 'ΑΤΝ', '2/12')])
        report = self.check()
        page = next(c for c in report['changes'] if c['url'] == LEAGUE)
        self.assertTrue(page['held'])
        self.assertEqual(page['fixtures']['teams_changed'], 2)
        self.assertEqual({c['url'] for c in update.applicable(report)}, {SEASON, other})
        text = update.describe(report)
        self.assertIn('(changed; held because 2 fixture row(s) now name other teams; look at the page by hand)', text)
        self.assertNotIn('changed teams.', text.splitlines()[-1])  # held rows are not in the totals
        update.hold(report, self.staging, self.cache)
        self.assertEqual((self.cache / 'held' / Path(page['held']).name).read_text(), self.site[LEAGUE])

    def test_a_footnote_mark_goes_ahead_and_a_withdrawn_result_holds_the_page(self):
        rows = [('ΑΚΤΩΡ', 'PLAYS7', '5-2'), ('ΠΡΟΟΔΟΣ', 'ΑΤΝ', '')]
        self.site[LEAGUE] = league_page(rows)
        path = collect.Cache(self.cache, offline=True).get(LEAGUE)[1]
        path.write_text(self.site[LEAGUE])
        self.site[LEAGUE] = league_page([rows[0], ('ΠΡΟΟΔΟΣ', 'ΑΤΝ (*)', '5-0 (α.α.)')])
        page = next(c for c in self.check()['changes'] if c['url'] == LEAGUE)
        self.assertNotIn('held', page)
        self.assertEqual(page['fixtures'], {'results': 1})
        self.site[LEAGUE] = league_page([('ΑΚΤΩΡ', 'PLAYS7 *', '-'), rows[1]])
        report = self.check()
        page = next(c for c in report['changes'] if c['url'] == LEAGUE)
        self.assertTrue(page['held'])
        self.assertNotIn(LEAGUE, {c['url'] for c in update.applicable(report)})
        self.assertIn('(changed; held because 1 row(s) no longer show a published result or sheet; look at the page by hand)',
                      update.describe(report))

    def test_a_page_that_outgrew_its_reviewed_decision_is_held_and_the_rest_goes_ahead(self):
        self.site[LEAGUE] = league_page([('ΑΚΤΩΡ', 'PLAYS7', '5-2'), ('ΠΡΟΟΔΟΣ', 'ΑΤΝ', '5-3')])
        real = update.page_view
        def view(path, url):
            if url == LEAGUE and self.staging in path.parents:
                raise update.DecisionNeedsReview(f'Fixture decision needs review: {url}')
            return real(path, url)
        with mock.patch.object(update, 'page_view', view):
            report = self.check()
        page = next(c for c in report['changes'] if c['url'] == LEAGUE)
        self.assertTrue(page['held'])
        self.assertIn('(changed; held because its reviewed decision no longer matches the page; look at the page by hand)',
                      update.describe(report))

    def test_an_index_change_waits_for_a_workbook_that_could_not_be_fetched(self):
        new_book = BASE + 'uploads/5/7/2/5/5725823/rl_be_11-2026.xlsx'
        self.site[INDEX] = index_page([(BOOK, 'ΟΚΤ/2026'), (new_book, 'ΝΟΕ/2026')])
        self.site[new_book] = b'november'

        def fetch(url):
            if url == new_book:
                raise collect.URLError('down')
            return self.fetch(url)
        with mock.patch.object(collect.Cache, 'fetch', side_effect=fetch):
            report = self.check()
        self.assertEqual(report['changes'], [])
        self.assertEqual(report['waiting'], ['rl_be_11-2026.xlsx'])
        self.assertNotIn('rankings.html', self.staged())
        self.assertIn('Ranking index change waiting for rl_be_11-2026.xlsx', update.describe(report))
        report = self.check()  # once it can be fetched, it is an ordinary change
        self.assertEqual({c['kind'] for c in report['changes']}, {'index', 'workbook'})

    def test_an_index_change_waits_for_a_new_season_that_could_not_be_fetched(self):
        new_season = BASE + '2027-2028.html'
        self.site[INDEX] = self.site[INDEX].replace('<a href="/2026-2027.html">', '<a href="/2027-2028.html">2027-2028</a><a href="/2026-2027.html">')

        def fetch(url):
            if url == new_season:
                raise collect.URLError('down')
            return self.fetch(url)
        with mock.patch.object(collect.Cache, 'fetch', side_effect=fetch):
            report = self.check()
        self.assertEqual(report['waiting'], ['2027-2028'])
        self.assertFalse(any(c['kind'] == 'index' for c in report['changes']))

    def test_an_index_change_dropping_a_workbook_reviews_depend_on_is_held(self):
        reissued = BASE + 'uploads/5/7/2/5/5725823/rl_be_10-2026v2.xlsx'
        sheet = 'http://files.ping-pong.gr/FA26-27/YPG-MB2.jpg'
        self.site[INDEX] = index_page([(reissued, 'ΟΚΤ/2026')])
        self.site[reissued] = b'workbook bytes, issued again'
        self.site[LEAGUE] = league_page([('ΑΚΤΩΡ', 'PLAYS7', '5-2'), ('ΠΡΟΟΔΟΣ', 'ΑΤΝ', '2/12')])
        sid = collect.uid('s-', BOOK)
        # The placeholder player's id comes from the workbook's source id.
        catalog = {'sources': [{'id': sid, 'url': BOOK}],
                   'matches': [{'id': 'm-1', 'source': sid, 'p1': 'p-1', 'p2': 'u-1'}]}
        (self.dir / 'data/match-sheet-reviews.json').write_text(json.dumps(
            {sheet: {'players': {'X2': {'id': 'u-1', 'label': 'Ζ.', 'identity_match': 'm-1'}}}}))
        report = update.check(self.cache, self.staging, 2, False, catalog)
        index = next(c for c in report['changes'] if c['kind'] == 'index')
        self.assertEqual((index['held_workbooks'], index['held_sheets']), (['rl_be_10-2026.xlsx'], [sheet]))
        self.assertEqual([c['url'] for c in update.applicable(report)], [LEAGUE])  # the rest goes ahead
        self.assertIn('rl_be_10-2026v2.xlsx', self.staged())
        line = next(l for l in update.describe(report).splitlines() if 'Ranking index' in l)
        self.assertIn('(changed; held because it drops rl_be_10-2026.xlsx, which reviewed match sheet(s) YPG-MB2.jpg', line)
        update.hold(report, self.staging, self.cache)
        self.assertEqual((self.cache / 'held/rankings.html').read_text(), self.site[INDEX])
        self.assertEqual((self.cache / 'held/rl_be_10-2026v2.xlsx').read_bytes(), self.site[reissued])
        self.assertNotIn('rankings.html', self.staged())
        # With no review naming its records, a re-issued workbook is an ordinary change.
        (self.dir / 'data/match-sheet-reviews.json').write_text('{}')
        report = update.check(self.cache, self.staging, 2, False, catalog)
        self.assertEqual({c['kind'] for c in update.applicable(report)}, {'index', 'workbook', 'page'})

    def test_promote_keeps_the_replaced_bytes(self):
        self.site[LEAGUE] = league_page([('ΑΚΤΩΡ', 'PLAYS7', '5-2'), ('ΠΡΟΟΔΟΣ', 'ΑΤΝ', '2/12')])
        self.check()
        name = collect.uid('', LEAGUE) + '.html'
        previous = (self.cache / name).read_bytes()
        self.assertEqual(update.promote(self.staging / 'sources', self.cache), 1)
        self.assertEqual((self.cache / name).read_text(), self.site[LEAGUE])
        kept = list((self.cache / 'replaced').glob(name + '.*'))
        self.assertIn(previous, [p.read_bytes() for p in kept])

    def test_the_overlay_reads_newer_copies_without_writing(self):
        self.site[LEAGUE] = league_page([('ΑΚΤΩΡ', 'PLAYS7', '5-2'), ('ΠΡΟΟΔΟΣ', 'ΑΤΝ', '2/12')])
        self.check()
        overlay = collect.OverlayCache(self.cache, self.staging / 'sources', unavailable=[BASE + 'missing.html'])
        _, path = overlay.get(LEAGUE)
        self.assertEqual(path.parent, self.staging / 'sources')
        _, path = overlay.get(SEASON)
        self.assertEqual(path.parent, self.cache)
        with self.assertRaises(collect.SourceUnavailable):
            overlay.get(BASE + 'missing.html')
        with self.assertRaises(FileNotFoundError):
            overlay.get(BASE + 'other.html')


if __name__ == '__main__':
    unittest.main()
