import Link from "next/link";
import { db } from "@/lib/auth";
import { PageHeader } from "@/components/PageHeader";
import { LoadForm } from "../../LoadForm";
import { loadFormOptions } from "../../options";
import { saveLoad } from "../../actions";

export const metadata = { title: "New load" };

export default async function NewLoad(props: PageProps<"/dispatch/loads/new">) {
  const sp = await props.searchParams;
  const o = await db((q) => loadFormOptions(q), "dispatch.create", "dispatch.edit");
  return (
    <>
      <PageHeader title="New load" showFilters={false} />
      <p className="muted" style={{ marginTop: -8 }}><Link href="/dispatch">Dispatch</Link> / New load</p>
      {sp.error && <div className="error" style={{ marginBottom: 12 }}>{String(sp.error)}</div>}
      {o.entities.length === 0 && <div className="notice" style={{ marginBottom: 12 }}>Add your company (LLC) first in <Link href="/admin/companies/new">Admin → Companies</Link>.</div>}
      <LoadForm action={saveLoad.bind(null, null)} submit="Create load" {...o} />
    </>
  );
}
