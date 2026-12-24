---
name: data-update
description: Runbook for pofepa-stats data — use whenever new results, the weekly update job, a held or stopped update, a release of data, a parser change that alters the catalog, or anything in data/catalog, capture/, data/match-sheet-*.json or data/document-reviews.json is involved. It says how to change the data without losing or rewriting what is already published.
---

# The data update runbook

The data is the product. Every change to `data/catalog/` must be explainable record
by record, nothing already published may disappear or change without a person
seeing it by name, and `capture/` (the raw downloads, only on this Mac) must always
hold the bytes the committed catalog records.

## Rules that always hold

- **Never edit `data/catalog/` by hand, and never overwrite it with a raw
  `collect.py` run.** New data comes through `scripts/update.py`. A code or parser
  change that alters data uses the delta method (below).
- **Work in a branch worktree**, never in the main checkout: other sessions commit
  from it. Land on `develop` by fast-forward. `main` is the live site: it moves only
  through `scripts/release.py` and the `PUBLISH=1 git push --atomic …` it prints,
  and only when the user asks for that release. Never bypass the pre-push guard
  (`--no-verify`, `PUBLISH=1` without a release); build scratch repos with
  `git clone --bare` and `git update-ref` instead of pushing to them.
- **`capture/` and the catalog move together.** Sources go into `capture/` (via
  `update.promote`/`finish`) only with the data commit that records them, and that
  commit reaches `develop` at once. Check with:
  ```
  .venv/bin/python -c "import sys; sys.path.insert(0,'scripts'); from pathlib import Path; import update, dataset; print(update.out_of_step(dataset.load(), Path('capture')))"
  ```
  An empty list means in step. `update.py --repair` puts back the recorded copies
  (from `capture/replaced/`) when it is not.
- **Before any release of data, run the final check** and read every line:
  `.venv/bin/python scripts/data_guard.py` (compares with the newest `v*` tag by
  content). Exit 0: nothing published is lost or rewritten and no closed period
  changed. Exit 1: list the lines to the user before releasing. Exit 2: it could not
  tell; do not release.
- `update.py` replaces `data/latest-update.json` with each update it applies: the ids
  of the results that update added, which the site's What's new page shows. Never
  hand-edit it; a data change made another way leaves it as it was, and the page
  then says the record is older than the archive.
- Doubles are a table of their own (`doubles`), split from the workbook rows by
  `scripts/doubles.py` at the end of `collect.py`; `update.py` and `data_guard.py` protect it
  like the singles. A `data_guard.py` line starting `moved:` names results that went from one
  table to the other, and "no longer linked to the same athlete" names a doubles player whose
  link changed: links depend on who else was active that season, so look at the names before
  releasing. The doubles tournaments read from PDFs are transcribed in
  `data/doubles-reviews.json`, pinned to each file's SHA-256 and to athlete ids: a changed file
  or a missing athlete stops the collection. A changed file needs a fresh reading of the page by
  eye; for an athlete who left the catalog or changed surname, find the same person's new id and
  re-point the pair in the review file, or unlink the name (empty id and link) when unsure.
- Run checks with the project venv: `PATH="$PWD/.venv/bin:$PATH" bash scripts/check_all.sh`
  (system python3 lacks xlrd). In a worktree, point at the main checkout's `.venv`
  and pass `--cache <main checkout>/capture` to `update.py`.
- Never re-pin `tests/data/archive-sample.json` (`data_guard.py --write-sample`) to
  make a failing test pass. A pinned closed-season record changing is exactly what
  it exists to stop; re-pin only after the user agrees that record legitimately
  changed.

## Commands

| Need | Command |
| --- | --- |
| What changed on pofepa.gr (applies nothing; exit 3 = news) | `.venv/bin/python scripts/update.py --check` |
| Apply and commit on the current branch | `.venv/bin/python scripts/update.py --commit [--cache …]` |
| Final check against the last release | `.venv/bin/python scripts/data_guard.py [--against vX.Y.Z]` |
| What a weekly run would do | `.venv/bin/python scripts/weekly_update.py --dry-run` |
| Trial of a full run, nothing pushed | `weekly_update.py --main <checkout> --cache <copy of capture> --no-push` in a scratch clone |
| Schedule on / off | `weekly_update.py --install` (fast-forwards the job clone first) / `--uninstall` |
| Commits waiting for a release | `python3 scripts/release.py` |

