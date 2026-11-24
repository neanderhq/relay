# Local pagination performance

## Dataset and method

Measured with the guarded `scripts/seed-performance.mjs` tool on a newly
migrated, throwaway local PostgreSQL database. The seed creates 200 synthetic
users, 900 tickets in one company, and 30 tickets in a second company. Twenty
users are members of both companies with different roles. It calls the same
`queryTickets` path used by the ticket list, checks 25-row pages and totals, and
checks that the second company's query returns only its 30 records.

The result below is a local smoke measurement, not a production capacity claim.
It includes a PostgreSQL count query on each page and does not represent a
hosted Neander deployment, concurrent users, network latency, or large-tenant
load. Runtime was Node 24.22.3 and PostgreSQL 17.12 ran locally on macOS;
device model, CPU, and storage profile were not recorded.

## Observed timings

| Query | Rows returned | Dataset total | Time |
| --- | ---: | ---: | ---: |
| Primary company, page 1, 25 rows | 25 | 900 | 17.20 ms |
| Primary company, page 2, 25 rows | 25 | 900 | 2.82 ms |
| Primary company, page 10, 25 rows | 25 | 900 | 2.27 ms |
| Primary company, page 20, 25 rows | 25 | 900 | 1.99 ms |
| Second company, page 1, 25 rows | 25 | 30 | 1.71 ms |

The values above came from one run on 2026-11-24 using a disposable,
freshly migrated database. The script
requires an explicit opt-in and refuses production mode. It prints a scoped
cleanup command for its generated run ID.

```sh
NODE24="$(mise where node@24.22.3)/bin/node"
RELAY_ALLOW_PERF_SEED=1 DATABASE_URL=postgres://... timeout 900 "$NODE24" scripts/seed-performance.mjs
RELAY_ALLOW_PERF_SEED=1 DATABASE_URL=postgres://... timeout 900 "$NODE24" scripts/seed-performance.mjs --cleanup=<run-id>
```
