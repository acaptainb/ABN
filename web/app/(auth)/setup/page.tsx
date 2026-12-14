import { redirect } from "next/navigation";
import { anon } from "@/lib/db";
import { setupAdmin } from "../actions";
import { AuthForm } from "../AuthForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "First-time setup" };

export default async function SetupPage() {
  const [{ needs }] = await anon<{ needs: boolean }>("select app.needs_setup() as needs");
  if (!needs) redirect("/login");
  return (
    <div className="auth-page">
      <div className="panel auth-card stack">
        <div className="brand"><div className="brand-mark">A</div><div><b>Set up ABN</b><span>Create your company and owner account</span></div></div>
        <p className="muted small">This page only works while there are no users. After this, add employees from Admin → Users and set what each role can do in Admin → Roles.</p>
        <AuthForm
          action={setupAdmin}
          submit="Create admin"
          fields={[
            { name: "company", label: "Company name", autoComplete: "organization" },
            { name: "name", label: "Your name", autoComplete: "name" },
            { name: "email", label: "Email", type: "email", autoComplete: "username" },
            { name: "password", label: "Password (10+ characters)", type: "password", autoComplete: "new-password" },
          ]}
        />
      </div>
    </div>
  );
}
