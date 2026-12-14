"use server";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { baseUrl, hashToken, newToken } from "@/lib/tokens";
import { revalidatePath } from "next/cache";
import { db, has, hashPassword, rethrowNext, type Perm, type SessionUser } from "@/lib/auth";
import { sectionByKey, secPerms, type Field, type Section } from "@/lib/admin-config";
import type { Q } from "@/lib/db";

const ident = (s: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error("bad identifier");
  return `"${s}"`;
};

function parseValue(f: Field, raw: FormDataEntryValue | null, all: FormData): unknown {
  if (f.type === "bool") return all.get(f.name) === "on";
  if (f.type === "perms") return all.getAll(f.name).map(String).filter((x) => /^[a-z_]+\.(view|create|edit|approve|manage)$/.test(x));
  const v = raw == null ? "" : String(raw).trim();
  if (v === "") return f.type === "tags" ? [] : null;
  switch (f.type) {
    case "number": case "percent": {
      const n = Number(v.replace(/[,%\s]/g, ""));
      if (!Number.isFinite(n)) throw new UserError(`${f.label} must be a number`);
      return n;
    }
    case "money": {
      // dollars in, integer cents out — no floats stored
      const m = v.replace(/[$,\s]/g, "");
      if (!/^-?\d+(\.\d{1,2})?$/.test(m)) throw new UserError(`${f.label} must be a dollar amount like 1250.00`);
      const [whole, frac = ""] = m.replace("-", "").split(".");
      const cents = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
      return m.startsWith("-") ? -cents : cents;
    }
    case "tags": return v.split(",").map((x) => x.trim()).filter(Boolean);
    case "json":
      try { return JSON.stringify(JSON.parse(v)); } catch { throw new UserError(`${f.label} must be valid JSON`); }
    default: return v;
  }
}

class UserError extends Error {}

/** Turn database errors into something a person can act on. */
function friendly(e: unknown): string {
  const err = e as { code?: string; message?: string; constraint?: string; detail?: string };
  if (e instanceof UserError) return err.message!;
  switch (err.code) {
    case "23505": {
      if (err.constraint?.startsWith("budgets_")) return "There is already a budget for this company, type and month. Change that one.";
      const m = /Key \((.+?)\)=\((.+?)\)/.exec(err.detail ?? "");
      return m ? `${m[1].replaceAll("_", " ")} “${m[2]}” is already used.` : `That already exists (${(err.constraint ?? "").replace(/_key$/, "").replaceAll("_", " ")}).`;
    }
    case "23P01": return "That overlaps an existing record for the same dates (e.g. a person already assigned, or the card already active).";
    case "23503": return "It's still referenced by other records. Archive it instead of deleting.";
    case "23514":
      if (err.constraint === "fuel_cards_last4_check") return "Last 4 must be exactly 4 letters or digits.";
      if (err.constraint?.startsWith("alert_exceptions_")) return "An exception needs a truck, a person or a text of at least 4 letters, and a reason of at least 5.";
      if (err.constraint?.startsWith("lane_floors_")) return "Enter a minimum cents per mile or a minimum flat rate.";
      if (err.constraint === "pay_tiers_amount" || err.constraint === "overrides_amount") return "Enter a percent, or a rate in cents for per-load and per-mile pay.";
      return `A value isn't allowed (${err.constraint}).`;
    case "23502": return "A required field is missing.";
    case "42501": return "Your role can't make this change.";
    case "P0001": return err.message ?? "Rejected by a database rule.";
    case "22P02": case "22007": case "22008": return "A value has the wrong format.";
  }
  console.error(e);
  return "Something went wrong saving this. Nothing was changed.";
}

function assertEditor(sec: Section, u: SessionUser, creating: boolean) {
  const p = secPerms(sec);
  if (!has(u, (creating ? p.create : p.edit) as Perm, p.edit as Perm)) throw new UserError("Your role can't change this section.");
}

