import { afterEach, describe, expect, it } from 'vitest';
import type { Profile } from '../src/db/schema.js';
import { createAccount, createCategory, createTransaction, softDeleteTransaction } from '../src/services/ledger.service.js';
import { createProfile } from '../src/services/profile.service.js';
import type { MonthlySummary } from '../src/services/report.service.js';
import { createTestContext } from './helpers/test-db.js';

interface JsonRpcResponse {
  jsonrpc: string;
  id: number | string;
  result?: {
    tools?: Array<{ name: string }>;
    content?: Array<{ type: string; text: string }>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

async function mcpRequest(
  app: ReturnType<typeof createTestContext>['app'],
  rawKey: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<JsonRpcResponse> {
  const res = await app.request('/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${rawKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params,
    }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as JsonRpcResponse;
}

describe('MCP Server', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  it('registers scoped tools for bound key and restricts reports to bound profile', async () => {
    const ctx = createTestContext();
    cleanups.push(ctx.close);

    const personal = await createProfile(ctx.db, { name: 'Личные' });
    const projectA = await createProfile(ctx.db, { name: 'Проект А' });

    const personalAcc = await createAccount(ctx.db, personal.id, {
      name: 'Personal Card',
      type: 'card',
      currency: 'RUB',
    });
    const projectAcc1 = await createAccount(ctx.db, projectA.id, {
      name: 'Project Main',
      type: 'card',
      currency: 'RUB',
    });
    const projectAcc2 = await createAccount(ctx.db, projectA.id, {
      name: 'Project Savings',
      type: 'savings',
      currency: 'RUB',
    });
    const projectCat = await createCategory(ctx.db, projectA.id, {
      name: 'Hosting',
      type: 'expense',
    });

    const dec2026 = Date.UTC(2026, 11, 10, 12, 0, 0);

    // Transaction in Personal (must NOT appear in Project A summary)
    await createTransaction(ctx.db, personal.id, {
      type: 'expense',
      amount: 999999,
      currency: 'RUB',
      account_id: personalAcc.id,
      occurred_at: dec2026,
    });

    // Valid income & expense in Project A
    await createTransaction(ctx.db, projectA.id, {
      type: 'income',
      amount: 500000,
      currency: 'RUB',
      account_id: projectAcc1.id,
      occurred_at: dec2026,
    });
    await createTransaction(ctx.db, projectA.id, {
      type: 'expense',
      amount: 120000,
      currency: 'RUB',
      account_id: projectAcc1.id,
      category_id: projectCat.id,
      merchant: 'Cloud',
      occurred_at: dec2026,
    });

    // Transfer in Project A (must be excluded from summary)
    await createTransaction(ctx.db, projectA.id, {
      type: 'transfer',
      amount: 80000,
      currency: 'RUB',
      account_id: projectAcc1.id,
      to_account_id: projectAcc2.id,
      occurred_at: dec2026,
    });

    // Soft-deleted expense in Project A (must be excluded from summary)
    const { transaction: deletedTx } = await createTransaction(ctx.db, projectA.id, {
      type: 'expense',
      amount: 77777,
      currency: 'RUB',
      account_id: projectAcc1.id,
      occurred_at: dec2026,
    });
    await softDeleteTransaction(ctx.db, projectA.id, deletedTx.id);

    const { rawKey } = await ctx.createApiKey({
      name: 'Project A Read-Only',
      scopes: ['read:reports'],
      profileId: projectA.id,
    });

    // tools/list must NOT include list_profiles or add_transaction
    const listRes = await mcpRequest(ctx.app, rawKey, 'tools/list');
    const toolNames = (listRes.result?.tools ?? []).map((t) => t.name);
    expect(toolNames).toContain('get_monthly_summary');
    expect(toolNames).toContain('get_account_balances');
    expect(toolNames).toContain('search_transactions');
    expect(toolNames).not.toContain('list_profiles');
    expect(toolNames).not.toContain('add_transaction');

    // get_monthly_summary returns ONLY Project A, excluding transfers & deleted tx
    const summaryRes = await mcpRequest(ctx.app, rawKey, 'tools/call', {
      name: 'get_monthly_summary',
      arguments: { month: '2026-12' },
    });
    expect(summaryRes.result?.isError).toBeFalsy();
    const summary = JSON.parse(summaryRes.result?.content?.[0]?.text ?? '{}') as MonthlySummary;
    expect(summary.profile_id).toBe(projectA.id);
    expect(summary.totals_by_currency).toEqual([
      {
        currency: 'RUB',
        income: 500000,
        expense: 120000,
        net: 380000,
      },
    ]);
    expect(summary.by_category).toHaveLength(2);
  });

  it('registers list_profiles and add_transaction for global key and writes to requested profile', async () => {
    const ctx = createTestContext();
    cleanups.push(ctx.close);

    const personal = await createProfile(ctx.db, { name: 'Личные' });
    const projectA = await createProfile(ctx.db, { name: 'Проект А' });

    const projectAcc = await createAccount(ctx.db, projectA.id, {
      name: 'Project Card',
      type: 'card',
      currency: 'RUB',
    });

    const { rawKey } = await ctx.createApiKey({
      name: 'Global Assistant',
      scopes: ['read:reports', 'write:transactions'],
      profileId: null,
    });

    // tools/list must include list_profiles and add_transaction
    const listRes = await mcpRequest(ctx.app, rawKey, 'tools/list');
    const toolNames = (listRes.result?.tools ?? []).map((t) => t.name);
    expect(toolNames).toContain('list_profiles');
    expect(toolNames).toContain('add_transaction');
    expect(toolNames).toContain('get_monthly_summary');
    expect(toolNames).toContain('get_account_balances');
    expect(toolNames).toContain('search_transactions');

    // list_profiles returns both active profiles
    const profilesCall = await mcpRequest(ctx.app, rawKey, 'tools/call', {
      name: 'list_profiles',
      arguments: {},
    });
    const profilesList = JSON.parse(profilesCall.result?.content?.[0]?.text ?? '[]') as Profile[];
    expect(profilesList.map((p) => p.id).sort()).toEqual([personal.id, projectA.id].sort());

    // add_transaction creates transaction in Project A
    const addCall = await mcpRequest(ctx.app, rawKey, 'tools/call', {
      name: 'add_transaction',
      arguments: {
        profile_id: projectA.id,
        type: 'expense',
        amount: 33000,
        currency: 'RUB',
        account_id: projectAcc.id,
        merchant: 'Domain Registrar',
        occurred_at: Date.UTC(2026, 11, 15),
      },
    });
    expect(addCall.result?.isError).toBeFalsy();

    // Verify it is visible in Project A and NOT in Personal
    const searchProject = await mcpRequest(ctx.app, rawKey, 'tools/call', {
      name: 'search_transactions',
      arguments: { profile_id: projectA.id, query: 'domain' },
    });
    const foundProject = JSON.parse(searchProject.result?.content?.[0]?.text ?? '[]') as Array<{ amount: number }>;
    expect(foundProject).toHaveLength(1);
    expect(foundProject[0].amount).toBe(33000);

    const searchPersonal = await mcpRequest(ctx.app, rawKey, 'tools/call', {
      name: 'search_transactions',
      arguments: { profile_id: personal.id },
    });
    const foundPersonal = JSON.parse(searchPersonal.result?.content?.[0]?.text ?? '[]') as unknown[];
    expect(foundPersonal).toHaveLength(0);
  });
});
