import { and, asc, eq, gte, inArray, isNull, lt } from 'drizzle-orm';
import { accounts, categories, transactions } from '../db/schema.js';
import type { AppDatabase } from '../db/types.js';
import { AppError } from '../lib/errors.js';

export interface AccountBalance {
  account_id: string;
  name: string;
  type: 'card' | 'cash' | 'savings' | 'debt';
  currency: string;
  initial_balance: number;
  balance: number;
}

export interface CurrencyTotals {
  currency: string;
  income: number;
  expense: number;
  net: number;
}

export interface CategorySummaryItem {
  category_id: string | null;
  category_name: string | null;
  type: 'income' | 'expense';
  currency: string;
  total: number;
  count: number;
}

export interface MonthlySummary {
  profile_id: string;
  month: string;
  totals_by_currency: CurrencyTotals[];
  by_category: CategorySummaryItem[];
}

const MONTH_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;

export async function getAccountBalances(
  db: AppDatabase,
  profileId: string,
): Promise<AccountBalance[]> {
  const [accountRows, txRows] = await Promise.all([
    db
      .select()
      .from(accounts)
      .where(and(eq(accounts.profile_id, profileId), isNull(accounts.deleted_at)))
      .orderBy(asc(accounts.id)),
    db
      .select()
      .from(transactions)
      .where(and(eq(transactions.profile_id, profileId), isNull(transactions.deleted_at))),
  ]);

  const balances = new Map<string, number>();
  for (const account of accountRows) {
    balances.set(account.id, account.initial_balance);
  }

  for (const tx of txRows) {
    if (tx.type === 'income') {
      if (balances.has(tx.account_id)) {
        balances.set(tx.account_id, balances.get(tx.account_id)! + tx.amount);
      }
    } else if (tx.type === 'expense') {
      if (balances.has(tx.account_id)) {
        balances.set(tx.account_id, balances.get(tx.account_id)! - tx.amount);
      }
    } else if (tx.type === 'transfer') {
      if (balances.has(tx.account_id)) {
        balances.set(tx.account_id, balances.get(tx.account_id)! - tx.amount);
      }
      if (tx.to_account_id && balances.has(tx.to_account_id)) {
        balances.set(tx.to_account_id, balances.get(tx.to_account_id)! + tx.amount);
      }
    }
  }

  return accountRows.map((account) => ({
    account_id: account.id,
    name: account.name,
    type: account.type,
    currency: account.currency,
    initial_balance: account.initial_balance,
    balance: balances.get(account.id) ?? account.initial_balance,
  }));
}

export async function getMonthlySummary(
  db: AppDatabase,
  profileId: string,
  month: string,
): Promise<MonthlySummary> {
  const match = MONTH_PATTERN.exec(month);
  if (!match) {
    throw new AppError(400, 'month must be in YYYY-MM format');
  }

  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const startMs = Date.UTC(year, monthIndex, 1);
  const endMs = Date.UTC(year, monthIndex + 1, 1);

  const [txRows, categoryRows] = await Promise.all([
    db
      .select()
      .from(transactions)
      .where(
        and(
          eq(transactions.profile_id, profileId),
          isNull(transactions.deleted_at),
          inArray(transactions.type, ['income', 'expense']),
          gte(transactions.occurred_at, startMs),
          lt(transactions.occurred_at, endMs),
        ),
      ),
    db.select().from(categories).where(eq(categories.profile_id, profileId)),
  ]);

  const categoryNames = new Map<string, string>();
  for (const cat of categoryRows) {
    categoryNames.set(cat.id, cat.name);
  }

  const currencyMap = new Map<string, CurrencyTotals>();
  const categoryMap = new Map<string, CategorySummaryItem>();

  for (const tx of txRows) {
    if (tx.type !== 'income' && tx.type !== 'expense') {
      continue;
    }

    let totals = currencyMap.get(tx.currency);
    if (!totals) {
      totals = { currency: tx.currency, income: 0, expense: 0, net: 0 };
      currencyMap.set(tx.currency, totals);
    }
    if (tx.type === 'income') {
      totals.income += tx.amount;
      totals.net += tx.amount;
    } else {
      totals.expense += tx.amount;
      totals.net -= tx.amount;
    }

    const catKey = `${tx.currency}|${tx.type}|${tx.category_id ?? ''}`;
    let catItem = categoryMap.get(catKey);
    if (!catItem) {
      catItem = {
        category_id: tx.category_id,
        category_name: tx.category_id ? (categoryNames.get(tx.category_id) ?? null) : null,
        type: tx.type,
        currency: tx.currency,
        total: 0,
        count: 0,
      };
      categoryMap.set(catKey, catItem);
    }
    catItem.total += tx.amount;
    catItem.count += 1;
  }

  return {
    profile_id: profileId,
    month,
    totals_by_currency: Array.from(currencyMap.values()).sort((a, b) =>
      a.currency.localeCompare(b.currency),
    ),
    by_category: Array.from(categoryMap.values()).sort((a, b) => {
      if (a.currency !== b.currency) return a.currency.localeCompare(b.currency);
      if (a.type !== b.type) return a.type.localeCompare(b.type);
      return b.total - a.total;
    }),
  };
}
