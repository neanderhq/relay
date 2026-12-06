import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.ts';

type Database = ReturnType<typeof drizzle<typeof schema>>;
export type DatabaseExecutor = Pick<Database, 'select' | 'insert' | 'update' | 'delete'>;
export type DatabaseTransaction = Parameters<Parameters<Database['transaction']>[0]>[0];

let pool: pg.Pool | undefined;
let database: Database | undefined;

export function getSql() {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString && process.env.NODE_ENV === 'production') throw new Error('DATABASE_URL is required in production');
    pool = new pg.Pool({ connectionString: connectionString || 'postgres://relay:relay@127.0.0.1:5432/relay', max: 10 });
  }
  return pool;
}

export function getDb() {
  if (!database) database = drizzle(getSql(), { schema });
  return database;
}