Weekly job: launchd `local.pofepa-stats.weekly-update`, Mondays 08:00 at standard
priority, with catch-up runs (`--scheduled`) Monday 13:00 and 19:00 and Tuesday 08:00 and
19:00 that do nothing once `last-run.json` shows a run this week with `"retry": false`.
Clone `../pofepa-stats-updater`, logs (each line timed, long commands with `(took N s)`)
and `last-run.json` in `~/Library/Logs/pofepa-stats/`. Changing the schedule means running
`--install` again, which rewrites the plist.
launchd must start `.venv/bin/python` directly (macOS denies `~/Documents` to shells
it starts). To test under launchd, bootstrap a one-off plist with `RunAtLoad` and
`--dry-run`, read its log, then `launchctl bootout` and delete it.

## Reading a weekly notification

- **Published X.Y.Z** — confirm the site's footer and `data/catalog.json.gz` show it.
- **Pushed to develop, not published: …** — the reason says why:
  - *other unreleased changes / a new competition or season* — the user cuts the
    release (`patch`, or `minor` for a new season or competition);
  - *loses or rewrites published data, or changes a closed period* / *the final
    check … found* — run `data_guard.py`, show the user each line, and compare it
    with the source page or workbook. A federation correction (a re-issued workbook,
    a fixed score) is released by the user once seen. Anything unexplained is a bug:
    do not release; find the cause.
  - *the final check … failed / could not run* — fix the check, never skip it.
- **Could not fetch: N (…)** — those sources were skipped this run. With "A catch-up
  run tries again" the failure can pass (a timeout, a server error) and a later run
  retries; without it the site answered 4xx: the link is broken or the page moved, so
  look at the season page.
- **…is still running** — a run has held the lock for three hours. Look at its log and
  `ps -p <pid>`; never delete the lock file while that process lives.
- **Held for a person: N (…)** — see the hold procedures below; these repeat every
  week until dealt with, and the rest of the update still goes ahead.
- **Needs a parser fix, results are missing: N page(s)** — a competition page prints
  scores that `parse_fixture_tables` does not read (coverage reason `unread_results`).
  It repeats every week. Teach the parser that layout with a test, and apply it by the
  delta method below; never wave it through.
- **Needs a look: update.py stopped: …** — nothing was applied. Read the run's log:
  - *capture/ does not hold the sources data/catalog records* → `update.py --repair`;
  - *The unit tests fail with the updated data* → read the FAIL lines in the run's log
    and the merged catalog in the job clone's `.update/`; never edit a pinned count to pass;
  - *An interrupted update is waiting* → run `update.py` (it finishes or sets it
    aside in `.update-discarded-<time>/`);
  - *Merge conflict* / *changed although no workbook did* / *fixtures … changed score*
    / *Collecting … failed* → investigate with the logs in `.update/`; do not force.
- **The live site does not show the version on main** — check the "Publish GitHub
  Pages" run.

## Procedures

### Re-issued ranking workbook held (verified 2026-12-05, `rl_10_2026v2.xlsx`)

Placeholder athletes (`u-`) and workbook results (`m-`) take their ids from the
workbook's source, so a reviewed match sheet pinned to them blocks the new file.

1. Find the new ids: collect once offline with the new index and workbook overlaid,
   without the blocking review (or read them from a scratch collection), and match
   the pinned athlete and identity match by date, opponent, score and clubs. If the
   athlete is now ranked, stop and ask the user: that is an identity decision.
2. On a branch, re-point the review in `data/match-sheet-reviews.json` and any note
   in `data/match-sheet-issues.json` naming the old id (the issue text is copied into
   `coverage.json`).
