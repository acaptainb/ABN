import { requireUser } from "@/lib/auth";
import { PageHeader } from "@/components/PageHeader";

export const metadata = { title: "Account" };

export default async function Account() {
  const u = await requireUser();
  return (
    <>
      <PageHeader title="Your account" showFilters={false} />
      <div className="panel">
        <dl className="kv"><dt>Name</dt><dd>{u.name}</dd><dt>Email</dt><dd>{u.email}</dd><dt>Company</dt><dd>{u.orgName}</dd><dt>Role</dt><dd>{u.roleName}</dd></dl>
        {u.perms.length === 0 && !u.isOwner && <p className="notice mt">Your role has no access yet. Ask the owner to set your permissions in Admin → Roles.</p>}
      </div>
    </>
  );
}
