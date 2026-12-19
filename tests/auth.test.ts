import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppEnv } from '../src/db/types.js';
import { apiKeyAuth } from '../src/middleware/auth.js';
import { createProfile } from '../src/services/profile.service.js';
import { createTestContext } from './helpers/test-db.js';

describe('Authentication & Authorization', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  it('accepts valid HS256 JWT and rejects missing, expired, or invalid-signature tokens', async () => {
    const ctx = createTestContext();
    cleanups.push(ctx.close);

    // Public health endpoint requires no auth
    const healthRes = await ctx.app.request('/health');
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as { status: string; time: number };
    expect(healthBody.status).toBe('ok');
    expect(typeof healthBody.time).toBe('number');

    // Missing header -> 401
    const missingRes = await ctx.app.request('/v1/profiles');
    expect(missingRes.status).toBe(401);

    // Valid token -> 200
    const validAuth = await ctx.makeAuthHeader({ sub: 'alice' });
    const okRes = await ctx.app.request('/v1/profiles', {
      headers: { Authorization: validAuth },
    });
    expect(okRes.status).toBe(200);

    // Expired token -> 401
    const expiredAuth = await ctx.makeAuthHeader(
      { sub: 'alice', exp: Math.floor(Date.now() / 1000) - 60 },
    );
    const expiredRes = await ctx.app.request('/v1/profiles', {
      headers: { Authorization: expiredAuth },
    });
    expect(expiredRes.status).toBe(401);

    // Wrong signature -> 401
    const badSigAuth = await ctx.makeAuthHeader(
      { sub: 'alice' },
      { secret: 'completely-different-secret' },
    );
    const badSigRes = await ctx.app.request('/v1/profiles', {
      headers: { Authorization: badSigAuth },
    });
    expect(badSigRes.status).toBe(401);
  });

  it('validates API key by SHA-256 hash and populates scopes and boundProfileId', async () => {
    const ctx = createTestContext();
    cleanups.push(ctx.close);

    const profile = await createProfile(ctx.db, { name: 'Проект А' });
    const { rawKey } = await ctx.createApiKey({
      name: 'Agent Key',
      scopes: ['read:reports'],
      profileId: profile.id,
    });

    const probe = new Hono<AppEnv>();
    probe.use('/read', apiKeyAuth(ctx.db, 'read:reports'));
    probe.get('/read', (c) =>
      c.json({
        apiKeyId: c.get('apiKeyId'),
        scopes: c.get('apiKeyScopes'),
        boundProfileId: c.get('boundProfileId'),
      }),
    );

    const res = await probe.request('/read', {
      headers: { Authorization: `Bearer ${rawKey}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      apiKeyId: string;
      scopes: string[];
      boundProfileId: string | null;
    };
    expect(body.apiKeyId).toBeTruthy();
    expect(body.scopes).toEqual(['read:reports']);
    expect(body.boundProfileId).toBe(profile.id);
  });

  it('rejects invalid API key with 401 and missing required scope with 403', async () => {
    const ctx = createTestContext();
    cleanups.push(ctx.close);

    const { rawKey } = await ctx.createApiKey({
      name: 'Read Only Key',
      scopes: ['read:reports'],
      profileId: null,
    });

    const probe = new Hono<AppEnv>();
    probe.use('/write', apiKeyAuth(ctx.db, 'write:transactions'));
    probe.post('/write', (c) => c.json({ ok: true }));

    // Invalid key -> 401
    const invalidRes = await probe.request('/write', {
      method: 'POST',
      headers: { Authorization: 'Bearer ldg_nonexistent_key' },
    });
    expect(invalidRes.status).toBe(401);

    // Valid key missing scope -> 403
    const forbiddenRes = await probe.request('/write', {
      method: 'POST',
      headers: { Authorization: `Bearer ${rawKey}` },
    });
    expect(forbiddenRes.status).toBe(403);
  });
});
