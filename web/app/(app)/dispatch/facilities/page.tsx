import Link from "next/link";
import { db, has } from "@/lib/auth";
import { PageHeader } from "@/components/PageHeader";
import { FacilityPinClient, type FacilityRow } from "./FacilityPinClient";

export const metadata = { title: "Facilities & Geofences" };

export default async function FacilitiesPage(props: PageProps<"/dispatch/facilities">) {
  const sp = await props.searchParams;
  const initialId = sp.id ? Number(sp.id) : undefined;
  const d = await db(async (q, u) => ({
    u,
    rows: await q<FacilityRow>(
      `select f.id, f.name, f.address, f.city, f.state, f.zip, f.lat::float8, f.lon::float8, f.radius_mi::float8,
              f.located_by, f.confirmed, f.notes,
              (select count(*)::int from load_stops s where s.facility_id = f.id) stop_count
         from facilities f
        order by f.confirmed asc, (f.lat is null) desc, stop_count desc, f.name
        limit 400`,
    ),
  }), "dispatch.view", "fleet.view");

  return (
    <>
      <PageHeader title="Facilities & Geofences" showFilters={false}>
        <Link className="btn" href="/dispatch">Dispatch board</Link>
        <Link className="btn" href="/map">Live map</Link>
      </PageHeader>
      <p className="muted small" style={{ marginTop: -8, marginBottom: 12 }}>
        Shipper &amp; receiver pins learned from arrivals or geocoder. Click or drag a pin to lock accurate GPS geofences.
      </p>
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      {sp.saved && <div className="success" style={{ marginBottom: 12 }}>Facility geofence saved.</div>}
      <FacilityPinClient rows={d.rows} initialId={initialId} canEdit={has(d.u, "dispatch.edit")} />
    </>
  );
}
