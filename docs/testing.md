# Verification coverage

| Check | What it establishes |
| --- | --- |
| TypeScript and ESLint | Framework code/type/style checks |
| Health unit test | Public JSON health contract without credentials |
| Relay core/API tests | Durable auth/session state, idempotent tickets, authorization and provider-blocked backups |
| Repository operator tests | Private creation payload; required checks/reviews; publication rejection for changed SHA, absent acceptance or a newer failed CI attempt |
| Production image test | Real Docker build, non-root entrypoint literal values, HTTP health/404/static assets, rendered shell, container restart and390px overflow smoke |

The core/API tests exercise authentication, persistence, idempotent ticket creation,
company-scoped access and explicit provider blocking. Browser artifacts are synthetic
workflow captures; managed-provider email, backup, storage and scheduler round trips
remain blocked until their environment connections are configured.

CI uses Linux/amd64 GitHub-hosted runners and read-only repository permissions.
No private publisher, cloud credentials or real email/service accounts are used.
Local container tests prove local behavior; CI validates native Linux/amd64.
Neither proves managed Neon, Cloud Run or the desktop Neander Publish workflow.
