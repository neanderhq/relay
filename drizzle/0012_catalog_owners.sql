ALTER TABLE catalog_forms ADD COLUMN service_owner_id uuid REFERENCES users(id);
