# Application and platform bug sheet

Commit IDs below refer to repository history. `Not assessed` means no managed Neander preview was used; local results do not establish platform behavior.

| Finding | Fix commit / status | Retest evidence |
| --- | --- | --- |
| D1 inbound mail validation, deduplication and ticket threading | Fixed in e4de48a | `tests/part1-defects.integration.test.mjs`; fake round-trip is extended in the working tree |
| D2 catalog approvals must be pending, revision-checked and decided by separate approvers | Fixed in e4de48a | `tests/part1-defects.integration.test.mjs`, `tests/catalog.integration.test.mjs` |
| D3 SLA elapsed-time accounting across holidays and status transitions | Fixed in e4de48a | `tests/part1-defects.integration.test.mjs`, `tests/sla.integration.test.mjs` |
| D4 change approval separation and reapproval after material edits | Fixed in e4de48a | `tests/part1-defects.integration.test.mjs`, `tests/assets-problems-changes.integration.test.mjs` |
| D5 asset custody expected-value and race protection | Fixed in e4de48a | `tests/part1-defects.integration.test.mjs`, `tests/assets-problems-changes.integration.test.mjs` |
| D6 attachment byte integrity and private visibility | Fixed in e4de48a | `tests/part1-defects.integration.test.mjs`, `tests/items-7-9.integration.test.mjs` |
| D7 staff-only outbound email with record-selected recipient | Fixed in e4de48a; provider-threading changes are Pending commit | `tests/part1-defects.integration.test.mjs`, `tests/ticket-email.integration.test.mjs`; full integration suite passed 30/30 serially |
| D8 requester visibility of own tickets and published knowledge | Fixed in e4de48a | `tests/part1-defects.integration.test.mjs` |
| D9 last-admin protection and invitation password preservation | Fixed in e4de48a | `tests/part1-defects.integration.test.mjs`, `tests/auth.integration.test.mjs` |
| D10 indexes must allow repeated company-scoped rows | Fixed in e4de48a | `tests/part1-defects.integration.test.mjs` |
| D11 historical description not present in the checked-in test names or issue notes | Not run | Needs the original review wording before a reliable retest can be named |
| D12 ticket version checks, state transitions and staff-only routing | Fixed in e4de48a | `tests/part1-defects.integration.test.mjs` |
| Cross-company asset import rejected or safely remapped without foreign references | Fixed in a472390 | `tests/assets-problems-changes.integration.test.mjs` |
| SLA time loss during routing/status changes and reminder deduplication | Fixed in a472390 | `tests/sla.integration.test.mjs`, `tests/sla.test.mjs` |
| Sensitive-group assignment must reject staff outside the group | Fixed in 5ea98c9 | `tests/part1-defects.integration.test.mjs` |
| TypeScript CI failure at 5ea98c9 | Fixed in 745b8d1 | TypeScript check passed in the earlier verification receipt; rerun after current edits |
| Backup restore overwrote existing shared-user passwords and over-scanned nested JSON | Pending commit | `tests/items-7-9.integration.test.mjs`; full integration suite passed 30/30 serially on a fresh migrated local database |
| Owner-controlled break-glass reset and single-use recovery token | Pending commit | `tests/items-7-9.integration.test.mjs`; full integration suite passed 30/30 serially on a fresh migrated local database |
| Cross-company detail routes and audit export | Fixed; Pending commit | `PostgreSQL custody conflicts, problem isolation and material change reapproval` in `tests/assets-problems-changes.integration.test.mjs` checks each ticket, asset, problem, change, knowledge-article, and catalog-request ID route with GET against another company, and checks CSV, audit export, and ticket/help search for company isolation; full suite passed 30/30 serially |
| Asset edit values carried into another selected asset | Fixed in b970321 | `tests/assets-problems-changes.integration.test.mjs`; browser preview not run |
| Asset alert omitted the asset identifier | Fixed in b970321 | `tests/assets-problems-changes.integration.test.mjs` |
| Integration worker fixtures competed for globally queued jobs and the SLA lock | Fixed in b970321 | `tests/items-7-9.integration.test.mjs`, `tests/sla.integration.test.mjs`; full serial integration suite passed |
| `mise exec` login shell selected Node 26 for nested commands | Partial | The direct Node 24.22.3 plus pnpm wrapper ran verification; plain login-shell `mise exec` still resolved Node 26 |
| Real provider mail and scheduled production delivery | Partial | Fake provider round-trip passed locally; real email and hosted scheduler are Not run |
| Neander platform-specific behavior | Not assessed | No managed preview was run; parent chat should use its managed preview tool for desktop HTTP smoke check |
