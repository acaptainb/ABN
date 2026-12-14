import "server-only";
import type { Q } from "@/lib/db";

export async function loadFormOptions(q: Q) {
  return {
    entities: await q<{ id: number; label: string }>("select id, short_name label from entities where active order by id"),
    customers: await q<{ id: number; label: string }>("select id, name label from customers where active order by name"),
    trucks: await q<{ id: number; label: string; driver_id: number | null; trailer_id: number | null }>(
      `select t.id, t.unit_no || coalesce(' · ' || s.drivers, '') || case when s.status <> 'available' then ' (' || replace(s.status, '_', ' ') || ')' else '' end label,
              (select a.person_id from truck_assignments a where a.truck_id = t.id and current_date between a.start_date and coalesce(a.end_date, 'infinity') order by a.seat limit 1) driver_id,
              (select tr.id from trailers tr where tr.truck_id = t.id and tr.active order by tr.id limit 1) trailer_id
         from trucks t join truck_status_now s on s.truck_id = t.id where t.active order by t.unit_no`),
    trailers: await q<{ id: number; label: string }>(
      "select id, number || ' (' || replace(type, '_', ' ') || ')' label from trailers where active order by number",
    ),
    people: await q<{ id: number; label: string }>("select id, full_name label from people where active and status = 'active' order by full_name"),
  };
}
