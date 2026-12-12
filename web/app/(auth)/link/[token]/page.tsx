import { anon } from "@/lib/db";
import { hashToken } from "@/lib/tokens";
import { setPasswordFromLink } from "../../actions";
import { AuthForm } from "../../AuthForm";

export const metadata = { title: "Set your password" };

export default async function LinkPage(props: PageProps<"/link/[token]">) {
  const { token } = await props.params;
  const [t] = await anon<{ kind: string; name: string; email: string; org_name: string; valid: boolean }>(
    "select * from app.token_info($1)", [hashToken(token)]);
  return (
    <div className="auth-page">
      <div className="panel auth-card stack">
        <div className="brand"><div className="brand-mark">A</div><div><b>{t?.kind === "invite" ? `Join ${t.org_name}` : "Reset your password"}</b><span>{t?.email ?? "ABN"}</span></div></div>
        {!t || !t.valid ? (
          <div className="error">This link is no longer valid. Ask your administrator for a new one.</div>
        ) : (
          <>
            <p className="muted small">{t.kind === "invite" ? `Welcome, ${t.name}. Choose a password to finish setting up your account.` : "Choose a new password. Your other sessions will be signed out."}</p>
            <AuthForm action={setPasswordFromLink.bind(null, token)} submit="Set password" fields={[
              { name: "password", label: "New password (10+ characters)", type: "password", autoComplete: "new-password" },
              { name: "password2", label: "Repeat password", type: "password", autoComplete: "new-password" },
            ]} />
          </>
        )}
      </div>
    </div>
  );
}
