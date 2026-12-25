// Fill in truck roads for the DEMO database's open loads. Run from web/: demo.sh does it.
import { createRequire } from "node:module";
import { parseValhalla, valhallaRequest } from "../web/lib/truck-route.ts";

const pg = createRequire(process.cwd() + "/")("pg");
const db = new pg.Client({ connectionString: `postgres://${process.env.USER}@localhost:5432/abn_demo` });
await db.connect();
const { rows } = await db.query(
  `select l.id, l.weight_lbs::float8 w, json_agg(json_build_object('lat', s.lat, 'lon', s.lon) order by s.seq) stops
     from loads l join load_stops s on s.load_id = l.id and s.lat is not null and s.lon is not null
    where l.dispatch_status not in ('completed', 'cancelled') group by l.id having count(*) > 1`);
let done = 0;
for (const r of rows) {
  const res = await fetch("http://127.0.0.1:8002/route", { method: "POST", body: JSON.stringify(valhallaRequest(r.stops, r.w)), signal: AbortSignal.timeout(8000) });
  const road = res.ok ? parseValhalla(await res.json()) : null;
  if (!road) continue;
  await db.query("update loads set route_polyline = $2, route_miles = $3 where id = $1", [r.id, road.polyline, road.miles]);
  done++;
}
await db.end();
console.log(`Truck roads: ${done} of ${rows.length} open loads`);
