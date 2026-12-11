"""Unofficial records counted from the archive's singles matches, for the Records page.

build.py calls page() and writes the result to data/records.json.gz, which only
the #records route downloads; the offline edition carries it in its catalog.
Nothing here is an official figure: every count covers only the matches this
archive holds, and the archive's coverage varies by region and year (coverage()
states it from the data).

The figures follow the athlete pages exactly, so a record holder's page shows the
same numbers:
- matches, wins and 3–2 results as build.py player_stats() counts them;
- the winning streak as src/athlete-stats.js longestWinRange(): matches carry a
  date but no time, so a streak is a {min, max} range over every possible order
  of each day's matches. Streaks are ranked by `min`, the run that holds in any
  order, then by `max`;
- seasons with matches and first/last dates as athlete-stats.js career() counts
  them (distinct event season labels);
- upsets by latest_update.upset(): the gap between the two athletes' positions in
  the latest general ranking published before the match month.

Placeholder identities (`u-` ids: names the sources give without a linkable
athlete) never hold a record, but their matches still count for their opponents,
as they do on the athlete pages.

The veterans (BET) and independents (ANE) views list the same records among the
athletes of one division: an athlete's division is the one of their latest
ranking category (division()), and their figures stay whole-career, matches
against the other division included, so they still equal the athlete page. An
upset belongs to the winner's division. Athletes never ranked in a division
appear only in the overall lists.
"""
from collections import defaultdict
from datetime import date
from fractions import Fraction

from latest_update import upset, upset_order

SCHEMA = 1
TOP = 10
DIVISIONS = ('BET', 'ANE')
# The women's lists print the division in Greek capitals ('ΓΥΝ ΑΝΕ').
LATIN = str.maketrans('ΑΒΕΝΤ', 'ABENT')
# Fewest matches (and fewest 3–2 matches) for the two rate lists, per scope.
MINIMUMS = {'all': {'matches': 200, 'deciding': 50}, 'season': {'matches': 20, 'deciding': 5}}


def placeholder(pid):
    return pid.startswith('u-')


def division(category):
    """'BET' or 'ANE' from a ranking category such as 'BET 40-49' or 'ΓΥΝ ΑΝΕ'; None otherwise."""
    words = (category or '').translate(LATIN).split()
    return next((d for d in DIVISIONS if d in words), None)


def longest_win_range(days):
    """Port of athlete-stats.js longestWinRange, plus the dates of the longest possible run.

    `days` is a list of (date, wins, losses) in date order. Returns
    {'min', 'max', 'from', 'to'}: `from`/`to` are the first and last days of the
    earliest run of `max` wins (None when there is no win).
    """
    run = best = 0
    start = window = None
    for i, (_, wins, losses) in enumerate(days):
        if not losses:
            if run == 0:
                start = i
            run += wins
            if run > best:
                best, window = run, (start, i)
        else:
            if run + wins > best:
                best, window = run + wins, (start if run else i, i)
            run, start = wins, i

    def fits(limit):
        carry = 0
        for _, wins, losses in days:
            if not losses:
                carry += wins
                if carry > limit:
                    return False
                continue
            left = max(0, wins - (limit - carry) - (losses - 1) * limit)
            if left > limit:
                return False
            carry = left
        return True

    low = 0
    while low < best and not fits(low):
        low += 1
    return {'min': low, 'max': best,
            'from': days[window[0]][0] if window else None, 'to': days[window[1]][0] if window else None}


def athletes(matches, season_of):
    """Per-athlete figures over `matches` (placeholders left out as holders)."""
    rows = defaultdict(list)
    for match in matches:
        for side, pid in enumerate((match['p1'], match['p2'])):
            if not placeholder(pid):
                rows[pid].append((match['date'], match['id'], match['score'][side], match['score'][1 - side],
                                  season_of.get(match['event'])))
    result = {}
    for pid, own in rows.items():
        own.sort()
        days = []
        for played, _, mine, theirs, _ in own:
            if not days or days[-1][0] != played:
                days.append([played, 0, 0])
            days[-1][1 if mine > theirs else 2] += 1
        result[pid] = {
            'played': len(own),
            'wins': sum(mine > theirs for _, _, mine, theirs, _ in own),
            'deciding': sum(mine + theirs == 5 for _, _, mine, theirs, _ in own),
            'deciding_wins': sum(mine + theirs == 5 and mine > theirs for _, _, mine, theirs, _ in own),
            'first': own[0][0], 'last': own[-1][0],
            'seasons': sorted({s for *_, s in own if s}),
            'streak': longest_win_range([tuple(d) for d in days]),
        }
    return result


def leaders(entries, value, order, row, reverse=False):
    """The top TOP entries sorted by `order` (it ends with the athlete or match id).

    Entries sharing `value` share a rank (1, 2, 2, 4). `more_tied` counts entries
    beyond the list whose value equals the last listed one.
    """
    ordered = sorted(entries, key=order, reverse=reverse)
    top, rows, rank, previous = ordered[:TOP], [], 0, object()
    for position, entry in enumerate(top, 1):
        if value(entry) != previous:
            rank, previous = position, value(entry)
        rows.append({'rank': rank, **row(entry)})
    tied = sum(1 for entry in ordered[TOP:] if top and value(entry) == value(top[-1]))
    return {'rows': rows, 'more_tied': tied, 'eligible': len(entries)}


