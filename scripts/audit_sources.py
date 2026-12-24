#!/usr/bin/env python3
"""Compare every ranking and singles result with its original cached cells."""
from collections import defaultdict
import argparse
import copy
import hashlib
import json
from collect import Cache
from reconcile_match_sheets import reconcile
from pathlib import Path
import re

from dataset import load
from workbooks import corrections_for, open_book, number, result_date
from collect import clean, key
from validate import bye
import doubles

ROOT = Path(__file__).resolve().parents[1]


def originals(data, cache, reviews):
    """Undo only documented changes. Replay from the saved evidence, then compare."""
    original, corrected, excluded = [], {}, {}
    for match in data['matches']:
        prior = match.get('sheet_corrections', [])
        if prior:
            if len(prior) != 1 or prior[0]['match']['id'] != match['id']:
                raise ValueError(f"Invalid correction history for {match['id']}")
            corrected[match['id']] = match
            original.append(prior[0]['match'])
        else:
            original.append(match)
    for f in data['fixtures']:
        for entry in f.get('excluded_workbook_results', []):
            mid = entry['match']['id']
            if mid in excluded:
                raise ValueError(f'Duplicate exclusion: {mid}')
            excluded[mid] = (f['id'], entry)
            original.append(entry['match'])
    if len({m['id'] for m in original}) != len(original):
        raise ValueError('Duplicate original singles evidence')
    expected = {c['match'] for r in reviews.values() for c in r.get('corrections', [])}
    if expected != corrected.keys() | excluded.keys():
        raise ValueError(f'Unexplained correction history: {expected ^ (corrected.keys() | excluded.keys())}')
    trial = dict(data, matches=[copy.deepcopy(m) if m['id'] in expected else m for m in original],
                 fixtures=[{k: v for k, v in f.items() if k not in ('rubbers', 'excluded_workbook_results')}
                           for f in data['fixtures']])
    reconcile(trial, cache, reviews)
    if {m['id'] for m in trial['matches']} != {m['id'] for m in data['matches']}:
        raise ValueError('Replayed match inventory differs')
    for m in trial['matches']:
        if m['id'] in corrected:
            # Sheet corroboration is appended after reconciliation and checked by the sheet replay.
            published = {k: v for k, v in corrected[m['id']].items() if k != 'document_evidence'}
            if published != m:
                raise ValueError(f"Correction replay differs: {m['id']}")
    replayed = {x['match']['id']: (f['id'], x) for f in trial['fixtures']
                for x in f.get('excluded_workbook_results', [])}
    if replayed != excluded:
        raise ValueError('Walkover exclusion replay differs')
    print(f'Replayed {len(corrected)} corrections and {len(excluded)} exclusions.')
    return original


