# QA Bugs and Findings — Disposition

| Finding | Disposition |
|---|---|
| Campaign reward count | Resolved: campaign uses six offers as requested. Seed data is only for tests; imported pool counts are derived from the file. |
| OTP attempts and resend behavior | Fixed and covered by flow tests. |
| Coupon import validation | Implemented private ZIP preview/import for CSV and XLSX, normalized name mapping, duplicate/existing checks, mismatch summary, and confirmation-gated commit. |
| Supplied coupon archive incomplete | Import correctly blocked. Actual archive has 9,705 rows, omits the Panino/Melt/Slice offer, and is 295 short of 10,000. No code pool import was committed. |
| Follow-up Panino/Melt/Slice CSV | Valid offer mapping, 302 rows, no file-local duplicates. Combined with the first ZIP it yields 10,007 rows, so import remains blocked pending corrected source data. |
| Code history and reuse | Issued records are retained with participant and issue timestamp; picker only uses `available` rows. |
| Live odds and exhausted slices | Implemented proportional default and manual option; picker and wheel use only offers with available codes; empty inventory ends the campaign. |
| Admin reward and coupon tracking | Implemented live metrics, reconciliation, charts, recent activity, filters/search/sort/pagination, coupon detail and message history, audited code reveal, resend, and four Excel export modes. |
| Public exposure | Wheel and import preview do not return coupon strings. Private archive is stored outside public assets. Local security tests cover route exposure. |
| Daily backup | Added scheduled daily SQLite snapshot while server is running plus a one-time script. Deployment must keep the service running and protect its private storage. |
| External provider/POS checks | Still require live WhatsApp provider and POS environment; not part of local test evidence. |

## Verification

`npm.cmd test`: **10 passed, 0 failed**. Detailed scope is in [summary.md](summary.md) and [requirements-matrix.md](requirements-matrix.md).