def scope_records(matches, season_of, rankings, periods, minimums, careers=True, holder=None, figures=None):
    """The lists over `matches`; `holder(pid)` limits who may hold a record (every athlete when None)."""
    figures = athletes(matches, season_of) if figures is None else figures
    holds = holder or (lambda pid: True)
    people = [{'player': pid, **f} for pid, f in figures.items() if holds(pid)]
    rate = lambda wins, total: Fraction(wins, total)
    lists = {
        'played': leaders(people, lambda e: e['played'], lambda e: (-e['played'], -e['wins'], e['player']),
                          lambda e: {'player': e['player'], 'played': e['played'], 'wins': e['wins']}),
        'wins': leaders(people, lambda e: e['wins'], lambda e: (-e['wins'], e['played'], e['player']),
                        lambda e: {'player': e['player'], 'wins': e['wins'], 'played': e['played']}),
        'win_rate': leaders([e for e in people if e['played'] >= minimums['matches']],
                            lambda e: rate(e['wins'], e['played']),
                            lambda e: (-rate(e['wins'], e['played']), -e['played'], e['player']),
                            lambda e: {'player': e['player'], 'wins': e['wins'], 'played': e['played']}),
        'streak': leaders([e for e in people if e['streak']['max']],
                          lambda e: (e['streak']['min'], e['streak']['max']),
                          lambda e: (-e['streak']['min'], -e['streak']['max'], e['streak']['from'], e['player']),
                          lambda e: {'player': e['player'], **e['streak']}),
        'deciding_wins': leaders([e for e in people if e['deciding_wins']], lambda e: e['deciding_wins'],
                                 lambda e: (-e['deciding_wins'], e['deciding'], e['player']),
                                 lambda e: {'player': e['player'], 'wins': e['deciding_wins'], 'deciding': e['deciding']}),
        'deciding_rate': leaders([e for e in people if e['deciding'] >= minimums['deciding']],
                                 lambda e: rate(e['deciding_wins'], e['deciding']),
                                 lambda e: (-rate(e['deciding_wins'], e['deciding']), -e['deciding'], e['player']),
                                 lambda e: {'player': e['player'], 'wins': e['deciding_wins'], 'deciding': e['deciding']}),
    }
    if careers:
        days = lambda e: (date.fromisoformat(e['last']) - date.fromisoformat(e['first'])).days
        lists['span'] = leaders(people, days, lambda e: (-days(e), e['first'], e['player']),
                                lambda e: {'player': e['player'], 'first': e['first'], 'last': e['last'], 'days': days(e)})
        lists['seasons'] = leaders([e for e in people if e['seasons']], lambda e: len(e['seasons']),
                                   lambda e: (-len(e['seasons']), -e['played'], e['player']),
                                   lambda e: {'player': e['player'], 'seasons': len(e['seasons']),
                                              'first': e['seasons'][0], 'last': e['seasons'][-1], 'played': e['played']})
    found = [u for u in (upset(m, rankings.get(m['id']), periods) for m in matches)
             if u and not placeholder(u['winner']) and not placeholder(u['loser']) and holds(u['winner'])]
    # Largest gap first, then the newest, as on the What's new page.
    lists['upsets'] = leaders(found, lambda u: u['ranks'][0] - u['ranks'][1], upset_order, lambda u: u, reverse=True)
    return {'matches': len(matches), 'athletes': len(people), 'lists': lists}


def coverage(data):
    """The archive's singles coverage by primary source region, from the matches themselves.

    Each match counts once, under its primary region, so the regions add up to the total."""
    regions = defaultdict(lambda: {'matches': 0, 'first': None, 'last': None})
    years = defaultdict(int)
    for match in data['matches']:
        years[match['date'][:4]] += 1
        r = regions[match['region']]
        r['matches'] += 1
        r['first'] = min(r['first'] or match['date'], match['date'])
        r['last'] = max(r['last'] or match['date'], match['date'])
    dates = [m['date'] for m in data['matches']]
    return {'first': min(dates, default=None), 'last': max(dates, default=None), 'matches': len(dates),
            'placeholders': len({pid for m in data['matches'] for pid in (m['p1'], m['p2']) if placeholder(pid)}),
            'regions': [{'region': key, **regions[key]} for key in sorted(regions, key=lambda k: (regions[k]['first'], k))],
            'years': sorted(years.items())}


def page(data, rankings):
    """The Records page's data: all-time records and those of the newest season."""
    season_of = {e['id']: e['season'] for e in data['events'] if e.get('season')}
    periods = {s['id']: s['period'] for s in data['snapshots']}
    seasons = sorted({season_of[m['event']] for m in data['matches'] if m['event'] in season_of})
    current = seasons[-1] if seasons else None
    in_season = [m for m in data['matches'] if season_of.get(m['event']) == current]
    of = {p['id']: division(p.get('category')) for p in data.get('players', [])}
    figures = {'all': athletes(data['matches'], season_of), 'season': athletes(in_season, season_of)}

    def scopes(holder=None):
        return {
            'all': scope_records(data['matches'], season_of, rankings, periods, MINIMUMS['all'],
                                 holder=holder, figures=figures['all']),
            'season': scope_records(in_season, season_of, rankings, periods, MINIMUMS['season'], careers=False,
                                    holder=holder, figures=figures['season']),
        }
    return {
        'schema': SCHEMA, 'as_of': data['coverage']['as_of'], 'top': TOP, 'minimums': MINIMUMS,
        'coverage': coverage(data),
        'season': current,
        'scopes': scopes(),
        # The same lists among one division's athletes (beside `scopes`, so an older page still reads the file).
        'divisions': {d: scopes(lambda pid, d=d: of.get(pid) == d) for d in DIVISIONS},
    }
