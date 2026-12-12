import { redirect } from "next/navigation";
import { readPending2fa } from "@/lib/auth";
import { verify2fa } from "../../actions";
import { AuthForm } from "../../AuthForm";

export const metadata = { title: "Two-step sign-in" };

export default async function Verify() {
  if (!(await readPending2fa())) redirect("/login");
  return (
    <div className="auth-page">
      <div className="panel auth-card stack">
        <div className="brand"><div className="brand-mark">A</div><div><b>Two-step sign-in</b><span>Open your authenticator app</span></div></div>
        <AuthForm action={verify2fa} submit="Verify" fields={[{ name: "code", label: "6-digit code", autoComplete: "one-time-code", inputMode: "numeric" }]} />
      </div>
    </div>
  );
}
