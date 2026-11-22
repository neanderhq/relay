# Relay ITSM Design

## Intent

Relay is a private Freshservice-style service desk for companies under 500 people. It must keep company data, permissions, ticket and approval history, SLA timing, assets, problems, changes, knowledge, imports, audits, and recovery records durable across restarts. The UI must work for requesters and IT operators on desktop and phone-sized screens.

## Goals

- Bootstrap a company and real admin, manager, technician, requester, and approver accounts.
- Provide authenticated, company-scoped APIs for tickets, catalog requests, approvals, assets, problems, changes, knowledge, people/imports, reports, backups, and durable jobs.
- Enforce server-side record/file visibility, state transitions, approval ordering, custody conflicts, safe retries, and audit history.
- Keep email, storage, scheduler, and backup providers as explicit adapters driven by environment variables; surface missing configuration as a visible blocked job.
- Provide a usable dashboard with requester and operator workflows and evidence-friendly status/report views.

## Non-goals

SSO/directory sync, device discovery/control, procurement or finance, enterprise CMDB, paging, deployment execution, MSP billing, full HR, native mobile apps, AI, chat, voice, social features, live FX, OCR, or banking.

## Constraints

- Node 24.22.3 and pnpm 11.18.0.
- Next.js App Router, React, TypeScript, standalone output, private repository.
- No demo records or fake success states. Empty installations bootstrap only from an explicit registration action.
- Public health endpoint remains credential-free.

## Approaches

1. **Database package and provider-specific integrations.** Strong query/concurrency support, but adds native/runtime dependencies and requires unavailable provider credentials during this delivery.
2. **File-backed transactional repository with adapter seams.** Works in Neander's mounted writable volume, preserves real persistence and atomic updates, and makes provider failures explicit. It has lower single-node throughput but is appropriate for a sub-500-person pilot and can be replaced behind the repository interface.
3. **Client-only local state.** Fast to sketch but violates persistence, authorization, recovery, and audit requirements.

The implementation uses approach 2. JSON state is written through a temp file and atomic rename; every mutation appends an audit event and uses idempotency keys where retries could duplicate work. Authorization is enforced in route handlers and repository queries, not only in the UI.

## Open provider limits

SMTP, inbound mailbox, object storage, scheduled worker, and off-host backup are implemented as configuration-backed adapters. If their environment values are absent, jobs remain queued/blocked with a reason and can be retried after configuration; no email or backup is reported as sent when it was not.
