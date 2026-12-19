"""The files that make the hosted site installable: icons, manifest and the service worker switch."""
import contextlib
import io
import json
from pathlib import Path
import re
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import build
from dataset import encode
import icons


class InstallFileTests(unittest.TestCase):
    def published(self, **options):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        dist = Path(folder.name)
        build.write_install_files(dist, **options)
        return dist

    def test_the_worker_is_published_as_written_with_the_manifest_and_icons(self):
        dist = self.published()
        self.assertEqual((dist / 'sw.js').read_bytes(), (ROOT / 'src/sw.js').read_bytes())
        self.assertEqual((dist / 'manifest.webmanifest').read_bytes(), (ROOT / 'src/manifest.webmanifest').read_bytes())
        self.assertEqual(sorted(path.name for path in dist.rglob('*') if path.is_file()),
                         ['apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png',
                          'manifest.webmanifest', 'sw.js'])
        for name in icons.SIZES:
            self.assertEqual((dist / 'icons' / name).read_bytes(), (ROOT / 'src/icons' / name).read_bytes())
        self.assertEqual(build.hosted_payload('0123456789abcdef'),
                         {'bootstrap': 'data/bootstrap.json.gz', 'revision': '0123456789abcdef', 'worker': 'sw.js'})

    def test_switched_off_the_same_address_carries_the_worker_that_removes_itself(self):
        dist = self.published(worker=False)
        removal = (ROOT / 'src/sw-off.js').read_text(encoding='utf-8')
        self.assertEqual((dist / 'sw.js').read_text(encoding='utf-8'), removal)
        self.assertIn('registration.unregister()', removal)
        self.assertIn('caches.delete(', removal)
        self.assertNotIn("addEventListener('fetch'", removal)
        # The page then names no worker, so it registers none (tests/worker.js).
        self.assertEqual(build.hosted_payload('0123456789abcdef', worker=False),
                         {'bootstrap': 'data/bootstrap.json.gz', 'revision': '0123456789abcdef'})
        self.assertTrue((dist / 'manifest.webmanifest').is_file(), 'The site stays installable')

    def test_both_workers_name_their_caches_alike(self):
        # Either setting of the switch is a release these checks must let through.
        self.assertIsInstance(build.OFFLINE_WORKER, bool)
        prefix = "'pofepa-stats:' + "
        for name in ('sw.js', 'sw-off.js'):
            text = (ROOT / 'src' / name).read_text(encoding='utf-8')
            self.assertEqual(text.count(prefix), 1, name)
            self.assertRegex(text, re.escape(prefix) + r"(SCOPE|new URL\(self\.registration\.scope\))\.pathname \+ ':'")

    def data_folder(self, files):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        for name, content in files.items():
            path = Path(folder.name) / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content)
        return Path(folder.name)

    def test_the_data_revision_changes_with_any_data_file(self):
        # A kept data file is never asked for again, so no file may change under the same revision.
        files = {'bootstrap.json.gz': b'index', 'players-001.json.gz': b'athletes', 'cup-draws/e-1.json.gz': b'draw'}
        revision = build.data_revision(self.data_folder(files))
        self.assertRegex(revision, r'\A[0-9a-f]{16}\Z')
        self.assertEqual(build.data_revision(self.data_folder(dict(reversed(files.items())))), revision,
                         'The same files give the same revision, wherever and in whatever order they were written')
        changed = [{**files, name: content + b'!'} for name, content in files.items()]
        renamed = {**files, 'players-002.json.gz': files['players-001.json.gz']}
        del renamed['players-001.json.gz']
        moved = {'bootstrap.json.gz': b'index', 'players-001.json.gz': b'athletes', 'e-1.json.gz': b'draw'}
        shifted = {'bootstrap.json.gz': b'indexplayers', 'players-001.json.gz': b'athletes'[7:], 'cup-draws/e-1.json.gz': b'draw'}
        others = changed + [renamed, moved, shifted, {**files, 'records.json.gz': b''}, {}]
        revisions = {build.data_revision(self.data_folder(other)) for other in others}
        self.assertEqual(len(revisions), len(others))
        self.assertNotIn(revision, revisions)

    def test_every_release_has_its_own_data_revision(self):
        # A release that changes no data still gets one: the first data file carries its number.
        def revision(version):
            data = build.stamp({'schema': 1, 'players': [], 'sources': [], 'coverage': {}}, version)
            return build.data_revision(self.data_folder({'bootstrap.json.gz': encode(build.bootstrap_data(data))}))
        self.assertNotEqual(revision('1.4.0'), revision('1.4.1'))
        self.assertEqual(revision('1.4.0'), revision('1.4.0'))

    def test_only_the_hosted_page_fills_the_template_marker(self):
        template = (ROOT / 'src/template.html').read_text(encoding='utf-8')
        self.assertEqual(template.count(build.HOSTED_MARKER), 1)
        self.assertLess(template.index(build.HOSTED_MARKER), template.index('<style>'))
        for link in ('rel="manifest"', 'apple-touch-icon'):
            self.assertNotIn(link, template)
            self.assertIn(link, build.HOSTED_HEAD)
        self.assertTrue(build.HOSTED_HEAD.endswith('\n'))

    def test_manifest_matches_the_page_and_the_icon_files(self):
        manifest = json.loads((ROOT / 'src/manifest.webmanifest').read_text(encoding='utf-8'))
        template = (ROOT / 'src/template.html').read_text(encoding='utf-8')
        themes = re.findall(r'<meta name="theme-color" content="(#[0-9a-f]{6})"', template)
        self.assertEqual(manifest['theme_color'], themes[0])
        self.assertEqual(manifest['background_color'], themes[0])
        self.assertEqual((manifest['start_url'], manifest['scope']), ('./', './'))
        self.assertEqual({icon['src'] for icon in manifest['icons']} | {'icons/apple-touch-icon.png'},
                         {'icons/' + name for name in icons.SIZES})
        for icon in manifest['icons']:
            pixels = icons.SIZES[icon['src'].removeprefix('icons/')][0]
            self.assertEqual(icon['sizes'], f'{pixels}x{pixels}')


class IconTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import pymupdf
        cls.pymupdf = pymupdf
        cls.drawn = icons.render()

    def pixmap(self, image):
        return self.pymupdf.Pixmap(image)

    def test_the_mark_is_the_favicon(self):
        svg = icons.mark()
        self.assertTrue(svg.startswith("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'>"))
        self.assertIn("<rect width='32' height='32' rx='8' fill='#0b3a78'/>", svg)
        full = icons.square(svg, 0.5)
        self.assertIn("<rect width='32' height='32' fill='#0b3a78'/>", full)
        self.assertNotIn("rx='8'", full)
        self.assertIn("<g transform='translate(16.0 16.0) scale(0.5) translate(-16.0 -16.0)'><ellipse", full)

    def test_committed_icons_are_what_the_script_draws(self):
        self.assertEqual(sorted(path.name for path in icons.ICONS.iterdir()), sorted(icons.SIZES))
        for name, (pixels, _, clear) in icons.SIZES.items():
            committed, drawn = self.pixmap((icons.ICONS / name).read_bytes()), self.pixmap(self.drawn[name])
            for image in (committed, drawn):
                self.assertEqual((image.width, image.height, bool(image.alpha)), (pixels, pixels, clear), name)
            # Another MuPDF may smooth an edge differently, and nothing more than that.
            differing = sum(abs(a - b) > 24 for a, b in zip(committed.samples, drawn.samples))
            self.assertLess(differing, len(drawn.samples) // 200, name)

    def test_each_icon_has_the_corners_its_use_needs(self):
        brand, bat = (0x0b, 0x3a, 0x78), (0xff, 0xd1, 0x66)
        for name, (pixels, share, clear) in icons.SIZES.items():
            image = self.pixmap((icons.ICONS / name).read_bytes())
            corners = {image.pixel(x, y) for x in (0, pixels - 1) for y in (0, pixels - 1)}
            self.assertEqual(corners, {(0, 0, 0, 0)} if clear else {brand}, name)
            # The bat's blade covers the middle of the mark at any size.
            middle = image.pixel(round(pixels * (16 - 2 * share) / 32), round(pixels * (16 - 3 * share) / 32))
            self.assertEqual(middle[:3], bat, name)
            self.assertEqual(image.pixel(pixels // 2, 2)[:3], brand, name)
        # Launchers that cut their own shape keep the middle four fifths: the mark stays inside it.
        maskable = self.pixmap((icons.ICONS / 'icon-maskable-512.png').read_bytes())
        ring = [maskable.pixel(x, y) for x in range(512) for y in range(512)
                if (x - 255.5) ** 2 + (y - 255.5) ** 2 > (0.4 * 512) ** 2]
        self.assertEqual(set(ring), {brand})

    def test_main_writes_the_files_it_draws(self):
        with tempfile.TemporaryDirectory() as folder:
            original, icons.ICONS = icons.ICONS, Path(folder) / 'icons'
            try:
                with contextlib.redirect_stdout(io.StringIO()) as said:
                    icons.main()
                self.assertEqual(said.getvalue().count('Wrote '), len(icons.SIZES))
                self.assertEqual({path.name: path.read_bytes() for path in icons.ICONS.iterdir()}, self.drawn)
            finally:
                icons.ICONS = original


if __name__ == '__main__':
    unittest.main()
