# Limitations and verification

- Template registration publishes reusable source/image metadata, not a shared running demo. User projects deploy through normal Publish.
- Outbound mail requires owner credentials and a verified sender. Inbound routing requires a verified provider/forwarder and supports plain text, without inbound attachments.
- The Compose recipe declares Neander scheduling for recurring job ticks. The scheduler and callback are covered with isolated protocol fixtures. Hosted scheduling and actual mail delivery require checks in a provisioned project.
- Local browser and mail endpoint checks do not certify live provider roundtrips, physical phones or every original delivery scope row.
- Backups and administrator recovery need stable configured keys and an operator-owned retention/runbook. Keep existing live projects and credentials separate from fictional fixtures.
