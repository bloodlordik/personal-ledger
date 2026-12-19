import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppDatabase, AppEnv } from '../../db/types.js';
import { profileContext } from '../../middleware/profile.js';
import { pullChanges, pushChanges } from '../../services/sync.service.js';

const syncPullQuerySchema = z.object({
  since: z.coerce.number().int().min(0).default(0),
});

const syncAccountSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1).max(120),
  currency: z.string().trim().min(3).max(10),
  type: z.enum(['card', 'cash', 'savings', 'debt']),
  initial_balance: z.number().int().finite(),
  updated_at: z.number().int().finite(),
  deleted_at: z.number().int().finite().nullable().optional(),
});

const syncCategorySchema = z.object({
  id: z.string().trim().min(1),
  parent_id: z.string().trim().min(1).nullable().optional(),
  name: z.string().trim().min(1).max(120),
  type: z.enum(['expense', 'income', 'transfer']),
  updated_at: z.number().int().finite(),
  deleted_at: z.number().int().finite().nullable().optional(),
});

const syncBudgetSchema = z.object({
  id: z.string().trim().min(1),
  category_id: z.string().trim().min(1),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  limit_amount: z.number().int().min(0),
  updated_at: z.number().int().finite(),
});

const syncTransactionSchema = z.object({
  id: z.string().trim().min(1),
  idempotency_key: z.string().trim().min(1).max(200).nullable().optional(),
  type: z.enum(['expense', 'income', 'transfer']),
  amount: z.number().int().positive(),
  currency: z.string().trim().min(3).max(10),
  account_id: z.string().trim().min(1),
  to_account_id: z.string().trim().min(1).nullable().optional(),
  category_id: z.string().trim().min(1).nullable().optional(),
  merchant: z.string().max(200).nullable().optional(),
  note: z.string().max(1000).nullable().optional(),
  occurred_at: z.number().int().finite(),
  updated_at: z.number().int().finite(),
  deleted_at: z.number().int().finite().nullable().optional(),
});

const syncPushSchema = z.object({
  accounts: z.array(syncAccountSchema).optional(),
  categories: z.array(syncCategorySchema).optional(),
  budgets: z.array(syncBudgetSchema).optional(),
  transactions: z.array(syncTransactionSchema).optional(),
});

function validationHook(
  result: { success: boolean; error?: z.ZodError },
  c: { json: (data: unknown, status: 400) => Response },
) {
  if (!result.success) {
    return c.json(
      {
        error: 'Validation error',
        details: result.error?.flatten().fieldErrors ?? {},
      },
      400,
    );
  }
}

export function createSyncRouter(db: AppDatabase): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.use('*', profileContext(db));

  router.get('/', zValidator('query', syncPullQuerySchema, validationHook), async (c) => {
    const profileId = c.get('profileId')!;
    const { since } = c.req.valid('query');
    const result = await pullChanges(db, profileId, since);
    return c.json(result);
  });

  router.post('/push', zValidator('json', syncPushSchema, validationHook), async (c) => {
    const profileId = c.get('profileId')!;
    const payload = c.req.valid('json');
    const result = await pushChanges(db, profileId, payload);
    return c.json(result);
  });

  return router;
}
