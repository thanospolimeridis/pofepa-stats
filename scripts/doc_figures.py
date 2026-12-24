"""Figures that README.md and docs/SOURCES.md state about the catalog.

tests/test_docs.py checks each sentence against the committed catalog, and
scripts/update.py rewrites the numbers after a data update with sync(). A
number keeps its written style: thousands separators only where it had them.
"""
import re

NUMBER = r'(\d{1,3}(?:,\d{3})+|\d+)'
MONTHS = 'January February March April May June July August September October November December'.split()

CLAIMS = {
    'README.md': [
        (r'cover \*\*{n} sheets\*\*', 'imported_sheets'), (r'adding \*\*{n} played singles', 'imported'),
        (r'corroborating {n} existing workbook results', 'corroborated'), (r'{n} individual walkovers', 'walkovers'),
        (r'and {n} whole-team no-shows', 'team_walkovers'), (r'Another {n} inspected sheets', 'held'),
        (r'\*\*{n} match-sheet links\*\*', 'linked'), (r'\*\*{n} have not yet been reviewed', 'pending'),
        (r'Unavailable source links \({n}\)', 'unavailable'), (r'All \*\*{n} distinct Excel workbooks', 'workbooks'),
        (r'\*\*{n} ranking records\*\*', 'ranking_rows'), (r'{n} reviewed PDFs', 'pdfs'),
        (r'Reviewed documents supply {n} team results', 'document_results'),
        (r'bringing reported team results to {n}', 'reported'),
    ],
    'docs/SOURCES.md': [
        (r'All {n} distinct linked workbooks', 'workbooks'), (r'All {n} linked PDFs', 'pdfs'),
        (r'linked PDFs \({n} pages\)', 'pdf_pages'),
        (r'The documents supply {n} team results', 'document_results'), (r'team results: {n} from PDFs', 'pdf_results'),
        (r'There are {n} distinct linked sheets', 'linked'), (r'The reviewed batches cover {n} sheets', 'imported_sheets'),
        (r'contributing {n} played singles', 'imported'), (r'corroborating {n} existing workbook results', 'corroborated'),
        (r'{n} more inspected sheets', 'held'), (r'The remaining {n} available linked sheets', 'pending'),
        (r'unavailable source links \({n}\)', 'unavailable'), (r'{n} walkovers are retained', 'walkovers'),
        (r'{n} whole-team no-shows', 'team_walkovers'),
    ],
}
SINGLES_FLOOR = r'over \*\*' + NUMBER + r' completed singles'
RANKING_SPAN = r'covering \*\*([A-Z][a-z]+ \d{4})–([A-Z][a-z]+ \d{4})\*\*'


def value(text):
    return int(text.replace(',', ''))


def facts(data):
    c, sheets = data['coverage'], data['coverage']['match_sheets']
    pdfs = [r for r in c['document_reviews'] if r['url'].lower().endswith('.pdf')]
    images = [r for r in c['document_reviews'] if not r['url'].lower().endswith('.pdf')]
    return {
        'imported_sheets': sheets['imported_sheets'], 'imported': sheets['imported'], 'corroborated': sheets['corroborated'],
        'walkovers': sheets['excluded_walkovers'], 'team_walkovers': sheets['excluded_team_walkovers'], 'held': sheets['held'],
        'linked': sheets['linked'], 'pending': sheets['pending'], 'unavailable': sheets['unavailable'],
        'workbooks': len(c['workbook_inventory']), 'ranking_rows': c['ranking_rows'], 'reported': c['reported_fixtures'],
        'pdfs': len(pdfs), 'pdf_pages': sum(len(r.get('result_pages', [])) or r['pages'] for r in pdfs), 'images': len(images), 'document_results': sum(r.get('fixtures', 0) for r in c['document_reviews']),
        'pdf_results': sum(r.get('fixtures', 0) for r in pdfs),
    }


def month_name(period):
    return f'{MONTHS[int(period[5:]) - 1]} {period[:4]}'


def ranking_span(data):
    periods = data['coverage']['ranking_periods']
    return f'{month_name(periods[0])}–{month_name(periods[-1])}'


def written(number, like):
    return f'{number:,}' if ',' in like else str(number)


def sync(name, text, data):
    """The document with every stated figure set from the catalog."""
    known = facts(data)
    for pattern, fact in CLAIMS[name]:
        regex = re.compile(pattern.replace('{n}', NUMBER))
        found = regex.search(text)
        if not found:
            raise ValueError(f'{name}: sentence not found for {fact} ({pattern})')
        start, end = found.span(1)
        text = text[:start] + written(known[fact], found.group(1)) + text[end:]
    if name == 'README.md':
        found = re.search(SINGLES_FLOOR, text)
        floor = data['coverage']['matches'] // 1000 * 1000
        text = text[:found.start(1)] + written(floor, found.group(1)) + text[found.end(1):]
        found = re.search(RANKING_SPAN, text)
        text = text[:found.start()] + f'covering **{ranking_span(data)}**' + text[found.end():]
    return text
