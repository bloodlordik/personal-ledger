import { and, eq, gt } from 'drizzle-orm';
import {
  accounts,
  budgets,
  categories,
  transactions,
  type Account,
  type Budget,
  type Category,
  type Transaction,
} from '../db/schema.js';
import type { AppDatabase } from '../db/types.js';
import { AppError } from '../lib/errors.js';

export interface SyncAccountItem {
  id: string;
  name: string;
  currency: string;
  type: 'card' | 'cash' | 'savings' | 'debt';
  initial_balance: number;
  updated_at: number;
  deleted_at?: number | null;
}

export interface SyncCategoryItem {
  id: string;
  parent_id?: string | null;
  name: string;
  type: 'expense' | 'income' | 'transfer';
  updated_at: number;
  deleted_at?: number | null;
}

export interface SyncBudgetItem {
  id: string;
  category_id: string;
  month: string;
  limit_amount: number;
  updated_at: number;
}

export interface SyncTransactionItem {
  id: string;
  idempotency_key?: string | null;
  type: 'expense' | 'income' | 'transfer';
  amount: number;
  currency: string;
  account_id: string;
  to_account_id?: string | null;
  category_id?: string | null;
  merchant?: string | null;
  note?: string | null;
  occurred_at: number;
  updated_at: number;
  deleted_at?: number | null;
}

export interface SyncPushPayload {
  accounts?: SyncAccountItem[];
  categories?: SyncCategoryItem[];
  budgets?: SyncBudgetItem[];
  transactions?: SyncTransactionItem[];
}

export interface SyncPullResult {
  server_time: number;
  profile_id: string;
  accounts: Account[];
  categories: Category[];
  transactions: Transaction[];
  budgets: Budget[];
}

export interface SyncPushResult {
  server_time: number;
  applied: {
    accounts: number;
    categories: number;
    budgets: number;
    transactions: number;
  };
  skipped: {
    accounts: number;
    categories: number;
    budgets: number;
    transactions: number;
  };
}

async function assertAccountBelongsToProfile(
  db: AppDatabase,
  profileId: string,
  accountId: string,
  label: string,
): Promise<void> {
  const rows = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.id, accountId), eq(accounts.profile_id, profileId)))
    .limit(1);
  if (rows.length === 0) {
    throw new AppError(400, `${label} does not belong to the active profile`);
  }
}

async function assertCategoryBelongsToProfile(
  db: AppDatabase,
  profileId: string,
  categoryId: string,
  label: string,
): Promise<void> {
  const rows = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.id, categoryId), eq(categories.profile_id, profileId)))
    .limit(1);
  if (rows.length === 0) {
    throw new AppError(400, `${label} does not belong to the active profile`);
  }
}

export async function pullChanges(
  db: AppDatabase,
  profileId: string,
  since: number,
): Promise<SyncPullResult> {
  const [accountRows, categoryRows, transactionRows, budgetRows] = await Promise.all([
    db
      .select()
      .from(accounts)
      .where(and(eq(accounts.profile_id, profileId), gt(accounts.updated_at, since))),
    db
      .select()
      .from(categories)
      .where(and(eq(categories.profile_id, profileId), gt(categories.updated_at, since))),
    db
      .select()
      .from(transactions)
      .where(and(eq(transactions.profile_id, profileId), gt(transactions.updated_at, since))),
    db
      .select()
      .from(budgets)
      .where(and(eq(budgets.profile_id, profileId), gt(budgets.updated_at, since))),
  ]);

  return {
    server_time: Date.now(),
    profile_id: profileId,
    accounts: accountRows,
    categories: categoryRows,
    transactions: transactionRows,
    budgets: budgetRows,
  };
}

