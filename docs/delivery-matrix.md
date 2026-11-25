# Delivery evidence matrix

Statuses use `Pass`, `Fail`, `Partial`, `Not run`, and `Blocked`; `Pass (local)` identifies local-only evidence and does not mean a hosted check ran.

| Requirement | Evidence | Status |
| --- | --- | --- |
| Company-scoped identity, sessions, invitations and last-admin guard | `tests/auth.integration.test.mjs`, `tests/auth.test.mjs`, `tests/part2-workflows.integration.test.mjs` | Pass (local) |
| Standard password reset | `tests/auth.integration.test.mjs` | Pass (local) |
| Owner break-glass reset and token replay protection | `tests/items-7-9.integration.test.mjs` covers demoting/deactivating the owner, owner email delivery queue, audit record, reset and replay rejection. The unauthenticated-handler assertion is currently unverified. | Pass (local) |
| Draft retention for new tickets, replies and catalog forms | `tests/drafts.test.mjs` exercises user/ticket keys, failed HTTP statuses, success cleanup and storage errors; UI interaction is not mounted in a browser test. | Partial |
| Catalog draft retention | `tests/drafts.test.mjs` | Pass (local) |
| Email fixes | `tests/ticket-email.integration.test.mjs` | Pass (local) |
| Recovery pages | `tests/recovery-pages.test.mjs` | Pass (local) |
| Second-company denial for ticket, asset, problem, change, knowledge article, and catalog request detail; tenant-safe asset/report exports, audit export and search | `PostgreSQL custody conflicts, problem isolation and material change reapproval` in `tests/assets-problems-changes.integration.test.mjs` covers GET detail handlers for ticket, asset, problem, change, knowledge article and catalog request using a company-B cookie against company-A records; it requires 403/404 and checks CSV, audit export, and ticket/help search contain no company-A records. | Pass (local) |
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