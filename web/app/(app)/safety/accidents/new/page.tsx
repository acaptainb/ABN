import { db } from "@/lib/auth";
import { PageHeader } from "@/components/PageHeader";
import { AccidentForm, options } from "../../lib";

export const metadata = { title: "Record accident" };

export default async function NewAccident() {
  const d = await db(async (q) => ({ o: await options(q), now: (await q<{ t: string }>(`select to_char(now() at time zone app.org_tz(), 'YYYY-MM-DD"T"HH24:MI') t`))[0].t }), "drivers.edit", "fleet.edit", "dispatch.edit");
  return (
    <>
      <PageHeader title="Record accident" showFilters={false} />
      <div className="panel"><AccidentForm o={d.o} now={d.now} edit /></div>
    </>
  );
}
