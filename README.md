# Relay

Private Relay repository initialized from Neander App Starter.
The current slice provides a PostgreSQL-backed identity foundation, company-scoped
People administration, a ticket/portal foundation, and a workspace shell that labels
future ITSM modules honestly.

## Development

Use Node **24.22.3** and pnpm **11.18.0** (`mise.toml`).

```sh
pnpm install --frozen-lockfile
docker compose -f .neander/compose.local.yaml up -d postgres
DATABASE_URL=postgres://relay:relay@127.0.0.1:5432/relay pnpm db:migrate
pnpm dev
```

Open http://localhost:3000. Application source is in `app/`; the display name is in
`project.json`. No credentials or external services are needed for the shell.
Put real local environment values in ignored `.env.local`.

On a fresh installation, open `/setup` to create the first company and administrator.
Set `COMPANY_SETUP_KEY` in the deployment environment before setup; it is a required
secret supplied by the deployment owner. Relay does not generate or recover it. The
setup page is available only while the database has no company. Keep the key in a
secret manager.
Returning users sign in at `/login`; password recovery is available from that page.

Identity and People development uses the local PostgreSQL service above. Run its
integration tests with `DATABASE_URL=postgres://relay:relay@127.0.0.1:5432/relay pnpm test:integration`;
the migration integration test creates and drops a temporary empty database, so the
configured PostgreSQL user needs database-creation privileges. `pnpm test` runs only
the database-free unit tests.
People administration is available to signed-in company admins and IT managers at
`/api/people?companyId=...`; updates are non-destructive, preserve audit history,
and revoke sessions when access is deactivated. Employee CSV imports use the
`type=import` POST body as a validation preview; they reject bad headers, duplicate
emails, and formula-like values before any persistence is attempted.

Tickets are available at `/tickets` and through `/api/tickets?companyId=...` for
incidents and service requests. Requesters see their own records and public replies;
technicians, IT managers, and admins see their company queue and may add private notes,
tasks, links, assignments, and lifecycle updates. Attachments currently store validated
metadata and visibility only; binary storage, search, saved views, and bulk actions are
follow-on work.

The service catalog is available at `/catalog` and `/api/catalog?companyId=...` for
laptop, software, starter, and leaver requests. Forms are versioned per company and
validated on the server. Each request records manager then service-owner approvals;
requesters cannot approve themselves, duplicate or stale decisions are rejected, and
fulfillment checklist tasks cannot start until both approvals are complete. Rejection,
cancellation, material-edit reapproval, inactive-approver reassignment, and audit history
are included. Email delivery, scheduler automation, and external fulfillment integrations
remain follow-on work.

SLA administration is available at `/settings/sla` and through
`/api/sla/policies?companyId=...`. Policies define timezone, working hours,
holidays, pause states, and P1-P4 response/resolution targets. Ticket creation
stores a policy snapshot and routing keeps reassignment from resetting clocks;
human public replies record first response while private notes and auto-receipts
do not. Reminder/escalation events are idempotent records for a future scheduler;
production scheduler and email evidence are not included.

Assets, services, problems, and changes are available from `/assets`, `/problems`,
and `/changes` and their company-scoped APIs. Asset custody changes require an
expected current custodian and record transfer/return history; CSV import is a
validation preview that rejects unsafe formula-like values. Problems link only to
company tickets. Change templates and records enforce approval transitions and
invalidate approvals after material plan edits. Deployment execution, scanning,
and production integration evidence remain out of scope for this slice.

## Checks

```sh
pnpm verify
pnpm audit --prod --audit-level high
pnpm exec playwright install chromium
docker build -f .neander/Dockerfile -t neander-app-starter:ci .
python3 scripts/test_entrypoint.py
pnpm test:production
```

CI runs `policy`, `app` and `production` on pull requests and main pushes. These
cover types, lint, the health contract, repository policy, production build,
container entrypoint and browser smoke tests. See [coverage](docs/testing.md).
See [performance measurements](docs/performance.md) for the guarded synthetic
pagination seed and local timing limits, and [recovery notes](docs/recovery.md)
for account, draft-retention, and backup-recovery boundaries. The current
[delivery matrix](docs/delivery-matrix.md) and [bug sheet](docs/bug-sheet.md)
record checked requirements and unresolved product or platform evidence.
Add tests for application behavior as it is implemented.

## Deployment and contributions

`.neander/compose.yaml` and `.neander/Dockerfile` define normal Neander Publish.
Work in feature branches and submit PRs; `main` requires passing CI and maintainer
review. Neander's current Publish flow can push to `main`, so verify it works from
an approved main revision without bypassing branch protection.

This repository remains private. Public release is a maintainer action after
acceptance; see [release procedure](docs/acceptance.md).

## Layout

- `app/`: workspace shell and API routes, including `/api/people` and `/api/health`.
- `db/`, `drizzle/`, `lib/people/`: Drizzle schema, SQL migrations, and People authorization/data access.
- `.github/`: CI, CODEOWNERS and PR checklist.
- `.neander/`: deployment recipe, Dockerfile and entrypoint.
- `scripts/`, `tests/`: verification and repository setup tools.
- `docs/`: technical setup, verification, source provenance, and the [offer evidence matrix](docs/relay-spec.md).

Third-party packages retain their licenses. No open-source license is supplied
for this private repository; review licensing before public release. Source
provenance is recorded in [starter-provenance.json](docs/starter-provenance.json).

## Create a private project

From this starter checkout, a maintainer with GitHub access and a configured Git
identity runs:

```sh
python3 scripts/repository.py create \
  --repo neanderhq/your-project \
  --title 'Your Project'
```

The tool creates a private repository, initializes its name/provenance and applies
required CI settings with no required approvals or automatic review assignments. It does not invite collaborators. Verify green CI and
the intended account's Neander repository access before handoff. See
[technical kickoff](docs/kickoff.md). The reusable starter itself stays private.

Knowledge, mailbox, reporting, and exports are now available as company-scoped foundations. Knowledge articles support employee-visible or IT-only visibility and draft/published/review ownership checks. Inbound mail is deduplicated by message ID, matches `[ticket:<uuid>]` subjects, and creates tickets only for active company members; generated/Relay-loop messages are suppressed. Outbound messages are queued idempotently with bounded retry state and explicit failure records, then delivered when email dispatch, provider settings, and the mail worker are configured. Inbound replies require a configured inbound address. Reports expose backlog, aging, workload, and resolved counts; authorized IT roles can download formula-safe ticket CSV with an export audit record. Satisfaction, approval-specific metrics, archive/restore, and verified backup recovery still need data/workflows that are not present.

Recovery and reporting extensions are available locally. Authorized IT managers and admins can archive and restore tickets with a reason and conflict protection; attachment content may be persisted as base64 with a SHA-256 checksum so bytes can be verified during recovery. Requesters can submit one 1–5 satisfaction rating per ticket, and authorized IT roles can read satisfaction and catalog-approval summaries. Backup manifests record database, attachment, or configuration record sets and checksums; they are verification records, not a hosted backup service. Operators still need an approved `pg_dump`/restore process, durable attachment storage, encrypted configuration secret handling, and a scheduler/runbook before production recovery can be claimed.
