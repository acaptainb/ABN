import { test } from "node:test";
import assert from "node:assert/strict";
import { checkSql, limited } from "../lib/ai/sql-check.ts";

const ok = async (sql: string) => assert.equal(await checkSql(sql), null, sql);
const no = async (sql: string, why: RegExp) => assert.match((await checkSql(sql)) ?? "ALLOWED", why, sql);

test("ordinary questions are allowed", async () => {
  await ok("select unit_no, truck_net_cents from truck_month_pnl where month = date_trunc('month', current_date) order by 2 desc limit 5;");
  await ok("with m as (select app.month_of(pu_date) mo, sum(revenue_cents) c from public.valid_loads group by 1) select mo, c, lag(c) over (order by mo) from m");
  await ok("select extract(day from now() at time zone 'America/Chicago'), trim(' a '), coalesce(null, 1), position('a' in 'ba')");
  await ok("select 1 union all select 2 -- done");
});
test("words the old text filter tripped on are fine as data or names", async () => {
  await ok("select title, updated_at from alerts where title ilike '%drop; delete%'");
  await ok('select count(*) as "update" from loads where status = \'set\'');
});
test("writes are refused, also when hidden", async () => {
  for (const s of ["delete from loads", "update loads set revenue_cents = 0", "drop table loads", "set role postgres", "copy loads to stdout", "do $$ begin end $$", "explain analyze select 1"])
    await no(s, /Only SELECT/);
  await no("with d as (delete from loads returning id) select * from d", /Only SELECT/);
  await no("select * from (with u as (update loads set status = 'x' returning 1) select * from u) q", /Only SELECT/);
  await no("select * into copy_of_loads from loads", /INTO/);
  await no("select * from loads for update", /FOR UPDATE/);
  await no("select 1; delete from loads", /One statement/);
});
test("nobody can switch user, read settings or reach the server", async () => {
  await no("select set_config('app.user_id', '1', true)", /set_config/);
  await no("select pg_catalog.set_config('app.user_id', '1', true)", /set_config/);
  await no("select \"set_config\"('app.user_id', '1', true)", /set_config/);
  await no("select /* x */ SET_CONFIG /* y */ ('app.user_id', '1', true)", /set_config/);
  await no("select * from loads where revenue_cents > (select length(set_config('app.user_id','1',true)))", /set_config/);
  await no("select * from loads order by set_config('app.user_id','1',true)", /set_config/);
  await no("select * from query_to_xml('delete from loads', true, true, '')", /query_to_xml/);
  await no("select pg_read_file('/etc/passwd'), pg_sleep(100)", /pg_read_file/);
  await no("select app.mailbox_secret(1)", /app\.mailbox_secret/);
  await no("select other.month_of(now())", /other\.month_of/);
});
test("system tables are out of reach", async () => {
  for (const s of ["select * from pg_settings", "table pg_roles", "select * from pg_catalog.pg_authid", "select * from information_schema.tables"]) await no(s, /System tables/);
});
test("broken or odd input is reported, not run", async () => {
  await no("selec 1", /syntax error/);
  await no("select 1) x; drop table loads; select * from (select 1", /syntax error/);
  await no("", /empty/);
  await no("select $1", /parameters/);
  await no(`select '${"x".repeat(9000)}'`, /too long/);
});
test("the row limit survives comments and a semicolon", async () => {
  assert.equal(limited("select 1 -- all", 200), "select * from (\nselect 1 -- all\n) abn_ai_q limit 200");
  assert.equal(await checkSql(limited("select 1 -- note", 200)), null);
  assert.equal(await checkSql(limited("select 1;", 200)), null);
});
