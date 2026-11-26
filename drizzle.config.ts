import { defineConfig } from 'drizzle-kit';

export default defineConfig({ schema: './db/schema.ts', out: './drizzle', dialect: 'postgresql', dbCredentials: { url: process.env.DATABASE_URL || 'postgres://relay:relay@127.0.0.1:5432/relay' } });