export async function pushChanges(
  db: AppDatabase,
  profileId: string,
  payload: SyncPushPayload,
): Promise<SyncPushResult> {
  const applied = { accounts: 0, categories: 0, budgets: 0, transactions: 0 };
  const skipped = { accounts: 0, categories: 0, budgets: 0, transactions: 0 };

  // 1. Accounts
  for (const item of payload.accounts ?? []) {
    const existingRows = await db
      .select()
      .from(accounts)
      .where(eq(accounts.id, item.id))
      .limit(1);
    const existing = existingRows[0];

    if (existing) {
      if (existing.profile_id !== profileId) {
        throw new AppError(400, 'Entity belongs to another profile');
      }
      if (item.updated_at > existing.updated_at) {
        await db
          .update(accounts)
          .set({
            name: item.name,
            currency: item.currency,
            type: item.type,
            initial_balance: item.initial_balance,
            updated_at: item.updated_at,
            deleted_at: item.deleted_at ?? null,
          })
          .where(and(eq(accounts.id, item.id), eq(accounts.profile_id, profileId)));
        applied.accounts++;
      } else {
        skipped.accounts++;
      }
    } else {
      await db.insert(accounts).values({
        id: item.id,
        profile_id: profileId,
        name: item.name,
        currency: item.currency,
        type: item.type,
        initial_balance: item.initial_balance,
        updated_at: item.updated_at,
        deleted_at: item.deleted_at ?? null,
      });
      applied.accounts++;
    }
  }

  // 2. Categories
  for (const item of payload.categories ?? []) {
    if (item.parent_id) {
      await assertCategoryBelongsToProfile(db, profileId, item.parent_id, 'parent_id');
    }

    const existingRows = await db
      .select()
      .from(categories)
      .where(eq(categories.id, item.id))
      .limit(1);
    const existing = existingRows[0];

    if (existing) {
      if (existing.profile_id !== profileId) {
        throw new AppError(400, 'Entity belongs to another profile');
      }
      if (item.updated_at > existing.updated_at) {
        await db
          .update(categories)
          .set({
            parent_id: item.parent_id ?? null,
            name: item.name,
            type: item.type,
            updated_at: item.updated_at,
            deleted_at: item.deleted_at ?? null,
          })
          .where(and(eq(categories.id, item.id), eq(categories.profile_id, profileId)));
        applied.categories++;
      } else {
        skipped.categories++;
      }
    } else {
      await db.insert(categories).values({
        id: item.id,
        profile_id: profileId,
        parent_id: item.parent_id ?? null,
        name: item.name,
        type: item.type,
        updated_at: item.updated_at,
        deleted_at: item.deleted_at ?? null,
      });
      applied.categories++;
    }
  }

  // 3. Budgets
  for (const item of payload.budgets ?? []) {
    await assertCategoryBelongsToProfile(db, profileId, item.category_id, 'category_id');

    const byIdRows = await db
      .select()
      .from(budgets)
      .where(eq(budgets.id, item.id))
      .limit(1);
    const byId = byIdRows[0];

    if (byId && byId.profile_id !== profileId) {
      throw new AppError(400, 'Entity belongs to another profile');
    }

    const byKeyRows = await db
      .select()
      .from(budgets)
      .where(
        and(
          eq(budgets.profile_id, profileId),
          eq(budgets.category_id, item.category_id),
          eq(budgets.month, item.month),
        ),
      )
      .limit(1);
    const byKey = byKeyRows[0];

    const existing = byId ?? byKey;
    if (existing) {
      if (byId && byKey && byId.id !== byKey.id) {
        skipped.budgets++;
        continue;
      }
      if (item.updated_at > existing.updated_at) {
        await db
          .update(budgets)
          .set({
            category_id: item.category_id,
            month: item.month,
            limit_amount: item.limit_amount,
            updated_at: item.updated_at,
          })
          .where(and(eq(budgets.id, existing.id), eq(budgets.profile_id, profileId)));
        applied.budgets++;
      } else {
        skipped.budgets++;
      }
    } else {
      await db.insert(budgets).values({
        id: item.id,
        profile_id: profileId,
        category_id: item.category_id,
        month: item.month,
        limit_amount: item.limit_amount,
        updated_at: item.updated_at,
      });
      applied.budgets++;
    }
  }

  // 4. Transactions
  for (const item of payload.transactions ?? []) {
    if (!Number.isInteger(item.amount) || item.amount <= 0) {
      throw new AppError(400, 'amount must be a positive integer in minor units');
    }
    if (item.type === 'transfer') {
      if (!item.to_account_id) {
        throw new AppError(400, 'to_account_id is required for transfer transactions');
      }
      if (item.to_account_id === item.account_id) {
        throw new AppError(400, 'to_account_id must be different from account_id');
      }
    } else if (item.to_account_id) {
      throw new AppError(400, 'to_account_id is only allowed for transfer transactions');
    }

    await assertAccountBelongsToProfile(db, profileId, item.account_id, 'account_id');
    if (item.to_account_id) {
      await assertAccountBelongsToProfile(db, profileId, item.to_account_id, 'to_account_id');
    }
    if (item.category_id) {
      await assertCategoryBelongsToProfile(db, profileId, item.category_id, 'category_id');
    }

    const byIdRows = await db
      .select()
      .from(transactions)
      .where(eq(transactions.id, item.id))
      .limit(1);
    const byId = byIdRows[0];

    if (byId && byId.profile_id !== profileId) {
      throw new AppError(400, 'Entity belongs to another profile');
    }

    let byIdempotency: Transaction | undefined;
    if (item.idempotency_key) {
      const idemRows = await db
        .select()
        .from(transactions)
        .where(
          and(
            eq(transactions.profile_id, profileId),
            eq(transactions.idempotency_key, item.idempotency_key),
          ),
        )
        .limit(1);
      byIdempotency = idemRows[0];
    }

    const existing = byId ?? byIdempotency;
    if (existing) {
      if (item.updated_at > existing.updated_at) {
        await db
          .update(transactions)
          .set({
            idempotency_key: item.idempotency_key ?? existing.idempotency_key,
            type: item.type,
            amount: item.amount,
            currency: item.currency,
            account_id: item.account_id,
            to_account_id: item.to_account_id ?? null,
            category_id: item.category_id ?? null,
            merchant: item.merchant ?? null,
            note: item.note ?? null,
            occurred_at: item.occurred_at,
            updated_at: item.updated_at,
            deleted_at: item.deleted_at ?? null,
          })
          .where(and(eq(transactions.id, existing.id), eq(transactions.profile_id, profileId)));
        applied.transactions++;
      } else {
        skipped.transactions++;
      }
    } else {
      await db.insert(transactions).values({
        id: item.id,
        profile_id: profileId,
        idempotency_key: item.idempotency_key ?? null,
        type: item.type,
        amount: item.amount,
        currency: item.currency,
        account_id: item.account_id,
        to_account_id: item.to_account_id ?? null,
        category_id: item.category_id ?? null,
        merchant: item.merchant ?? null,
        note: item.note ?? null,
        occurred_at: item.occurred_at,
        updated_at: item.updated_at,
        deleted_at: item.deleted_at ?? null,
      });
      applied.transactions++;
    }
  }

  return {
    server_time: Date.now(),
    applied,
    skipped,
  };
}
