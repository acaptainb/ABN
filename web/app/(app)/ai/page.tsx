import Link from "next/link";
import { db } from "@/lib/auth";
import { aiProvider } from "@/lib/ai/agent";
import { PageHeader } from "@/components/PageHeader";
import { Chat, type Msg } from "./Chat";

export const metadata = { title: "ABN AI" };

export default async function AiPage(props: PageProps<"/ai">) {
  const sp = await props.searchParams;
  const convId = typeof sp.c === "string" ? Number(sp.c) : null;
  const d = await db(async (q) => ({
    convs: await q<{ id: number; title: string | null; updated_at: Date }>(
      "select id, title, updated_at from ai_conversations where user_id = app.uid() order by updated_at desc limit 30"),
    msgs: convId ? await q<Msg>(
      "select id, role, content, tool_calls, sources, verified, unverified from ai_messages where conversation_id = $1 order by id", [convId]) : [],
  }), "ai.view");
  const { provider, model } = aiProvider();
  return (
    <>
      <PageHeader title="ABN AI" showFilters={false}>
        <span className="badge live">{provider ? `${provider === "anthropic" ? "Claude" : "Local model"} · ${model}` : "not connected"}</span>
        <Link className="btn" href="/ai">New conversation</Link>
      </PageHeader>
      <div className="grid" style={{ gridTemplateColumns: "minmax(0, 260px) minmax(0, 1fr)" }}>
        <div className="panel" style={{ alignSelf: "start" }}>
          <h3>Your conversations</h3>
          <div className="stack mt" style={{ gap: 6 }}>
            {d.convs.length === 0 && <p className="muted small">None yet.</p>}
            {d.convs.map((c) => (
              <Link key={c.id} href={`/ai?c=${c.id}`} className="small" style={{ color: c.id === convId ? "var(--accent-2)" : "var(--text)" }}>{c.title ?? "Conversation"}</Link>
            ))}
          </div>
        </div>
        <div>
          {!provider ? (
            <div className="panel empty">
              <b>ABN AI isn&apos;t connected yet</b>
              Add an Anthropic API key (<span className="mono">ANTHROPIC_API_KEY</span>) or point it at a local model
              (<span className="mono">OLLAMA_URL</span>, <span className="mono">OLLAMA_MODEL</span>) in the server settings file, then restart ABN.
            </div>
          ) : (
            <Chat conversationId={convId} initial={d.msgs} />
          )}
          <p className="small faint mt">
            ABN AI only reads — it can&apos;t change anything — and it sees only what your role allows. Every number in an answer is checked against the data it looked up;
            anything it couldn&apos;t match is flagged as unverified.
          </p>
        </div>
      </div>
    </>
  );
}
