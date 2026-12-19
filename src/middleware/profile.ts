import { and, eq, isNull } from 'drizzle-orm';
import type { MiddlewareHandler } from 'hono';
import { profiles } from '../db/schema.js';
import type { AppDatabase, AppEnv } from '../db/types.js';

export function profileContext(db: AppDatabase): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const profileId = c.req.header('X-Profile-Id')?.trim();
    if (!profileId) {
      return c.json({ error: 'Missing X-Profile-Id header' }, 400);
    }

    const rows = await db
      .select({ id: profiles.id })
      .from(profiles)
      .where(and(eq(profiles.id, profileId), isNull(profiles.deleted_at)))
      .limit(1);

    if (rows.length === 0) {
      return c.json({ error: 'Profile not found' }, 404);
    }

    c.set('profileId', profileId);
    await next();
  };
}
