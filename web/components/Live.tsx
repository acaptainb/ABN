"use client";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

/**
 * One live connection per browser tab (server-sent events from /api/live).
 * Components ask for the topics they care about; signals carry no data.
 */
type Listener = (topic: string) => void;
const Ctx = createContext<{ on: (fn: Listener) => () => void; connected: boolean } | null>(null);

export function LiveProvider({ children }: { children: React.ReactNode }) {
  const listeners = useRef(new Set<Listener>());
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    const es = new EventSource("/api/live");
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.addEventListener("change", (e) => listeners.current.forEach((fn) => fn((e as MessageEvent).data)));
    return () => es.close();
  }, []);
  const [api] = useState(() => ({
    on: (fn: Listener) => { listeners.current.add(fn); return () => { listeners.current.delete(fn); }; },
  }));
  return <Ctx.Provider value={{ ...api, connected }}>{children}</Ctx.Provider>;
}

/** Call `fn` (at most once per `wait` ms) when one of the topics changes. */
export function useLive(topics: string[], fn: () => void, wait = 1000) {
  const ctx = useContext(Ctx);
  const fnRef = useRef(fn);
  useEffect(() => { fnRef.current = fn; });
  const key = topics.join(",");
  useEffect(() => {
    if (!ctx) return;
    const wanted = new Set(key.split(","));
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pending = false;
    const fire = () => {
      timer = null;
      // don't redraw under someone typing, or in a hidden tab — catch up afterwards
      const a = document.activeElement;
      if (document.hidden || (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.closest("form"))) { pending = true; return; }
      pending = false;
      fnRef.current();
    };
    const off = ctx.on((t) => { if (wanted.has(t) && !timer) timer = setTimeout(fire, wait); });
    const resume = () => { if (pending && !timer) timer = setTimeout(fire, 150); };
    document.addEventListener("visibilitychange", resume);
    document.addEventListener("focusout", resume);
    return () => { off(); if (timer) clearTimeout(timer); document.removeEventListener("visibilitychange", resume); document.removeEventListener("focusout", resume); };
  }, [ctx, key, wait]);
}

/** Re-render the current page's server data when one of the topics changes. */
export function LiveRefresh({ topics, wait }: { topics: string[]; wait?: number }) {
  const router = useRouter();
  useLive(topics, () => router.refresh(), wait);
  return null;
}

export function LiveDot() {
  const ctx = useContext(Ctx);
  if (!ctx) return null;
  return <span suppressHydrationWarning className={`live-dot ${ctx.connected ? "on" : ""}`} title={ctx.connected ? "Live — screens update by themselves" : "Reconnecting…"} />;
}
