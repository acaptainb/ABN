"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

type Chat = { title: string; messages: number; new: number; people: number; from: string; to: string; photos: number; files: number; files_left_out: number; files_missing?: number };
type Answer = { source?: string; chats?: Chat[]; error?: string };

/** Choose the export (zip, or a folder already put into data/telegram-import) → look → load. */
export function ImportChat({ folders }: { folders: string[] }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [seen, setSeen] = useState<Answer | null>(null);
  const [done, setDone] = useState<Answer | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const router = useRouter();

  async function call(what: string, query: string, body?: File) {
    setBusy(what);
    setDone(null);
    let r: Answer;
    try {
      const res = await fetch(`/api/telegram/import?${query}`, { method: "POST", body, headers: body ? { "content-type": "application/octet-stream" } : undefined });
      r = await res.json();
    } catch {
      r = { error: "The connection was cut. A large chat may still be loading: check the numbers here in a minute." };
    }
    setBusy(null);
    return r;
  }
  async function look(source: { file?: File; folder?: string }) {
    setSeen(null);
    if (source.file && !/\.(zip|json)$/i.test(source.file.name)) return setSeen({ error: "Choose the zip of the export folder, or its result.json." });
    setSeen(source.file ? await call("Reading the export…", `name=${encodeURIComponent(source.file.name)}`, source.file) : await call("Reading the export…", `source=${encodeURIComponent(source.folder!)}`));
  }
  const total = (c: Chat[] | undefined, k: "new" | "files") => (c ?? []).reduce((s, x) => s + x[k], 0);
  return (
    <div className="stack">
      <div className="field"><label htmlFor="tg-file">Zip of the export folder (or result.json alone: text without photos)</label>
        <input ref={file} id="tg-file" type="file" accept=".zip,.json" disabled={busy != null} onChange={(e) => { const f = e.target.files?.[0]; if (f) void look({ file: f }); }} /></div>
      {folders.length > 0 && <div className="small">Found on this computer: {folders.map((f) => <button key={f} className="small" style={{ marginRight: 6 }} disabled={busy != null} onClick={() => look({ folder: f })}>{f}</button>)}</div>}
      <div role="status" aria-live="polite">
        {busy && <div className="notice">{busy}</div>}
        {seen?.error && <div className="error">{seen.error}</div>}
        {done && (done.error ? <div className="error">{done.error}</div> : <div className="success">Loaded {total(done.chats, "new").toLocaleString()} messages. Next: check the names under People, so each message finds its driver and truck.</div>)}
      </div>
      {seen?.chats && !done && (
        <>
          <div className="table-wrap"><table><thead><tr><th>Group</th><th>From</th><th>To</th><th className="num">Messages</th><th className="num">New</th><th className="num">People</th><th className="num">Photos and files</th></tr></thead>
            <tbody>{seen.chats.map((c, i) => <tr key={i}><td>{c.title}</td><td>{c.from}</td><td>{c.to}</td><td className="num">{c.messages.toLocaleString()}</td><td className="num">{c.new.toLocaleString()}</td><td className="num">{c.people}</td><td className="num">{c.files.toLocaleString()}</td></tr>)}</tbody></table></div>
          {seen.chats.some((c) => c.files_left_out > 0) && <div className="notice small">{seen.chats.reduce((s, c) => s + c.files_left_out, 0).toLocaleString()} photos or files are not in this export. To get them, export again with Photos and Files ticked and the size limit raised.</div>}
          <div className="row"><button className="primary" disabled={busy != null || total(seen.chats, "new") === 0} onClick={async () => {
            setDone(await call("Loading… a long chat with photos can take some minutes.", `source=${encodeURIComponent(seen.source!)}&mode=commit`));
            if (file.current) file.current.value = "";
            router.refresh();
          }}>{total(seen.chats, "new") ? `Load ${total(seen.chats, "new").toLocaleString()} messages` : "Everything is already loaded"}</button></div>
        </>
      )}
    </div>
  );
}
