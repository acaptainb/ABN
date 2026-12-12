"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useState, useEffect } from "react";

type Item = { href: string; label: string; count?: number; perms?: string[] };
const SECTIONS: { label: string; items: Item[] }[] = [
  { label: "Money", items: [
    { href: "/", label: "Overview", perms: ["dashboard.view"] },
    { href: "/portal", label: "My work", perms: ["portal.view"] },
    { href: "/trucks", label: "Trucks", perms: ["fleet.view", "dispatch.view"] },
    { href: "/people", label: "People", perms: ["drivers.view"] },
    { href: "/fuel", label: "Fuel", perms: ["fleet.view", "finance.view"] },
    { href: "/expenses", label: "Expenses", perms: ["finance.view"] },
    { href: "/alerts", label: "Alerts", perms: ["alerts.view"] },
    { href: "/map", label: "Map", perms: ["fleet.view", "dispatch.view"] },
  ]},
  { label: "Operations", items: [
    { href: "/imports", label: "Imports", perms: ["imports.view", "imports.create"] },
    { href: "/settlements", label: "Settlements", perms: ["settlements.view"] },
    { href: "/reports", label: "Reports", perms: ["reports.view"] },
  ]},
  { label: "Admin", items: [
    { href: "/admin", label: "Admin panel", perms: ["settings.view", "settings.edit", "fleet.edit", "drivers.edit", "finance.edit", "settlements.manage", "employees.view", "employees.manage"] },
  ]},
];

export function Sidebar({
  perms, roleName, orgName, name, counts, freshness, logout,
}: {
  perms: string[]; roleName: string; orgName: string; name: string;
  counts: Record<string, number>;
  freshness: { source: string; latest: string | null; stale: boolean }[];
  logout: () => Promise<void>;
}) {
  const path = usePathname();
  const sp = useSearchParams();
  // The menu stays open only on the page where it was opened, so navigating closes it.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === path;
  useEffect(() => {
    const t = () => setOpenOn((o) => (o === window.location.pathname ? null : window.location.pathname));
    window.addEventListener("abn:menu", t);
    return () => window.removeEventListener("abn:menu", t);
  }, []);
  const keep = new URLSearchParams();
  for (const k of ["co", "m"]) { const v = sp.get(k); if (v) keep.set(k, v); }
  const qs = keep.toString() ? `?${keep}` : "";

  return (
    <aside className={`sidebar${open ? " open" : ""}`}>
      <div className="brand"><div className="brand-mark">A</div><div><b>ABN</b><span>{orgName}</span></div></div>
      <nav className="nav">
        {SECTIONS.map((s) => {
          const items = s.items.filter((i) =>
            perms.includes("*") ? i.href !== "/portal" : !i.perms || i.perms.some((p) => perms.includes(p)));
          if (!items.length) return null;
          return (
            <div key={s.label} className="nav">
              <div className="nav-label">{s.label}</div>
              {items.map((i) => {
                const active = i.href === "/" ? path === "/" : path.startsWith(i.href);
                const c = counts[i.href];
                return (
                  <Link key={i.href} href={i.href + (i.href.startsWith("/admin") ? "" : qs)} className={active ? "active" : ""}>
                    <span>{i.label}</span>
                    {c ? <span className="count">{c}</span> : null}
                  </Link>
                );
              })}
            </div>
          );
        })}
      </nav>
      <div className="freshness">
        <div className="nav-label" style={{ padding: "0 0 6px" }}>Data freshness</div>
        {freshness.map((f) => (
          <div key={f.source}>
            <span>{f.source}</span>
            <span className={f.stale ? "stale" : ""}>{f.latest ?? "none yet"}</span>
          </div>
        ))}
      </div>
      <div className="user-box">
        <a href="/account" style={{ color: "inherit" }}>{name} · {roleName}</a>
        <form action={logout}><button className="small">Sign out</button></form>
      </div>
    </aside>
  );
}

export function MenuButton() {
  return <button className="menu-btn small" onClick={() => window.dispatchEvent(new Event("abn:menu"))} aria-label="Menu">☰</button>;
}