3. Stage the new `rankings.html` and workbook (fetched with `collect.Cache(overlay)`)
   in a staging folder and call `update.apply(report, <copy of capture>, staging,
   as_of)` with a report holding only the index and workbook changes, while the
   control collection reads the old review and issue files (patch
   `import_match_sheets.MANIFEST` and `ISSUES` when the output is `control.json`;
   run the pool in-process so the patch applies).
4. Compare old and new workbook records by content (date, names, score; ranking
   rows by month, list, athlete) and describe the real corrections in the commit.
5. Run `check_all.sh`, commit (catalog, README, docs/SOURCES.md and the two review
   files), fast-forward `develop`, then `update.promote(staging/'sources', capture)`
   and confirm `out_of_step` is empty. Push `develop`.

### Competition page held (footnotes and withdrawals seen 2026-12-24)

Read the footnotes under the page's tables first; they say why teams are marked. A
mark after a name (`*`, `**`, `(-)`, `(*)`) is not another team: `collect.unmarked`
ignores it, so a mark alone never holds a page. The reason in the report says which
case it is:

- **rows no longer show a published result or sheet** — a team was expelled
  (αποβάλλεται) or withdrew (αποσύρθηκε) and the page now prints `-` for its matches.
  List the results that would go to the user, by name, before anything else. With
  their agreement add the page to `data/fixture-decisions.json` (printed name, notice,
  decision, every marked fixture id, and under `prior` each result it had, from the
  cached copy). The fixture then becomes void and keeps its old score in
  `original_result`; a void row no longer holds the page, so the next `update.py`
  applies it. `decision` is `expelled` or `withdrawn`; each has its own wording on the
  site (`resultNote` in `src/app.js`), and only an expulsion cites a rule. Leave the
  sheet notes and reviews in `data/match-sheet-*.json` alone: the fixture still links
  its sheet, a review is checked against `original_result`, and its singles stay in the
  athletes' records. A result missing from `prior` keeps the page held. Expect
  `data_guard.py` to list each voided result twice (gone, and ordinary → the decision)
  and nothing else. The entry fails `tests/test_data.py` until the data is applied, so
  commit it with the data. First used for ΧΑΝΙΑ (`2026-27-crete-d.html`, expelled) and
  BLOCK MAMBA (`2026-2027-d1.html`, withdrawn, three reviewed sheets).
- **its reviewed decision no longer matches the page** — the page is already in
  `data/fixture-decisions.json` and its marks or notice changed. Compare, review the
  entry again and update it.
- **rows now name other teams** (not yet exercised) — fixture ids are positional, so
  a row inserted or removed on the page shifts every later id. Compare the held copy in
  `capture/held/` with the cached page; if the change is a real insertion or
  deletion, apply the page by the delta method with `refresh_html_fixtures.py
  --offline` semantics, check that no reported team result is lost
  (`data_guard.py`), and keep reviewed or unavailable match sheets pointing at the
  right fixtures. Work it out in a scratch clone first and record the steps here.

### A page misprints a team name (first used 2026-12-24, ΕΛΛΗΝΟΦΡΕΝΕΙΑ)

It shows as an extra team with no history. Prove from the page which team is meant (it
is missing from exactly that round, and the odd name has no athletes, singles or ranking
rows), then add the row to `data/team-name-corrections.json` (page, fixture id, printed,
team, reason). Run `refresh_html_fixtures.py --offline --cache <main checkout>/capture`
in a worktree and check that only that fixture and the odd club record change. Never
correct a spelling in general: a similar name can be another team.

### New document held for its first review (seen 2026-12-15, `CUP-DMAK-2026-27.pdf`)

A document no one has reviewed is never imported on its machine reading. `update.py`
lists it as "(new; held for a visual review)", keeps its copy in `capture/held/`, and the
catalog defers its link as `source_unavailable`; every run holds it again. To bring it in,
review it with the user, add its entry to `data/document-reviews.json` (and a draw file
under `data/cup-draws/` for a cup, via `cup_draws.py`), move the bytes into `capture/`
with the data commit, and expect the tests pinning document and cup counts to change:
that is a new competition, so a minor release.

