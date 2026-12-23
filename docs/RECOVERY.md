# Recovery and release checks

## Before changing the archive

Keep the development checkout and its raw sources together. Use a separate working copy and a restored cache for experiments. Only the dedicated job clone may update the shared cache unattended. Run commands from the repository root with its Python environment active.

```sh
python3 scripts/recovery.py create --cache capture
python3 scripts/recovery.py verify "$manifest"
python3 scripts/recovery.py restore "$manifest" --into "$new_directory"
```

Set `manifest` to the path printed by the first command and `new_directory` to a new path. Restore refuses an existing destination. For a standard checkout the store is the sibling folder `pofepa-stats-backups/`. For a differently named project it defaults to `.pofepa-backups/` beside `capture/`. Use `--store` to choose another location during creation.

A snapshot records the commit, original sources, held and superseded files, catalog, review manifests, application code, tests, documentation, local layout gallery and the scheduled job definition when present. It omits generated builds, temporary locks, Python caches, Git history and credentials outside those folders. Keep the store private. A manifest and the corresponding `objects/` directory are needed for recovery. Every snapshot verifies all referenced objects and reuses identical bytes. There is no automatic pruning.

The updater creates a verified snapshot before writing replacements or held sources, and before repair. A failed backup stops the change. A copy on the same Mac cannot cover loss of the device. Off-device backup remains pending by owner choice. When a destination is approved, copy the store there and perform an independent restore and verification.

## Restore drill

1. Recover into a fresh directory. Compare its manifest commit with the checkout used for testing. Keep any newer work separately.
2. Run the three audits below against the restored cache from a matching source checkout. If the snapshot contains uncommitted changes, compare its source files and catalog too.
3. For a repair, identify the mismatched paths first. Use `python3 scripts/update.py --repair` only with the intended catalog checked out. It backs up the archive and uses saved replacement bytes. Preserve the existing checkout and the original recovery copy until the full checks pass.

```sh
python3 scripts/audit_sources.py --cache "$new_directory/capture"
python3 scripts/audit_documents.py --cache "$new_directory/capture"
python3 scripts/audit_match_sheets.py --cache "$new_directory/capture"
```

The first audit reconstructs the original workbook rows from the saved evidence, verifies corrections and exclusions, and compares cells. The next two replay documents and match sheets. All three fail on discrepancies even under optimized Python.

## Interrupted jobs

- `update.py --check` uses temporary staging. A real update records ownership of its stage and hashes the files. A recognized, interrupted stage with `applied.json` can be finished by rerunning the same real command. If the recorded sources differ, the updater sets the stage aside. Unknown, moved, modified or linked staging paths require inspection. Preserve any unexpected edits. Do not clear the directory to get a run through.
- Verify the job checkout, `origin` and the executable `scripts/hooks/pre-push` copy in its Git hooks directory. Installation records the binding in `.git/pofepa-updater.json`. The real job refuses a missing or changed binding. A preview uses the checkout exactly as it stands.
- A release receipt at `.git/pofepa-publication.json` records the release commit, parent, prior main, version and expected dataset fingerprint. The job retries an atomic push only while the branch tips and tag match. It checks the deployment for that exact commit, allows one retry of a failed deployment, and confirms the live version and fingerprint. Investigate any divergence before touching a branch, receipt or tag. A preview cannot resume a release.

## Publication checks

```sh
PYTHON="$(command -v python3)" POFEPA_CACHE="$PWD/capture" COVERAGE=.qa/coverage bash scripts/check_all.sh
python3 scripts/data_guard.py
git diff --check
ruff check --select F,E9 scripts tests
```

The weekly job supplies its cache to the full checks before pushing a data update or cutting a release, including a quiet run with unpublished data. A checkout without the original archive can run the standard build, tests and reproducibility checks. It cannot certify the original cells. The release guard compares the candidate with the newest release. Exit 1 requires review of each difference. Exit 2 means the comparison failed. Neither allows automatic publication. Keep the closed-season sample pinned.

## Match-sheet review batches

Use `python3 scripts/review_queue.py --season 2025-2026` to finish gaps in the previous season. Then work newest first with `python3 scripts/review_queue.py --limit 20`. Inspect the original link and each fixture it names. Cross-check the date, team result, substitutions, every score and athlete ID with the workbook. Use the existing review manifest and replay scripts. Preserve linked and corrected document URLs separately. Never infer a name from a similar spelling.

Use `--status held` for conflicting evidence and `--status unavailable` for rechecks. Keep unresolved cases out of player totals. After each batch, replay the sheets, reconcile coverage by season, review the catalog delta and run the publication checks. The queue is regenerated from the catalog and lists each linked URL once. Review progress belongs in the source-bound manifests.
