"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { IconBell, IconSearch } from "@tabler/icons-react";
import { MenuButton } from "./Sidebar";
import { LiveDot } from "./Live";

function Clock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const t = setInterval(tick, 20_000);
    return () => clearInterval(t);
  }, []);
  if (!now) return null;
  return (
    <span className="clock">
      {now.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "America/Chicago" })} · {now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Chicago", timeZoneName: "short" })}
    </span>
  );
}

export function AppBar({ name, roleName, unread, demo }: { name: string; roleName: string; unread: number; demo?: boolean }) {
  const initials = name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  return (
    <header className="appbar">
      <MenuButton />
      <form action="/search" className="search" role="search">
        <IconSearch size={16} />
        <input name="q" placeholder="Search trucks, drivers, loads, card last 4, payees…" aria-label="Search" />
      </form>
      <span className="spacer" />
      {demo && <span className="badge warn" title="Fake data for demos and testing — not real records or positions">DEMO DATA</span>}
      <LiveDot />
      <Clock />
      <Link href="/notifications" className="icon-btn" aria-label={`${unread} unread notifications`} title="Notifications">
        <IconBell size={18} />
        {unread > 0 && <span className="dot">{unread > 99 ? "99+" : unread}</span>}
      </Link>
      <Link href="/account" className="row" style={{ gap: 8, color: "var(--text)" }} title="Your account">
        <span className="avatar">{initials}</span>
        <span className="small muted" style={{ lineHeight: 1.2 }}><span style={{ color: "var(--text)" }}>{name}</span><br />{roleName}</span>
      </Link>
    </header>
  );
}
