"use server";
import { redirect } from "next/navigation";
import { anon } from "@/lib/db";
import { endSession, hashPassword, startSession, verifyPassword } from "@/lib/auth";

export type FormState = { error?: string } | undefined;

export async function login(_: FormState, fd: FormData): Promise<FormState> {
  const email = String(fd.get("email") ?? "").trim();
  const password = String(fd.get("password") ?? "");
  const [u] = await anon<{ id: number; password_hash: string | null; active: boolean }>(
    "select * from app.find_login($1)",
    [email],
  );
  if (!u || !u.active || !verifyPassword(password, u.password_hash)) {
    return { error: "Email or password is wrong." };
  }
  await anon("select app.mark_sign_in($1)", [u.id]);
  await startSession(u.id);
  redirect("/");
}

export async function setupAdmin(_: FormState, fd: FormData): Promise<FormState> {
  const name = String(fd.get("name") ?? "").trim();
  const email = String(fd.get("email") ?? "").trim();
  const password = String(fd.get("password") ?? "");
  if (!name || !email) return { error: "Name and email are required." };
  if (password.length < 10) return { error: "Use a password of at least 10 characters." };
  try {
    const [r] = await anon<{ id: number }>("select app.bootstrap_admin($1,$2,$3) as id", [name, email, hashPassword(password)]);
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
