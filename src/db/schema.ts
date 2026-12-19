import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const profiles = sqliteTable('profiles', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  default_currency: text('default_currency').notNull().default('RUB'),
  description: text('description'),
  updated_at: integer('updated_at').notNull(),
  deleted_at: integer('deleted_at'),
});

export const accounts = sqliteTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    profile_id: text('profile_id')
      .notNull()
      .references(() => profiles.id),
    name: text('name').notNull(),
    currency: text('currency').notNull().default('RUB'),
    type: text('type', { enum: ['card', 'cash', 'savings', 'debt'] }).notNull(),
    initial_balance: integer('initial_balance').notNull().default(0),
    updated_at: integer('updated_at').notNull(),
    deleted_at: integer('deleted_at'),
  },
  (table) => [index('accounts_profile_updated_idx').on(table.profile_id, table.updated_at)],
);

export const categories = sqliteTable(
  'categories',
  {
    id: text('id').primaryKey(),
    profile_id: text('profile_id')
      .notNull()
      .references(() => profiles.id),
    parent_id: text('parent_id'),
    name: text('name').notNull(),
    type: text('type', { enum: ['expense', 'income', 'transfer'] }).notNull(),
    updated_at: integer('updated_at').notNull(),
    deleted_at: integer('deleted_at'),
  },
  (table) => [index('categories_profile_updated_idx').on(table.profile_id, table.updated_at)],
);

export const transactions = sqliteTable(
  'transactions',
  {
    id: text('id').primaryKey(),
    profile_id: text('profile_id')
      .notNull()
      .references(() => profiles.id),
    idempotency_key: text('idempotency_key'),
    type: text('type', { enum: ['expense', 'income', 'transfer'] }).notNull(),
    amount: integer('amount').notNull(),
    currency: text('currency').notNull(),
    account_id: text('account_id')
      .notNull()
      .references(() => accounts.id),
    to_account_id: text('to_account_id').references(() => accounts.id),
    category_id: text('category_id').references(() => categories.id),
    merchant: text('merchant'),
    note: text('note'),
    occurred_at: integer('occurred_at').notNull(),
    updated_at: integer('updated_at').notNull(),
    deleted_at: integer('deleted_at'),
  },
  (table) => [
    uniqueIndex('transactions_profile_idempotency_uidx').on(
      table.profile_id,
      table.idempotency_key,
    ),
    index('transactions_profile_occurred_idx').on(table.profile_id, table.occurred_at),
    index('transactions_profile_updated_idx').on(table.profile_id, table.updated_at),
    index('transactions_profile_category_occurred_idx').on(
      table.profile_id,
      table.category_id,
      table.occurred_at,
    ),
  ],
);

export const budgets = sqliteTable(
  'budgets',
  {
    id: text('id').primaryKey(),
    profile_id: text('profile_id')
      .notNull()
      .references(() => profiles.id),
    category_id: text('category_id')
      .notNull()
      .references(() => categories.id),
    month: text('month').notNull(),
    limit_amount: integer('limit_amount').notNull(),
    updated_at: integer('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('budgets_profile_category_month_uidx').on(
      table.profile_id,
      table.category_id,
      table.month,
    ),
    index('budgets_profile_updated_idx').on(table.profile_id, table.updated_at),
  ],
);

export const apiKeys = sqliteTable('api_keys', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  key_hash: text('key_hash').notNull().unique(),
  profile_id: text('profile_id').references(() => profiles.id),
  scopes: text('scopes').notNull(),
  created_at: integer('created_at').notNull(),
  last_used_at: integer('last_used_at'),
});

export type Profile = typeof profiles.$inferSelect;
export type Account = typeof accounts.$inferSelect;
export type Category = typeof categories.$inferSelect;
export type Transaction = typeof transactions.$inferSelect;
export type Budget = typeof budgets.$inferSelect;
export type ApiKey = typeof apiKeys.$inferSelect;
