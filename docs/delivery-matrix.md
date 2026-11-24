# Delivery evidence matrix

`Pass` means the cited test or check ran successfully. `Partial` means some
behavior exists but the complete requirement lacks evidence or infrastructure.
`Not run`, `Blocked`, and `Fail` are used when their literal meanings apply.

| Requirement | Evidence | Status |
| --- | --- | --- |
| Company-scoped identity and sessions | `tests/auth.integration.test.mjs` — PostgreSQL identity schema; `tests/auth.test.mjs` — expired, revoked, deactivated and password-changed sessions | Pass |
| Invitation acceptance and password preservation | `tests/part2-workflows.integration.test.mjs` — People workflow; `tests/part1-defects.integration.test.mjs` — D9 invitations keep passwords | Pass |
| Role restrictions and last-admin protection | `tests/part1-defects.integration.test.mjs` — D9; `tests/auth.integration.test.mjs` asserts last-admin deactivation is rejected | Pass |
| Password recovery for an active last admin | `tests/auth.integration.test.mjs` exercises a password reset for the sole active admin and verifies the last-admin guard remains enforced | Pass |
| Break-glass recovery if every admin loses recovery email access | `docs/recovery.md` documents the owner-controlled recovery boundary; no break-glass feature or recovery drill exists | Partial |
| Drafts survive author deactivation | `tests/people-deactivation.integration.test.mjs` — draft remains after deactivation | Pass |
| Company-scoped second-company service access | `tests/part1-defects.integration.test.mjs` — foreign asset custodian and staff-email rejection; `tests/assets-problems-changes.integration.test.mjs` — foreign asset/service checks | Pass |
| Second-company HTTP route denial for ticket and asset detail | `tests/assets-problems-changes.integration.test.mjs` calls both authenticated GET route handlers with a valid second-company session and expects 404 | Pass |
| Second-company HTTP route denial for every protected API | The route test covers ticket and asset detail only; every other protected route has not been exercised as HTTP | Partial |
| Ticket creation, updates, privacy, links, files, and pagination | `tests/part2-workflows.integration.test.mjs` — Tickets workflow; `tests/tickets.integration.test.mjs` — company scope and private notes | Pass |
| Catalog approvals, fulfillment, reassignment, and deactivation history | `tests/part2-workflows.integration.test.mjs` — Catalog workflow | Pass |
| SLA clocks, race protection, reminders, recipients, and asset alerts | `tests/sla.integration.test.mjs` — PostgreSQL SLA snapshots and tick reminders; `tests/sla.test.mjs` — SLA calendar and seconds | Pass |
| Asset custody, tenant-safe import/export, detail edits, and alerts | `tests/assets-problems-changes.integration.test.mjs` — PostgreSQL custody, asset update/import/export and alert assertions | Pass |
| Knowledge visibility, independent review, and retained drafts | `tests/part1-defects.integration.test.mjs` — D8 visibility; `tests/knowledge-mail-reports.test.mjs`; `tests/people-deactivation.integration.test.mjs` | Pass |
| Mail queue, retry, loop prevention, and provider delivery | `tests/items-7-9.integration.test.mjs` covers local queue/retry behavior; no production mail provider or scheduler is configured | Partial |
| Reports, exports, audit history, and cancellation handling | `tests/knowledge-mail-reports.test.mjs` and PostgreSQL workflow tests cover local report behavior; hosted reporting load was not tested | Partial |
| Archive and checksum-verified company restore | `tests/items-7-9.integration.test.mjs` — isolated restore and attachment checksum | Pass |
| 200-person synthetic seed and pagination timings | `scripts/seed-performance.mjs` creates 200 users, 900 primary-company tickets, and 30 second-company tickets; `docs/performance.md` records asserted page counts and local timings | Partial |
| Neander-hosted build, database, and browser preview | No managed preview smoke check was run in this work session | Not run |
| Phone/tablet layout and accessibility review | No device/browser review evidence is available | Not run |
| Published release, real provider credentials, and restore drill | Not authorized or configured for this work | Blocked |
