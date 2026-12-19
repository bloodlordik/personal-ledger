import { and, asc, desc, eq, gte, isNull, lte, or, type SQL } from 'drizzle-orm';
import {
  accounts,
  categories,
  transactions,
  type Account,
  type Category,
  type Transaction,
} from '../db/schema.js';
import type { AppDatabase } from '../db/types.js';
import { AppError } from '../lib/errors.js';
import { uuidv7 } from '../lib/id.js';

export type AccountType = 'card' | 'cash' | 'savings' | 'debt';
export type TransactionType = 'expense' | 'income' | 'transfer';

export interface CreateAccountInput {
  name: string;
  currency?: string;
  type: AccountType;
  initial_balance?: number;
}

export interface CreateCategoryInput {
  name: string;
  type: TransactionType;
  parent_id?: string | null;
}

export interface TransactionFilters {
  from?: number;
  to?: number;
  account_id?: string;
  category_id?: string;
  query?: string;
  limit?: number;
}

export interface CreateTransactionInput {
  idempotency_key?: string | null;
  type: TransactionType;
  amount: number;
  currency: string;
  account_id: string;
  to_account_id?: string | null;
  category_id?: string | null;
  merchant?: string | null;
  note?: string | null;
  occurred_at?: number;
}

async function assertAccountInProfile(
  db: AppDatabase,
  profileId: string,
  accountId: string,
  label: string,
): Promise<void> {
  const rows = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.id, accountId), eq(accounts.profile_id, profileId), isNull(accounts.deleted_at)))
    .limit(1);

  if (rows.length === 0) {
    throw new AppError(400, `${label} does not belong to the active profile`);
  }
}

async function assertCategoryInProfile(
  db: AppDatabase,
  profileId: string,
  categoryId: string,
  label: string,
): Promise<void> {
  const rows = await db
    .select({ id: categories.id })
    .from(categories)
    .where(
      and(eq(categories.id, categoryId), eq(categories.profile_id, profileId), isNull(categories.deleted_at)),
    )
    .limit(1);

  if (rows.length === 0) {
    throw new AppError(400, `${label} does not belong to the active profile`);
  }
}

export async function listAccounts(db: AppDatabase, profileId: string): Promise<Account[]> {
  return db
    .select()
    .from(accounts)
    .where(and(eq(accounts.profile_id, profileId), isNull(accounts.deleted_at)))
    .orderBy(asc(accounts.id));
}

export async function createAccount(
  db: AppDatabase,
  profileId: string,
  input: CreateAccountInput,
): Promise<Account> {
  const initialBalance = input.initial_balance ?? 0;
  if (!Number.isInteger(initialBalance)) {
    throw new AppError(400, 'initial_balance must be an integer in minor units');
  }

  const now = Date.now();
  const [created] = await db
    .insert(accounts)
    .values({
      id: uuidv7(now),
      profile_id: profileId,
      name: input.name,
      currency: input.currency ?? 'RUB',
      type: input.type,
      initial_balance: initialBalance,
      updated_at: now,
      deleted_at: null,
    })
    .returning();
  return created;
}

export async function softDeleteAccount(
  db: AppDatabase,
  profileId: string,
  accountId: string,
): Promise<Account> {
  const now = Date.now();
  const [deleted] = await db
    .update(accounts)
    .set({ deleted_at: now, updated_at: now })
    .where(and(eq(accounts.id, accountId), eq(accounts.profile_id, profileId), isNull(accounts.deleted_at)))
    .returning();

  if (!deleted) {
    throw new AppError(404, 'Account not found');
  }
  return deleted;
}

export async function listCategories(db: AppDatabase, profileId: string): Promise<Category[]> {
  return db
    .select()
    .from(categories)
    .where(and(eq(categories.profile_id, profileId), isNull(categories.deleted_at)))
    .orderBy(asc(categories.id));
}

export async function createCategory(
  db: AppDatabase,
  profileId: string,
  input: CreateCategoryInput,
): Promise<Category> {
  if (input.parent_id) {
    await assertCategoryInProfile(db, profileId, input.parent_id, 'parent_id');
  }

  const now = Date.now();
  const [created] = await db
    .insert(categories)
    .values({
      id: uuidv7(now),
      profile_id: profileId,
      parent_id: input.parent_id ?? null,
      name: input.name,
      type: input.type,
      updated_at: now,
      deleted_at: null,
    })
    .returning();
  return created;
}

