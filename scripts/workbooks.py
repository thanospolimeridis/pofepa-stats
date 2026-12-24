"""Discover the official archive and read both generations of Excel files."""
import hashlib
import json
import re
from collections import Counter
from datetime import date, datetime
from pathlib import Path
from urllib.parse import urljoin, urlparse

from bs4 import BeautifulSoup
import openpyxl
import xlrd


# Results a workbook misprints (a date, a score, a missing competition), each reviewed against the
# match sheet or the rows around it and pinned to the file's hash: a re-issued workbook is read as printed.
CORRECTIONS = json.loads((Path(__file__).resolve().parents[1] / 'data/workbook-corrections.json').read_text(encoding='utf-8'))
CORRECTED_COLUMN = {'date': 0, 'event': 7, 'repeat': 0}  # a repeat is recognised by its printed date


def inventory(html, base):
    soup = BeautifulSoup(html, 'html.parser')
    region = None
    found = {}
    for el in (soup.select_one('#wsite-content') or soup).find_all(['h2', 'a']):
        label = ' '.join(el.get_text(' ', strip=True).replace('\u200b', '').split())
        if el.name == 'h2':
            if 'ΠΑΝΕΛΛΑΔΙΚΑ' in label:
                region = 'national'
            elif 'ΝΟΤΙΑ' in label:
                region = 'south'
            elif 'ΒΟΡΕΙΑ' in label:
                region = 'north'
            continue
        url = urljoin(base, el.get('href', ''))
        if not region or not re.search(r'\.xlsx?$', url, re.I):
            continue
        filename = urlparse(url).path.rsplit('/', 1)[-1]
        match = re.search(r'(\d{1,2})[_-](20\d{2})', filename)
        if not match:
            raise ValueError(f'Undated workbook: {url}')
        period = f'{match[2]}-{int(match[1]):02}'
        item = found.setdefault(url, dict(url=url, filename=filename, period=period, region=region, labels=[], imported=False))
        if item['region'] != region:
            raise ValueError(f'Workbook linked under multiple regions: {url}')
        if label and label not in item['labels']:
            item['labels'].append(label)
    return list(found.values())


class LegacySheet:
    def __init__(self, sheet, datemode):
        self.sheet, self.datemode, self.title = sheet, datemode, sheet.name

    def iter_rows(self, values_only=True):
        for row in self.sheet.get_rows():
            values = []
            for cell in row:
                value = cell.value
                if cell.ctype == xlrd.XL_CELL_DATE:
                    value = xlrd.xldate_as_datetime(value, self.datemode)
                elif cell.ctype == xlrd.XL_CELL_NUMBER and value.is_integer():
                    value = int(value)
                elif cell.ctype in (xlrd.XL_CELL_EMPTY, xlrd.XL_CELL_BLANK):
                    value = None
                values.append(value)
            yield tuple(values)


class LegacyBook:
    def __init__(self, path):
        self.book = xlrd.open_workbook(path)
        self.sheetnames = self.book.sheet_names()

    def __getitem__(self, name):
        return LegacySheet(self.book.sheet_by_name(name), self.book.datemode)

    def __iter__(self):
        return (self[name] for name in self.sheetnames)

    def close(self):
        self.book.release_resources()


def open_book(path):
    return LegacyBook(path) if path.suffix.lower() == '.xls' else openpyxl.load_workbook(path, read_only=True, data_only=True)


def canonical_list(title):
    return title.replace('ΑΝΕΞΑΡΤΗΤΟΙ ', 'ANE ').replace('ΒΕΤΕΡΑΝΟΙ ', 'BET ')


def number(value):
    if isinstance(value, str) and re.fullmatch(r'\s*\d+\s*', value):
        return int(value)
    return value


