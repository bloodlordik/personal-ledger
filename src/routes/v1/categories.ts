import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppDatabase, AppEnv } from '../../db/types.js';
import { profileContext } from '../../middleware/profile.js';
import { createCategory, listCategories } from '../../services/ledger.service.js';

const createCategorySchema = z.object({
  name: z.string().trim().min(1).max(120),
  type: z.enum(['expense', 'income', 'transfer']),
  parent_id: z.string().trim().min(1).nullable().optional(),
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

export function createCategoriesRouter(db: AppDatabase): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.use('*', profileContext(db));

  router.get('/', async (c) => {
    const profileId = c.get('profileId')!;
    const data = await listCategories(db, profileId);
    return c.json({ data });
  });

  router.post('/', zValidator('json', createCategorySchema, validationHook), async (c) => {
    const profileId = c.get('profileId')!;
    const input = c.req.valid('json');
    const created = await createCategory(db, profileId, input);
    return c.json({ data: created }, 201);
  });

  return router;
}
