import { eq } from 'drizzle-orm';
import type { MiddlewareHandler } from 'hono';
import { apiKeys } from '../db/schema.js';
import type { AppDatabase, AppEnv } from '../db/types.js';
import { sha256Hex, verifyJwt } from '../lib/crypto.js';

function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) {
    return null;
  }
  const match = authorizationHeader.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : null;
}

export function jwtAuth(jwtSecret: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const token = extractBearerToken(c.req.header('Authorization'));
    if (!token) {
      return c.json({ error: 'Missing or invalid Authorization header' }, 401);
    }

    const payload = await verifyJwt(token, jwtSecret);
    if (!payload) {
      return c.json({ error: 'Invalid or expired token' }, 401);
    }

    c.set('jwtPayload', payload);
    await next();
  };
}

export function apiKeyAuth(db: AppDatabase, requiredScope?: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const rawKey = extractBearerToken(c.req.header('Authorization'));
    if (!rawKey) {
      return c.json({ error: 'Missing or invalid Authorization header' }, 401);
    }

    const keyHash = await sha256Hex(rawKey);
    const rows = await db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.key_hash, keyHash))
      .limit(1);

    const row = rows[0];
    if (!row) {
      return c.json({ error: 'Invalid API key' }, 401);
    }

    let scopes: string[];
    try {
      const parsed: unknown = JSON.parse(row.scopes);
      if (!Array.isArray(parsed) || !parsed.every((item): item is string => typeof item === 'string')) {
        return c.json({ error: 'Invalid API key scopes configuration' }, 401);
      }
      scopes = parsed;
    } catch {
      return c.json({ error: 'Invalid API key scopes configuration' }, 401);
    }

    if (requiredScope && !scopes.includes(requiredScope)) {
      return c.json({ error: `Missing required scope: ${requiredScope}` }, 403);
    }

    await db
      .update(apiKeys)
      .set({ last_used_at: Date.now() })
      .where(eq(apiKeys.id, row.id));

    c.set('apiKeyId', row.id);
    c.set('apiKeyScopes', scopes);
    c.set('boundProfileId', row.profile_id ?? null);
    await next();
  };
}
