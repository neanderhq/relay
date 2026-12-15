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

The current source administrator who restores a backup gets administrator access
to the recovered company. Other people keep automatic access only if their
account and source membership are active, their snapshot membership was active,
and their role is unchanged. Directory assignments carry forward when they match
the current source membership. Relay records the snapshot memberships in the
restore audit and clears ineligible assignees from tickets that can still be
worked or reopened. The ticket's audit history records the previous assignee.

To grant access explicitly, use `PATCH /api/people/{userId}?companyId={restoredCompanyId}`
with the restored administrator's session and a JSON body containing `active: true`
and the chosen `role`. Set the restored company's owner email in recovery settings
if it needs break-glass recovery.

Company backup manifests and checksums can be created and verified by the
recovery service, and ticket archive records can be restored. These checks do
not replace a tested PostgreSQL backup, durable attachment storage, encryption
key recovery, or a scheduled restore drill. Those infrastructure procedures
must be configured and tested by the hosting operator before production recovery
is considered complete.
