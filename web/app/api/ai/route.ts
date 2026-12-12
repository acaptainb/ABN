import { NextRequest, NextResponse } from "next/server";
import { getUser, has } from "@/lib/auth";
import { withUser, withUserReadOnly } from "@/lib/db";
import { ask, type Turn } from "@/lib/ai/agent";

export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const u = await getUser();
  if (!u || !has(u, "ai.view")) return NextResponse.json({ error: "Your role can't use ABN AI." }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const question = String(body.question ?? "").trim().slice(0, 4000);
  if (!question) return NextResponse.json({ error: "Type a question." }, { status: 400 });

  // conversation + history (your own conversations only)
  const conv = await withUser(u.id, async (q) => {
    let id = Number(body.conversation_id) || 0;
    if (id) {
      const [c] = await q<{ id: number }>("select id from ai_conversations where id = $1 and user_id = $2", [id, u.id]);
      if (!c) id = 0;
    }
    if (!id) id = (await q<{ id: number }>("insert into ai_conversations (title) values ($1) returning id", [question.slice(0, 80)]))[0].id;
    const history = await q<Turn>("select role, content from ai_messages where conversation_id = $1 order by id desc limit 12", [id]);
    await q("insert into ai_messages (conversation_id, role, content) values ($1, 'user', $2)", [id, question]);
    return { id, history: history.reverse() };
  });

  // A person is waiting: background AI jobs (email, documents) pause until this answer is done.
  const job = await withUser(u.id, async (q) => (await q<{ id: number }>(
    "insert into ai_jobs (kind, priority, status, started_at) values ('chat', 0, 'running', now()) returning id"))[0].id).catch(() => null);
  const done = (ok: boolean, err?: string) => job && withUser(u.id, (q) => q(
    "update ai_jobs set status = $2, error = $3, finished_at = now() where id = $1", [job, ok ? "done" : "error", err ?? null])).catch(() => {});
  try {
    const a = await withUserReadOnly(u.id, (qRead) =>
      ask(qRead, { name: u.name, roleName: u.roleName, orgName: u.orgName }, [...conv.history, { role: "user", content: question }]));
    await withUser(u.id, (q) => q(
      `insert into ai_messages (conversation_id, role, content, tool_calls, sources, verified, unverified, provider, model)
       values ($1, 'assistant', $2, $3, $4, $5, $6, $7, $8)`,
      [conv.id, a.answer, JSON.stringify(a.toolCalls), JSON.stringify(a.sources), a.verified, JSON.stringify(a.unverified), a.provider, a.model]));
    await withUser(u.id, (q) => q("update ai_conversations set updated_at = now() where id = $1", [conv.id]));
    await done(true);
    return NextResponse.json({ conversation_id: conv.id, ...a });
  } catch (e) {
    await done(false, (e as Error).message);
    return NextResponse.json({ conversation_id: conv.id, error: (e as Error).message.split("\n")[0] }, { status: 502 });
  }
}
