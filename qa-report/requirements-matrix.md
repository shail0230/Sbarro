# QA Requirements Matrix — POS Code Pool Update

Status reflects automated local evidence as of 2026-12-17. `PASS` means repository tests or source inspection; it does not certify a live provider, POS, or production host.

| Area | Requirement | Status | Evidence |
|---|---|---|---|
| Campaign | Six exact offer names, redeem-by date 2027-01-03 | PASS | Canonical offer definitions and UI copy in `server.js` and public pages. |
| Pool import | Secure ZIP preview/import; CSV/XLSX; normalized offer mapping; duplicates, existing codes, unknown offers, and row mismatches reported | PASS | `lib/code-import.js`, admin import routes, and `test/import-spins.test.js`. Counts derive from uploaded rows. |
| Source ZIP | 10,000 total, all six offers represented, no duplicates or existing codes | BLOCKED | Initial ZIP: 9,705 rows (5,000 / 3,002 / 1,001 / 601 / 101 / 0). New Panino/Melt/Slice CSV: 302 rows. Combined total 10,007, so import not committed. |
| Privacy | Private archive storage; no public route serves ZIP or unissued code list; public wheel API exposes offer metadata only | PASS (local) | Archive under ignored `private/`; public API assertions in `test/import-spins.test.js`. |
| Odds | Proportional to live available count by default; manual mode remains configurable | PASS | Shared live pool picker, admin odds setting, and 1,000-spin statistical test. |
| Wheel | Equal-size slices for currently available offers; sold-out offers removed; empty campaign ends | PASS | Wheel client refreshes after result dismissal; import/spin suite checks zero inventory and ended API behavior. |
| Issuance | One code selected and marked issued atomically; retain row for history/export; one spin per number | PASS | Transactional spin logic and 10,000-spin plus concurrent-number tests. |
| Admin overview | Live cards, reward totals/percentages/probability, low-stock states, chart, recent 20, per-offer/overall reconciliation, 30-second refresh | PASS | `/api/admin/dashboard`, `public/admin.html` and `public/admin.js`; import/spin suite checks live counts against DB after every 1,000 spin batch. |
| Coupon tracking | Authenticated search, filters, sorting, server-side pagination, detail, masked reveal audit, WhatsApp history and resend | PASS | Authenticated `/api/admin/coupons` routes; filter/pagination/mask/reveal audit assertions in import/spin suite. |
| Export | All, used, remaining and per-offer Excel; formula-safe output; respects filters | PASS | `/api/admin/export`; test inspects row counts for all four export modes. |
| Timeline | Hourly and daily issued-coupon summaries | PASS | Authenticated `/api/admin/coupon-timeline`; overview renders both charts. |
| Backups | Daily SQLite snapshots while server runs; operator can run one-time snapshot | PASS (local) | Startup scheduler and `scripts/backup.js`; storage permissions configured for POSIX hosts. |
| OTP and messaging | Lockout, expiry/resend, test provider seam, message logging | PASS (local) | `test/flow.test.js`; no live WhatsApp delivery performed. |
| Regression/load | 10,000 unique issuances, odds sample, same-number and distinct-number concurrency, migration and load | PASS | Full Node suite: 10 passed, 0 failed. |
| External systems | WhatsApp provider acceptance, POS redemption, and production hosting controls | NOT VERIFIED | Requires target provider/POS credentials and deployment environment. |

## Execution evidence

- `npm.cmd test`: **10 passed, 0 failed**.
- Import simulation: 10,000 codes across six offers; 10,000 distinct codes issued; final available count 0. Dashboard totals matched database counts after each 1,000-spin batch.
- Proportional sample and concurrency assertions passed in `test/import-spins.test.js`.
- The real provided archive remains unimported pending a complete corrected ZIP and subsequent explicit import confirmation.
