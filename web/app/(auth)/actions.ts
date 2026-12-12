"use server";
import { redirect } from "next/navigation";
import { anon } from "@/lib/db";
import { endSession, getUser, hashPassword, homeFor, startSession, verifyPassword } from "@/lib/auth";

export type FormState = { error?: string } | undefined;

export async function login(_: FormState, fd: FormData): Promise<FormState> {
  const email = String(fd.get("email") ?? "").trim();
  const password = String(fd.get("password") ?? "");
  const [u] = await anon<{ id: number; password_hash: string | null; active: boolean; org_active: boolean }>(
    "select * from app.find_login($1)",
    [email],
  );
  if (!u || !u.active || !u.org_active || !verifyPassword(password, u.password_hash)) {
    return { error: "Email or password is wrong." };
  }
  await anon("select app.mark_sign_in($1)", [u.id]);
  await startSession(u.id);
  const me = await getUser();
  redirect(me ? homeFor(me) : "/");
}

export async function setupAdmin(_: FormState, fd: FormData): Promise<FormState> {
  const company = String(fd.get("company") ?? "").trim();
  const name = String(fd.get("name") ?? "").trim();
  const email = String(fd.get("email") ?? "").trim();
  const password = String(fd.get("password") ?? "");
  if (!company || !name || !email) return { error: "Company, name and email are required." };
  if (password.length < 10) return { error: "Use a password of at least 10 characters." };
  try {
    const [r] = await anon<{ id: number }>("select app.bootstrap_admin($1,$2,$3,$4) as id", [company, name, email, hashPassword(password)]);
    await startSession(r.id);
  } catch {
    return { error: "Setup is already done. Sign in instead." };
  }
  redirect("/admin/companies");
}

export async function logout() {
  await endSession();
  redirect("/login");
}
