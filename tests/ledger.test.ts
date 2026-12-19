import { afterEach, describe, expect, it } from 'vitest';
import type { Account, Category, Profile, Transaction } from '../src/db/schema.js';
import { getAccountBalances } from '../src/services/report.service.js';
import { createTestContext } from './helpers/test-db.js';

describe('Ledger Operations', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  async function setupProfile(ctx: ReturnType<typeof createTestContext>) {
    const auth = await ctx.makeAuthHeader();
    const pRes = await ctx.app.request('/v1/profiles', {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Main Profile', default_currency: 'RUB' }),
    });
    const { data: profile } = (await pRes.json()) as { data: Profile };
    return { auth, profile };
  }

  it('validates amount and transfer rules strictly', async () => {
    const ctx = createTestContext();
    cleanups.push(ctx.close);
    const { auth, profile } = await setupProfile(ctx);

    const accRes = await ctx.app.request('/v1/accounts', {
      method: 'POST',
      headers: {
        Authorization: auth,
        'X-Profile-Id': profile.id,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Card', type: 'card', currency: 'RUB' }),
    });
    const { data: card } = (await accRes.json()) as { data: Account };

    const headers = {
      Authorization: auth,
      'X-Profile-Id': profile.id,
      'Content-Type': 'application/json',
    };

    // Zero amount -> 400
    const zeroRes = await ctx.app.request('/v1/transactions', {
      method: 'POST',
      headers,
      body: JSON.stringify({ type: 'expense', amount: 0, currency: 'RUB', account_id: card.id }),
    });
    expect(zeroRes.status).toBe(400);

    // Negative amount -> 400
    const negRes = await ctx.app.request('/v1/transactions', {
      method: 'POST',
      headers,
      body: JSON.stringify({ type: 'expense', amount: -500, currency: 'RUB', account_id: card.id }),
    });
    expect(negRes.status).toBe(400);

    // Fractional amount -> 400
    const fracRes = await ctx.app.request('/v1/transactions', {
      method: 'POST',
      headers,
      body: JSON.stringify({ type: 'expense', amount: 12.5, currency: 'RUB', account_id: card.id }),
    });
    expect(fracRes.status).toBe(400);

    // Transfer without to_account_id -> 400
    const transferRes = await ctx.app.request('/v1/transactions', {
      method: 'POST',
      headers,
      body: JSON.stringify({ type: 'transfer', amount: 1000, currency: 'RUB', account_id: card.id }),
    });
    expect(transferRes.status).toBe(400);
  });

  it('enforces idempotency_key deduplication per profile', async () => {
    const ctx = createTestContext();
    cleanups.push(ctx.close);
    const { auth, profile } = await setupProfile(ctx);

    const headers = {
      Authorization: auth,
      'X-Profile-Id': profile.id,
      'Content-Type': 'application/json',
    };

    const accRes = await ctx.app.request('/v1/accounts', {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Wallet', type: 'cash', currency: 'RUB' }),
    });
    const { data: wallet } = (await accRes.json()) as { data: Account };

    const body = JSON.stringify({
      idempotency_key: 'mobile-op-001',
      type: 'expense',
      amount: 25000,
      currency: 'RUB',
      account_id: wallet.id,
      merchant: 'Coffee Shop',
    });

    const first = await ctx.app.request('/v1/transactions', { method: 'POST', headers, body });
    expect(first.status).toBe(201);
    const firstJson = (await first.json()) as { data: Transaction; idempotent: boolean };
    expect(firstJson.idempotent).toBe(false);

    const second = await ctx.app.request('/v1/transactions', { method: 'POST', headers, body });
    expect(second.status).toBe(200);
    const secondJson = (await second.json()) as { data: Transaction; idempotent: boolean };
    expect(secondJson.idempotent).toBe(true);
    expect(secondJson.data.id).toBe(firstJson.data.id);

    const listRes = await ctx.app.request('/v1/transactions', {
      headers: { Authorization: auth, 'X-Profile-Id': profile.id },
    });
    const { data: list } = (await listRes.json()) as { data: Transaction[] };
    expect(list).toHaveLength(1);
  });

  it('calculates exact balances after income, expense, transfer, and soft delete', async () => {
    const ctx = createTestContext();
    cleanups.push(ctx.close);
    const { auth, profile } = await setupProfile(ctx);

    const headers = {
      Authorization: auth,
      'X-Profile-Id': profile.id,
      'Content-Type': 'application/json',
    };

    const cardRes = await ctx.app.request('/v1/accounts', {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Card', type: 'card', currency: 'RUB', initial_balance: 100000 }),
    });
    const { data: card } = (await cardRes.json()) as { data: Account };

    const savingsRes = await ctx.app.request('/v1/accounts', {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Savings', type: 'savings', currency: 'RUB', initial_balance: 50000 }),
    });
    const { data: savings } = (await savingsRes.json()) as { data: Account };

    const catRes = await ctx.app.request('/v1/categories', {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Salary', type: 'income' }),
    });
    const { data: salary } = (await catRes.json()) as { data: Category };

    // Income +200000 -> Card = 300000
    await ctx.app.request('/v1/transactions', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        type: 'income',
        amount: 200000,
        currency: 'RUB',
        account_id: card.id,
        category_id: salary.id,
      }),
    });

    // Expense -40000 -> Card = 260000
    await ctx.app.request('/v1/transactions', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        type: 'expense',
        amount: 40000,
        currency: 'RUB',
        account_id: card.id,
      }),
    });

    // Transfer 60000 from Card to Savings -> Card = 200000, Savings = 110000
    await ctx.app.request('/v1/transactions', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        type: 'transfer',
        amount: 60000,
        currency: 'RUB',
        account_id: card.id,
        to_account_id: savings.id,
      }),
    });

    // Expense -15000 that we will soft-delete
    const delTxRes = await ctx.app.request('/v1/transactions', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        type: 'expense',
        amount: 15000,
        currency: 'RUB',
        account_id: card.id,
      }),
    });
    const { data: delTx } = (await delTxRes.json()) as { data: Transaction };

    let balances = await getAccountBalances(ctx.db, profile.id);
    expect(balances.find((b) => b.account_id === card.id)?.balance).toBe(185000);
    expect(balances.find((b) => b.account_id === savings.id)?.balance).toBe(110000);

    // Soft-delete the 15000 expense -> Card back to 200000
    const deleteRes = await ctx.app.request(`/v1/transactions/${delTx.id}`, {
      method: 'DELETE',
      headers: { Authorization: auth, 'X-Profile-Id': profile.id },
    });
    expect(deleteRes.status).toBe(200);

    balances = await getAccountBalances(ctx.db, profile.id);
    expect(balances.find((b) => b.account_id === card.id)?.balance).toBe(200000);
    expect(balances.find((b) => b.account_id === savings.id)?.balance).toBe(110000);
  });
});
