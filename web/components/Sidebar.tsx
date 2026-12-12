"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useState, useEffect } from "react";

type Item = { href: string; label: string; count?: number; roles?: string[] };
const SECTIONS: { label: string; items: Item[] }[] = [
  { label: "Money", items: [
    { href: "/", label: "Overview" },
    { href: "/trucks", label: "Trucks" },
    { href: "/people", label: "People" },
    { href: "/fuel", label: "Fuel" },
    { href: "/expenses", label: "Expenses" },
    { href: "/alerts", label: "Alerts", roles: ["admin", "owner", "bookkeeper"] },
    { href: "/map", label: "Map" },
  ]},
  { label: "Operations", items: [
    { href: "/imports", label: "Imports", roles: ["admin", "bookkeeper"] },
    { href: "/settlements", label: "Settlements", roles: ["admin", "owner"] },
    { href: "/reports", label: "Reports" },
  ]},
  { label: "Admin", items: [
    { href: "/admin", label: "Admin panel", roles: ["admin", "owner"] },
  ]},
];

export function Sidebar({
  role, name, counts, freshness, logout,
}: {
  role: string; name: string;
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
      <div className="brand"><div className="brand-mark">A</div><div><b>ABN</b><span>Fleet Ledger</span></div></div>
      <nav className="nav">
        {SECTIONS.map((s) => {
          const items = s.items.filter((i) => !i.roles || i.roles.includes(role));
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
        <span>{name} · {role}</span>
        <form action={logout}><button className="small">Sign out</button></form>
      </div>
    </aside>
  );
}

export function MenuButton() {
  return <button className="menu-btn small" onClick={() => window.dispatchEvent(new Event("abn:menu"))} aria-label="Menu">☰</button>;
}
