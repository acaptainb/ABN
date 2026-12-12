import { requireUser } from "@/lib/auth";
import { PageHeader } from "@/components/PageHeader";

export const metadata = { title: "My work" };

// Driver portal — placeholder until loads and documents are built in Phase 1.
export default async function Portal() {
  const u = await requireUser("portal.view");
  return (
    <>
      <PageHeader title={`Hi, ${u.name.split(" ")[0]}`} showFilters={false} />
      <div className="panel">
        {u.personId ? (
          <div className="empty"><b>Your loads, documents and pay will show here</b>The driver portal is being built next: assigned loads, pickup and delivery details, paperwork upload and settlements.</div>
        ) : (
          <div className="empty"><b>Your login isn&apos;t linked to a driver record yet</b>Ask the office to link your account in Admin → Users.</div>
        )}
      </div>
    </>
  );
}