def audit(directory=ROOT / 'capture'):
    data = load()
    matches = originals(data, Cache(directory, offline=True),
                        json.loads((ROOT / 'data/match-sheet-reviews.json').read_text()))
    paths = {hashlib.sha256(p.read_bytes()).hexdigest(): p for p in directory.iterdir()
             if p.is_file() and p.suffix in ('.xls', '.xlsx', '.pdf', '.html', '.jpg', '.jpeg', '.png')}
    players = {p['id']: p for p in data['players']}
    clubs = {c['id']: c['name'] for c in data['clubs']}
    snapshots, evidence = defaultdict(list), defaultdict(list)
    for snap in data['snapshots']:
        snapshots[snap['source']].append(snap)
    # A doubles game is a row of the same sheets: its printed name cells are compared as they stand.
    for match in [*matches, *map(doubles.as_row, data.get('doubles', []))]:
        for row in match['evidence']:
            if row.get('kind') != 'match_sheet':
                evidence[row['source']].append((match, row))
    ranking_count = result_count = 0
    imported, repeats = set(), []
    for source in data['sources']:
        if source['sha256'] not in paths:
            raise ValueError(f"Missing original bytes for {source['url']}")
        if source['id'] not in snapshots:
            continue
        book_path = paths[source['sha256']]
        book = open_book(book_path)
        fixes = corrections_for(book_path)
        repeats += [(book_path.name, c) for c in fixes if c['field'] == 'repeat']
        imported |= {(book_path.name, row['row']) for _, row in evidence[source['id']]}
        try:
            sheets = {s.title: list(s.iter_rows(values_only=True)) for s in book}
        finally:
            book.close()
        for snap in snapshots[source['id']]:
            raw = sheets[snap['sheet']]
            header = [clean(v) for v in raw[0]]
            expected_ranks, previous = {}, None
            for n, row in enumerate(raw[1:], 2):
                value = clean(row[0])
                rank = previous if value in ('"', '〃') else int(value) if value.isdigit() else None
                expected_ranks[n] = rank
                if rank is not None:
                    previous = rank
            for pid, rank, points, club, category, row_number in snap['rows']:
                where = f"{book_path.name} / {snap['sheet']} / row {row_number}"
                row = raw[row_number - 1]
                cell = lambda label: row[header.index(label)]
                if not (rank == expected_ranks[row_number]):
                    raise ValueError(f"{where}: rank differs")
                raw_points = cell('Βαθμοί')
                if not (points == (None if clean(raw_points) == '-' else float(raw_points))):
                    raise ValueError(f"{where}: points differs")
                if not (key(cell('Ονοματεπώνυμο')) in {key(players[pid]['name']), *map(key, players[pid]['aliases'])}):
                    raise ValueError(f"{where}: player name differs")
                if 'ΔΑΙ' in header and cell('ΔΑΙ'):
                    if not (str(int(cell('ΔΑΙ'))) == players[pid]['registration']):
                        raise ValueError(f"{where}: registration differs")
                if not (clean(cell('Κατηγορία')) == category):
                    raise ValueError(f"{where}: category differs")
                expected_club = clean(cell('Ομάδα'))
                if not (clubs.get(club, '') == ('' if bye(expected_club) else expected_club)):
                    raise ValueError(f"{where}: club differs")
                ranking_count += 1
        for match, proof in evidence[source['id']]:
            where = f"{book_path.name} / {proof['sheet']} / row {proof['row']} / {match['id']}"
            rows = sheets[proof['sheet']]
            row = rows[proof['row'] - 1]
            layout = proof['layout'].split('-')[0]
            corrected = {c['field']: c['value'] for c in fixes if c['rows'][0] <= proof['row'] <= c['rows'][1]}
            if set(corrected) != set(proof.get('corrected', {})):
                raise ValueError(f"{where}: corrections differ from data/workbook-corrections.json")
            scores = corrected['score'] if 'score' in corrected else list(map(int, re.split(r'[-:]', str(row[3])))) if layout == 'combined' else list(map(number, row[int(layout):int(layout) + 2]))
            if not (sorted([(key(row[1]), scores[0]), (key(row[2]), scores[1])]) == sorted(zip(map(key, match['names']), match['score']))):
                raise ValueError(f"{where}: opponents or score differs")
            raw_date = corrected.get('date', rows[proof['date_row'] - 1][0])
            if not (result_date(raw_date).isoformat() == match['date']):
                raise ValueError(f"{where}: date differs")
            result_count += 1
    for name, c in repeats:
        kept = c['value']
        if any((name, n) in imported for n in range(c['rows'][0], c['rows'][1] + 1)):
            raise ValueError(f"{name} rows {c['rows']}: a repeated team match was imported")
        if not all((kept['workbook'], n) in imported for n in range(kept['rows'][0], kept['rows'][1] + 1)):
            raise ValueError(f"{name} rows {c['rows']}: the rows they repeat are not all in the archive")
    if ranking_count != data['coverage']['ranking_rows'] or result_count != sum(map(len, evidence.values())):
        raise ValueError('Unverified ranking rows or original workbook results')
    print(f'Verified {len(data["sources"])} source hashes, {ranking_count:,} ranking rows and {result_count:,} original result rows for {len(data["matches"]):,} distinct singles matches and {len(data.get("doubles", [])):,} doubles games.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cache', type=Path, default=ROOT / 'capture')
    audit(parser.parse_args().cache)
