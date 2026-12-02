# Limitations and verification

- Template registration publishes reusable source/image metadata, not a shared running demo. User projects deploy through normal Publish.
- Published Neander projects can opt in to a scoped inbox. Incoming mail is plain text, with the existing ticket field limits. Inbound attachments need the normal app upload path.
- Neander Identity Platform owns password verification in hosted Relay. Local PostgreSQL owns Relay identity IDs and permissions. Earlier and seeded accounts enroll once with their current password. Missing or partial hosted identity configuration stops credential operations. The official Auth emulator verifies tenant boundaries and the Relay migration. Live hosted provisioning and sign-in remain unverified.
- Relay verifies membership and ticket access independently of the sender domain’s DMARC verdict. Ticket aliases, known provider IDs, and original stored Message-IDs identify the thread.
- SES acceptance can arrive after an uncertain receipt. The platform may make one more submission after two minutes without confirmation, which can create two copies. Historical uncertain direct sends need reconciliation under their original evidence.
- The Compose recipe declares Neander scheduling for recurring job ticks. The scheduler and callback are covered with isolated protocol fixtures. Hosted scheduling and actual mail delivery require checks in a provisioned project.
- Local browser and mail endpoint checks do not certify live provider roundtrips, physical phones or every original delivery scope row.
- Backups and administrator recovery need stable configured keys and an operator-owned retention/runbook. Keep existing live projects and credentials separate from fictional fixtures.
