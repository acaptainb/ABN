"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Command } from "cmdk";
import {
  AlertTriangle,
  BarChart3,
  Bot,
  Building2,
  ClipboardList,
  DollarSign,
  FileSpreadsheet,
  FileText,
  Fuel,
  Inbox,
  LayoutDashboard,
  Lightbulb,
  Map,
  Plus,
  Receipt,
  Route,
  Search,
  Settings,
  Truck,
  Users,
  Wrench,
} from "lucide-react";

type CmdItem = {
  label: string;
  href: string;
  group: "Operations" | "Money" | "Actions" | "Company";
  keywords?: string;
  perms?: string[];
  icon: React.ComponentType<{ className?: string }>;
};

const ITEMS: CmdItem[] = [
  { label: "Executive Dashboard", href: "/", group: "Operations", keywords: "overview home kpi profit", perms: ["dashboard.view"], icon: LayoutDashboard },
  { label: "Dispatch Board", href: "/dispatch", group: "Operations", keywords: "loads active board", perms: ["dispatch.view"], icon: Route },
  { label: "All Loads", href: "/dispatch/loads", group: "Operations", keywords: "freight shipments history", perms: ["dispatch.view", "finance.view"], icon: ClipboardList },
  { label: "Facilities & Geofences", href: "/dispatch/facilities", group: "Operations", keywords: "pins shippers receivers docks", perms: ["dispatch.view", "fleet.view"], icon: Map },
  { label: "Dispatch & Billing Reconciliation", href: "/dispatch/reconcile", group: "Operations", keywords: "unbilled mismatches unmatched", perms: ["dispatch.view", "finance.view"], icon: ClipboardList },
  { label: "Live Fleet Map", href: "/map", group: "Operations", keywords: "gps tracking maplibre", perms: ["fleet.view", "dispatch.view"], icon: Map },
  { label: "AI Inbox", href: "/inbox", group: "Operations", keywords: "rate con email ocr review", perms: ["dispatch.view", "finance.view"], icon: Inbox },
  { label: "Fleet & Trucks", href: "/trucks", group: "Operations", keywords: "units tractor equipment", perms: ["fleet.view", "dispatch.view"], icon: Truck },
  { label: "Drivers & People", href: "/people", group: "Operations", keywords: "drivers owners employees", perms: ["drivers.view"], icon: Users },
  { label: "Maintenance & Shop", href: "/maintenance", group: "Operations", keywords: "repairs pm oil inspection", perms: ["maintenance.view"], icon: Wrench },
  { label: "Document Center", href: "/documents", group: "Operations", keywords: "bol pod insurance files", perms: ["documents.view"], icon: FileText },
  { label: "DOT Files", href: "/compliance", group: "Operations", keywords: "audit compliance qualification medical mvr clearinghouse", perms: ["drivers.view", "fleet.view"], icon: FileText },
  { label: "Safety: Accidents & Inspections", href: "/safety", group: "Operations", keywords: "accident crash roadside inspection violation register claim", perms: ["drivers.view", "fleet.view"], icon: AlertTriangle },
  { label: "Driver Calendar & Days Off", href: "/time-off", group: "Operations", keywords: "home time vacation availability free drivers schedule", perms: ["dispatch.view", "drivers.view"], icon: Users },
  { label: "Telegram: Chat & Found Facts", href: "/telegram", group: "Operations", keywords: "group chat drivers messages import bot learning", perms: ["dispatch.edit", "drivers.edit"], icon: Bot },
  { label: "Announcements", href: "/announcements", group: "Operations", keywords: "message drivers office broadcast telegram news", icon: ClipboardList },
  { label: "Alerts & Fraud Rules", href: "/alerts", group: "Operations", keywords: "f5 fuel fraud leaks", perms: ["alerts.view"], icon: AlertTriangle },
  { label: "Insights & Scorecards", href: "/insights", group: "Operations", keywords: "mpg drift performance", perms: ["dashboard.view", "reports.view", "finance.view", "maintenance.view"], icon: Lightbulb },
  { label: "Keep vs. Replace Truck ROI", href: "/insights?tab=roi", group: "Operations", keywords: "repairs downtime replacement roi", perms: ["dashboard.view", "reports.view", "finance.view", "maintenance.view"], icon: Lightbulb },
  { label: "ABN AI Assistant", href: "/ai", group: "Operations", keywords: "ask sql local ollama", perms: ["ai.view"], icon: Bot },

  { label: "Fuel & Cards", href: "/fuel", group: "Money", keywords: "tcs mudflap mpg diesel", perms: ["fleet.view", "finance.view"], icon: Fuel },
  { label: "Invoices & Receivables", href: "/finance/invoices", group: "Money", keywords: "ar billing aging", perms: ["finance.view"], icon: Receipt },
  { label: "Factoring & Reserves", href: "/finance/factoring", group: "Money", keywords: "otr solutions advance fee reserve", perms: ["finance.view"], icon: DollarSign },
  { label: "Payments Received", href: "/finance/payments", group: "Money", keywords: "deposits remittances", perms: ["finance.view"], icon: DollarSign },
  { label: "Expenses & Bank", href: "/expenses", group: "Money", keywords: "categorize transactions", perms: ["finance.view"], icon: DollarSign },
  { label: "Settlements", href: "/settlements", group: "Money", keywords: "driver pay statements", perms: ["settlements.view"], icon: DollarSign },
  { label: "Reports & IFTA", href: "/reports", group: "Money", keywords: "cpa export pnl lanes", perms: ["reports.view", "dispatch.view", "finance.view"], icon: BarChart3 },
  { label: "Budget vs. Actual", href: "/reports?r=budget", group: "Money", keywords: "planned spending limit", perms: ["reports.view", "finance.view"], icon: BarChart3 },
  { label: "Scheduled Reports", href: "/reports?r=scheduled", group: "Money", keywords: "daily ops weekly money month close ifta pdf", perms: ["reports.view", "dispatch.view", "finance.view"], icon: BarChart3 },
  { label: "Imports", href: "/imports", group: "Money", keywords: "csv upload tcs mudflap bank", perms: ["imports.view", "imports.create"], icon: FileSpreadsheet },

  { label: "New Load", href: "/dispatch/loads/new", group: "Actions", keywords: "create dispatch rate con", perms: ["dispatch.create", "dispatch.edit"], icon: Plus },
  { label: "New Invoice", href: "/finance/invoices/new", group: "Actions", keywords: "bill broker customer", perms: ["finance.create", "finance.edit"], icon: Plus },
  { label: "Notifications", href: "/notifications", group: "Company", keywords: "bell unread", icon: AlertTriangle },
  { label: "Company Admin", href: "/admin", group: "Company", keywords: "settings users roles email", perms: ["settings.view", "settings.edit", "fleet.edit", "drivers.edit", "finance.edit", "settlements.manage", "employees.view", "employees.manage"], icon: Settings },
  { label: "Preferences & Thresholds", href: "/admin/preferences", group: "Company", keywords: "timezone detention geofence reports schedule", perms: ["settings.view", "settings.edit"], icon: Settings },
  { label: "Samsara ELD & GPS", href: "/admin/samsara", group: "Company", keywords: "samsara token eld gps faults dvirs match", perms: ["settings.view", "settings.edit", "settings.manage"], icon: Truck },
  { label: "Account & Security", href: "/account", group: "Company", keywords: "password 2fa sessions", icon: Building2 },
];

