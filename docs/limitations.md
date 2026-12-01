# Limitations and verification

- Template registration publishes reusable source/image metadata, not a shared running demo. User projects deploy through normal Publish.
- Outbound mail requires owner credentials and a verified sender. Inbound routing requires a verified provider/forwarder and supports plain text, without inbound attachments.
- Neander Identity Platform owns password verification in hosted Relay. Local PostgreSQL owns Relay identity IDs and permissions. Earlier and seeded accounts enroll once with their current password. Missing or partial hosted identity configuration stops credential operations. The official Auth emulator verifies tenant boundaries and the Relay migration. Live hosted provisioning and sign-in remain unverified.
- Relay threads replies by the stored outbound Message-ID and retries repeatable sends with the current provider's idempotency key. The current managed SES binding is outbound-only and SES assigns its own Message-ID. Native email still needs a scoped inbound route and a way to correlate provider-issued message IDs and uncertain delivery events before replacing the existing transport.
- The Compose recipe declares Neander scheduling for recurring job ticks. The scheduler and callback are covered with isolated protocol fixtures. Hosted scheduling and actual mail delivery require checks in a provisioned project.
- Local browser and mail endpoint checks do not certify live provider roundtrips, physical phones or every original delivery scope row.
- Backups and administrator recovery need stable configured keys and an operator-owned retention/runbook. Keep existing live projects and credentials separate from fictional fixtures.
