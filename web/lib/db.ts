import "server-only";
import { Pool, type PoolClient, type QueryResultRow } from "pg";

// pg returns bigint and numeric as text. Money is bigint cents, so it becomes a JS number only when it fits
// exactly: a wrong total must fail loudly, never be shown rounded. Cast sums of cents in SQL (sum(x)::bigint).
import { types } from "pg";
function exact(v: string): number {
  const n = Number(v);
  if (Number.isInteger(n) && !Number.isSafeInteger(n)) throw new Error(`Number too large to show exactly: ${v}`);
  return n;
}
types.setTypeParser(20, exact); // int8
// numeric = miles, gallons, percents. Still numbers here: the pages format them as numbers. This line goes away
// (pg then keeps numeric as exact text) once every page casts the decimals it shows to ::float8.
types.setTypeParser(1700, exact); // numeric
types.setTypeParser(1082, (v) => v); // date stays 'YYYY-MM-DD'

const globalForPool = globalThis as unknown as { abnPool?: Pool };

export const pool =
  globalForPool.abnPool ??
  new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 10,
  });
if (process.env.NODE_ENV !== "production") globalForPool.abnPool = pool;

export type Q = <T extends QueryResultRow = Record<string, unknown>>(
  sql: string,
  params?: unknown[],
) => Promise<T[]>;

function makeQ(client: PoolClient): Q {
  return async (sql, params = []) => (await client.query(sql, params)).rows;
}

/**
 * Run work in one transaction as a signed-in user. Row-level security reads
 * app.user_id, so every query here is limited to what that user may see/do.
 */
export async function withUser<T>(userId: number, fn: (q: Q) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.user_id', $1, true)", [String(userId)]);
    const out = await fn(makeQ(client));
    await client.query("commit");
    return out;
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/**
 * Read-only transaction as a signed-in user, with a short statement timeout, in the SELECT-only role abn_ai.
 * Used by ABN AI so its queries can never change data and never run long.
 */
export async function withUserReadOnly<T>(userId: number, fn: (q: Q) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin transaction read only");
    await client.query("select set_config('app.user_id', $1, true)", [String(userId)]);
    await client.query("set local statement_timeout = '8s'");
    await client.query("set local role abn_ai"); // SELECT on business tables only (migration 0024); ends with the transaction
    const out = await fn(makeQ(client));
    await client.query("commit");
    return out;
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Queries with no user (sign-in, first-run setup). Only app.* security-definer functions work here. */
export async function anon<T extends QueryResultRow = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return (await pool.query<T>(sql, params)).rows;
}
