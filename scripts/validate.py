"""Validate committed data before it can be built or published (stdlib only)."""
from datetime import date
import math
import re
from urllib.parse import urlparse

import doubles

# A published schedule line with a dash or a row of X's (Latin "XXX" or Greek
# "ΧΧΧ") opposite a team is a bye: it keeps the text as printed and has no
# club. Any other team name must contain a letter, which rejects separator
# columns merged into a fixture. On league pages "ΑΝΕΥ ΑΓΩΝΟΣ" is a real team's
# name, so it is not a bye here (PDF cup draws treat that text as a vacant slot).
BYE = re.compile(r"[-–—]+|[XΧ]{2,}", re.I)
LETTER = re.compile(r"[^\W\d_]")


def bye(name):
    return bool(BYE.fullmatch((name or "").strip()))


def fixture_side_ok(name, club, clubs):
    if bye(name):
        return club == ""
    return bool(LETTER.search(name or "")) and club in clubs


# Reviewed decisions (data/fixture-decisions.json) that take a team's matches out of its league.
VOIDING = {'expelled', 'withdrawn'}


def sheet_score(fixture):
    """The team score a match sheet is checked against: a voided fixture keeps it as history."""
    return (fixture.get('original_result') or fixture)['score']


def check_rubbers(fixtures, matches):
    """A sheet line represents a played match at most once, in either player order."""
    by_id = {m['id']: m for m in matches}
    used = {}
    for f in fixtures:
        if not f.get('rubbers'):
            continue
        rows, total = set(), [0, 0]
        for r in f['rubbers']:
            where = f"{f['id']} row {r['row']}"
            if r['row'] in rows:
                raise ValueError(f'{where}: repeated sheet row')
            rows.add(r['row'])
            a, b = r['score']
            if a == b or min(a, b) < 0:
                raise ValueError(f'{where}: invalid score')
            total[int(b > a)] += 1
            if r['kind'] != 'singles' or r.get('status', 'played') != 'played':
                continue
            mid = r.get('match')
            if mid in used:
                raise ValueError(f'{where}: duplicate singles match {mid}, already used at {used[mid]}')
            used[mid] = where
            m = by_id.get(mid)
            if not m or m['date'] != f['date']:
                raise ValueError(f'{where}: missing or misdated singles match {mid}')
            direction = 1 if r['players'][0] == m['p1'] else -1
            if (r['players'] != [m['p1'], m['p2']][::direction] or r['score'] != m['score'][::direction]):
                raise ValueError(f'{where}: singles participants or score disagree with {mid}')
            # Workbook affiliation can differ from the team represented on this sheet.
            proofs = m['evidence'] + m.get('document_evidence', [])
            if not any(p.get('fixture') == f['id'] and p.get('row') == r['row']
                       and p.get('source') == f.get('match_sheet_source', f['source']) for p in proofs):
                raise ValueError(f'{where}: no supporting sheet evidence for {mid}')
        if total != sheet_score(f):
            raise ValueError(f"{f['id']}: sheet total {total} differs from team score {sheet_score(f)}")
    return len(used)


