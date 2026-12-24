"""Doubles games: found among the workbook rows, linked to athletes and kept in their own table.

A workbook lists the doubles game of a team match like a singles result, with a pair
of surnames in each name cell (ΚΟΡΔΟΥΤΗΣ/ΓΙΑΛΟΥΡΗΣ). Such a row is no singles match and
its pair is no athlete, so collect.py moves it from `matches` to `doubles`:

    id, date, event, region, regions, score, clubs, source, row, evidence   as for a singles match
    names     [[a, b], [c, d]]: each athlete as printed
    players   the same shape: the athlete's id, or '' when the evidence does not point to one person
    links     the same shape: how each athlete was linked (TEAM or SEASON), or ''
    printed   both name cells as the source has them
    pairs     the provisional ids these cells had as "athletes", so an old address still leads somewhere
"""
from collections import defaultdict
from difflib import SequenceMatcher
import re

# A slash inside a shortened first name (ΚΩΝ/ΝΟΣ, ΑΛΕΞ/ΔΡΟΣ) separates no athletes.
SHORTENED = re.compile(r'\b(ΚΩΝ|ΑΛΕΞ)/(?=(?:Ν?ΔΡΟΣ|ΡΟΣ|ΝΟΣ|ΝΤΙΝΟΣ|ΛΗΣ))')
TEAM, SEASON = 'surname_in_team', 'surname_in_season'


def key(text):
    from collect import key
    return key(text)


def pair(name):
    """The two athletes a name cell holds, or None: surnames joined by a slash or, without any space, a hyphen."""
    text = SHORTENED.sub(r'\1.', key(name))
    raw = name.strip()
    if '/' in text:
        if text.count('/') != 1:
            return None
        cut = [i for i, c in enumerate(raw) if c == '/']
        # Skip the slashes of shortened names: the one left in `text` is the separator.
        inside = {m.end() - 1 for m in SHORTENED.finditer(raw.upper())}
        cut = next((i for i in cut if i not in inside), None)
    else:
        cut = raw.find('-') if raw.count('-') == 1 and ' ' not in raw else None
    if cut is None or cut < 0:
        return None
    halves = [raw[:cut].strip(), raw[cut + 1:].strip()]
    return halves if all(len(re.sub(r'[\W\d_]', '', (h.split() or [''])[0])) >= 3 for h in halves) else None


def is_doubles(match):
    """Both cells hold a pair, and neither was recognised as one athlete."""
    return all(pid.startswith('u-') for pid in (match['p1'], match['p2'])) and all(map(pair, match['names']))


def as_row(game):
    """A doubles game in the shape of the singles row it was read from, for checks that count source rows."""
    return {**game, 'names': game.get('printed') or [' / '.join(side) for side in game['names']],
            'p1': (game.get('pairs') or ['u-', 'u-'])[0], 'p2': (game.get('pairs') or ['u-', 'u-'])[1]}


def rows(data):
    """Every individual result of a catalog, singles and doubles, as source rows."""
    return [*data['matches'], *map(as_row, data.get('doubles', []))]


def words(name):
    return [w for w in re.split(r'[\s.]+', key(name)) if w]


def fits(printed, name):
    """Does a printed surname, with any initials after it, fit an athlete's full name?"""
    wanted, full = words(printed), words(name)
    return bool(wanted and full) and wanted[0] == full[0] and all(
        any(word.startswith(part) for word in full[1:]) for part in wanted[1:])


# Everyday and full forms too far apart for the comparison of spellings below.
FORMS = [{'ΓΕΩΡΓΙΟΣ', 'ΓΙΩΡΓΟΣ'}, {'ΙΩΑΝΝΗΣ', 'ΓΙΑΝΝΗΣ'}, {'ΚΩΝΣΤΑΝΤΙΝΟΣ', 'ΚΩΣΤΑΣ', 'ΚΩΝ/ΝΟΣ'}, {'ΝΙΚΟΛΑΟΣ', 'ΝΙΚΟΣ'},
         {'ΣΠΥΡΙΔΩΝ', 'ΣΠΥΡΟΣ'}, {'ΔΗΜΗΤΡΙΟΣ', 'ΔΗΜΗΤΡΗΣ', 'ΜΙΜΗΣ'}, {'ΕΜΜΑΝΟΥΗΛ', 'ΜΑΝΟΛΗΣ', 'ΜΑΝΩΛΗΣ'}, {'ΧΑΡΑΛΑΜΠΟΣ', 'ΧΑΡΗΣ', 'ΜΠΑΜΠΗΣ'},
         {'ΠΑΝΑΓΙΩΤΗΣ', 'ΠΑΝΟΣ', 'ΤΑΚΗΣ'}, {'ΑΘΑΝΑΣΙΟΣ', 'ΘΑΝΑΣΗΣ', 'ΘΑΝΟΣ'}, {'ΒΑΣΙΛΕΙΟΣ', 'ΒΑΣΙΛΗΣ'}, {'ΜΙΧΑΗΛ', 'ΜΙΧΑΛΗΣ'},
         {'ΕΥΑΓΓΕΛΟΣ', 'ΒΑΓΓΕΛΗΣ'}, {'ΑΝΑΣΤΑΣΙΟΣ', 'ΤΑΣΟΣ'}, {'ΣΤΥΛΙΑΝΟΣ', 'ΣΤΕΛΙΟΣ'}, {'ΑΛΕΞΑΝΔΡΟΣ', 'ΑΛΕΚΟΣ', 'ΑΛΕΞ/ΔΡΟΣ', 'ΑΛΕΞ/ΡΟΣ'}]


