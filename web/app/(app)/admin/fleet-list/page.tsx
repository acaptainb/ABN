import Link from "next/link";
import { redirect } from "next/navigation";
import { db, has, homeFor, requireUser } from "@/lib/auth";
import { PageHeader } from "@/components/PageHeader";
import { FleetListForm } from "./FleetListForm";

export const metadata = { title: "Load fleet list" };

export default async function FleetListPage() {
  const u = await requireUser();
  const allowed =
    has(u, "fleet.create", "fleet.edit") &&
    has(u, "drivers.create", "drivers.edit") &&
    has(u, "settlements.edit");
  if (!allowed) redirect(`${homeFor(u)}?denied=1`);

  const companies = await db(
    async (q) => q<{ id: number; short_name: string }>("select id, short_name from entities where active order by id"),
  );

  return (
    <>
      <PageHeader title="Load fleet list" showFilters={false}>
        <a className="btn" href="/api/imports?template=fleet_list" download="abn-fleet-list.xlsx">
          Download empty sheet
        </a>
      </PageHeader>
      <p className="muted" style={{ marginTop: -8, marginBottom: 14 }}>
        <Link href="/admin">Admin</Link> / Upload one Excel file (.xlsx) with your trucks, drivers, pay and trailers.
      </p>

      {companies.length === 0 && (
        <div className="notice" style={{ marginBottom: 12 }}>
          No companies yet. <Link href="/admin/companies/new">Add your company</Link> first so the sheet can match it.
        </div>
      )}

      <FleetListForm companies={companies.map((c) => c.short_name)} />
    </>
  );
}
