"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import {
  IconLayoutDashboard, IconBulb, IconTool, IconTruck, IconUsers, IconGasStation, IconReceipt, IconAlertTriangle, IconMap2,
  IconFileImport, IconCash, IconChartBar, IconFileInvoice, IconSparkles, IconInbox, IconSettings, IconClipboardList, IconRoute, IconFiles, IconLogout, IconShieldCheck, IconFirstAidKit, IconSpeakerphone, IconCalendarUser, IconBrandTelegram,
} from "@tabler/icons-react";

type Item = { href: string; label: string; icon: React.ComponentType<{ size?: number; stroke?: number }>; perms?: string[] };
const SECTIONS: { label: string; items: Item[] }[] = [
  { label: "Operations", items: [
    { href: "/", label: "Dashboard", icon: IconLayoutDashboard, perms: ["dashboard.view"] },
    { href: "/portal", label: "My work", icon: IconClipboardList, perms: ["portal.view"] },
    { href: "/dispatch", label: "Dispatch", icon: IconRoute, perms: ["dispatch.view"] },
    { href: "/inbox", label: "AI inbox", icon: IconInbox, perms: ["dispatch.view", "finance.view"] },
    { href: "/trucks", label: "Fleet", icon: IconTruck, perms: ["fleet.view", "dispatch.view"] },
    { href: "/people", label: "Drivers", icon: IconUsers, perms: ["drivers.view"] },
    { href: "/time-off", label: "Driver calendar", icon: IconCalendarUser, perms: ["dispatch.view", "drivers.view"] },
    { href: "/map", label: "Live map", icon: IconMap2, perms: ["fleet.view", "dispatch.view"] },
    { href: "/maintenance", label: "Maintenance", icon: IconTool, perms: ["maintenance.view"] },
    { href: "/documents", label: "Documents", icon: IconFiles, perms: ["documents.view"] },
    { href: "/compliance", label: "DOT files", icon: IconShieldCheck, perms: ["drivers.view", "fleet.view"] },
    { href: "/safety", label: "Safety", icon: IconFirstAidKit, perms: ["drivers.view", "fleet.view"] },
    { href: "/alerts", label: "Alerts", icon: IconAlertTriangle, perms: ["alerts.view"] },
    { href: "/announcements", label: "Announcements", icon: IconSpeakerphone, perms: ["dashboard.view", "dispatch.view", "fleet.view", "drivers.view", "finance.view"] },
    { href: "/telegram", label: "Telegram", icon: IconBrandTelegram, perms: ["dispatch.edit", "drivers.edit"] },
    { href: "/insights", label: "Insights", icon: IconBulb, perms: ["dashboard.view", "reports.view", "finance.view", "maintenance.view"] },
    { href: "/ai", label: "ABN AI", icon: IconSparkles, perms: ["ai.view"] },
  ]},
  { label: "Money", items: [
    { href: "/fuel", label: "Fuel", icon: IconGasStation, perms: ["fleet.view", "finance.view"] },
    { href: "/finance/invoices", label: "Invoices", icon: IconFileInvoice, perms: ["finance.view"] },
    { href: "/finance/factoring", label: "Factoring", icon: IconCash, perms: ["finance.view"] },
    { href: "/expenses", label: "Expenses", icon: IconReceipt, perms: ["finance.view"] },
    { href: "/settlements", label: "Settlements", icon: IconCash, perms: ["settlements.view"] },
    { href: "/reports", label: "Reports", icon: IconChartBar, perms: ["reports.view", "dispatch.view", "finance.view"] },
    { href: "/imports", label: "Imports", icon: IconFileImport, perms: ["imports.view", "imports.create"] },
  ]},
  { label: "Company", items: [
    { href: "/admin", label: "Admin", icon: IconSettings, perms: ["settings.view", "settings.edit", "fleet.edit", "drivers.edit", "finance.edit", "settlements.manage", "employees.view", "employees.manage"] },
  ]},
];

export function Sidebar({
  perms, roleName, orgName, name, counts, freshness, showOffice = true, logout,
}: {
  perms: string[]; roleName: string; orgName: string; name: string;
  counts: Record<string, number>;
  freshness: { source: string; latest: string | null; stale: boolean }[];
  showOffice?: boolean;
  logout: () => Promise<void>;
}) {
  const path = usePathname();
  const sp = useSearchParams();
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
  const all = perms.includes("*");

  return (
    <aside className={`sidebar${open ? " open" : ""}`}>
      <div className="brand">
        <div className="brand-mark">A</div>
        <div>
          <b>ABN</b>
          <span>{orgName}</span>
        </div>
      </div>
      <nav className="nav">
        {SECTIONS.map((s) => {
          const items = s.items.filter((i) => (all ? i.href !== "/portal" : !i.perms || i.perms.some((p) => perms.includes(p))));
          if (!items.length) return null;
          return (
            <div key={s.label} className="nav">
              <div className="nav-label">{s.label}</div>
              {items.map((i) => {
                const active = i.href === "/" ? path === "/" : path.startsWith(i.href);
                const c = counts[i.href];
                const Icon = i.icon;
                return (
                  <Link
                    key={i.href}
                    href={i.href + (["/admin", "/documents", "/dispatch", "/ai", "/inbox"].includes(i.href) ? "" : qs)}
                    className={active ? "active" : ""}
                    title={i.label}
                  >
                    <Icon size={17} stroke={1.65} />
                    <span className="label">{i.label}</span>
                    {c ? <span className="count">{c}</span> : null}
                  </Link>
                );
              })}
            </div>
          );
        })}
      </nav>
      {showOffice && freshness.length > 0 && (
        <div className="freshness">
          <div className="nav-label" style={{ padding: "0 0 4px" }}>Data freshness</div>
          {freshness.map((f) => (
            <div key={f.source}>
              <span>{f.source}</span>
              <span className={f.stale ? "stale" : ""}>{f.latest ?? "none"}</span>
            </div>
          ))}
        </div>
      )}
      <div className="user-box">
        <span title={roleName} className="truncate">{name}</span>
        <form action={logout}>
          <button className="small" title="Sign out" aria-label="Sign out">
            <IconLogout size={14} />
          </button>
        </form>
      </div>
    </aside>
  );
}

export function MenuButton() {
  return <button className="menu-btn icon-btn" onClick={() => window.dispatchEvent(new Event("abn:menu"))} aria-label="Menu">☰</button>;
}
