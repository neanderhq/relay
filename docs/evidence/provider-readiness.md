# Provider and Neander readiness

| Dependency | Required for | Current state | Cost/account action |
| --- | --- | --- | --- |
| Neander project connection | clone/import, preview, publish, hosted database | **Blocked**: no connected Neander tool or project credentials in this thread | Client must provide the existing project/account; no new paid plan or domain requested |
| SMTP/webhook sender | invitations, resets, outbound replies and reminders | **Blocked** unless `SMTP_URL` is configured | Use an approved sender/provider; confirm sender domain and fees before enabling |
| Inbound mailbox webhook | inbound ticket creation and authorized replies | **Blocked** unless `INBOUND_EMAIL_SECRET` is configured and mailbox routes to `/api/inbound/email` | Client controls mailbox/DNS; no mailbox was created |
| Off-host backup endpoint | verified recovery outside the app volume | **Blocked** unless `BACKUP_WEBHOOK_URL` is configured | Use approved storage; no storage account or paid service was created |
| Actual phone | published mobile acceptance evidence | **Blocked** without a published URL and device/session | Client supplies device/session; no phone data is collected locally |

