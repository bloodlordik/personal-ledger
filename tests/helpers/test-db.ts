import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { createApp } from '../../src/app.js';
import * as schema from '../../src/db/schema.js';
import type { AppDatabase } from '../../src/db/types.js';
import { sha256Hex, signJwt } from '../../src/lib/crypto.js';
import { uuidv7 } from '../../src/lib/id.js';

const currentDir = dirname(fileURLToPath(import.meta.url));
const migrationsFolder = resolve(currentDir, '../../migrations');

export interface CreateApiKeyOptions {
  name: string;
  scopes: string[];
  profileId?: string | null;
  rawKey?: string;
}

export function createTestContext(jwtSecret = 'test-jwt-secret-key-for-unit-tests') {
  const sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');

  const db = drizzle(sqlite, { schema }) as unknown as AppDatabase;
  migrate(drizzle(sqlite, { schema }), { migrationsFolder });

  const app = createApp(db, { jwtSecret });

  async function makeAuthHeader(
    payload: Record<string, unknown> = { sub: 'user-1' },
    options?: { expiresInSec?: number; secret?: string },
  ): Promise<string> {
    const token = await signJwt(payload, options?.secret ?? jwtSecret, {
      expiresInSec: options?.expiresInSec ?? 3600,
    });
    return `Bearer ${token}`;
  }

  async function createApiKey(options: CreateApiKeyOptions): Promise<{ id: string; rawKey: string; keyHash: string }> {
    const rawKey = options.rawKey ?? `ldg_${uuidv7().replace(/-/g, '')}`;
    const keyHash = await sha256Hex(rawKey);
    const id = uuidv7();
    await db.insert(schema.apiKeys).values({
      id,
      name: options.name,
      key_hash: keyHash,
      profile_id: options.profileId ?? null,
      scopes: JSON.stringify(options.scopes),
      created_at: Date.now(),
      last_used_at: null,
    });
    return { id, rawKey, keyHash };
  }

  return {
    db,
    sqlite,
    app,
    jwtSecret,
    makeAuthHeader,
    createApiKey,
    close: () => sqlite.close(),
  };
}
