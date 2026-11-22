# Relay handover

## Runtime

- Node 24.22.3
- pnpm 11.18.0
- `RELAY_DATA_DIR`: writable state directory; defaults to `.data/`

The repository uses an atomic JSON snapshot so a single Neander web instance can
restart without losing records. Every state-changing API call appends an audit event.
The store is intentionally company-scoped and rejects cross-company IDs at the route
boundary.

## Provider configuration

| Variable | Use | Missing value behavior |
| --- | --- | --- |
| `SMTP_URL` | outbound invitations, reset mail and notifications | job is `blocked` with an explicit reason |
| `INBOUND_EMAIL_SECRET` | authenticated inbound mailbox webhook | webhook returns 503 |
| `BACKUP_WEBHOOK_URL` | off-host backup delivery | local checksum is retained; delivery job is `blocked` |

The adapters use POST requests and safe retry state. No outbound action is reported as
successful unless the configured provider accepts the request. Configure these in the
Neander secret/environment connection before acceptance testing; no provider account,
domain or paid service is created by Relay.

## Verification

`pnpm verify` runs typecheck, lint, core/API tests, repository policy tests and the
production build. `pnpm audit --prod --audit-level high` is clean in the delivery
environment. `pnpm test:production` additionally exercises the built container and
Playwright desktop/mobile smoke path when Docker is available.

## Evidence boundaries

The automated suite proves durable local state, password/session behavior, ticket
idempotency, transition evidence, authorization, and explicit provider blocking. A
managed Neander publish, real mailbox round trip, off-host backup restore, and actual
phone capture still require the connected Neander/provider accounts and should be
recorded as Pass, Partial, or Blocked during acceptance rather than inferred from local
tests.

Second-phase evidence commands:

- `pnpm evidence` writes the 500-user/500-ticket synthetic dataset and timing report to `docs/evidence/synthetic-report.json`.
- `pnpm neander:check` reports whether the required Neander project/account connection is present.
- `pnpm phone:smoke` runs a 390px Playwright smoke against `RELAY_PUBLISHED_URL`, or exits as Blocked when no published URL is configured.

See `docs/evidence/requirements-matrix.md`, `docs/evidence/bug-sheet.csv`, and
`docs/evidence/provider-readiness.md` for requirement-by-requirement status and
provider costs/access boundaries.
