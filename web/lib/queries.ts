import "server-only";
import type { Q } from "./db";

export const entitiesQ = (q: Q) =>
  q<{ id: number; name: string; short_name: string; tonu_enabled: boolean }>(
    "select id, name, short_name, tonu_enabled from entities where active order by id",
  );

/** SQL fragment for the optional company filter on column `col` (param $n). */
export const entityCond = (col: string, n: number) => `($${n}::bigint is null or ${col} = $${n})`;