export async function saveRecord(key: string, id: string | null, fd: FormData) {
  const sec = sectionByKey(key);
  if (!sec) throw new Error("unknown section");
  const pk = sec.pk ?? "id";
  let dest = `/admin/${key}`;
  try {
    dest = await db(async (q, u) => {
      assertEditor(sec, u, !id);
      const cols: string[] = [];
      const vals: unknown[] = [];
      for (const f of sec.fields) {
        if (f.virtual) continue;
        if (id && f.createOnly) continue;
        if (!id && f.editOnly) continue;
        const v = parseValue(f, fd.get(f.name), fd);
        if (f.required && (v == null || v === "")) throw new UserError(`${f.label} is required`);
        if (!id && v === null) continue;
        cols.push(f.name);
        vals.push(v);
      }
      const row = Object.fromEntries(cols.map((c, i) => [c, vals[i]]));

      // ── section-specific rules ──
      if (sec.key === "users") {
        const pw = String(fd.get("password") ?? "");
        if (pw) {
          if (pw.length < 10) throw new UserError("Passwords need at least 10 characters.");
          cols.push("password_hash"); vals.push(hashPassword(pw));
        }
        const i = cols.indexOf("email"); vals[i] = String(vals[i]).toLowerCase();
        if (id && Number(id) === u.id && row.active === false) throw new UserError("You can't deactivate yourself.");
      }
      if (sec.key === "roles") {
        const k = cols.indexOf("key");
        if (k >= 0 && !/^[a-z][a-z0-9_]{1,30}$/.test(String(vals[k]))) throw new UserError("Short key: lowercase letters, numbers and _ only.");
        if (id) {
          const [r] = await q<{ is_owner: boolean }>("select is_owner from roles where id = $1", [id]);
          if (r?.is_owner) { const i = cols.indexOf("perms"); if (i >= 0) { cols.splice(i, 1); vals.splice(i, 1); } }
        }
      }
      if (sec.key === "fuel-cards" && row.status !== "active" && !row.end_date) {
        vals[cols.indexOf("end_date")] = new Date().toISOString().slice(0, 10);
      }
      if (sec.key === "pay-tiers" && id) {
        const [cur] = await q<{ code: string; basis: string; percent: number | null; rate_cents: number | null; team_model: string; extra_stop_cents: number }>(
          "select code, basis, percent::float8, rate_cents::float8, team_model, extra_stop_cents from pay_tiers where id = $1",
          [id],
        );
        const curPct = cur?.percent == null ? null : Number(cur.percent);
        const curRate = cur?.rate_cents == null ? null : Number(cur.rate_cents);
        if (cur && (cur.basis !== row.basis || curPct !== row.percent || curRate !== row.rate_cents || cur.team_model !== row.team_model || cur.extra_stop_cents !== row.extra_stop_cents) && fd.get("confirm") !== cur.code) {
          throw new UserError(`Changing a standard tier's pay terms needs confirmation: type "${cur.code}".`);
        }
      }
      if (sec.key === "budgets" && row.from_month) {
        vals[cols.indexOf("from_month")] = String(row.from_month).slice(0, 8) + "01";
      }
      if (sec.key === "targets" && row.month) {
        vals[cols.indexOf("month")] = String(row.month).slice(0, 8) + "01";
      }
      if (sec.key === "recurring-costs" && id) {
        const [cur] = await q<{ amount_cents: number; start_date: string; end_date: string | null }>(
          "select amount_cents, start_date, end_date from recurring_costs where id = $1", [id]);
        if (cur && cur.amount_cents !== row.amount_cents) {
          const eff = String(fd.get("effective_date") ?? "");
          if (!eff) throw new UserError("You changed the amount: set “Change takes effect” so history keeps the old amount.");
          if (eff <= cur.start_date) throw new UserError("The change must take effect after the cost started.");
          await q("update recurring_costs set end_date = ($2::date - 1) where id = $1", [id, eff]);
          const ins = cols.filter((c) => c !== "start_date" && c !== "end_date");
          const insVals = ins.map((c) => vals[cols.indexOf(c)]);
          const [r] = await q<{ id: number }>(
            `insert into recurring_costs (${ins.map(ident).join(",")}, start_date, end_date, replaces_id)
             values (${ins.map((_, i) => `$${i + 1}`).join(",")}, $${ins.length + 1}, $${ins.length + 2}, $${ins.length + 3}) returning id`,
            [...insVals, eff, cur.end_date, id],
          );
          return `/admin/${key}/${r.id}?saved=replaced`;
        }
      }

      let wasOpen = false;
      if (sec.key === "assignments" && id) {
        const [cur] = await q<{ end_date: string | null }>("select end_date from truck_assignments where id = $1", [id]);
        wasOpen = cur?.end_date == null;
      }

      let newId: string;
      if (id) {
        await q(`update ${ident(sec.table)} set ${cols.map((c, i) => `${ident(c)} = $${i + 1}`).join(", ")} where ${ident(pk)} = $${cols.length + 1}`, [...vals, id]);
        newId = id;
      } else {
        const [r] = await q<Record<string, unknown>>(
          `insert into ${ident(sec.table)} (${cols.map(ident).join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")}) returning ${ident(pk)} as pk`,
          vals,
        );
        newId = String(r.pk);
      }

      // Ending an assignment: offer the replacement straight away (§10.4)
      if (sec.key === "assignments" && wasOpen && row.end_date) {
        const next = new Date(String(row.end_date) + "T12:00:00"); next.setDate(next.getDate() + 1);
        return `/admin/assignments/new?truck_id=${row.truck_id}&start_date=${next.toISOString().slice(0, 10)}&ended=1`;
      }
      return `/admin/${key}/${encodeURIComponent(newId)}?saved=1`;
    });
  } catch (e) {
    rethrowNext(e);
    const msg = friendly(e);
    const back = id ? `/admin/${key}/${encodeURIComponent(id)}` : `/admin/${key}/new`;
    redirect(`${back}?error=${encodeURIComponent(msg)}`);
  }
  revalidatePath("/", "layout");
  redirect(dest);
}