def same_first_name(one, other):
    """May two full names of one surname be one person: no first name, an initial, another form or a misspelling of it?"""
    a, b = words(one)[1:], words(other)[1:]
    # Beside a first name, a single letter is the father's initial.
    a, b = ([w for w in side if len(w) > 1] or side for side in (a, b))
    return not a or not b or any(
        x.startswith(y) or y.startswith(x) or any({x, y} <= form for form in FORMS) or SequenceMatcher(None, x, y).ratio() >= .8
        for x in a for y in b)


class Roster:
    """Who was seen in each team, and at all, in each year: from singles results and ranking lists."""

    def __init__(self, players, matches, snapshots):
        self.names = {p['id']: {p['name'], *p.get('aliases', [])} for p in players if not p['id'].startswith('u-')}
        holders = defaultdict(set)
        for pid, names in self.names.items():
            for name in names:
                holders[key(name)].add(pid)
        self.team, self.year = defaultdict(set), defaultdict(set)

        def seen(pid, name, club, year):
            surname = words(name)[:1]
            if pid.startswith('u-'):
                # An unlinked name counts as somebody else, unless exactly one athlete carries it.
                same = holders.get(key(name), set())
                pid = next(iter(same)) if len(same) == 1 else 'name:' + key(name)
                self.names.setdefault(pid, {name})
            if surname:
                self.year[surname[0], year].add(pid)
                if club:
                    self.team[surname[0], club, year].add(pid)
        for m in matches:
            for pid, name, club in zip((m['p1'], m['p2']), m['names'], m['clubs']):
                seen(pid, name, club, int(m['date'][:4]))
        for snapshot in snapshots:
            for row in snapshot['rows']:
                for name in self.names[row[0]]:
                    seen(row[0], name, row[3], int(snapshot['period'][:4]))

    def find(self, printed, club, year):
        """(id, how), or ('', ''): one person of that name in the team, else in any team, within a year of the game."""
        surname = words(printed)[:1]
        if not surname:
            return '', ''
        years = (year - 1, year, year + 1)
        for how, found in ((TEAM, set().union(*(self.team[surname[0], club, y] for y in years)) if club else set()),
                           (SEASON, set().union(*(self.year[surname[0], y] for y in years)))):
            people = {p for p in found if any(fits(printed, name) for name in self.names[p])}
            athletes = [p for p in people if not p.startswith('name:')]
            if people:
                # A name no athlete carries is somebody else unless it only spells this athlete's differently.
                alone = len(athletes) == 1 and all(
                    any(same_first_name(name, other) for name in self.names[athletes[0]] for other in self.names[p]) for p in people)
                return (athletes[0], how) if alone else ('', '')
        return '', ''


def link(names, clubs, year, roster):
    """(players, links) of a game. One person cannot fill two places, so an athlete found twice is linked nowhere."""
    found = [[roster.find(name, club, year) for name in side] for side, club in zip(names, clubs)]
    ids = [pid for side in found for pid, _ in side if pid]
    found = [[one if ids.count(one[0]) < 2 else ('', '') for one in side] for side in found]
    return [[pid for pid, _ in side] for side in found], [[how for _, how in side] for side in found]


def split(matches, players, snapshots):
    """(singles, doubles) of the collected rows, both in their given order."""
    singles = [m for m in matches if not is_doubles(m)]
    if len(singles) == len(matches):
        return matches, []
    roster, games = Roster(players, singles, snapshots), []
    for m in matches:
        if not is_doubles(m):
            continue
        names = [pair(name) for name in m['names']]
        linked, how = link(names, m['clubs'], int(m['date'][:4]), roster)
        games.append({**{k: m[k] for k in ('id', 'date', 'event', 'region', 'regions')}, 'names': names, 'players': linked,
                      'links': how, 'score': m['score'], 'clubs': m['clubs'], 'printed': m['names'], 'pairs': [m['p1'], m['p2']],
                      **{k: m[k] for k in ('source', 'row', 'evidence')}})
    return singles, games
