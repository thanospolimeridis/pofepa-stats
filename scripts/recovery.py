"""Versioned, content-addressed snapshots of the catalog, original evidence and local assets.

Run before an update or use the create, verify and restore commands. Restore always
requires a new directory. No source, older snapshot or shared object is overwritten.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
LABEL = 'local.pofepa-stats.weekly-update.plist'


def store_for(cache):
    # Sibling of the project, outside both git clean and the archive being protected.
    main = Path(cache).resolve().parent
    return main.with_name(main.name + '-backups') if main.name == 'pofepa-stats' else main / '.pofepa-backups'


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def files(root, cache):
    folders = [('capture', cache), ('data', root / 'data'), ('designs', cache.parent / 'designs')]
    folders.extend((name, root / name) for name in ('scripts', 'src', 'tests', 'docs'))
    for name, folder in folders:
        if not folder.exists() and name not in ('capture', 'data'):
            continue
        if not folder.is_dir() or folder.is_symlink():
            raise ValueError(f'Expected an archive directory: {folder}')
        for path in sorted(folder.rglob('*')):
            if path.is_symlink():
                raise ValueError(f'Cannot archive symbolic link: {path}')
            if path.is_file() and path.name != '.update.lock' and '__pycache__' not in path.parts:
                yield f'{name}/{path.relative_to(folder).as_posix()}', path
    for name in ('VERSION', 'README.md', 'CHANGELOG.md', 'requirements.txt'):
        if (root / name).is_file():
            yield name, root / name
    plist = Path.home() / 'Library/LaunchAgents' / LABEL
    if cache.parent.name == 'pofepa-stats' and plist.is_file():
        yield 'configuration/' + LABEL, plist


def checked_object(store, entry):
    key = entry['sha256']
    if not re.fullmatch('[a-f0-9]{64}', key):
        raise ValueError('Invalid object name')
    path = store / 'objects' / key
    if path.is_symlink() or path.stat().st_size != entry['bytes'] or digest(path) != key:
        raise ValueError(f'Damaged backup object: {key}')
    return path


def verify(manifest, target=None):
    manifest = Path(manifest)
    if manifest.stem.split('-')[-1] != digest(manifest):
        raise ValueError(f'Damaged manifest: {manifest}')
    record = json.loads(manifest.read_text())
    if record.get('format') != 1 or not record.get('files'):
        raise ValueError('Invalid recovery manifest')
    if target is not None:
        target = Path(target)
        target.mkdir(mode=0o700, parents=True, exist_ok=False)
    for name, entry in record['files'].items():
        if Path(name).is_absolute() or '..' in Path(name).parts or Path(name).as_posix() != name:
            raise ValueError(f'Unsafe archive name: {name}')
        obj = checked_object(manifest.parent, entry)
        if target is not None:
            dest = target / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            with obj.open('rb') as source, dest.open('xb') as out:
                shutil.copyfileobj(source, out)
            os.utime(dest, ns=(entry['mtime_ns'], entry['mtime_ns']))
            if digest(dest) != entry['sha256']:
                raise ValueError(f'Failed to restore {name}')
    return record


def create(root, cache, store=None):
    root, cache = Path(root).resolve(), Path(cache).resolve()
    store = Path(store) if store else store_for(cache)
    if store.is_symlink() or any(store.resolve().is_relative_to(p) for p in (cache, cache.parent / 'designs', *(root / n for n in ('data', 'src', 'tests', 'scripts', 'docs')))):
        raise ValueError(f'Unsafe backup location: {store}')
    store.mkdir(mode=0o700, parents=True, exist_ok=True)
    objects = store / 'objects'
    objects.mkdir(mode=0o700, exist_ok=True)
    if objects.is_symlink():
        raise ValueError('Unsafe object directory')
    head = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=root, text=True, capture_output=True, check=True).stdout.strip()
    entries = {}
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
    with tempfile.TemporaryDirectory(dir=store) as tmp:
        pending = Path(tmp) / 'pending'
        for name, path in files(root, cache):
            stat = path.stat()
            key = digest(path)
            dest = objects / key
            if not dest.exists():
                shutil.copyfile(path, pending)
                if digest(pending) != key:
                    raise ValueError(f'File changed during backup: {name}')
                pending.chmod(0o400)
                pending.replace(dest)
            entries[name] = dict(sha256=key, bytes=stat.st_size, mtime_ns=stat.st_mtime_ns)
        payload = dict(format=1, utc=stamp, commit=head, files=entries)
        pending.write_text(json.dumps(payload, ensure_ascii=False, sort_keys=True) + '\n')
        manifest = store / f'{stamp}-{digest(pending)}.json'
        for entry in entries.values():
            checked_object(store, entry)
        pending.chmod(0o400)
        pending.replace(manifest)
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['create', 'verify', 'restore'])
    parser.add_argument('manifest', nargs='?', type=Path)
    parser.add_argument('--cache', type=Path, default=ROOT / 'capture')
    parser.add_argument('--store', type=Path)
    parser.add_argument('--into', type=Path)
    args = parser.parse_args()
    if args.action == 'create':
        if args.manifest or args.into:
            parser.error('create accepts --cache and --store')
        print(create(ROOT, args.cache, args.store))
    else:
        if not args.manifest or (args.action == 'restore') != bool(args.into):
            parser.error('supply the manifest and, for restore only, --into a new directory')
        record = verify(args.manifest, args.into)
        print(f"Verified {len(record['files'])} files from {record['commit']}")


if __name__ == '__main__':
    main()
