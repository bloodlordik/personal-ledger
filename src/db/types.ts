import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import type * as schema from './schema.js';

export type AppDatabase = BaseSQLiteDatabase<'async' | 'sync', any, typeof schema>;

export type AppConfig = {
  jwtSecret: string;
};

export type AppVariables = {
  jwtPayload?: Record<string, unknown>;
  profileId?: string;
  apiKeyId?: string;
  apiKeyScopes?: string[];
  boundProfileId?: string | null;
};

export type AppEnv = {
  Variables: AppVariables;
};
