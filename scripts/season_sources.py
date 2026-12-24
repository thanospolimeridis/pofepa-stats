"""Discover result seasons from the site's results menu, not guessed URLs."""
import json
from pathlib import Path
import re
from urllib.parse import urljoin
from bs4 import BeautifulSoup


# Results the site publishes but no season page links, each looked at before it was listed:
# {url, season, label, region, competition_type, found, reviewed_at}.
EXTRA_SOURCES = json.loads((Path(__file__).resolve().parents[1] / 'data/extra-sources.json').read_text())


def seasons(html, base):
    soup = BeautifulSoup(html, 'html.parser')
    menu = next(a for a in soup.find_all('a') if a.get_text(strip=True) == 'Αποτελεσματα').parent
    return list(dict.fromkeys((a.get_text(' ', strip=True), urljoin(base, a['href']))
        for a in menu.find_all('a', href=True) if re.fullmatch(r'20\d{2}-20\d{2}', a.get_text(strip=True))))


def content_links(html, base):
    soup = BeautifulSoup(html, 'html.parser')
    main = soup.select_one('#wsite-content') or soup
    found = {}
    for a in main.find_all('a', href=True):
        url = urljoin(base, a['href'])
        label = ' '.join(a.get_text(' ', strip=True).replace('\u200b', '').split())
        if not label and a.find('img') and re.search(r'\.(?:jpe?g|png)$',url,re.I):
            label = 'Πίνακας αποτελεσμάτων · ' + url.rsplit('/',1)[-1]
        if label:
            found.setdefault(url, label)
    return [(label, url) for url, label in found.items()]


def with_extras(links, season):
    """Every result source of a season: what its page links, then the reviewed sources it does not."""
    linked = {url for _, url in links}
    return links + [(s['label'], s['url']) for s in EXTRA_SOURCES if s['season'] == season and s['url'] not in linked]
