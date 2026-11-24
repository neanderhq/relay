# Access and recovery notes

## Recover an account password

An active user can request a password reset from the sign-in flow. The reset token
expires, is single-use, and changing the password revokes existing sessions. A
reset request does not reveal whether an email address belongs to an account.

The current repository queues the reset email but does not configure a mail
provider or background worker. A production operator must confirm queue delivery
before treating password recovery as available to users.

## Protect and recover company administrator access

Relay refuses to demote or deactivate the last active company admin. The company
should keep at least two active admins with separately controlled sign-in and
recovery email addresses. The integration test also checks that two simultaneous
admin demotions cannot remove both admins.

There is no self-service break-glass flow when every admin has lost account
access. In that situation, the repository owner must use the organization's
approved identity or database recovery process, verify the company and identity,
restore an authorized admin, and record the action outside the application. Do
not edit production rows or secrets without the repository owner's approval and
the hosting operator's recovery procedure.

## Draft retention

Deactivating an article author does not delete their knowledge drafts. Drafts
remain company-scoped and visible to IT staff; requesters continue to see only
published employee-visible articles. The application has no automatic draft
expiry or deletion workflow, so companies must follow their approved records
retention schedule and backup policy.

## Database and attachment recovery

Company backup manifests and checksums can be created and verified by the
recovery service, and ticket archive records can be restored. These checks do
not replace a tested PostgreSQL backup, durable attachment storage, encryption
key recovery, or a scheduled restore drill. Those infrastructure procedures
must be configured and tested by the hosting operator before production recovery
is considered complete.
