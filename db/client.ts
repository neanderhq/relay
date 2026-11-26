import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as schema from './schema.ts';

type Database = ReturnType<typeof drizzle<typeof schema>>;
export type DatabaseExecutor = Pick<Database, 'select' | 'insert' | 'update' | 'delete'>;

let client: ReturnType<typeof postgres> | undefined;
let database: Database | undefined;

export function getSql() {
  if (!client) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString && process.env.NODE_ENV === 'production') throw new Error('DATABASE_URL is required in production');
    client = postgres(connectionString || 'postgres://relay:relay@127.0.0.1:5432/relay', { max: 10, prepare: false });
  }
  return client;
}

export function getDb() {
  if (!database) database = drizzle(getSql(), { schema });
  return database;
}
