#!/usr/bin/env python3
"""Verify source hashes and replay every reviewed match sheet without changes."""
import argparse
from pathlib import Path
from collect import Cache
from dataset import load, encode
from import_match_sheets import import_reviews

ROOT = Path(__file__).resolve().parents[1]


def audit(directory=ROOT / 'capture'):
    data = load()
    before = encode(data)
    import_reviews(data, Cache(directory, offline=True))
    if encode(data) != before:
        raise ValueError('Match-sheet replay changed the committed dataset')
    coverage = data['coverage']['match_sheets']
    print(f"Verified {coverage['reviewed']} reviewed sheets and {coverage['imported']} imported singles; replay is unchanged.")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cache', type=Path, default=ROOT / 'capture')
    audit(parser.parse_args().cache)