def validate(data):
    def require(test, message):
        if not test:
            raise ValueError(message)
    require(data.get("schema") == 1, "Unsupported schema")
    indices = {}
    for table in ("sources", "players", "clubs", "events", "matches", "fixtures", "snapshots"):
        records = data[table]
        ids = {row["id"] for row in records}
        require(len(ids) == len(records), f"Duplicate IDs: {table}")
        indices[table] = ids
    for source in data["sources"]:
        url = urlparse(source["url"])
        require(url.scheme in ("http", "https") and url.hostname in ("www.pofepa.gr", "pofepa.gr", "files.ping-pong.gr") and not url.username, "Unsafe source URL")
        require(len(source["sha256"]) == 64, "Missing source hash")
    for snapshot in data["snapshots"]:
        require(snapshot["source"] in indices["sources"], "Missing ranking source")
        seen = set()
        for pid, rank, points, club, category, row in snapshot["rows"]:
            require(pid in indices["players"] and (pid, row) not in seen, "Missing/duplicate ranking record")
            require((rank is None or isinstance(rank, int) and rank > 0) and (points is None or math.isfinite(points)), "Invalid rank/points")
            require(not club or club in indices["clubs"], "Missing ranking club")
            seen.add((pid, row))
    for match in data["matches"]:
        require(match["p1"] in indices["players"] and match["p2"] in indices["players"] and match["p1"] != match["p2"], "Invalid match players")
        require(match["source"] in indices["sources"] and match["event"] in indices["events"], "Invalid match reference")
        a, b = match["score"]
        require(type(a) is int and type(b) is int and ((a == 3 and 0 <= b < 3) or (b == 3 and 0 <= a < 3)), "Invalid completed score")
        require(date.fromisoformat(match["date"]) <= date.fromisoformat(data["coverage"]["as_of"]), "Future match")
        require(all(not c or c in indices["clubs"] for c in match["clubs"]), "Invalid match clubs")
        require(bool(match["evidence"]), "Missing match evidence")
        require(all(e["source"] in indices["sources"] and isinstance(e["row"], int) and e["row"] > 0 for e in match["evidence"]), "Invalid corroborating source")
        require(all(s in indices["sources"] for group in match["identity_sources"] for s in group), "Invalid identity source")
    for game in data.get('doubles', []):
        require(game['source'] in indices['sources'] and game['event'] in indices['events'], 'Invalid doubles reference')
        require(date.fromisoformat(game['date']) <= date.fromisoformat(data['coverage']['as_of']), 'Future doubles game')
        if game['score'] is not None:
            a, b = game['score']
            require(type(a) is int and type(b) is int and max(a, b) == 3 and 0 <= min(a, b) < 3, 'Invalid doubles score')
        require((game['score'] is None) == (game.get('winner') in (0, 1)) and game.get('status', 'walkover') == 'walkover'
                and not (game['score'] and 'status' in game), 'Doubles game without one clear outcome')
        # A workbook game has its row; a tournament game its category, stage and page.
        require(('row' in game) != ('category' in game) and (game['score'] is not None or 'category' in game), 'Invalid doubles source')
        if 'category' in game:
            require(game['category'] in doubles.CATEGORIES and game['stage'] in doubles.STAGES
                    and (game['stage'] == 'group') == bool(game.get('group')) and game['order'] > 0, 'Invalid doubles stage')
        require(all(len(game[k]) == 2 and all(len(side) == 2 for side in game[k]) for k in ('names', 'players', 'links')), 'Doubles need two pairs')
        require(all(name for side in game['names'] for name in side), 'Doubles game without a name')
        linked = [pid for side in game['players'] for pid in side if pid]
        require(len(set(linked)) == len(linked) and all(p in indices['players'] and not p.startswith('u-') for p in linked), 'Invalid doubles athletes')
        require(all(bool(pid) == bool(how) for ids, hows in zip(game['players'], game['links']) for pid, how in zip(ids, hows)), 'Doubles link without its reason')
        require(all(not c or c in indices['clubs'] for c in game['clubs']), 'Invalid doubles clubs')
        require(bool(game['evidence']) and all(e['source'] in indices['sources'] and e.get('row', e.get('page', 0)) > 0 for e in game['evidence']), 'Missing doubles evidence')
    if 'doubles' in data:
        require(len({g['id'] for g in data['doubles']} | indices['matches']) == len(data['doubles']) + len(data['matches']), 'Duplicate IDs: doubles')
        require(data['coverage'].get('doubles') == len(data['doubles']), 'Coverage mismatch: doubles')
    club_names = {club['id']: club['name'] for club in data['clubs']}
    for fixture in data["fixtures"]:
        require(fixture["event"] in indices["events"] and fixture["source"] in indices["sources"], "Invalid fixture reference")
        require((fixture["status"] == "reported") == (fixture["score"] is not None), "Fixture status mismatch")
        require(fixture['status'] in {'reported', 'scheduled', 'void'}, 'Unknown fixture status')
        require((fixture['status'] == 'void') == (fixture.get('administrative_status') in VOIDING),
                'Void fixture without a reviewed decision')
        if historical := fixture.get('original_result'):
            require(fixture['status'] == 'void' and all(historical[k] == fixture[k] for k in ('home', 'away', 'sheet_url'))
                    and re.fullmatch('[0-9a-f]{64}', historical['sha256']), 'Invalid historical score evidence')
        if fixture.get('rubbers'):
            require([club_names.get(c) for c in fixture['clubs']] == [fixture['home'], fixture['away']],
                    'Sheet clubs differ from the fixture teams')
        require(fixture['home'] and fixture['away'], 'Missing fixture team')
        require(len(fixture['clubs']) == 2 and all(fixture_side_ok(name, club, indices['clubs']) for name, club in zip((fixture['home'], fixture['away']), fixture['clubs'])), 'Invalid fixture team or club')
        if fixture['score'] is not None:
            require(len(fixture['score'])==2 and all(type(s) is int and 0<=s<=99 for s in fixture['score']), 'Invalid team score')
        for rubber in fixture.get('rubbers',[]):
            require(rubber['kind'] in ('singles','doubles'), 'Invalid rubber type')
            if rubber['kind']=='singles' and rubber.get('status','played')=='played':require(rubber['match'] in indices['matches'],'Missing corroborated singles match')
    check_rubbers(data['fixtures'], data['matches'])
    for match in data['matches']:
        for proof in match.get('document_evidence',[]):
            require(proof['source'] in indices['sources'] and proof['fixture'] in indices['fixtures'],'Invalid document evidence')
    for review in data['coverage'].get('document_reviews',[]):
        require(review['source'] in indices['sources'],'Missing reviewed source')
    for k in ("matches", "players", "fixtures", "events"):
        require(data["coverage"][k] == len(data[k]), f"Coverage mismatch: {k}")
