import { db } from "@/lib/auth";
import { PageHeader } from "@/components/PageHeader";
import { InspectionForm, options } from "../../lib";

export const metadata = { title: "Record inspection" };

export default async function NewInspection() {
  const d = await db(async (q) => ({ o: await options(q), today: (await q<{ t: string }>("select (now() at time zone app.org_tz())::date::text t"))[0].t }), "drivers.edit", "fleet.edit");
  return (
    <>
      <PageHeader title="Record roadside inspection" showFilters={false} />
      <div className="panel"><InspectionForm o={d.o} today={d.today} edit /></div>
    </>
  );
}
