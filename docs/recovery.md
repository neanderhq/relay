# Access and recovery notes

## Recover an account password

An active user can request a password reset from the sign-in flow. The reset token
expires, is single-use, and changing the password revokes existing sessions. A
reset request does not reveal whether an email address belongs to an account.

Relay queues reset email and `instrumentation.ts` starts the background worker. Delivery still requires a configured provider and successful provider acceptance; local queueing alone is not proof that a real email arrived.

## Protect and recover company administrator access

Relay refuses to demote or deactivate the last active company admin. The company
should keep at least two active admins with separately controlled sign-in and
recovery email addresses. The integration test also checks that two simultaneous
admin demotions cannot remove both admins.

A shared-secret break-glass endpoint can queue a one-time reset for the company owner email recorded in Relay. An active admin records that address once at `/api/recovery/owner`; the setup is audited. When all admins are locked out, an operator holding `RELAY_RECOVERY_SECRET` posts the company ID to `/api/auth/recovery/break-glass`. Relay invalidates prior reset tokens and sessions, restores the recorded owner’s admin membership, queues the expiring reset link, and audits the action. The route does not reveal whether a company or owner address exists. Configure and protect the recovery secret and mail provider before relying on this path. A local integration test covers locked-out admin recovery and single-use token replay.

## Draft retention

Deactivating an article author does not delete their knowledge drafts. Drafts
remain company-scoped and visible to IT staff; requesters continue to see only
published employee-visible articles. The application has no automatic draft
expiry or deletion workflow, so companies must follow their approved records
retention schedule and backup policy.

## Backups and attachment recovery

Company backup manifests and checksums can be created and verified by the
recovery service, and ticket archive records can be restored. These checks do
not replace a tested PostgreSQL backup, durable attachment storage, encryption
key recovery, or a scheduled restore drill. Those infrastructure procedures
must be configured and tested by the hosting operator before production recovery
is considered complete.

The downloaded company backup can include signed `manifest.warnings`. An
`unverified_owner_assignments` warning lists problem and change numbers whose
owner references could not be verified against the company. Those records
restore without an owner. Review the listed records and reassign owners after
restoring.

A signed company backup restores records into a separate company. The current
source administrator performing the restore has administrator access there.
Other accounts regain active membership only when the snapshot and source
agree on the account's active membership and role. When a grant needs to
change, an administrator can set the role and activate the membership through
`PATCH /api/people/{userId}` for the restored company. The restore audit keeps
the original membership records for review. Set a recovery owner separately
for the restored company if break-glass recovery is needed.

Catalog stages whose assignments cannot be verified against the source must be
reassigned before a decision. Use the catalog request's reassignment controls.
If restore cleared a stale form owner, configure an active service owner
before submitting new requests for that form or repairing its unassigned
service-owner stage.