export function CommandBar({ perms }: { perms: string[] }) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const router = useRouter();
  const all = perms.includes("*");

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("abn:cmdk", onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("abn:cmdk", onOpen);
    };
  }, []);

  const visible = React.useMemo(
    () => ITEMS.filter((item) => all || !item.perms || item.perms.some((p) => perms.includes(p))),
    [all, perms],
  );

  const go = (href: string) => {
    setOpen(false);
    setQuery("");
    router.push(href);
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/75" />
        <DialogPrimitive.Content
          aria-label="Command palette"
          className="fixed left-1/2 top-[18vh] z-50 w-full max-w-lg -translate-x-1/2 overflow-hidden rounded-lg border border-[#27272A] bg-[#111114] text-zinc-100 shadow-2xl focus:outline-none"
        >
          <DialogPrimitive.Title className="sr-only">Command Bar</DialogPrimitive.Title>
          <Command className="flex flex-col" loop>
            <div className="flex items-center gap-2 border-b border-[#27272A] px-3 py-2.5">
              <Search className="h-4 w-4 shrink-0 text-zinc-500" />
              <Command.Input
                value={query}
                onValueChange={setQuery}
                placeholder="Jump to screen, action, or search records…"
                className="flex-1 border-0 bg-transparent p-0 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:ring-0 focus:shadow-none"
              />
              <kbd className="rounded border border-[#27272A] bg-[#09090B] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                ESC
              </kbd>
            </div>
            <Command.List className="max-h-[340px] overflow-y-auto p-1.5">
              <Command.Empty className="py-6 text-center text-xs text-zinc-500">
                No matching screen. Press Enter or click below to search database records.
              </Command.Empty>
              {query.trim().length > 0 && (
                <Command.Group heading="Search Database" className="px-1 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                  <Command.Item
                    value={`search-records-${query}`}
                    onSelect={() => go(`/search?q=${encodeURIComponent(query.trim())}`)}
                    className="flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-xs text-zinc-200 aria-selected:bg-[#18181B] aria-selected:text-zinc-50"
                  >
                    <Search className="h-3.5 w-3.5 text-blue-400" />
                    <span>
                      Search all records for <strong className="font-mono text-zinc-100">&ldquo;{query.trim()}&rdquo;</strong>
                    </span>
                  </Command.Item>
                </Command.Group>
              )}
              {(["Operations", "Money", "Actions", "Company"] as const).map((group) => {
                const list = visible.filter((i) => i.group === group);
                if (!list.length) return null;
                return (
                  <Command.Group
                    key={group}
                    heading={group}
                    className="px-1 py-1 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-zinc-500"
                  >
                    {list.map((item) => {
                      const Icon = item.icon;
                      return (
                        <Command.Item
                          key={item.href}
                          value={`${item.label} ${item.keywords ?? ""}`}
                          onSelect={() => go(item.href)}
                          className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-2 text-[13px] font-normal text-zinc-300 aria-selected:bg-[#18181B] aria-selected:text-zinc-50"
                        >
                          <span className="flex items-center gap-2.5">
                            <Icon className="h-3.5 w-3.5 text-zinc-400" />
                            <span>{item.label}</span>
                          </span>
                          <span className="font-mono text-[10.5px] text-zinc-500">{item.href}</span>
                        </Command.Item>
                      );
                    })}
                  </Command.Group>
                );
              })}
            </Command.List>
          </Command>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
