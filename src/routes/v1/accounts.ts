import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppDatabase, AppEnv } from '../../db/types.js';
import { profileContext } from '../../middleware/profile.js';
import {
  createAccount,
  listAccounts,
  softDeleteAccount,
} from '../../services/ledger.service.js';

const createAccountSchema = z.object({
  name: z.string().trim().min(1).max(120),
  currency: z.string().trim().min(3).max(10).optional(),
  type: z.enum(['card', 'cash', 'savings', 'debt']),
  initial_balance: z.number().int().finite().optional(),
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

export function createAccountsRouter(db: AppDatabase): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.use('*', profileContext(db));

  router.get('/', async (c) => {
    const profileId = c.get('profileId')!;
    const data = await listAccounts(db, profileId);
    return c.json({ data });
  });

  router.post('/', zValidator('json', createAccountSchema, validationHook), async (c) => {
    const profileId = c.get('profileId')!;
    const input = c.req.valid('json');
    const created = await createAccount(db, profileId, input);
    return c.json({ data: created }, 201);
  });

  router.delete('/:id', async (c) => {
    const profileId = c.get('profileId')!;
    const id = c.req.param('id');
    const deleted = await softDeleteAccount(db, profileId, id);
    return c.json({ data: deleted });
  });

  return router;
}
