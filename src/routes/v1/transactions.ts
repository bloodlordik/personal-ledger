import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppDatabase, AppEnv } from '../../db/types.js';
import { profileContext } from '../../middleware/profile.js';
import {
  createTransaction,
  listTransactions,
  softDeleteTransaction,
} from '../../services/ledger.service.js';

const listTransactionsQuerySchema = z.object({
  from: z.coerce.number().int().finite().optional(),
  to: z.coerce.number().int().finite().optional(),
  account_id: z.string().trim().min(1).optional(),
  category_id: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

const createTransactionSchema = z
  .object({
    idempotency_key: z.string().trim().min(1).max(200).nullable().optional(),
    type: z.enum(['expense', 'income', 'transfer']),
    amount: z.number().int().positive(),
    currency: z.string().trim().min(3).max(10),
    account_id: z.string().trim().min(1),
    to_account_id: z.string().trim().min(1).nullable().optional(),
    category_id: z.string().trim().min(1).nullable().optional(),
    merchant: z.string().max(200).nullable().optional(),
    note: z.string().max(1000).nullable().optional(),
    occurred_at: z.number().int().finite().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.type === 'transfer' && !data.to_account_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['to_account_id'],
        message: 'to_account_id is required for transfer transactions',
      });
    }
    if (data.type === 'transfer' && data.to_account_id === data.account_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['to_account_id'],
        message: 'to_account_id must be different from account_id',
      });
    }
    if (data.type !== 'transfer' && data.to_account_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['to_account_id'],
        message: 'to_account_id is only allowed for transfer transactions',
      });
    }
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

export function createTransactionsRouter(db: AppDatabase): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.use('*', profileContext(db));

  router.get('/', zValidator('query', listTransactionsQuerySchema, validationHook), async (c) => {
    const profileId = c.get('profileId')!;
    const filters = c.req.valid('query');
    const data = await listTransactions(db, profileId, filters);
    return c.json({ data });
  });

  router.post('/', zValidator('json', createTransactionSchema, validationHook), async (c) => {
    const profileId = c.get('profileId')!;
    const input = c.req.valid('json');
    const result = await createTransaction(db, profileId, input);
    return c.json({ data: result.transaction, idempotent: !result.created }, result.created ? 201 : 200);
  });

  router.delete('/:id', async (c) => {
    const profileId = c.get('profileId')!;
    const id = c.req.param('id');
    const deleted = await softDeleteTransaction(db, profileId, id);
    return c.json({ data: deleted });
  });

  return router;
}
