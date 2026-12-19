import { afterEach, describe, expect, it } from 'vitest';
import type { Profile } from '../src/db/schema.js';
import { uuidv7 } from '../src/lib/id.js';
import type { SyncPullResult, SyncPushResult } from '../src/services/sync.service.js';
import { createTestContext } from './helpers/test-db.js';

describe('Delta Sync (Pull & Push)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  it('pulls only profile changes after since timestamp including soft-deleted records', async () => {
    const ctx = createTestContext();
    cleanups.push(ctx.close);
    const auth = await ctx.makeAuthHeader();

    const p1Res = await ctx.app.request('/v1/profiles', {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Profile 1' }),
    });
    const { data: p1 } = (await p1Res.json()) as { data: Profile };

    const p2Res = await ctx.app.request('/v1/profiles', {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Profile 2' }),
    });
    const { data: p2 } = (await p2Res.json()) as { data: Profile };

    const acc1Id = uuidv7(1000);
    const acc1NewId = uuidv7(2000);
    const acc2Id = uuidv7(2500);
    const cat1Id = uuidv7(1500);

    // Push into Profile 1
    const push1 = await ctx.app.request('/v1/sync/push', {
      method: 'POST',
      headers: {
        Authorization: auth,
        'X-Profile-Id': p1.id,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        accounts: [
          {
            id: acc1Id,
            name: 'Old Account',
            currency: 'RUB',
            type: 'card',
            initial_balance: 0,
            updated_at: 1000,
          },
          {
            id: acc1NewId,
            name: 'Deleted Account',
            currency: 'RUB',
            type: 'cash',
            initial_balance: 0,
            updated_at: 2000,
            deleted_at: 2000,
          },
        ],
        categories: [
          {
            id: cat1Id,
            name: 'Groceries',
            type: 'expense',
            updated_at: 1800,
          },
        ],
      }),
    });
    expect(push1.status).toBe(200);

    // Push into Profile 2 (should never leak into Profile 1 pull)
    const push2 = await ctx.app.request('/v1/sync/push', {
      method: 'POST',
      headers: {
        Authorization: auth,
        'X-Profile-Id': p2.id,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        accounts: [
          {
            id: acc2Id,
            name: 'Profile 2 Secret Account',
            currency: 'USD',
            type: 'savings',
            initial_balance: 999999,
            updated_at: 2500,
          },
        ],
      }),
    });
    expect(push2.status).toBe(200);

    // Pull Profile 1 since T1 = 1500
    const pullRes = await ctx.app.request('/v1/sync?since=1500', {
      headers: { Authorization: auth, 'X-Profile-Id': p1.id },
    });
    expect(pullRes.status).toBe(200);
    const pulled = (await pullRes.json()) as SyncPullResult;

    expect(pulled.profile_id).toBe(p1.id);
    expect(pulled.accounts.map((a) => a.id)).toEqual([acc1NewId]);
    expect(pulled.accounts[0].deleted_at).toBe(2000);
    expect(pulled.categories.map((c) => c.id)).toEqual([cat1Id]);
    expect(pulled.accounts.some((a) => a.id === acc2Id)).toBe(false);
  });

  it('handles push idempotency and Last-Write-Wins conflict resolution', async () => {
    const ctx = createTestContext();
    cleanups.push(ctx.close);
    const auth = await ctx.makeAuthHeader();

    const pRes = await ctx.app.request('/v1/profiles', {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Sync Profile' }),
    });
    const { data: profile } = (await pRes.json()) as { data: Profile };

    const headers = {
      Authorization: auth,
      'X-Profile-Id': profile.id,
      'Content-Type': 'application/json',
    };

    const accId = uuidv7(1000);
    const catId = uuidv7(1000);
    const txId = uuidv7(2000);
    const budgetId = uuidv7(2000);

    // Initial push
    const firstPush = await ctx.app.request('/v1/sync/push', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        accounts: [
          {
            id: accId,
            name: 'Initial Card',
            currency: 'RUB',
            type: 'card',
            initial_balance: 0,
            updated_at: 2000,
          },
        ],
        categories: [
          {
            id: catId,
            name: 'Food',
            type: 'expense',
            updated_at: 2000,
          },
        ],
        budgets: [
          {
            id: budgetId,
            category_id: catId,
            month: '2026-12',
            limit_amount: 500000,
            updated_at: 2000,
          },
        ],
        transactions: [
          {
            id: txId,
            idempotency_key: 'sync-tx-1',
            type: 'expense',
            amount: 12000,
            currency: 'RUB',
            account_id: accId,
            category_id: catId,
            note: 'v1',
            occurred_at: 2000,
            updated_at: 2000,
          },
        ],
      }),
    });
    expect(firstPush.status).toBe(200);
    const firstResult = (await firstPush.json()) as SyncPushResult;
    expect(firstResult.applied).toEqual({
      accounts: 1,
      categories: 1,
      budgets: 1,
      transactions: 1,
    });

    // Duplicate push with different tx id but same idempotency_key and stale updated_at -> skipped
    const stalePush = await ctx.app.request('/v1/sync/push', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        transactions: [
          {
            id: uuidv7(1500),
            idempotency_key: 'sync-tx-1',
            type: 'expense',
            amount: 99999,
            currency: 'RUB',
            account_id: accId,
            category_id: catId,
            note: 'stale',
            occurred_at: 1500,
            updated_at: 1500,
          },
        ],
      }),
    });
    expect(stalePush.status).toBe(200);
    const staleResult = (await stalePush.json()) as SyncPushResult;
    expect(staleResult.skipped.transactions).toBe(1);
    expect(staleResult.applied.transactions).toBe(0);

    // Fresher updated_at wins
    const freshPush = await ctx.app.request('/v1/sync/push', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        transactions: [
          {
            id: txId,
            idempotency_key: 'sync-tx-1',
            type: 'expense',
            amount: 15000,
            currency: 'RUB',
            account_id: accId,
            category_id: catId,
            note: 'v2-fresh',
            occurred_at: 2000,
            updated_at: 3000,
          },
        ],
      }),
    });
    expect(freshPush.status).toBe(200);
    const freshResult = (await freshPush.json()) as SyncPushResult;
    expect(freshResult.applied.transactions).toBe(1);

    // Verify final state has exactly 1 transaction with v2 values
    const pullRes = await ctx.app.request('/v1/sync?since=0', {
      headers: { Authorization: auth, 'X-Profile-Id': profile.id },
    });
    const pulled = (await pullRes.json()) as SyncPullResult;
    expect(pulled.transactions).toHaveLength(1);
    expect(pulled.transactions[0].amount).toBe(15000);
    expect(pulled.transactions[0].note).toBe('v2-fresh');
    expect(pulled.budgets).toHaveLength(1);
  });
});
