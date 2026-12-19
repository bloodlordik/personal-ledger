import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppDatabase, AppEnv } from '../../db/types.js';
import {
  createProfile,
  listProfiles,
  softDeleteProfile,
  updateProfile,
} from '../../services/profile.service.js';

const createProfileSchema = z.object({
  name: z.string().trim().min(1).max(120),
  default_currency: z.string().trim().min(3).max(10).optional(),
  description: z.string().max(500).nullable().optional(),
});

const updateProfileSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  default_currency: z.string().trim().min(3).max(10).optional(),
  description: z.string().max(500).nullable().optional(),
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

export function createProfilesRouter(db: AppDatabase): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.get('/', async (c) => {
    const data = await listProfiles(db);
    return c.json({ data });
  });

  router.post('/', zValidator('json', createProfileSchema, validationHook), async (c) => {
    const input = c.req.valid('json');
    const created = await createProfile(db, input);
    return c.json({ data: created }, 201);
  });

  router.patch('/:id', zValidator('json', updateProfileSchema, validationHook), async (c) => {
    const id = c.req.param('id');
    const input = c.req.valid('json');
    const updated = await updateProfile(db, id, input);
    return c.json({ data: updated });
  });

  router.delete('/:id', async (c) => {
    const id = c.req.param('id');
    const deleted = await softDeleteProfile(db, id);
    return c.json({ data: deleted });
  });

  return router;
}
