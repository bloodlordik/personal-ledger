import { afterEach, describe, expect, it } from 'vitest';
import type { Account, Category, Profile, Transaction } from '../src/db/schema.js';
import { createTestContext } from './helpers/test-db.js';

describe('Profiles & Isolation', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  it('creates, lists, updates, and soft-deletes independent profiles', async () => {
    const ctx = createTestContext();
    cleanups.push(ctx.close);
    const auth = await ctx.makeAuthHeader();

    // Create "Личные"
    const res1 = await ctx.app.request('/v1/profiles', {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Личные', default_currency: 'RUB', description: 'Personal' }),
    });
    expect(res1.status).toBe(201);
    const { data: personal } = (await res1.json()) as { data: Profile };
    expect(personal.name).toBe('Личные');

    // Create "Проект А"
    const res2 = await ctx.app.request('/v1/profiles', {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Проект А', default_currency: 'USD' }),
    });
    expect(res2.status).toBe(201);
    const { data: projectA } = (await res2.json()) as { data: Profile };
    expect(projectA.name).toBe('Проект А');

    // List active profiles
    const listRes = await ctx.app.request('/v1/profiles', {
      headers: { Authorization: auth },
    });
    expect(listRes.status).toBe(200);
    const { data: list } = (await listRes.json()) as { data: Profile[] };
    expect(list).toHaveLength(2);

    // Update profile
    const patchRes = await ctx.app.request(`/v1/profiles/${projectA.id}`, {
      method: 'PATCH',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Проект Альфа' }),
    });
    expect(patchRes.status).toBe(200);
    const { data: updated } = (await patchRes.json()) as { data: Profile };
    expect(updated.name).toBe('Проект Альфа');

    // Soft-delete profile
    const delRes = await ctx.app.request(`/v1/profiles/${projectA.id}`, {
      method: 'DELETE',
      headers: { Authorization: auth },
    });
    expect(delRes.status).toBe(200);
    const { data: deleted } = (await delRes.json()) as { data: Profile };
    expect(deleted.deleted_at).not.toBeNull();

    // Only active profile remains in list
    const listAfter = await ctx.app.request('/v1/profiles', {
      headers: { Authorization: auth },
    });
    const { data: activeList } = (await listAfter.json()) as { data: Profile[] };
    expect(activeList).toHaveLength(1);
    expect(activeList[0].id).toBe(personal.id);

    // Deleted X-Profile-Id -> 404
    const deletedCtxRes = await ctx.app.request('/v1/accounts', {
      headers: { Authorization: auth, 'X-Profile-Id': projectA.id },
    });
    expect(deletedCtxRes.status).toBe(404);
  });

  it('returns 400 when X-Profile-Id is missing and 404 when nonexistent', async () => {
    const ctx = createTestContext();
    cleanups.push(ctx.close);
    const auth = await ctx.makeAuthHeader();

    const missingRes = await ctx.app.request('/v1/accounts', {
      headers: { Authorization: auth },
    });
    expect(missingRes.status).toBe(400);

    const unknownRes = await ctx.app.request('/v1/accounts', {
      headers: { Authorization: auth, 'X-Profile-Id': '00000000-0000-7000-8000-000000000000' },
    });
    expect(unknownRes.status).toBe(404);
  });

  it('strictly isolates accounts/transactions and blocks cross-profile references', async () => {
    const ctx = createTestContext();
    cleanups.push(ctx.close);
    const auth = await ctx.makeAuthHeader();

    const p1Res = await ctx.app.request('/v1/profiles', {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Личные' }),
    });
    const { data: personal } = (await p1Res.json()) as { data: Profile };

    const p2Res = await ctx.app.request('/v1/profiles', {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Проект А' }),
    });
    const { data: projectA } = (await p2Res.json()) as { data: Profile };

    // Create account & category in Personal
    const accPersonalRes = await ctx.app.request('/v1/accounts', {
      method: 'POST',
      headers: {
        Authorization: auth,
        'X-Profile-Id': personal.id,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Personal Card', type: 'card', currency: 'RUB' }),
    });
    const { data: accPersonal } = (await accPersonalRes.json()) as { data: Account };

    const catPersonalRes = await ctx.app.request('/v1/categories', {
      method: 'POST',
      headers: {
        Authorization: auth,
        'X-Profile-Id': personal.id,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Food', type: 'expense' }),
    });
    const { data: catPersonal } = (await catPersonalRes.json()) as { data: Category };

    // Create account & transaction in Project A
    const accProjectRes = await ctx.app.request('/v1/accounts', {
      method: 'POST',
      headers: {
        Authorization: auth,
        'X-Profile-Id': projectA.id,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Project A Account', type: 'card', currency: 'RUB' }),
    });
    const { data: accProject } = (await accProjectRes.json()) as { data: Account };

    const txProjectRes = await ctx.app.request('/v1/transactions', {
      method: 'POST',
      headers: {
        Authorization: auth,
        'X-Profile-Id': projectA.id,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        type: 'expense',
        amount: 50000,
        currency: 'RUB',
        account_id: accProject.id,
        merchant: 'Cloud Vendor',
      }),
    });
    expect(txProjectRes.status).toBe(201);

    // Personal cannot see Project A accounts or transactions
    const personalAccountsRes = await ctx.app.request('/v1/accounts', {
      headers: { Authorization: auth, 'X-Profile-Id': personal.id },
    });
    const { data: personalAccounts } = (await personalAccountsRes.json()) as { data: Account[] };
    expect(personalAccounts.map((a) => a.id)).toEqual([accPersonal.id]);

    const personalTxRes = await ctx.app.request('/v1/transactions', {
      headers: { Authorization: auth, 'X-Profile-Id': personal.id },
    });
    const { data: personalTxs } = (await personalTxRes.json()) as { data: Transaction[] };
    expect(personalTxs).toHaveLength(0);

    // Cross-profile account_id rejected with 400
    const crossAccRes = await ctx.app.request('/v1/transactions', {
      method: 'POST',
      headers: {
        Authorization: auth,
        'X-Profile-Id': projectA.id,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        type: 'expense',
        amount: 1000,
        currency: 'RUB',
        account_id: accPersonal.id,
      }),
    });
    expect(crossAccRes.status).toBe(400);

    // Cross-profile category_id rejected with 400
    const crossCatRes = await ctx.app.request('/v1/transactions', {
      method: 'POST',
      headers: {
        Authorization: auth,
        'X-Profile-Id': projectA.id,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        type: 'expense',
        amount: 1000,
        currency: 'RUB',
        account_id: accProject.id,
        category_id: catPersonal.id,
      }),
    });
    expect(crossCatRes.status).toBe(400);
  });
});
