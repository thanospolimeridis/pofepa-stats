"""Apply the difference between two collections to the committed catalog.

The committed catalog is not a raw collect.py output: it was built up over time
by collect and the refresh scripts, so its record order and a few fields differ
from a fresh collection. Overwriting it with a new collection would bury a small
source update in an unrelated reshuffle. Instead the update collects twice, once
from the sources the catalog was built from (`base`) and once with the newer
sources (`theirs`), and merges that difference into the catalog (`ours`) the way
a three-way merge does:

- what base and theirs agree on keeps the catalog's value, order and drift,
  and so does a change the catalog already has;
- what changed from base to theirs is applied, field by field for records;
- records are matched by `id`, or by their content where a table has no ids;
- a new record is placed after the record that precedes it in theirs;
- a change that meets a catalog value differing from base stops the update
  with a Conflict naming the path, instead of choosing one side.
"""
import json

MISSING = object()


class Conflict(ValueError):
    pass


def merge(ours, base, theirs, path='catalog'):
    if base == theirs or ours == theirs:
        return ours
    if ours == base:
        return theirs
    if all(isinstance(v, dict) for v in (ours, base, theirs)):
        result = {}
        for key in [*ours, *(k for k in theirs if k not in ours)]:
            value = merge(ours.get(key, MISSING), base.get(key, MISSING), theirs.get(key, MISSING), f'{path}.{key}')
            if value is not MISSING:
                result[key] = value
        return result
    if all(isinstance(v, list) for v in (ours, base, theirs)):
        return merge_list(ours, base, theirs, path)
    raise Conflict(f'{path}: the catalog differs from the earlier collection here and the sources changed it: '
                   f'catalog {short(ours)}, earlier {short(base)}, new {short(theirs)}')


def short(value):
    if value is MISSING:
        return '(absent)'
    text = json.dumps(value, ensure_ascii=False, sort_keys=True)
    return text if len(text) < 160 else text[:157] + '...'


def keyed(items, by_id):
    """(key, item) pairs. Without ids the key is the content and its occurrence."""
    if by_id:
        return [(item['id'], item) for item in items]
    seen, pairs = {}, []
    for item in items:
        text = json.dumps(item, ensure_ascii=False, sort_keys=True)
        seen[text] = seen.get(text, 0) + 1
        pairs.append(((text, seen[text]), item))
    return pairs


def has_ids(*lists):
    for items in lists:
        if not all(isinstance(item, dict) and 'id' in item for item in items):
            return False
        if len({item['id'] for item in items}) != len(items):
            return False
    return True


def merge_list(ours, base, theirs, path):
    by_id = has_ids(ours, base, theirs)
    ours_pairs, base_map, theirs_pairs = keyed(ours, by_id), dict(keyed(base, by_id)), keyed(theirs, by_id)
    theirs_map = dict(theirs_pairs)
    ours_keys = {k for k, _ in ours_pairs}
    result = []
    for key, item in ours_pairs:
        label = f'{path}[{key if by_id else "…"}]'
        if key in base_map and key not in theirs_map:
            if item != base_map[key]:
                raise Conflict(f'{label}: removed by the sources but different in the catalog: {short(item)}')
            continue
        if key in base_map and base_map[key] != theirs_map[key]:
            result.append((key, merge(item, base_map[key], theirs_map[key], label)))
        elif key not in base_map and key in theirs_map and item != theirs_map[key]:
            raise Conflict(f'{label}: added differently in the catalog and the sources')
        else:
            result.append((key, item))
    for key in base_map.keys() - ours_keys:
        if key in theirs_map and theirs_map[key] != base_map[key]:
            raise Conflict(f'{path}[{key if by_id else "…"}]: absent from the catalog but changed by the sources')
    # A new record goes after the nearest record before it in theirs that the
    # merged list keeps, so runs of new records stay together and in order.
    kept = {key for key, _ in result}
    after, anchor = {}, None
    for key, item in theirs_pairs:
        if key not in base_map and key not in ours_keys:
            after.setdefault(anchor, []).append(item)
        elif key in kept:
            anchor = key
    output = list(after.get(None, []))
    for key, item in result:
        output.append(item)
        output.extend(after.get(key, []))
    return output


def summary(base, theirs):
    """Per table: records added, removed and changed from base to theirs."""
    counts = {}
    for key, value in theirs.items():
        before = base.get(key)
        if isinstance(value, list) and isinstance(before, list):
            by_id = has_ids(before, value)
            a, b = dict(keyed(before, by_id)), dict(keyed(value, by_id))
            changed = sum(a[k] != b[k] for k in a.keys() & b.keys())
            entry = {'added': len(b.keys() - a.keys()), 'removed': len(a.keys() - b.keys()), 'changed': changed}
            if any(entry.values()):
                counts[key] = entry
        elif value != before:
            counts[key] = 'changed'
    return counts


def unordered(value):
    """A value with list order ignored, for comparing merges in either direction."""
    if isinstance(value, dict):
        return {k: unordered(v) for k, v in value.items()}
    if isinstance(value, list):
        return sorted(json.dumps(unordered(v), ensure_ascii=False, sort_keys=True) for v in value)
    return value
