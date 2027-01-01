# Neander IT Service Desk

Neander IT Service Desk is an open-source IT service-desk application for employee requests, incident queues, approvals, assets and shared knowledge. It has its own branding and implementation.

![Neander IT Service Desk workspace](.neander/thumbnail.png)

## Use with Neander

Neander IT Service Desk is a reusable [Neander](https://neander.ai) template. Selecting it seeds an ordinary project from a pinned source revision with fresh Git history. Normal Publish uses a verified application image and runs PostgreSQL migrations. Choose **Create an account** on the sign-in page and request a verification link at the email address you published with in Neander. Use the link to create your company and administrator. The separately seeded fictional workspace remains available for evaluation. Continue by prompting Neander to edit your project, then republish normally.

Neander provisions a Google Identity Platform tenant for Neander IT Service Desk. It verifies passwords and binds sign-in to that tenant. Neander IT Service Desk keeps each existing user ID, company membership, role and session. Seeded and earlier local accounts prove their existing password once to enroll. After enrollment, their local hash is cleared. The app still owns invitation and recovery links and permissions.

This public repository contains the app, publishing recipe, sample data and credential-free CI. Neander's private publisher verifies committed source, scans the built image and registers completed releases. Images are stored in Artifact Registry and release metadata/gallery assets in Cloud Storage; source remains on GitHub. No provider account or live company data is included.

## Run locally

Install [mise](https://mise.jdx.dev), Docker and PostgreSQL client tools. Node **24.22.3** and pnpm **11.18.0** are pinned.

```sh
mise trust
mise install
mise exec -- pnpm install --frozen-lockfile --ignore-scripts
docker compose -f .neander/compose.local.yaml up -d postgres
cp .env.example .env.local
```

Set independent stable random values of at least 32 characters for `RELAY_QUEUE_SECRET`, `RELAY_BACKUP_SIGNING_KEY`, `RELAY_RECOVERY_SECRET`, `JOB_TICK_SECRET` and `DEMO_PASSWORD` in ignored `.env.local`. Generate each with `node -p "require('crypto').randomBytes(32).toString('hex')"`. Never commit them. The queue key encrypts private mail links and keeps interrupted identity enrollment retryable. Keep it stable.

```sh
DATABASE_URL=postgresql://relay:relay_local_only@127.0.0.1:18945/relay mise exec -- pnpm db:migrate
mise exec -- pnpm db:seed:template
mise exec -- pnpm dev
```

Open [localhost:3000](http://localhost:3000). Sign in using your generated `DEMO_PASSWORD` and the reserved fictional account `admin@relay.test`. Other demo accounts are `manager`, `technician`, `approver`, `jordan` and `alex` at `relay.test`. Juniper Studio includes six realistic tickets, equipment, knowledge and a pending laptop request. Re-running the seed preserves edits and password hashes. It never runs inside an ordinary HTTP request.

To exercise first-company setup locally, run the integration tests with a disposable database and the managed auth emulator started by the test runner. The large performance seed is separate and unnecessary for normal template use.

## Checks

The app runs with Node/PostgreSQL. Repository policy checks additionally use Python 3.12 and a public pinned YAML parser:

```sh
python3.12 -m venv .venv
.venv/bin/python -m pip install PyYAML==6.0.3
export PATH="$PWD/.venv/bin:$PATH"
NEANDER_TEMPLATE_TEST_DATABASE_URL=postgresql://relay:relay_local_only@127.0.0.1:18945/relay mise exec -- pnpm verify
```

`pnpm test` creates and removes its own uniquely named local test database and runs all unit and database integration suites, including the existing mobile setup/login checks. It installs pinned Chromium for browser coverage. Never point tests at a live app database. Public CI also audits the complete lockfile, runs extended CodeQL and scans/verifies the actual production image.

`.neander/compose.yaml` owns normal Publish requirements. `.neander/template.yaml` owns catalog metadata, gallery paths and seed/verification commands. See [testing](docs/testing.md), [limitations](docs/limitations.md), [recovery](docs/recovery.md) and [security](SECURITY.md).

## Email and background work

Neander supplies the managed email API and a published inbox address. Neander IT Service Desk’s administrator can see the address on the home page. Active company members can email plain-text requests to that address and reply to public ticket notifications. Attachments are handled in Neander IT Service Desk. Preview supports outbound receipts and app replies.

Neander IT Service Desk stores a stable send key and the request it submitted. A queued receipt records the platform job. An accepted receipt records SES acceptance. An uncertain result can resolve later. Neander may submit an uncertain email once more, so a recipient can see two copies. Historical attempts with an unknown outcome require reconciliation under their original provider evidence.

To confirm an unsent staff message queued before recipient IDs were recorded, submit its original `idempotencyKey`, `subject`, `body`, and `ticketId` if present to `POST /api/mail/outbound?companyId=…`. Include `reauthorizeLegacy: true` and the `userId` of the active company member you have verified should receive that message. Neander IT Service Desk requires the saved address to match the selected account and applies the usual staff and ticket access checks. If the original details match, Neander IT Service Desk requeues the original job when no submission was recorded or when the attempt history shows only definite request-format rejections. A retry keeps the original send key and any frozen request.

Neander supplies the recurring schedule. Neander IT Service Desk registers a one-minute tick that checks delivery receipts, reads the published inbox, and runs its existing SLA and asset work. An inbox scan checkpoints progress across ticks and starts a new sweep at the end.

## License

[MIT](LICENSE). Third-party packages retain their licenses. Starter provenance is recorded in [docs/starter-provenance.json](docs/starter-provenance.json).

### Gallery replay

After the locked dependency install and Playwright Chromium setup, run
`pnpm gallery` with Docker available. The command builds the app and starts
a disposable PostgreSQL container bound to loopback. It signs in with a
generated password for a fictional administrator and writes the overview,
tickets, assets and knowledge views into `.neander/screenshots` in manifest
order. The production check compares two builds and uploads the four PNGs
as the `relay-gallery` artifact. Review those files before release.
