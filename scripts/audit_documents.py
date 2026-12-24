#!/usr/bin/env python3
"""Replay all reviewed document imports and compare exact published results."""
import argparse
import json
from pathlib import Path

import doubles
from collect import Cache, uid
from dataset import load
from reviewed_documents import extract_document, fixture_digest

ROOT=Path(__file__).resolve().parents[1]


def audit(directory=ROOT / 'capture'):
    data=load()
    cache=Cache(directory,offline=True)
    reviews=json.loads((ROOT/'data/document-reviews.json').read_text())
    reviewed = {r['url'] for r in reviews}
    if len(reviewed) != len(reviews) or reviewed != {r['url'] for r in data['coverage']['document_reviews']}:
        raise ValueError('Document review inventory mismatch')
    count=0
    for review in reviews:
        sid,path=cache.get(review['url'])
        parsed,_=extract_document(path,sid,uid('e-',review['url']),uid,reviews)
        committed=[f for f in data['fixtures'] if f['source']==sid]
        if fixture_digest(parsed) != fixture_digest(committed) or cache.sources[sid]['sha256'] != review['sha256']:
            raise ValueError(f"Document audit failed: {review['url']}")
        count+=len(parsed)
    events={e['id']:e for e in data['events'] if e['kind']!='doubles'}
    games=doubles.import_reviews(cache,events,{p['id']:p for p in data['players']})
    held={g['id']:g for g in data['doubles'] if 'category' in g}
    if len(held)!=len(games) or any(held.get(g['id'])!=g for g in games):
        raise ValueError('Reviewed doubles tournaments differ from the catalog')
    if {e['id'] for e in data['events']}!=set(events):
        raise ValueError('Doubles tournaments without a reviewed document')
    print(f'Verified {len(reviews)} source hashes and replayed {count:,} reviewed document results; {len(games):,} tournament doubles match their reviewed documents.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cache', type=Path, default=ROOT / 'capture')
    audit(parser.parse_args().cache)