export async function archiveRecord(key: string, id: string) {
  const sec = sectionByKey(key);
  if (!sec || !sec.archive) throw new Error("not archivable");
  let msg = "archived";
  try {
    await db(async (q, u) => {
      assertEditor(sec, u, false);
      if (sec.key === "users" && Number(id) === u.id) throw new UserError("You can't deactivate yourself.");
      if (sec.archive === "active") await q(`update ${ident(sec.table)} set active = not active where id = $1`, [id]);
      else await q(`update ${ident(sec.table)} set end_date = coalesce(end_date, current_date) ${sec.key === "fuel-cards" ? ", status = case when status = 'active' then 'closed' else status end" : ""} where id = $1`, [id]);
    });
  } catch (e) {
    rethrowNext(e);
    msg = friendly(e);
    redirect(`/admin/${key}/${id}?error=${encodeURIComponent(msg)}`);
  }
  revalidatePath("/", "layout");
  redirect(`/admin/${key}/${id}?saved=${msg}`);
}

export async function deleteRecord(key: string, id: string) {
  const sec = sectionByKey(key);
  if (!sec) throw new Error("unknown section");
  try {
    await db(async (q: Q) => {
      await q(`delete from ${ident(sec.table)} where ${ident(sec.pk ?? "id")} = $1`, [id]);
    }, secPerms(sec).remove as Perm);
  } catch (e) {
    rethrowNext(e);
    redirect(`/admin/${key}/${encodeURIComponent(id)}?error=${encodeURIComponent(friendly(e))}`);
  }
  revalidatePath("/", "layout");
  redirect(`/admin/${key}?saved=deleted`);
}

