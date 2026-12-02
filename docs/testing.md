# Verification

Run the README's standalone local setup. `pnpm test` runs all existing unit and database integration tests against an owned disposable PostgreSQL database, including the local identity and role regression suite. `pnpm verify` adds typecheck, lint, repository policy and build.

The empty-database browser test checks the setup action at normal entry, keyboard access, rendered Neander shadcn 1.0.0 Button and Input primitives, and the end of setup after the first company is saved. Relay retains its own visual tokens and scopes Tailwind utilities without applying a global reset to existing screens. The scheduling test uses the real AWS SDK with a disposable loopback endpoint and invokes the declared callback handler.

Run `RELAY_IDENTITY_TEST_EMULATOR_HOST=127.0.0.1:<port>` with the repository verification command after starting the official Firebase Auth emulator. The test creates and removes its own Postgres database and two emulated tenants. It checks fresh setup, scoped enrollment, reused account IDs in multiple companies, invitation replay, deactivation, one-use password recovery, administrator recovery, session revocation and the seeded first login. The hosted binding uses application default credentials and must be verified separately.

Public CI uses pinned Actions and read-only permissions. It runs the app suite, complete dependency audit/review, extended CodeQL, literal environment entrypoint checks and the actual runtime image's vulnerability/secret scan. The template smoke explicitly enables the local identity fixture on its loopback origin. It uses PostgreSQL, real HTTPS, seeded roles, tenant and Origin refusals, token callbacks, browser captures and edit/reseed/restart persistence.

Reports and runtime outputs stay outside committed source. No live company, provider or delivery account is used. Review `docs/limitations.md` before claiming external mail or scheduler behavior.
