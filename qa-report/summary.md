# Sbarro Spin the Wheel — QA Fix Summary

**Updated:** 2026-12-17 (Asia/Calcutta)  
**Status:** Updated campaign flow and code import are covered by local automated tests. The supplied POS ZIP is incomplete and was not imported.

## Completed work

- Implemented six canonical offers, live available-code odds (default proportional; optional manual weights), equal-size wheel slices, sold-out slice removal, and campaign-ended behavior.
- Spins atomically issue one available code for the selected offer, preserve the issued row with participant and timestamp, and prevent repeat spins for the same number.
- Added private ZIP preview/import for CSV and XLSX contents, duplicate and existing-code checks, offer matching, mismatch reporting, explicit confirmation before import, and private ZIP retention. Code values are not returned by the preview or public APIs.
- Replaced available demo pool rows on confirmed import while retaining issued coupon history. Added scheduled daily SQLite snapshots while the server is running and a one-time backup script.
- Updated the admin UI, wheel refresh behavior, README and test checklist for the import and odds workflow.
- Added live inventory and probability metrics, dashboard cards, reconciliation checks, used/remaining charts, recent activity, and hourly/daily issue timelines.
- Added authenticated coupon search/filter/sort/pagination, coupon details with OTP and WhatsApp history, audited reveal, failed-message resend, and all/used/remaining/per-offer Excel exports.

## Source ZIP preview

The provided archive was inspected without importing it. It contains 9,705 rows and no duplicate or already-existing codes. Counts by offer are 5,000 / 3,002 / 1,001 / 601 / 101 / 0. The Panino/Melt/Slice offer is absent. The new `Xmas@Panino_slice_codes.csv` contains 302 rows with no within-file duplicates or unknown offer names. Combining both sources would total 10,007 rows, so the 10,000-row import remains blocked until the source files are corrected. Per-offer quantities are read from the uploaded files rather than hardcoded.

The local campaign database was not changed by this preview. A future confirmed import replaces available pool rows and retains already-issued rows.

## Verification

- `npm.cmd test`: **10 passed, 0 failed** (full local Node test suite; includes import, 10,000-spin, proportional odds, same-number and distinct-number concurrency, sold-out behavior, admin tracking/filter/export and auth, migration, and load coverage).
- The import/concurrency suite validates 10,000 unique dummy codes and 10,000 unique issuances, with no remaining available codes.
- Browser suite and live WhatsApp/POS behavior were not re-run as part of this update. External delivery and redemption require target credentials and systems.

See [requirements-matrix.md](requirements-matrix.md) for requirement evidence and [bugs.md](bugs.md) for findings disposition.