/** One-time invite or password-reset link, shown once to the admin (and optionally queued for email delivery). */
export async function createLink(id: string, kind: "invite" | "reset", sendEmail = false) {
  const token = newToken();
  let linkUrl = `${await baseUrl()}/link/${token}`;
  try {
    await db(async (q) => {
      let recipient: string | null = null;
      let userName = "there";
      let orgName = "ABN";
      if (sendEmail) {
        const [u] = await q<{ email: string | null; name: string; org_name: string }>(
          "select u.email, u.name, o.name org_name from users u join orgs o on o.id = u.org_id where u.id = $1",
          [id],
        );
        if (!u?.email) throw new UserError("This user has no email address.");
        const [mb] = await q<{ c: number }>("select count(*)::int c from mailboxes where active");
        if (!mb?.c) throw new UserError("Configure an active Gmail mailbox in Admin -> Email before emailing links.");
        // the person opens it somewhere else: a link to this computer's own "localhost" would be dead
        const [site] = await q<{ url: string | null }>("select value #>> '{}' url from settings where key = 'app_url'");
        if (/^https:\/\//.test(site?.url ?? "")) linkUrl = `${site.url!.replace(/\/+$/, "")}/link/${token}`;
        if (!linkUrl.startsWith("https://") || /\/\/(localhost|127\.|\[::1\])/.test(linkUrl)) throw new UserError("Set the public address of ABN first (Admin → Preferences). Until then, create the link and give it to them yourself.");
        recipient = u.email;
        userName = u.name;
        orgName = u.org_name;
      }
      await q("update auth_tokens set used_at = now() where user_id = $1 and used_at is null", [id]);
      await q("insert into auth_tokens (user_id, kind, token_hash, expires_at) values ($1, $2, $3, now() + $4::interval)",
        [id, kind, hashToken(token), kind === "invite" ? "7 days" : "24 hours"]);
      if (sendEmail && recipient) {
        const subject = kind === "invite" ? `Your ${orgName} account invite` : `Reset your ${orgName} password`;
        const expiry = kind === "invite" ? "7 days" : "24 hours";
        const body = [
          `Hi ${userName},`,
          "",
          kind === "invite"
            ? `You were invited to ${orgName}. Open this one-time link (valid for ${expiry}) to set your password:`
            : `Use this one-time link (valid for ${expiry}) to set a new password for ${orgName}:`,
          "",
          linkUrl,
          "",
          "If you did not expect this message, you can ignore it.",
        ].join("\n");
        await q(
          `insert into outbound_emails (recipient, kind, subject, body_text, link_url)
           values ($1, $2, $3, $4, $5)`,
          [recipient, kind, subject, body, linkUrl],
        );
      }
    }, "employees.edit", "employees.manage");
  } catch (e) {
    rethrowNext(e);
    redirect(`/admin/users/${encodeURIComponent(id)}?error=${encodeURIComponent(friendly(e))}`);
  }
  (await cookies()).set("abn_flash_link", linkUrl, { httpOnly: true, sameSite: "lax", path: "/admin", maxAge: 120 });
  redirect(`/admin/users/${id}?link=${kind}${sendEmail ? "&emailed=1" : ""}`);
}

export async function forceSignOut(id: string) {
  await db(async (q) => { await q("update users set sessions_revoked_at = now() where id = $1", [id]); }, "employees.manage");
  redirect(`/admin/users/${id}?saved=signed+out`);
}

export async function mergeCustomers(dupId: number, fd: FormData) {
  const keepId = Number(fd.get("keep_id") ?? 0);
  if (!Number.isInteger(keepId) || keepId <= 0 || keepId === dupId) {
    redirect(`/admin/customers/${dupId}?error=${encodeURIComponent("Choose a different customer to merge into.")}`);
  }
  try {
    await db(async (q, u) => {
      if (!has(u, "dispatch.edit") || !has(u, "finance.edit")) {
        throw new UserError("Your role needs both dispatch.edit and finance.edit to merge customers.");
      }
      await q("select app.merge_customers($1::bigint, $2::bigint)", [keepId, dupId]);
    });
  } catch (e) {
    rethrowNext(e);
    redirect(`/admin/customers/${dupId}?error=${encodeURIComponent(friendly(e))}`);
  }
  revalidatePath("/", "layout");
  redirect(`/admin/customers/${keepId}?saved=merged`);
}

/** The link to a customer's own page (loads and invoices). Only finance: it shows balances. */
export async function createCustomerPortalLink(customerId: number) {
  let url = "";
  try {
    const token = await db(async (q) => (await q<{ token: string }>("select app.create_customer_portal_link($1::bigint, 90) token", [customerId]))[0].token, "finance.edit");
    url = `${await baseUrl()}/customer/${token}`;
  } catch (e) {
    rethrowNext(e);
    redirect(`/admin/customers/${customerId}?error=${encodeURIComponent(friendly(e))}`);
  }
  (await cookies()).set("abn_flash_link", url, { httpOnly: true, sameSite: "lax", path: "/admin", maxAge: 120 });
  redirect(`/admin/customers/${customerId}?portal_link=1`);
}

export async function revokeCustomerPortalLink(customerId: number, linkId: number) {
  try {
    await db(async (q) => {
      await q("update customer_portal_links set revoked_at = now() where id = $1 and customer_id = $2 and revoked_at is null", [linkId, customerId]);
    }, "finance.edit");
  } catch (e) {
    rethrowNext(e);
    redirect(`/admin/customers/${customerId}?error=${encodeURIComponent(friendly(e))}`);
  }
  revalidatePath(`/admin/customers/${customerId}`);
  redirect(`/admin/customers/${customerId}?saved=1`);
}
