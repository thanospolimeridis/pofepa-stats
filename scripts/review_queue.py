"""List a bounded batch of linked match sheets for visual review. Never fetch or modify files."""
import argparse
from collections import defaultdict
import json

from dataset import load


def queue(data, status='pending', season=None):
    """Deduplicate by URL. Include every linked fixture so ambiguous links stay visible."""
    coverage = data['coverage']['match_sheets']
    states = {}
    for kind, field in [('accepted', 'reviews'), ('held', 'issues'), ('unavailable', 'unavailable_sources')]:
        for item in coverage[field]:
            # A corrected document link can also be another fixture's mistaken link.
            url = item.get('linked_url', item['url'])
            if url in states:
                raise ValueError(f'Conflicting reviews for {url}')
            states[url] = (kind, item.get('reason', ''))
    events = {e['id']: e for e in data['events']}
    links = defaultdict(list)
    for f in data['fixtures']:
        if url := f.get('sheet_url'):
            links[url].append(dict(season=events[f['event']]['season'], fixture=f['id'], home=f['home'],
                                   away=f['away'], round=f['round'], score=f['score'], status=f['status']))
    if states.keys() - links.keys() or len(links) != coverage['linked'] or len(links) - len(states) != coverage['pending']:
        raise ValueError('Sheet inventory and coverage disagree')
    rows = []
    for url, fixtures in links.items():
        state, reason = states.get(url, ('pending', ''))
        seasons = {f['season'] for f in fixtures}
        if state == status and (not season or season in seasons):
            rows.append(dict(url=url, status=state, reason=reason, season=max(seasons), fixtures=fixtures))
    return sorted(rows, key=lambda row: (-int(row['season'][:4]), row['url']))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--season', help='for example 2025-2026')
    parser.add_argument('--status', choices=('pending', 'held', 'unavailable'), default='pending')
    parser.add_argument('--limit', type=int, default=20)
    args = parser.parse_args()
    if args.limit < 1:
        parser.error('limit must be positive')
    data = load()
    rows = queue(data, args.status, args.season)
    print(json.dumps(dict(as_of=data['coverage']['as_of'], remaining=len(rows), batch=rows[:args.limit]),
                     indent=2, ensure_ascii=False))


if __name__ == '__main__':
    main()
