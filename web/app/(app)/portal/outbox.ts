"use client";

/**
 * IndexedDB offline outbox and last-load snapshot for /portal.
 * Queues Arrived/Left stop stamps and compressed document uploads when signal drops,
 * flushes them in FIFO order when connectivity returns, and keeps the last load
 * readable offline.
 */

const DB_NAME = "abn-portal-outbox";
const STORE = "items";
const SNAPSHOT_STORE = "snapshot";
const VERSION = 2;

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
      loadId?: number;
      truckId?: number;
      category?: "load" | "truck";
      docType: string;
      files: { name: string; type: string; blob: Blob }[];
      queuedAt: string;
    }
  | {
      id?: number;
      kind: "checkin";
      payload: Record<string, unknown>;
      queuedAt: string;
    }
  | {
      id?: number;
      kind: "gps";
      ts: string;
      lat: number;
      lon: number;
      speedMph: number | null;
      heading: number | null;
      queuedAt: string;
    };

export type StoredSnapshot<T = unknown> = {
  key: "latest";
  personId: number;
  savedAt: string;
  data: T;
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
      if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) {
        db.createObjectStore(SNAPSHOT_STORE, { keyPath: "key" });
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
  if (typeof indexedDB === "undefined") return [];
  try {
    const db = await openDb();
    const rows = await new Promise<OutboxItem[]>((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).getAll();
      req.onsuccess = () => resolve((req.result as OutboxItem[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return rows;
  } catch {
    return [];
  }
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

export async function savePortalSnapshot<T>(personId: number, data: T): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SNAPSHOT_STORE, "readwrite");
      const rec: StoredSnapshot<T> = {
        key: "latest",
        personId,
        savedAt: new Date().toISOString(),
        data,
      };
      tx.objectStore(SNAPSHOT_STORE).put(rec);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export async function loadPortalSnapshot<T>(personId: number): Promise<StoredSnapshot<T> | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const db = await openDb();
    const rec = await new Promise<StoredSnapshot<T> | null>((resolve, reject) => {
      const tx = db.transaction(SNAPSHOT_STORE, "readonly");
      const req = tx.objectStore(SNAPSHOT_STORE).get("latest");
      req.onsuccess = () => resolve((req.result as StoredSnapshot<T> | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (!rec || rec.personId !== personId) return null;
    return rec;
  } catch {
    return null;
  }
}

export async function clearPortalSnapshot(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SNAPSHOT_STORE, "readwrite");
      tx.objectStore(SNAPSHOT_STORE).delete("latest");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {}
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
        } else if (item.kind === "checkin") {
          res = await fetch("/api/portal/checkin", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(item.payload),
          });
        } else if (item.kind === "gps") {
          res = await fetch("/api/portal/gps", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              ts: item.ts,
              lat: item.lat,
              lon: item.lon,
              speedMph: item.speedMph,
              heading: item.heading,
            }),
          });
        } else {
          const fd = new FormData();
          if (item.loadId) fd.set("load_id", String(item.loadId));
          if (item.truckId) fd.set("truck_id", String(item.truckId));
          if (item.category) fd.set("category", item.category);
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
