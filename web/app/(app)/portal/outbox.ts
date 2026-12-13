"use client";

/**
 * IndexedDB offline outbox for /portal.
 * Queues Arrived/Left stop stamps and compressed document uploads when signal drops,
 * then flushes them in FIFO order when connectivity returns.
 */

const DB_NAME = "abn-portal-outbox";
const STORE = "items";
const VERSION = 1;

export type OutboxItem =
  | {
      id?: number;
      kind: "stop";
      stopId: number;
      which: "arrived" | "departed";
      lat: number | null;
      lon: number | null;
      queuedAt: string;
    }
  | {
      id?: number;
      kind: "upload";
      loadId: number;
      docType: string;
      files: { name: string; type: string; blob: Blob }[];
      queuedAt: string;
    };

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
  });
}

function notifyChange() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("abn:outbox"));
  }
}

export async function enqueueOutbox(item: OutboxItem): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).add(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  notifyChange();
}

export async function listOutbox(): Promise<OutboxItem[]> {
  const db = await openDb();
  const rows = await new Promise<OutboxItem[]>((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => resolve((req.result as OutboxItem[]) ?? []);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return rows;
}

export async function countOutbox(): Promise<number> {
  if (typeof indexedDB === "undefined") return 0;
  try {
    const db = await openDb();
    const n = await new Promise<number>((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).count();
      req.onsuccess = () => resolve(req.result ?? 0);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return n;
  } catch {
    return 0;
  }
}

async function removeOutbox(id: number): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export type FlushResult = { synced: number; remaining: number; error: string | null };

let flushing: Promise<FlushResult> | null = null;

export function flushOutbox(): Promise<FlushResult> {
  if (flushing) return flushing;
  flushing = (async () => {
    let synced = 0;
    let error: string | null = null;
    try {
      const items = await listOutbox();
      for (const item of items) {
        if (item.id == null) continue;
        let res: Response;
        if (item.kind === "stop") {
          res = await fetch("/api/portal/stop", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              stopId: item.stopId,
              which: item.which,
              lat: item.lat,
              lon: item.lon,
            }),
          });
        } else {
          const fd = new FormData();
          fd.set("load_id", String(item.loadId));
          fd.set("doc_type", item.docType);
          for (const f of item.files) {
            fd.append("file", f.blob, f.name);
          }
          res = await fetch("/api/portal/upload", { method: "POST", body: fd });
        }

        if (res.ok) {
          await removeOutbox(item.id);
          synced++;
        } else if (res.status === 401 || res.status === 403) {
          error = "Sign in again to sync queued items.";
          break;
        } else if (res.status >= 400 && res.status < 500) {
          const j = await res.json().catch(() => ({}));
          error = j.error ?? "Queued item rejected by server.";
          await removeOutbox(item.id);
        } else {
          error = "Server temporarily unreachable — will retry.";
          break;
        }
      }
    } catch {
      error = "Still offline — items remain safely queued.";
    }
    const remaining = await countOutbox();
    notifyChange();
    return { synced, remaining, error };
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}
