import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { Context } from 'hono';
import { z } from 'zod';
import type { AppDatabase, AppEnv } from '../../db/types.js';
import { AppError } from '../../lib/errors.js';
import { createTransaction, listTransactions } from '../../services/ledger.service.js';
import { getActiveProfile, listProfiles } from '../../services/profile.service.js';
import { getAccountBalances, getMonthlySummary } from '../../services/report.service.js';

function textResult(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data) }],
  };
}

function errorResult(err: unknown) {
  const message =
    err instanceof AppError
      ? err.message
      : err instanceof Error
        ? err.message
        : 'Unexpected error';
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
  };
}

async function resolveTargetProfileId(
  db: AppDatabase,
  boundProfileId: string | null,
  inputProfileId?: string,
): Promise<string> {
  const targetId = boundProfileId ?? inputProfileId?.trim();
  if (!targetId) {
    throw new AppError(400, 'profile_id is required for global API keys');
  }

  const profile = await getActiveProfile(db, targetId);
  if (!profile) {
    throw new AppError(404, 'Profile not found');
  }
  return profile.id;
}

export function createMcpServerForKey(
  db: AppDatabase,
  scopes: string[],
  boundProfileId: string | null,
): McpServer {
  const server = new McpServer({
    name: 'personal-ledger',
    version: '1.0.0',
  });

  const isGlobal = boundProfileId === null;

  function withProfileField<T extends Record<string, z.ZodTypeAny>>(shape: T): T {
    if (!isGlobal) {
      return shape;
    }
    return {
      ...shape,
      profile_id: z.string().min(1).describe('Target workspace profile ID'),
    };
  }

  function extractProfileId(args: Record<string, unknown>): string | undefined {
    return typeof args.profile_id === 'string' ? args.profile_id : undefined;
  }

  if (isGlobal) {
    server.registerTool(
      'list_profiles',
      {
        description: 'List all active financial workspace profiles',
      },
      async () => {
        try {
          const rows = await listProfiles(db);
          return textResult(rows);
        } catch (err) {
          return errorResult(err);
        }
      },
    );
  }

  if (scopes.includes('read:reports')) {
    server.registerTool(
      'get_monthly_summary',
      {
        description:
          'Get monthly income and expense summary grouped by currency and category (excludes transfers and deleted transactions)',
        inputSchema: withProfileField({
          month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).describe('Month in YYYY-MM format'),
        }),
      },
      async (args) => {
        try {
          const profileId = await resolveTargetProfileId(db, boundProfileId, extractProfileId(args));
          const summary = await getMonthlySummary(db, profileId, args.month);
          return textResult(summary);
        } catch (err) {
          return errorResult(err);
        }
      },
    );

    server.registerTool(
      'get_account_balances',
      {
        description: 'Get current balances of all active accounts in the profile',
        inputSchema: withProfileField({}),
      },
      async (args) => {
        try {
          const profileId = await resolveTargetProfileId(db, boundProfileId, extractProfileId(args));
          const balances = await getAccountBalances(db, profileId);
          return textResult(balances);
        } catch (err) {
          return errorResult(err);
        }
      },
    );

    server.registerTool(
      'search_transactions',
      {
        description: 'Search active transactions in the profile by text, date range, or category',
        inputSchema: withProfileField({
          query: z.string().optional().describe('Case-insensitive substring match on merchant or note'),
          from: z.number().int().finite().optional().describe('Start Unix timestamp in milliseconds'),
          to: z.number().int().finite().optional().describe('End Unix timestamp in milliseconds'),
          category_id: z.string().min(1).optional().describe('Filter by category ID'),
          limit: z.number().int().min(1).max(500).optional().describe('Maximum number of results'),
        }),
      },
      async (args) => {
        try {
          const profileId = await resolveTargetProfileId(db, boundProfileId, extractProfileId(args));
          const rows = await listTransactions(db, profileId, {
            query: args.query,
            from: args.from,
            to: args.to,
            category_id: args.category_id,
            limit: args.limit,
          });
          return textResult(rows);
        } catch (err) {
          return errorResult(err);
        }
      },
    );
  }

  if (scopes.includes('write:transactions')) {
    server.registerTool(
      'add_transaction',
      {
        description: 'Create a new expense, income, or transfer transaction in the profile',
        inputSchema: withProfileField({
          type: z.enum(['expense', 'income', 'transfer']),
          amount: z.number().int().positive().describe('Amount in minor units (e.g. kopecks/cents)'),
          currency: z.string().min(3).max(10).describe('Currency code (e.g. RUB, USD)'),
          account_id: z.string().min(1),
          category_id: z.string().min(1).optional(),
          to_account_id: z.string().min(1).optional(),
          merchant: z.string().max(200).optional(),
          note: z.string().max(1000).optional(),
          occurred_at: z.number().int().finite().optional().describe('Unix timestamp in milliseconds'),
        }),
      },
      async (args) => {
        try {
          const profileId = await resolveTargetProfileId(db, boundProfileId, extractProfileId(args));
          const result = await createTransaction(db, profileId, {
            type: args.type,
            amount: args.amount,
            currency: args.currency,
            account_id: args.account_id,
            category_id: args.category_id ?? null,
            to_account_id: args.to_account_id ?? null,
            merchant: args.merchant ?? null,
            note: args.note ?? null,
            occurred_at: args.occurred_at,
          });
          return textResult(result.transaction);
        } catch (err) {
          return errorResult(err);
        }
      },
    );
  }

  return server;
}

export function createMcpHandler(db: AppDatabase) {
  return async (c: Context<AppEnv>): Promise<Response> => {
    const scopes = c.get('apiKeyScopes') ?? [];
    const boundProfileId = c.get('boundProfileId') ?? null;

    const server = createMcpServerForKey(db, scopes, boundProfileId);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    await server.connect(transport);
    try {
      return await transport.handleRequest(c.req.raw);
    } finally {
      await server.close();
    }
  };
}
