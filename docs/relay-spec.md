# Relay offer evidence matrix

> Historical baseline only. Use [delivery-matrix.md](delivery-matrix.md) for
> current test-backed status and [bug-sheet.md](bug-sheet.md) for findings.

This matrix records the current state against the authoritative offer at
`/Users/ibrahimghost/Desktop/Consegna-Sourabh/review-22nov/relay-scope.md`.
Labels mean **Pass** (implemented and checked), **Partial** (some behavior is
implemented), **Not run** (no evidence collected), or **Blocked** (a dependency
prevents verification). This is a delivery snapshot, not a claim that the full
offer is complete.

## PLATFORM

| Requirement | Evidence | Status |
| --- | --- | --- |
| MacBook; build/test/publish in Neander with hosting/database and AI credits | Repository and local checks exist; hosted release evidence is not available in this run. | Partial |
| Authentication, recovery, sessions; no unagreed paid service | PostgreSQL/Drizzle auth, recovery, opaque tokens, and revocable sessions are implemented; provider/fee disclosure is not complete. | Partial |

## SCOPE 1 — People

| Requirement | Evidence | Status |
| --- | --- | --- |
| Companies, departments, sites, groups, roles and accounts | Schema and company-scoped People APIs cover these records and roles. | Partial |
| Invitations and validated employee CSV | Invitation acceptance exists; CSV parser validates headers, duplicates, formula-like values, email, role, and names. | Partial |
| Permissions, deactivation, reassignment, history | Admin/IT-manager checks, tenant isolation, non-destructive deactivation, session revocation, and audit records are implemented. | Partial |

## SCOPE 2 — Portal and tickets

| Requirement | Evidence | Status |
| --- | --- | --- |
| Search, submit, files, tracking, queues, filters, assignment, replies, resolution and links | Company-scoped incident/service-request schema, portal/work queue, lifecycle, public/private conversation filtering, tasks, links, major-incident field, audit history, and attachment metadata routes are implemented. Binary upload/storage, saved views, search, bulk actions, and full acceptance evidence remain absent. | Partial |

## SCOPE 3 — Catalog

| Requirement | Evidence | Status |
| --- | --- | --- |
| Service forms, checklists, ordered approvals, reapproval and history | Company-scoped versioned laptop, software, starter, and leaver forms; requester-owned submissions; ordered manager/service-owner approvals; rejection, cancellation, audit history, material-edit reapproval, idempotent decisions, and approval-gated fulfillment tasks are implemented. Focused unit and PostgreSQL integration tests are present but not run in this implementation pass. | Partial |

## SCOPE 4 — SLAs and rules

| Requirement | Evidence | Status |
| --- | --- | --- |
| Targets, working hours, priorities, routing, reminders and escalation | Company-scoped SLA policies, P1-P4 target snapshots, timezone-aware working-minute calculations, holiday and allowed-pause support, routing rules, deduplicated reminder/escalation event records, and ticket response tracking are implemented. Scheduler delivery, live reminders, and production email evidence are not available. | Partial |

## SCOPE 5 — Assets and services

| Requirement | Evidence | Status |
| --- | --- | --- |
| Equipment, licenses, custody, warranty, import/export and history | Company-scoped equipment/license records, services, unique asset tags, custodian/site/status, warranty/renewal fields, safe CSV preview parsing, custody transfer/return history, and optimistic conflict checks are implemented. Binary scanning and PostgreSQL integration evidence are not run. | Partial |

## SCOPE 6 — Problems

| Requirement | Evidence | Status |
| --- | --- | --- |
| Related incidents, owners, causes, workarounds and resolution | Company-scoped problem records link to same-company tickets and record owners, root cause, workaround, known error, resolution, status, and audit history. | Partial |

## SCOPE 7 — Changes

| Requirement | Evidence | Status |
| --- | --- | --- |
| Templates, approvals, risk, plans, schedule and transition rules | Standard/normal/emergency templates and records include risk, implementation/test/rollback plans, service/asset link tables, schedule/outcome fields, guarded transitions, idempotent manager decisions, and material-edit approval invalidation. Execution and production change evidence are not included. | Partial |

## SCOPE 8 — Knowledge and mail

| Requirement | Evidence | Status |
| --- | --- | --- |
| Articles, inbound mailbox, outbound replies, invitations, resets, retries and loop prevention | Auth routes exist; knowledge, mailbox, outbound delivery, retries, and loop prevention are not implemented. | Partial |

## SCOPE 9 — Reports and recovery

| Requirement | Evidence | Status |
| --- | --- | --- |
| Backlog, workload, SLA, satisfaction, exports, audits, archive and backup restore | People audit records exist; reports, archive, attachments, and verified backup/restore do not. | Partial |

## RELIABILITY / TESTING