# Older sheets head individual-event blocks with a category (ΑΝΕ 18-39,
# ΒΕΤΕΡΑΝΟΙ 40-49 ΟΜΙΛΟΙ) or a stage (ΦΑΣΗ ΟΜΙΛΩΝ, 1-8, ΚΑΤΑΤΑΞΗ 5-14) in
# the cells where team results print two teams. A walkover mark (α/α) is also
# never a team. Names such as "ΒΕΤ. ΑΟ ΤΑΤΑΥΛΑ" or "ΒΕΤΕΡΑΝΟΙ ΔΡΑΜΑΣ" do not match.
CATEGORY_WORD = r'(?:ΚΑΤΗΓΟΡΙΑ|ΑΝΕΞ(?:ΑΡΤΗΤ\w*)?|ANE|ΑΝΕ|ΒΕΤ(?:ΕΡΑΝ\w*)?|BET|ΓΥΝ(?:ΑΙΚ\w*)?)\.?'
EVENT_LABEL = re.compile(
    rf'^(?:{CATEGORY_WORD}\s*)+(?:\d+\s*(?:-\s*\d+|\+))?(?:\s*(?:{CATEGORY_WORD}|ΟΜΙΛΟΙ))*$'
    r'|^(?:α\.?/?α\.?|\d+\s*-\s*\d+|ΚΑΤΑΤΑΞΗ\b.*|ΦΑΣΗ\s.*|ΟΜΙΛΟΙ|ΗΜΙΤΕΛΙΚΟΙ|ΤΕΛΙΚΟΣ|ΝΟΚ\s*ΑΟΥΤ|`)$',
    re.I)


# "α/α" or "α.α." (άνευ αγώνα) on a result row marks a game that was not played.
# It appears in a player cell, alone in a team or event cell, or in front of a
# team name ("α/α ΓΛΥΦΑΔΑ"). It annotates that row only.
WALKOVER_MARK = re.compile(r'^\s*α\s*[./]\s*α\.?(?=\s|$)\s*', re.I)


def without_walkover_mark(value):
    return WALKOVER_MARK.sub('', value) if isinstance(value, str) else value


def result_days(value):
    """The first and last day printed for a result, or None.

    Workbooks print one day as an Excel date or as day, month and year
    separated by "/", "-" or "." (26/10/2011, 11-03-2018). A tournament played
    over several days of one month is headed by a range (7-8/05/16): its first
    and last day. A two-digit year is read as 20yy; the collector quarantines a
    year far from the workbook's. Any other text is not a date.
    """
    if isinstance(value, datetime):
        return value.date(), value.date()
    text = str(value if value is not None else '').replace('\u200b', '').replace('\ufeff', '').strip()
    found = re.fullmatch(r'(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d{2})', text)
    if found:
        first = last = found[1]
    else:
        found = re.fullmatch(r'(\d{1,2})\s*-\s*(\d{1,2})([/.])(\d{1,2})\3(\d{4}|\d{2})', text)
        if not found or int(found[1]) >= int(found[2]):
            return None
        first, last = found[1], found[2]
    year = int(found[found.lastindex])
    month = int(found[found.lastindex - 1])
    try:
        return tuple(date(year + 2000 if year < 100 else year, month, int(day)) for day in (first, last))
    except ValueError:
        return None


def result_date(value):
    """The day a result is dated: the single day printed, or the first day of a range."""
    days = result_days(value)
    return days[0] if days else None


def team_pair(values):
    """The two printed team names, or None when the cells head an individual event.

    A team result always names both teams. A single filled cell (a tournament or
    region heading) or any category/stage label means the block has no teams.
    """
    names = [v.strip() if isinstance(v, str) else '' for v in values]
    return names if all(names) and not any(EVENT_LABEL.match(n) for n in names) else None


