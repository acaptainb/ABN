import Link from "next/link";
import { db } from "@/lib/auth";
import { PageHeader } from "@/components/PageHeader";
import { LoadForm } from "../../LoadForm";
import { loadFormOptions } from "../../options";
import { saveLoad } from "../../actions";

export const metadata = { title: "New load" };

export default async function NewLoad(props: PageProps<"/dispatch/loads/new">) {
  const sp = await props.searchParams;
  const fromId = typeof sp.from === "string" && /^\d{1,15}$/.test(sp.from) ? Number(sp.from) : 0;
  const data = await db(async (q, u) => {
    const opts = await loadFormOptions(q);
    if (!fromId) return { opts, isOwner: u.isOwner, template: undefined };
    const [src] = await q<{
      customer_id: number | null;
      entity_id: number;
      trailer_id: number | null;
      revenue_cents: number;
      equipment: string | null;
      weight_lbs: number | null;
      commodity: string | null;
      instructions: string | null;
      loaded_miles: number | null;
      reefer_temp_f: number | null;
      reefer_mode: string | null;
      precool_required: boolean;
    }>(
      `select customer_id, entity_id, trailer_id, revenue_cents, equipment, weight_lbs::float8, commodity, instructions, loaded_miles::float8,
              reefer_temp_f, reefer_mode, precool_required
         from loads where id = $1`,
      [fromId],
    );
    if (!src) return { opts, isOwner: u.isOwner, template: undefined };
    const stops = await q<{ kind: string; facility: string | null; address: string | null; city: string; state: string; zip: string | null; notes: string | null }>(
      "select kind, facility, address, city, state, zip, notes from load_stops where load_id = $1 order by seq",
      [fromId],
    );
    return {
      opts,
      isOwner: u.isOwner,
      template: {
        load_number: "",
        customer_id: src.customer_id,
        entity_id: opts.entities.some((e) => e.id === src.entity_id) ? src.entity_id : null,
        truck_id: null,
        trailer_id: src.trailer_id,
        person_id: null,
        rate: (src.revenue_cents / 100).toFixed(2),
        equipment: src.equipment ?? "",
        weight_lbs: src.weight_lbs?.toString() ?? "",
        commodity: src.commodity ?? "",
        instructions: src.instructions ?? "",
        reference_numbers: "",
        loaded_miles: src.loaded_miles?.toString() ?? "",
        reefer_temp_f: src.reefer_temp_f?.toString() ?? "",
        reefer_mode: src.reefer_mode ?? "",
        precool_required: src.precool_required,
        stops: stops.map((s) => ({
          kind: s.kind,
          facility: s.facility ?? "",
          address: s.address ?? "",
          city: s.city,
          state: s.state,
          zip: s.zip ?? "",
          appt_start: "",
          appt_end: "",
          notes: s.notes ?? "",
        })),
      },
    };
  }, "dispatch.create", "dispatch.edit");
  const { opts: o, isOwner, template } = data;
  return (
    <>
      <PageHeader title="New load" showFilters={false} />
      <p className="muted" style={{ marginTop: -8 }}><Link href="/dispatch">Dispatch</Link> / {template ? `Cloned from load #${fromId}` : "New load"}</p>
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      {o.entities.length === 0 && <div className="notice" style={{ marginBottom: 12 }}>Add your company (LLC) first in <Link href="/admin/companies/new">Admin → Companies</Link>.</div>}
      <LoadForm action={saveLoad.bind(null, null)} submit="Create load" initial={template} isOwner={isOwner} {...o} />
    </>
  );
}
