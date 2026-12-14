import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { getUser, has } from "@/lib/auth";
import { withUser } from "@/lib/db";
import { runPython } from "@/lib/python";

/** The conversations people have checked, as fine-tuning examples (JSONL). Holds names and messages, so only for the owner's side. */
export async function GET() {
  const u = await getUser();
  if (!u || !has(u, "settings.edit")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const file = path.join(tmpdir(), `abn-training-${randomBytes(8).toString("hex")}.jsonl`);
  try {
    const r = await runPython(["telegram-training", "--out", file], u.id);
    if (!r.ok) return NextResponse.json({ error: "Could not write the file." }, { status: 500 });
    await withUser(u.id, (q) => q("select app.log_export('export_training', null, $1::jsonb)", [JSON.stringify({ type: "telegram_training", examples: r.json?.examples })]));
    return new NextResponse(await readFile(file), { headers: { "content-type": "application/jsonl; charset=utf-8", "cache-control": "private, no-store", "content-disposition": 'attachment; filename="abn-telegram-training.jsonl"' } });
  } finally {
    await rm(file, { force: true });
  }
}
