import "server-only";
import { Pool, type PoolClient, type QueryResultRow } from "pg";

// bigint (int8) and numeric come back as strings by default; money is integer
// cents well inside JS's safe-integer range, so parse them to numbers.
import { types } from "pg";
types.setTypeParser(20, (v) => Number(v)); // int8
types.setTypeParser(1700, (v) => Number(v)); // numeric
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
 * Read-only transaction as a signed-in user, with a short statement timeout.
 * Used by ABN AI so its queries can never change data and never run long.
 */
export async function withUserReadOnly<T>(userId: number, fn: (q: Q) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin transaction read only");
    await client.query("select set_config('app.user_id', $1, true)", [String(userId)]);
    await client.query("set local statement_timeout = '8s'");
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