When the parser cannot read the layout (results repeated in a group table, a broken text
layer, team pages in a file that goes on with singles events), set `transcribed: true` in
the review: only its `additional_fixtures`, read by eye, are imported. Check them against
the group tables and the count on the page. A document no competition page links also needs
an entry in `data/extra-sources.json` (16 were added this way on 2026-12-24).

### Reviewed PDF or image held (verified 2026-12-24, three 2026-27 cups)

`data/document-reviews.json` pins each reviewed document to its SHA-256, so a new version needs a
fresh visual review.

1. Render the copy in `capture/held/` and read every page against the machine reading
   (`reviewed_documents.extract_document` on the held file) and the stored fixtures.
2. A cup draw that gained scores moves the others to new positions. Map each position to the id
   already published for the same two teams (`fixture_ids`), and give a new result an id no stored
   fixture uses. No published result may lose its id, its score or its teams.
3. Update `sha256`, `pages`, `expected_fixtures`, `fixture_digest` and `reviewed_at`.
4. Collect with the held files as the overlay, apply the difference by delta, and redraw cups with
   `cup_draws.py --cache <capture with the overlay on top>`.
5. Land it, moving the held bytes into `capture/` with the data commit.

### A workbook misprints a date, a score or a competition (verified 2026-12-24)

`data/workbook-corrections.json` holds reviewed corrections of workbook rows. Add one only with
evidence that settles it (the match sheet, the results PDF, the rows around it, or who received the
points), giving the workbook, its sha256, the rows, the printed value and the corrected one. Apply it
by the delta method. The import stops if the row does not hold the printed value, and a re-issued
workbook has another hash, so it is read as printed: `data_guard.py` then names any result that
disappears, and the entry needs a new review. Leave out what nothing settles.

`date to check: … dated far from their workbook's month` in the guard's output is how a mistyped
year or month shows. Read the date on the match sheet: the order of the rows alone is not proof, since
a late result can sit among the games of the month that lists it (two such dates turned out right).
After correcting a date, look for the same games in the neighbouring workbook. A match entered in both
merges only when date and competition name agree; otherwise it stays in the archive twice.

`entered twice: … also entered on …` names a new team match that repeats the games of another. Two
causes (both first settled 2026-12-24):

- *The workbook lists a late result again*, usually under the first of the next month. Compare the
  rows; the same results in the same order are one match. Add a `repeat` entry to
  `data/workbook-corrections.json` for the rows of the wrong date, whose `value` names the workbook
  and rows that are kept. If the wrongly dated copy is the only complete one, correct its date
  instead, so that the copies merge.
- *The new workbook lists a match already read from its sheet*, under another date, score or
  provisional athlete. Look at the sheet again, enlarged: correct the review where it was misread; if
  the sheet really says otherwise, add `corrections` to the review. Point a provisional athlete at the
  workbook's profile with `identity_match` and `identity_basis: same_day_workbook`.

The same games with the sides swapped are a return match, and a cup match can repeat the results of a
league match: check the competition and the fixtures before calling it a repeat.

### Code or parser change that alters data (delta method)

Collect offline twice into a scratch folder, on the old code and on the new
(`collect.py --offline --as-of <coverage.as_of> --cache capture --output <scratch>`),
write down the expected difference first, apply only that difference to the
committed catalog by record id (keep its order), then check that the refresh scripts
(`refresh_html_fixtures.py`, `refresh_documents.py`, `import_match_sheets.py
--discover`, all `--offline`) change nothing and run `data_guard.py`: everything it
lists must be the intended change. Such a commit is not a data update, so the weekly
job will not publish it; the user releases it.

## Before saying you are done

- `out_of_step` is empty, `check_all.sh` passes, `data_guard.py` says what you expect.
- `develop` is pushed and holds the data commit; nothing was pushed to `main` unasked.
- The user knows what is still held and whether a release is waiting.
