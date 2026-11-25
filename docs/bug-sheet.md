# Application and platform bug sheet

Commit IDs below refer to repository history. `Not assessed` means no managed Neander preview was used; local results do not establish platform behavior.

| Finding | Fix commit / status | Retest evidence |
| --- | --- | --- |
| D1 inbound mail validation, deduplication and ticket threading | Fixed in e4de48a | `tests/part1-defects.integration.test.mjs`; `tests/ticket-email.integration.test.mjs` |
| D2 catalog approvals must be pending, revision-checked and decided by separate approvers | Fixed in e4de48a | `tests/part1-defects.integration.test.mjs`, `tests/catalog.integration.test.mjs` |
| D3 SLA elapsed-time accounting across holidays and status transitions | Fixed in e4de48a | `tests/part1-defects.integration.test.mjs`, `tests/sla.integration.test.mjs` |
| D4 change approval separation and reapproval after material edits | Fixed in e4de48a | `tests/part1-defects.integration.test.mjs`, `tests/assets-problems-changes.integration.test.mjs` |
| D5 asset custody expected-value and race protection | Fixed in e4de48a | `tests/part1-defects.integration.test.mjs`, `tests/assets-problems-changes.integration.test.mjs` |
| D6 attachment byte integrity and private visibility | Fixed in e4de48a | `tests/part1-defects.integration.test.mjs`, `tests/items-7-9.integration.test.mjs` |
| D7 staff-only outbound email with record-selected recipient | Fixed in e4de48a; provider-threading changes in 7218860 and 799176c; active company-membership filter pending commit | `tests/ticket-email.integration.test.mjs` (`ticket replies follow requester and inbound email configuration rules`, including `does not email requesters who are members only of another company`); latest focused run stopped during fixture setup because PostgreSQL denied access to `companies` |
| D8 requester visibility of own tickets and published knowledge | Fixed in e4de48a | `tests/part1-defects.integration.test.mjs` |
| D9 last-admin protection and invitation password preservation | Fixed in e4de48a | `tests/part1-defects.integration.test.mjs`, `tests/auth.integration.test.mjs` |
| D10 indexes must allow repeated company-scoped rows | Fixed in e4de48a | `tests/part1-defects.integration.test.mjs` |
| D11 historical description not present in the checked-in test names or issue notes | Not run | Needs the original review wording before a reliable retest can be named |
| D12 ticket version checks, state transitions and staff-only routing | Fixed in e4de48a | `tests/part1-defects.integration.test.mjs` |
| Cross-company asset import rejected or safely remapped without foreign references | Fixed in a472390 | `tests/assets-problems-changes.integration.test.mjs` |
| SLA time loss during routing/status changes and reminder deduplication | Fixed in a472390 | `tests/sla.integration.test.mjs`, `tests/sla.test.mjs` |
| Sensitive-group assignment must reject staff outside the group | Fixed in 5ea98c9 | `tests/part1-defects.integration.test.mjs` |
| TypeScript CI failure at 5ea98c9 | Fixed in 745b8d1 | TypeScript check passed in an earlier verification receipt; no current TypeScript result is recorded here |
| Flaky problem concurrency test | Fixed in 41da5e3 | `tests/assets-problems-changes.integration.test.mjs` (`PostgreSQL custody conflicts, problem isolation and material change reapproval`) now checks both settled results and the single `ConflictError` |
| CI recovery integration setup and inbound mail environment | Fixed in 231fe1e | `.github/workflows/check.yml` configures `MAIL_INBOUND_ADDRESS` for integration and verification jobs; `tests/ticket-email.integration.test.mjs` covers missing address handling. No current CI result is recorded here. |
| Backup restore preserved shared-user passwords and bounded nested JSON scanning | Fixed in 7218860 and bf40faa | `tests/items-7-9.integration.test.mjs` (`items 7–9 emergency change, independent knowledge review, durable mail, and isolated restore`); no new test run is claimed here |
| Owner-controlled break-glass reset and single-use recovery token | Fixed in 7218860, bf40faa, and 799176c; added signed-out owner check pending commit | `tests/items-7-9.integration.test.mjs` (`items 7–9 emergency change, independent knowledge review, durable mail, and isolated restore`); no new test run is claimed here |
| Catalog draft retention | Fixed in 799176c | `tests/drafts.test.mjs`; no new test run is claimed here |
| Cross-company detail routes, lists, and report/recovery access | Fixed in 493c450; expanded coverage pending commit | `tests/assets-problems-changes.integration.test.mjs` (`PostgreSQL custody conflicts, problem isolation and material change reapproval`); latest focused run was blocked before assertions by PostgreSQL permissions |
| Signed-in directory for Changes, Knowledge, and Problems | Pending commit | `tests/people-directory.integration.test.mjs` (`technician directory smoke supports Changes, Knowledge, and Problems`); not run in this verification |
| Recovery pages and signed-out owner/audit access checks | Pending commit; renamed integration test has not yet run in CI | `tests/recovery-pages.integration.test.mjs` (`guest home links to password recovery`, `password recovery pages submit to the request and reset handlers`, `recovery owner and audit export require a signed-in session`, `password recovery request handler issues a usable token accepted by reset handler`); Not run |
| Asset edit values carried into another selected asset | Fixed in b970321 | `tests/assets-problems-changes.integration.test.mjs`; browser preview not run |
| Asset alert omitted the asset identifier | Fixed in b970321 | `tests/assets-problems-changes.integration.test.mjs` |
| Integration worker fixtures competed for globally queued jobs and the SLA lock | Fixed in b970321 | `tests/items-7-9.integration.test.mjs`, `tests/sla.integration.test.mjs`; no new suite result is claimed here |
| `mise exec` login shell selected Node 26 for nested commands | Partial | The direct Node 24.22.3 plus pnpm wrapper ran verification; plain login-shell `mise exec` still resolved Node 26 |
| Real provider mail and scheduled production delivery | Partial | Fake provider round-trip passed locally; real email and hosted scheduler are Not run |
| Neander platform-specific behavior | Not assessed | No managed preview was run; parent chat should use its managed preview tool for desktop HTTP smoke check |