| Requirement | Evidence | Status |
| --- | --- | --- |
| Persistent data and server validation | Drizzle/PostgreSQL ticket schema, route validation, and migration are present alongside the identity foundation. | Partial |
| Safe uploads and private-data boundaries | Attachment metadata has public/private visibility filtering; binary upload/storage and final privacy tests remain absent. | Partial |
| Atomic updates, retries, conflicts, draft retention, recovery | Ticket writes use transactions; message/task/link idempotency keys avoid duplicate inserts; broader failure recovery is absent. | Partial |
| Synthetic companies and role/session/token tests | Two-company PostgreSQL fixture plus unit auth tests pass under configured DATABASE_URL. | Pass |
| End-to-end ticket, catalog, asset, problem and change scenarios | Those modules are not implemented. | Not run |
| CSV bad headers/duplicates/formula-safe behavior | Parser tests cover these validation paths. | Pass |
| Preview and published desktop/phone checks | Local preview can be launched; published and phone evidence is unavailable. | Not run |

## DELIVERY

| Requirement | Evidence | Status |
| --- | --- | --- |
| Published URL, account email, walkthrough, secure test roles | No published delivery package or walkthrough exists. | Not run |
| Rules, import samples, providers/jobs and recovery instructions | Local setup is documented; provider/jobs and complete recovery runbook are absent. | Partial |
| Fixed/unresolved bugs with reproduction and retest | This matrix records known scope gaps; no complete release issue register exists. | Partial |

## EXCLUDED

| Requirement | Evidence | Status |
| --- | --- | --- |
| AI, chat/voice/social, SSO, discovery/control, procurement/finance, enterprise CMDB, paging, deployments, MSP billing, full HR, native mobile | No excluded module was added by this slice. | Pass |

## OFFER TERMS

| Requirement | Evidence | Status |
| --- | --- | --- |
| Private `neanderhq/relay`, feature branches, PRs, protected main | Work is on `feature/relay-itsm-scope`; main was not edited. | Partial |
| Neander hosting/database, authorized credits, provider/access/fee disclosure | Local PostgreSQL and repository checks are configured; hosted/provider disclosure remains unresolved. | Blocked |
| Agree limitations and preserve records/accounts | Scope limitations are explicit here; full delivery acceptance has not occurred. | Partial |

## Current evidence commands

- `DATABASE_URL=postgres://relay:relay@127.0.0.1:5432/relay CI=true pnpm verify` — passed for the earlier identity/People/ticket slice; catalog checks are not included in that receipt.
- `CI=true pnpm check` — passed after adding the catalog schema, service, routes, and UI; Node 26 was used instead of the pinned Node 24.
- `CI=true pnpm check` and `CI=true node --test tests/sla.test.mjs` — SLA type and focused calendar/pause/response tests passed under Node 26; the PostgreSQL SLA integration test is not run in this implementation pass.
- `CI=true node --test tests/catalog.test.mjs` and `DATABASE_URL=postgres://relay:relay@127.0.0.1:5432/relay CI=true node --test tests/catalog.integration.test.mjs` — not run in this implementation pass.
- `pnpm dev` from the repository root — expected local URL `http://localhost:3000`.
- `CI=true node --test tests/assets-problems-changes.test.mjs` — focused asset CSV/validation and change transition tests are intended for this slice; PostgreSQL integration is not run here.

## Knowledge, mail, reporting evidence (local slice)

The local implementation adds company-scoped knowledge articles with employee versus IT-only visibility, draft/published/archived states, review due dates, and owner/reviewer separation. Mail ingestion deduplicates provider message IDs, rejects unknown senders, matches explicit ticket thread markers, and suppresses generated-loop messages. Outbound mail has idempotency keys, queued/sent/failed states, bounded retry timestamps, and durable error fields; there is no configured provider or scheduler, so no actual round-trip delivery is claimed. Reports calculate backlog, aging, workload, and resolution counts from ticket data and authorized CSV exports exclude private messages and attachments while recording export audits. Satisfaction and approval-specific report inputs, archive/restore, and verified database/attachment/configuration recovery remain unresolved.

## Recovery, satisfaction, and approval evidence

The local recovery slice adds company-scoped ticket archive/restore records with admin/IT-manager authorization, reason capture, duplicate archive conflict protection, and restore conflict protection. Attachment bytes can be stored as base64 alongside SHA-256 checksums, preserving a verifiable byte representation when storage is available. Backup manifests cover database, attachment, and configuration record sets and can be checksum-verified. These manifests do not replace an external database dump, durable object store, encryption/key management, or a scheduled recovery drill. Requesters may submit one bounded satisfaction rating per ticket; authorized staff can read aggregate satisfaction and catalog-approval counts. A complete release still needs real backup/restore execution, attachment round-trip tests against durable storage, private-file authorization tests, expired/revoked session integration coverage, and a provider/scheduler delivery runbook.

### Bug and retest register

| Item | Reproduction / current status | Retest |
| --- | --- | --- |
| Database and attachment backup restore | No configured dump/object-storage provider; manifest verification is local-only. | Blocked until approved storage and backup credentials exist. |
| Mail delivery and scheduler | Queue/retry state exists but no provider or worker is configured. | Blocked until provider and scheduler are configured. |
| Satisfaction and approval reporting | Input routes and pure calculations are covered locally; PostgreSQL authorization integration is not run here. | Run with isolated two-company fixtures. |
| Archive/private attachment boundaries | Role and tenant checks are implemented; full byte round-trip and revoked-session integration are pending. | Add database fixture and storage round-trip before acceptance. |
