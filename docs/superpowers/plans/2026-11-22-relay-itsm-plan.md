# Relay ITSM Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build the accepted Relay IT service desk with durable persistence, role-aware workflows, provider adapters, and verifiable UI/API behavior.

**Architecture:** Next.js App Router serves a small client dashboard and REST-style route handlers. A transactional JSON repository stores companies, users, sessions, tickets, catalog requests, assets, problems, changes, knowledge, jobs, and audit events under a configurable data directory. Provider adapters are environment-driven and report blocked jobs explicitly.

**Tech Stack:** Node 24.22.3, pnpm 11.18.0, Next.js 16, React 19, TypeScript, Node `crypto`/`fs` APIs, node:test, Playwright smoke checks.

**Spec:** `docs/superpowers/specs/2026-11-22-relay-itsm-design.md`

## Global Constraints

- Preserve `/api/health` without credentials.
- No demo records, fake success, silent authorization bypass, or public repository release.
- Server validation and company/role/record/file permissions are authoritative.
- Mutations are atomic, auditable, retry-safe, and preserve history.
- Email, scheduling, storage, and backup access must be disclosed and visibly blocked when unconfigured.

## Review Focus

- Cross-company URL/API access is denied and leaves no data leak (API authorization tests).
- Duplicate/replayed mutations do not create duplicate tickets, approvals, replies, or custody records (idempotency tests).
- Submitted catalog edits invalidate approvals and prevent fulfillment until reapproved (workflow tests).
- SLA clocks survive reassignment, priority changes, pauses, and reopen cycles (SLA fixture tests).
- Failed provider jobs remain recoverable and visibly blocked (job/retry tests).

### Task 1: Transactional repository and identity

**Files:** `lib/store.ts`, `lib/auth.ts`, `tests/relay-core.test.mjs`

- [ ] Write failing tests for bootstrap, password hashing, session expiry, atomic persistence, and company isolation.
- [ ] Implement the repository and identity helpers.
- [ ] Run the focused test and then the full test suite.

### Task 2: API workflows

**Files:** `app/api/[[...path]]/route.ts`, `lib/workflows.ts`, `tests/relay-api.test.mjs`

- [ ] Write failing tests for ticket lifecycle, ordered approvals, custody conflict, imports, reports, and blocked jobs.
- [ ] Implement authenticated route handlers and workflow invariants.
- [ ] Run API tests and the full suite.

### Task 3: Responsive dashboard and operational documentation

**Files:** `app/page.tsx`, `app/style.css`, `README.md`, `docs/testing.md`

- [ ] Write a smoke check for registration/login and a ticket submit/resolve path.
- [ ] Implement the requester/operator dashboard and responsive states.
- [ ] Run lint, typecheck, build, production and browser smoke checks.

### Task 4: Delivery verification

- [ ] Run `pnpm verify`, production checks, policy checks, and container/Neander checks available in the environment.
- [ ] Record provider limitations and evidence in the handover notes.
- [ ] Commit and push the feature branch; do not merge or publish.
