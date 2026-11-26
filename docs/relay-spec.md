# Relay offer evidence matrix

> Historical baseline only. Use [delivery-matrix.md](delivery-matrix.md) for
> current test-backed status and [bug-sheet.md](bug-sheet.md) for findings.

This matrix records the current state against the authoritative offer at
`/Users/ibrahimghost/Desktop/Consegna-Sourabh/review-22nov/relay-scope.md`.
Labels mean **Pass** (implemented and checked), **Partial** (some behavior is
implemented), **Not assessed** (no evidence collected), or **Blocked** (a dependency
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
| Articles, inbound mailbox, outbound replies, invitations, resets, retries and loop prevention | Company-scoped knowledge articles support visibility, draft/published/archived states, review dates, and owner/reviewer separation; IT staff can archive draft or published articles, requesters receive 403, another company receives 404, and archived articles are hidden from employee listings. Invitations are created as encrypted queued messages and accepted once through the invitation route, which creates a session and rejects replay. Password resets issue a usable single-use recovery token through the request and reset handlers, and the owner-controlled break-glass reset queues an owner email, reactivates the admin and rejects token replay. Mail supports inbound message handling and deduplication, ticket-thread matching, generated-loop suppression, and queued outbound replies with idempotency and bounded retry/backoff state. No provider or scheduler is configured, so actual delivery is not verified; SPF/DKIM sender authenticity checks are not performed. | Partial |

## SCOPE 9 — Reports and recovery

| Requirement | Evidence | Status |
| --- | --- | --- |
| Backlog, workload, SLA, satisfaction, exports, audits, archive and backup restore | Local reports/exports, audit records, ticket archive/restore, and HMAC-authenticated backup manifests are implemented. Ticket restore reinstates an archived ticket; it does not restore a backup. A real database or attachment restore is not implemented or verified. | Partial |

## Current delivery evidence

The tables in this historical offer snapshot have been superseded. The current
requirement-by-requirement evidence and statuses live in
[delivery-matrix.md](delivery-matrix.md), and issue retests live in
[bug-sheet.md](bug-sheet.md). Use those documents for implementation and test
status; this file remains a record of the original offer scope.

## Knowledge, mail, reporting evidence (local slice)

The local implementation adds company-scoped knowledge articles with employee versus IT-only visibility, draft/published/archived states, review due dates, and owner/reviewer separation. Mail ingestion deduplicates provider message IDs, rejects unknown senders, matches explicit ticket thread markers, and suppresses generated-loop messages. Inbound sender authenticity, including SPF and DKIM, is not checked. Outbound mail has idempotency keys, queued/sent/failed states, bounded retry timestamps, and durable error fields; there is no configured provider or scheduler, so no actual round-trip delivery is claimed. Reports calculate backlog, aging, workload, and resolution counts from ticket data and authorized CSV exports exclude private messages and attachments while recording export audits. Satisfaction and approval-specific report inputs, archive/restore, and verified database/attachment/configuration recovery remain unresolved.

## Recovery, satisfaction, and approval evidence

The local recovery slice adds company-scoped ticket archive/restore records with admin/IT-manager authorization, reason capture, duplicate archive conflict protection, and restore conflict protection. This is ticket archive/restore functionality, not restoration from a backup. Attachment bytes can be stored as base64 alongside SHA-256 checksums, preserving a verifiable byte representation when storage is available. Backup manifests cover database, attachment, and configuration record sets and are authenticated with HMAC-SHA256. Manifest creation and verification are local; they do not provide an external database dump, durable object store, encryption/key management, or a scheduled recovery drill, and no end-to-end or production restore is verified. Requesters may submit one bounded satisfaction rating per ticket; authorized staff can read aggregate satisfaction and catalog-approval counts. A complete release still needs real backup/restore execution, attachment round-trip tests against durable storage, private-file authorization tests, expired/revoked session integration coverage, and a provider/scheduler delivery runbook.

### Bug and retest register

| Item | Reproduction / current status | Retest |
| --- | --- | --- |
| Database and attachment backup restore | HMAC-authenticated manifests are available locally, but there is no configured dump/object-storage provider or verified end-to-end restore. | Blocked until approved storage and backup credentials exist; verify a full restore before acceptance. |
| Mail delivery and scheduler | Queue/retry state exists but no provider or worker is configured. | Blocked until provider and scheduler are configured. |
| Satisfaction and approval reporting | Rating submission, satisfaction and approval summaries, and two-company authorization run against PostgreSQL. | Pass locally and in CI for 64b91f4; see [delivery-matrix.md](delivery-matrix.md). |
| Archive/private attachment boundaries | Ticket archive/restore, private attachment byte round-trip in the database, and revoked/expired session rejection run against PostgreSQL. Durable external file storage is not configured. | Pass locally and in CI for 64b91f4 for database-stored bytes; durable storage round-trip remains outside the delivered scope. |
