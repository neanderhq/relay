ALTER TABLE delivery_jobs ADD COLUMN outbound_message_id text;--> statement-breakpoint
ALTER TABLE delivery_jobs ADD COLUMN ticket_id uuid REFERENCES tickets(id) ON DELETE SET NULL;--> statement-breakpoint
CREATE INDEX delivery_jobs_outbound_message_idx ON delivery_jobs(company_id, outbound_message_id);