export async function listTransactions(
  db: AppDatabase,
  profileId: string,
  filters: TransactionFilters = {},
): Promise<Transaction[]> {
  const conditions: SQL[] = [
    eq(transactions.profile_id, profileId),
    isNull(transactions.deleted_at),
  ];

  if (filters.from !== undefined) {
    conditions.push(gte(transactions.occurred_at, filters.from));
  }
  if (filters.to !== undefined) {
    conditions.push(lte(transactions.occurred_at, filters.to));
  }
  if (filters.account_id) {
    const accountCondition = or(
      eq(transactions.account_id, filters.account_id),
      eq(transactions.to_account_id, filters.account_id),
    );
    if (accountCondition) {
      conditions.push(accountCondition);
    }
  }
  if (filters.category_id) {
    conditions.push(eq(transactions.category_id, filters.category_id));
  }

  const rawLimit = filters.limit ?? 100;
  const limit = Math.min(Math.max(Math.trunc(rawLimit), 1), 500);

  const queryTerm = filters.query?.trim().toLowerCase();
  if (!queryTerm) {
    return db
      .select()
      .from(transactions)
      .where(and(...conditions))
      .orderBy(desc(transactions.occurred_at), desc(transactions.id))
      .limit(limit);
  }

  const rows = await db
    .select()
    .from(transactions)
    .where(and(...conditions))
    .orderBy(desc(transactions.occurred_at), desc(transactions.id));

  return rows
    .filter((tx) => {
      const merchant = tx.merchant?.toLowerCase() ?? '';
      const note = tx.note?.toLowerCase() ?? '';
      return merchant.includes(queryTerm) || note.includes(queryTerm);
    })
    .slice(0, limit);
}

export async function createTransaction(
  db: AppDatabase,
  profileId: string,
  input: CreateTransactionInput,
): Promise<{ transaction: Transaction; created: boolean }> {
  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    throw new AppError(400, 'amount must be a positive integer in minor units');
  }

  if (input.type === 'transfer') {
    if (!input.to_account_id) {
      throw new AppError(400, 'to_account_id is required for transfer transactions');
    }
    if (input.to_account_id === input.account_id) {
      throw new AppError(400, 'to_account_id must be different from account_id');
    }
  } else if (input.to_account_id) {
    throw new AppError(400, 'to_account_id is only allowed for transfer transactions');
  }

  if (input.idempotency_key) {
    const existingRows = await db
      .select()
      .from(transactions)
      .where(
        and(
          eq(transactions.profile_id, profileId),
          eq(transactions.idempotency_key, input.idempotency_key),
        ),
      )
      .limit(1);

    if (existingRows[0]) {
      return { transaction: existingRows[0], created: false };
    }
  }

  await assertAccountInProfile(db, profileId, input.account_id, 'account_id');
  if (input.to_account_id) {
    await assertAccountInProfile(db, profileId, input.to_account_id, 'to_account_id');
  }
  if (input.category_id) {
    await assertCategoryInProfile(db, profileId, input.category_id, 'category_id');
  }

  const now = Date.now();
  const [created] = await db
    .insert(transactions)
    .values({
      id: uuidv7(now),
      profile_id: profileId,
      idempotency_key: input.idempotency_key ?? null,
      type: input.type,
      amount: input.amount,
      currency: input.currency,
      account_id: input.account_id,
      to_account_id: input.to_account_id ?? null,
      category_id: input.category_id ?? null,
      merchant: input.merchant ?? null,
      note: input.note ?? null,
      occurred_at: input.occurred_at ?? now,
      updated_at: now,
      deleted_at: null,
    })
    .returning();

  return { transaction: created, created: true };
}

export async function softDeleteTransaction(
  db: AppDatabase,
  profileId: string,
  transactionId: string,
): Promise<Transaction> {
  const now = Date.now();
  const [deleted] = await db
    .update(transactions)
    .set({ deleted_at: now, updated_at: now })
    .where(
      and(
        eq(transactions.id, transactionId),
        eq(transactions.profile_id, profileId),
        isNull(transactions.deleted_at),
      ),
    )
    .returning();

  if (!deleted) {
    throw new AppError(404, 'Transaction not found');
  }
  return deleted;
}
