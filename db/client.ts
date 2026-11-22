import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as schema from './schema.ts';

const connectionString = process.env.DATABASE_URL;
if (!connectionString && process.env.NODE_ENV === 'production') throw new Error('DATABASE_URL is required in production');

export const sql = postgres(connectionString || 'postgres://relay:relay@127.0.0.1:5432/relay', { max: 10, prepare: false });
export const db = drizzle(sql, { schema });
