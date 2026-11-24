# Local pagination performance

## Dataset and method

Measured with the guarded `scripts/seed-performance.mjs` tool on a newly
migrated, throwaway local PostgreSQL database. The current seed creates 300 synthetic
users, 1,400 tickets in one company, and 30 tickets in a second company, plus 300 assets, 300 catalog requests, and 300 asset-history rows. Twenty
users are members of both companies with different roles. It calls the same
`queryTickets` path used by the ticket list, checks 25-row pages and totals, and
checks that the second company's query returns only its 30 records, then runs 20 concurrent first-page queries and reports their combined wall time.

The result below is a local smoke measurement, not a production capacity claim.
It includes a PostgreSQL count query on each page and does not represent a
hosted Neander deployment, concurrent users, network latency, or large-tenant
load. Runtime was Node 24.22.3 and PostgreSQL 17.12 ran locally on macOS;
device model, CPU, and storage profile were not recorded.

## Earlier single-request timings (200-person dataset)

| Query | Rows returned | Dataset total | Time |
| --- | ---: | ---: | ---: |
| Primary company, page 1, 25 rows | 25 | 900 | 17.20 ms |
| Primary company, page 2, 25 rows | 25 | 900 | 2.82 ms |
| Primary company, page 10, 25 rows | 25 | 900 | 2.27 ms |
| Primary company, page 20, 25 rows | 25 | 900 | 1.99 ms |
| Second company, page 1, 25 rows | 25 | 30 | 1.71 ms |

The values above came from one run on 2026-11-24 using the earlier 200-person dataset and a disposable, freshly migrated database. The script
requires an explicit opt-in and refuses production mode. It prints a scoped
cleanup command for its generated run ID.

```sh
NODE24="$(mise where node@24.22.3)/bin/node"
RELAY_ALLOW_PERF_SEED=1 DATABASE_URL=postgres://... timeout 900 "$NODE24" scripts/seed-performance.mjs
RELAY_ALLOW_PERF_SEED=1 DATABASE_URL=postgres://... timeout 900 "$NODE24" scripts/seed-performance.mjs --cleanup=<run-id>
```


## Current 300-person dataset measurements

A fresh local run on 2026-11-24 seeded 300 users, 1,400 primary-company tickets, 30 second-company tickets, 300 assets, 300 catalog requests, and 300 asset-history rows. Twenty concurrent first-page requests completed in 26.04 ms wall time. Single-query observations from that same run were:

| Query | Rows returned | Dataset total | Time |
| --- | ---: | ---: | ---: |
| Primary company, page 1, 25 rows | 25 | 1,400 | 16.80 ms |
| Primary company, page 2, 25 rows | 25 | 1,400 | 3.02 ms |
| Primary company, page 10, 25 rows | 25 | 1,400 | 2.85 ms |
| Primary company, page 20, 25 rows | 25 | 1,400 | 2.44 ms |
| Second company, page 1, 25 rows | 25 | 30 | 1.97 ms |
| Primary company, 20 concurrent page-1 requests | 500 total rows | 1,400 each | 26.04 ms wall time |

The run used the disposable database `relay_final_review_draft_20261124`; generated data was cleaned after measurement. These values are local smoke measurements, not hosted capacity guarantees.