def result_rows(sheet):
    """Read published score columns and the older grouped-row notation.

    Pre-2019 sheets leave repeated date/team/competition cells blank. Context
    row numbers are retained so every filled value can be checked in Excel.
    A new date/team block resets teams; numeric cells are never team names.
    Anything printed in the date column starts a block, also when it is not one
    date (a range such as "7-8/05/16", or a note): the rows below it never
    inherit the previous block's date and teams. Results under a range are dated
    to its first day and keep its last day as date_through.
    """
    rows = list(sheet.iter_rows(values_only=True))
    votes = Counter()
    def completed(a, b):
        return type(a) in (int, float) and type(b) in (int, float) and ((a == 3 and b in (0, 1, 2)) or (b == 3 and a in (0, 1, 2)))
    for row in rows:
        if len(row) < 6:
            continue
        if re.fullmatch(r'\s*[0-3]\s*[-:]\s*[0-3]\s*', str(row[3])):
            votes['combined'] += 1
        for offset in (3, 4):
            if completed(*map(number, row[offset:offset + 2])):
                votes[offset] += 1
    if not votes:
        return
    layout = votes.most_common(1)[0][0]
    width = len(rows[0])
    compact = (layout == 'combined' and width <= 8) or (layout == 3 and width == 8)
    club_at = None if compact else (4 if layout == 'combined' else layout + 2)
    event_at = (4 if layout == 'combined' else 5) if compact else club_at + 2
    legacy = isinstance(sheet, LegacySheet)
    last_date, date_row, teams, team_row, event, event_row = None, None, ['', ''], None, '', None
    team_line = None  # last row holding the current pair's names, including wrapped lines
    for rownum, raw in enumerate(rows, 1):
        row = list(raw) + [None] * 12
        if not any(v is not None and str(v).strip() for v in raw):
            continue
        raw_date = row[0]
        new_block = raw_date is not None and bool(str(raw_date).strip())
        if new_block:
            last_date, date_row = raw_date, rownum
            teams, team_row = ['', ''], None
        # The walkover mark belongs to this result, never to the block's teams or event.
        walkover = any(isinstance(v, str) and WALKOVER_MARK.match(v) for v in row[1:event_at + 1])
        if club_at is not None:
            new_teams = [without_walkover_mark(v).strip() if isinstance(v, str) else '' for v in row[club_at:club_at + 2]]
            if any(new_teams):
                # Long team names wrap onto the next undated row ("ΚΡΟΚΟΔΕΙΛΟΙ"
                # above "ΦΛΩΡΙΝΑΣ"); such a line keeps the pair. Otherwise an
                # individual-event heading starts a block without teams.
                wrapped = (not new_block and team_line == rownum - 1 and all(teams)
                           and not any(EVENT_LABEL.match(n) for n in new_teams if n))
                if wrapped:
                    team_line = rownum
                else:
                    pair = team_pair(new_teams)
                    teams, team_row, team_line = pair or ['', ''], rownum, rownum if pair else None
        raw_event = without_walkover_mark(row[event_at])
        if isinstance(raw_event, str) and raw_event.strip():
            event, event_row = raw_event.strip(), rownum
        if layout == 'combined':
            match = re.fullmatch(r'\s*(\d+)\s*[-:]\s*(\d+)\s*', str(row[3]))
            a, b = map(int, match.groups()) if match else (None, None)
        else:
            a, b = map(number, row[layout:layout + 2])
        date_value = last_date if legacy else raw_date
        clubs = teams if legacy else [row[5], row[6]]
        event_value = event if legacy else raw_event
        context = {
            'sheet': sheet.title, 'layout': str(layout) + ('-compact' if compact else ''),
            'date_row': date_row if legacy else rownum, 'team_row': team_row if legacy else rownum,
            'event_row': event_row if legacy else rownum,
        }
        days = result_days(date_value)
        if days and days[1] != days[0]:
            context['date_through'] = days[1].isoformat()  # the date is the first day of a printed range
        if walkover:
            context['walkover'] = True  # excluded by the collector; never stored as evidence
        yield rownum, (date_value, row[1], row[2], a, b, *clubs, event_value), context


def corrections_for(path):
    """The reviewed corrections of this exact workbook file."""
    entries = [c for c in CORRECTIONS if c['workbook'] == Path(path).name]
    if not entries:
        return []
    digest = hashlib.sha256(Path(path).read_bytes()).hexdigest()
    return [{**c, 'value': datetime.fromisoformat(c['value'])} if c['field'] == 'date' else c for c in entries if c['sha256'] == digest]


def corrected_rows(rows, corrections):
    """Result rows with the reviewed corrections applied; the printed value stays in the row's evidence.

    A `repeat` marks rows that enter a team match a second time; its value names the rows that are kept."""
    for rownum, values, context in rows:
        for item in corrections:
            if not item['rows'][0] <= rownum <= item['rows'][1]:
                continue
            values = list(values)
            if item['field'] == 'score':
                printed, values[3:5] = values[3:5], item['value']
            else:
                column = CORRECTED_COLUMN[item['field']]
                printed = str(values[column] or '')[:None if item['field'] == 'event' else 10]
                if item['field'] != 'repeat':
                    values[column] = item['value']
            if printed != item['printed']:
                raise ValueError(f"{item['workbook']} row {rownum}: {item['field']} reads {printed!r}, not {item['printed']!r}")
            if item['field'] == 'repeat':
                context = {**context, 'repeat': item['value']}
                continue
            context = {**context, 'corrected': {**context.get('corrected', {}), item['field']: item['printed']}}
        yield rownum, tuple(values), context
