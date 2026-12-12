"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { driverStop } from "./actions";

/** Big Arrived / Left buttons. The phone's location is attached when the driver allows it. */
export function StopButtons({ stopId, arrived, departed }: { stopId: number; arrived: boolean; departed: boolean }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const router = useRouter();
  const tap = (which: "arrived" | "departed") => {
    setMsg(null);
    const send = (lat: number | null, lon: number | null) => start(async () => {
      const r = await driverStop(stopId, which, lat, lon);
      if (r?.error) setMsg(r.error); else router.refresh();
    });
    if (!navigator.geolocation) return send(null, null);
    navigator.geolocation.getCurrentPosition((p) => send(p.coords.latitude, p.coords.longitude), () => send(null, null), { timeout: 8000, maximumAge: 60000 });
  };
  if (departed) return <span className="badge ok">Done</span>;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="row">
        {!arrived && <button className="primary big" disabled={pending} onClick={() => tap("arrived")}>I arrived</button>}
        {arrived && <button className="primary big" disabled={pending} onClick={() => tap("departed")}>I left</button>}
      </div>
      {msg && <span className="small neg">{msg}</span>}
    </div>
  );
}

/** Photo upload: pictures are made smaller on the phone first (faster on bad signal). */
async function shrink(f: File): Promise<Blob> {
  if (!f.type.startsWith("image/") || f.type.includes("hei")) return f;
  const img = await createImageBitmap(f).catch(() => null);
  if (!img) return f;
  const scale = Math.min(1, 2000 / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
  return await new Promise((res) => c.toBlob((b) => res(b ?? f), "image/jpeg", 0.82));
}

export function UploadPaper({ loadId }: { loadId: number }) {
  const [type, setType] = useState("bol");
  const [state, setState] = useState<"idle" | "sending" | "done" | string>("idle");
  const router = useRouter();
  const send = async (files: FileList | null) => {
    if (!files?.length) return;
    setState("sending");
    const fd = new FormData();
    fd.set("load_id", String(loadId)); fd.set("doc_type", type);
    for (const f of Array.from(files)) {
      const b = await shrink(f);
      fd.append("file", b, b === f ? f.name : f.name.replace(/\.[^.]+$/, "") + ".jpg");
    }
    const r = await fetch("/api/portal/upload", { method: "POST", body: fd });
    const j = await r.json().catch(() => ({}));
    setState(r.ok ? "done" : (j.error ?? "Upload failed — try again"));
    if (r.ok) router.refresh();
  };
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="seg small">
        {[["bol", "BOL"], ["pod", "POD"], ["lumper", "Lumper"], ["scale", "Scale"], ["receipt", "Receipt"]].map(([k, l]) => (
          <a key={k} href="#" className={type === k ? "on" : ""} onClick={(e) => { e.preventDefault(); setType(k); }}>{l}</a>))}
      </div>
      <label className="btn primary big" style={{ textAlign: "center" }}>
        {state === "sending" ? "Sending…" : "Take photo / choose file"}
        <input type="file" accept="image/*,application/pdf" capture="environment" multiple hidden onChange={(e) => send(e.target.files)} />
      </label>
      {state === "done" && <span className="small pos">Sent to the office ✓</span>}
      {state !== "idle" && state !== "sending" && state !== "done" && <span className="small neg">{state}</span>}
    </div>
  );
}
