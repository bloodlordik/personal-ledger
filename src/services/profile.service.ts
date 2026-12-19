import { and, asc, eq, isNull } from 'drizzle-orm';
import { profiles, type Profile } from '../db/schema.js';
import type { AppDatabase } from '../db/types.js';
import { AppError } from '../lib/errors.js';
import { uuidv7 } from '../lib/id.js';

export interface CreateProfileInput {
  name: string;
  default_currency?: string;
  description?: string | null;
}

export interface UpdateProfileInput {
  name?: string;
  default_currency?: string;
  description?: string | null;
}

export async function listProfiles(db: AppDatabase): Promise<Profile[]> {
  return db
    .select()
    .from(profiles)
    .where(isNull(profiles.deleted_at))
    .orderBy(asc(profiles.id));
}

export async function getActiveProfile(db: AppDatabase, id: string): Promise<Profile | null> {
  const rows = await db
    .select()
    .from(profiles)
    .where(and(eq(profiles.id, id), isNull(profiles.deleted_at)))
    .limit(1);
  return rows[0] ?? null;
}

export async function createProfile(db: AppDatabase, input: CreateProfileInput): Promise<Profile> {
  const now = Date.now();
  const id = uuidv7(now);
  const [created] = await db
    .insert(profiles)
    .values({
      id,
      name: input.name,
      default_currency: input.default_currency ?? 'RUB',
      description: input.description ?? null,
      updated_at: now,
      deleted_at: null,
    })
    .returning();
  return created;
}

export async function updateProfile(
  db: AppDatabase,
  id: string,
  input: UpdateProfileInput,
): Promise<Profile> {
  const existing = await getActiveProfile(db, id);
  if (!existing) {
    throw new AppError(404, 'Profile not found');
  }

  const now = Date.now();
  const patch: Partial<typeof profiles.$inferInsert> = { updated_at: now };
  if (input.name !== undefined) {
    patch.name = input.name;
  }
  if (input.default_currency !== undefined) {
    patch.default_currency = input.default_currency;
  }
  if (input.description !== undefined) {
    patch.description = input.description;
  }

  const [updated] = await db
    .update(profiles)
    .set(patch)
    .where(and(eq(profiles.id, id), isNull(profiles.deleted_at)))
    .returning();

  if (!updated) {
    throw new AppError(404, 'Profile not found');
  }
  return updated;
}

export async function softDeleteProfile(db: AppDatabase, id: string): Promise<Profile> {
  const existing = await getActiveProfile(db, id);
  if (!existing) {
    throw new AppError(404, 'Profile not found');
  }

  const now = Date.now();
  const [deleted] = await db
    .update(profiles)
    .set({ deleted_at: now, updated_at: now })
    .where(and(eq(profiles.id, id), isNull(profiles.deleted_at)))
    .returning();

  if (!deleted) {
    throw new AppError(404, 'Profile not found');
  }
  return deleted;
}
