import { loadModule, parseSync } from "libpg-query";

// ABN AI writes its own SQL, so every query is parsed with PostgreSQL's real parser and checked against
// what is allowed, instead of searching the text for forbidden words. This is the first of three locks:
// the query then runs as the database role abn_ai (SELECT on business tables only) inside a read-only
// transaction, with row-level security for the person asking.
//
// The function list matters most: set_config() could otherwise switch the query to another user.

const MAX_LENGTH = 8000;

const APP_FUNCS = new Set(["month_of", "pay_percent", "assignment_on", "pay_for_load", "miles", "truck_performance", "truck_performance_cached"]);

const FUNCS = new Set(`
  count sum avg min max bool_and bool_or every string_agg array_agg json_agg jsonb_agg json_object_agg jsonb_object_agg
  stddev stddev_pop stddev_samp variance var_pop var_samp corr regr_slope regr_intercept regr_r2
  percentile_cont percentile_disc mode any_value grouping
  row_number rank dense_rank percent_rank cume_dist ntile lag lead first_value last_value nth_value
  abs ceil ceiling floor round trunc mod power sqrt exp ln log sign div width_bucket
  lower upper initcap length char_length character_length trim btrim ltrim rtrim left right substr substring position strpos
  replace translate split_part concat concat_ws reverse format starts_with overlay regexp_replace regexp_match regexp_matches
  regexp_count regexp_like regexp_substr regexp_split_to_table regexp_split_to_array string_to_array string_to_table like_escape similar_to_escape
  to_char to_date to_number to_timestamp now date_trunc date_part extract age date_bin make_date make_interval make_timestamp make_timestamptz
  timezone overlaps justify_days justify_hours justify_interval isfinite
  generate_series unnest cardinality array_length array_position array_to_string array_remove array_cat array_append array_lower array_upper
  json_array_elements json_array_elements_text jsonb_array_elements jsonb_array_elements_text jsonb_array_length json_array_length
  jsonb_each jsonb_each_text json_each json_each_text jsonb_object_keys json_object_keys jsonb_extract_path jsonb_extract_path_text
  jsonb_typeof json_typeof jsonb_build_object json_build_object jsonb_build_array json_build_array to_json to_jsonb row_to_json
  num_nulls num_nonnulls
`.trim().split(/\s+/));

type Node = Record<string, unknown>;
const names = (list: unknown): string[] => (Array.isArray(list) ? list : []).map((n) => String((n as { String?: { sval?: string } }).String?.sval ?? ""));

function problemIn(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const v of value) { const p = problemIn(v); if (p) return p; }
    return null;
  }
  if (!value || typeof value !== "object") return null;
  for (const [key, child] of Object.entries(value as Node)) {
    // WITH x AS (DELETE …) hides a write inside a SELECT, so every statement node is checked, not just the outer one
    if (/^[A-Z]\w*Stmt$/.test(key) && key !== "SelectStmt") return "Only SELECT queries are allowed.";
    if (key === "intoClause") return "SELECT INTO would create a table, which isn't allowed.";
    if (key === "lockingClause") return "FOR UPDATE / FOR SHARE isn't allowed.";
    if (key === "ParamRef") return "Write values directly in the query; $1-style parameters aren't supported.";
    if (key === "RangeVar") {
      const r = child as { catalogname?: string; schemaname?: string; relname?: string };
      if (r.catalogname || (r.schemaname && r.schemaname !== "public") || /^pg_/i.test(r.relname ?? "")) return "System tables can't be read. Use the views and tables in the guide.";
    }
    if (key === "FuncCall") {
      const path = names((child as Node).funcname);
      const fn = path[path.length - 1];
      const schema = path.length > 1 ? path[path.length - 2] : "";
      const ok = path.length <= 2 && (schema === "app" ? APP_FUNCS.has(fn) : (schema === "" || schema === "pg_catalog") && FUNCS.has(fn));
      if (!ok) return `The function ${path.join(".")}() isn't allowed.`;
    }
    const p = problemIn(child);
    if (p) return p;
  }
  return null;
}

/** Why this SQL may not run, or null when it is a single plain SELECT that uses only allowed tables and functions. */
export async function checkSql(sql: string): Promise<string | null> {
  if (!sql.trim()) return "The query is empty.";
  if (sql.length > MAX_LENGTH) return "That query is too long. Split it into smaller ones.";
  await loadModule();
  let stmts: { stmt?: Node }[];
  try {
    stmts = (parseSync(sql).stmts ?? []) as { stmt?: Node }[];
  } catch (e) {
    return `SQL error: ${(e as Error).message}`;
  }
  if (stmts.length !== 1) return "One statement only.";
  if (!stmts[0].stmt?.SelectStmt) return "Only SELECT queries are allowed.";
  return problemIn(stmts[0].stmt);
}

/** The checked query, cut to `limit` rows. The line break keeps a trailing comment from swallowing the bracket. */
export function limited(sql: string, limit: number): string {
  return `select * from (\n${sql.trim().replace(/;\s*$/, "")}\n) abn_ai_q limit ${limit}`;
}
