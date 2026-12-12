import "server-only";
import { EventEmitter } from "node:events";
import { Client } from "pg";

/**
 * One LISTEN connection per server process. The database sends a tiny signal
 * (company, topic, and for notifications the user) after every committed change;
 * connected browsers get it over server-sent events and re-read what they show.
 */
export type LiveSignal = { o: number; t: string; u: number | null };

type Hub = { bus: EventEmitter; client: Client | null; connecting: boolean };
const g = globalThis as unknown as { abnLive?: Hub };
const hub: Hub = g.abnLive ?? (g.abnLive = { bus: new EventEmitter(), client: null, connecting: false });
hub.bus.setMaxListeners(0);

async function connect(): Promise<void> {
  if (hub.client || hub.connecting) return;
  hub.connecting = true;
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  const retry = () => {
    if (hub.client === c) hub.client = null;
    c.end().catch(() => {});
    setTimeout(() => { if (hub.bus.listenerCount("signal") > 0) connect(); }, 3000);
  };
  try {
    await c.connect();
    c.on("notification", (m) => {
      try { hub.bus.emit("signal", JSON.parse(m.payload ?? "{}") as LiveSignal); } catch { /* ignore malformed */ }
    });
    c.on("error", retry);
    c.on("end", retry);
    await c.query("listen abn_live");
    hub.client = c;
  } catch (e) {
    console.error("[abn:live]", (e as Error).message);
    retry();
  } finally {
    hub.connecting = false;
  }
}

export function subscribe(orgId: number, userId: number, send: (topic: string) => void): () => void {
  connect();
  const fn = (s: LiveSignal) => {
    if (s.o !== orgId) return;
    if (s.t === "notifications" && s.u !== userId) return;
    send(s.t);
  };
  hub.bus.on("signal", fn);
  return () => { hub.bus.off("signal", fn); };
}
