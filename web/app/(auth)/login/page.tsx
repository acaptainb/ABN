import { redirect } from "next/navigation";
import { anon } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { login } from "../actions";
import { AuthForm } from "../AuthForm";

export const metadata = { title: "Sign in" };

export default async function LoginPage() {
  const [{ needs }] = await anon<{ needs: boolean }>("select app.needs_setup() as needs");
  if (needs) redirect("/setup");
  if (await getUser()) redirect("/");
  return (
    <div className="auth-page">
      <div className="panel auth-card stack">
        <div className="brand"><div className="brand-mark">A</div><div><b>ABN Fleet Ledger</b><span>Internal — sign in required</span></div></div>
        <AuthForm
          action={login}
          submit="Sign in"
          fields={[
            { name: "email", label: "Email", type: "email", autoComplete: "username" },
            { name: "password", label: "Password", type: "password", autoComplete: "current-password" },
          ]}
        />
      </div>
    </div>
  );
}
