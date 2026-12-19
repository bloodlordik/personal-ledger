import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { createApp } from './app.js';
import * as schema from './db/schema.js';

const currentDir = dirname(fileURLToPath(import.meta.url));
const migrationsFolder = resolve(currentDir, '../migrations');
const dbPath = resolve(process.env.DATABASE_PATH ?? './data/ledger.db');
const port = Number(process.env.PORT ?? '3000');
const jwtSecret = process.env.JWT_SECRET ?? 'dev-secret-change-me';

mkdirSync(dirname(dbPath), { recursive: true });

const sqlite = new Database(dbPath);
sqlite.pragma('journal_mode = WAL');
sqlite.pragma('foreign_keys = ON');

const db = drizzle(sqlite, { schema });
migrate(db, { migrationsFolder });

const app = createApp(db, { jwtSecret });

const server = serve(
  {
    fetch: app.fetch,
    port,
  },
  (info) => {
    console.log(`Personal Ledger listening on http://localhost:${info.port}`);
  },
);

const shutdown = () => {
  server.close(() => {
    sqlite.close();
    process.exit(0);
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
