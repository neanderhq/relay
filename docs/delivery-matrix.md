# Delivery evidence matrix

Statuses use `Pass`, `Fail`, `Partial`, `Not run`, and `Blocked`; `Pass (local)` identifies local-only evidence and does not mean a hosted check ran.

| Requirement | Evidence | Status |
| --- | --- | --- |
| First-run company and administrator setup, session creation, sign-in/out | `tests/setup-login.integration.test.mjs` covers the fresh-database setup state, setup error cases, active admin membership, session cookie, sign-in/out, readable `401`/`429` errors, and 390px rendering. | Pass (local) |
| Production setup key provisioning | `.neander/compose.yaml` requires `COMPANY_SETUP_KEY` as a user-provisioned secret (`provider: null`). Operators must supply and retain it in deployment secrets; setup is available only while no company exists. | Pass (local config); operator must provide the value |
| Company-scoped identity, sessions, invitations and last-admin guard | `tests/auth.integration.test.mjs`, `tests/auth.test.mjs`, `tests/part2-workflows.integration.test.mjs` | Pass (local) |
| Standard password reset | `tests/auth.integration.test.mjs` | Pass (local) |
| Owner break-glass reset and token replay protection | `tests/items-7-9.integration.test.mjs` demotes/deactivates the owner, then covers the owner email delivery queue, audit record, reset and replay rejection. | Pass (local) |
| Draft retention for new tickets, replies and catalog forms | `tests/drafts.test.mjs` exercises user/ticket keys, failed HTTP statuses, success cleanup and storage errors; UI interaction is not mounted in a browser test. | Partial |
| Email requester membership filtering | `tests/ticket-email.integration.test.mjs` (`ticket replies follow requester and inbound email configuration rules`, including `does not email requesters who are members only of another company`) | Not run; latest focused run failed during fixture setup because PostgreSQL denied access to `companies` |
| Recovery pages and signed-out recovery authorization | `tests/recovery-pages.integration.test.mjs` (`guest home links to password recovery`, `password recovery pages submit to the request and reset handlers`, `recovery owner and audit export require a signed-in session`, `password recovery request handler issues a usable token accepted by reset handler`) | Not run; renamed integration test has not yet run in CI |
| Technician access to Changes, Knowledge, and Problems | `tests/people-directory.integration.test.mjs` (`technician directory smoke supports Changes, Knowledge, and Problems`) | Not run |
| Second-company denial for ticket, asset, problem, change, knowledge article, and catalog request detail; tenant-safe asset/report exports, audit export and search | `PostgreSQL custody conflicts, problem isolation and material change reapproval` in `tests/assets-problems-changes.integration.test.mjs` exercises the listed routes and checks CSV, audit export, and ticket/help search for tenant isolation. | Not run in this verification |
| Ticket creation, updates, privacy, links, attachments, pagination, saved views and bulk actions | `tests/tickets.integration.test.mjs`, `tests/part2-workflows.integration.test.mjs` | Pass (local) |
| Catalog forms, approvals and fulfillment | `tests/catalog.integration.test.mjs`, `tests/part2-workflows.integration.test.mjs` | Pass (local) |
| Employee CSV import validation | `tests/part1-defects.integration.test.mjs`, `tests/people-deactivation.integration.test.mjs` | Pass (local) |
| Asset custody, imports, exports and edit conflicts | `tests/assets-problems-changes.integration.test.mjs` | Pass (local) |
| Problems and company ticket links | `tests/assets-problems-changes.integration.test.mjs` | Pass (local) |
| Change approvals and versioned concurrent updates | `tests/assets-problems-changes.integration.test.mjs`, `tests/part1-defects.integration.test.mjs` | Pass (local) |
| Knowledge visibility and version conflicts | `tests/part1-defects.integration.test.mjs`, `tests/assets-problems-changes.integration.test.mjs` | Pass (local) |
| SLA timers, lock races, exact reminder jobs and deduplication | `tests/sla.integration.test.mjs` | Pass (local) |
| Public reply mail, inbound threading and duplicate message IDs | `tests/part1-defects.integration.test.mjs` uses a fake transport; production email delivery is unverified. | Pass (local) |
| Safe upload metadata and private/public access | Attachment metadata and visibility are tested; malware scanning and durable production storage are not configured. | Partial |
| Revoke sessions after access removal | `tests/people-deactivation.integration.test.mjs`, `tests/auth.integration.test.mjs` | Pass (local) |
| Signed company backup, foreign reference rejection and shared-user password preservation | `tests/items-7-9.integration.test.mjs` | Pass (local) |
| Synthetic dataset of about 300 people with assets, catalog requests and history; concurrent-request timings | `scripts/seed-performance.mjs` and `docs/performance.md` record a fresh local run and 20 concurrent requests. | Pass (local) |
| Hosted build, managed preview and desktop HTTP smoke check | No managed preview was exercised by this local work session. | Not run |
| Published URL | No release URL is available. | Not run |
| Real email delivery | No real provider delivery was performed; fake transport only. | Not run |
| Real phone/device layout and accessibility review | No device review evidence is available. | Not run |
| Neander platform-specific behavior | No managed preview or hosted environment was assessed. | Not run |
