"use client";
import { useState } from "react";

export function CopyLink({ url }: { url: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="row mt">
      <input readOnly value={url} style={{ flex: 1, minWidth: 260 }} onFocus={(e) => e.currentTarget.select()} />
      <button type="button" onClick={async () => { await navigator.clipboard.writeText(url); setDone(true); }}>{done ? "Copied" : "Copy"}</button>
    </div>
  );
}
