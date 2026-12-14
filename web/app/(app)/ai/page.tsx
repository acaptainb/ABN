import Link from "next/link";
import { db } from "@/lib/auth";
import { aiProvider } from "@/lib/ai/agent";
import { PageHeader } from "@/components/PageHeader";
import { Chat, type Msg } from "./Chat";

export const metadata = { title: "ABN AI" };

export default async function AiPage(props: PageProps<"/ai">) {
  const sp = await props.searchParams;
  const convId = typeof sp.c === "string" && /^\d{1,15}$/.test(sp.c) ? Number(sp.c) : null;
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
        <span className="badge live">{provider ? `Local model · ${model}` : "not set up"}</span>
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
              <b>ABN AI isn&apos;t set up yet</b>
              ABN AI runs 100% on the ABN server — nothing goes to the cloud. Install Ollama there, pull one model
              (for example <span className="mono">ollama pull qwen2.5vl:7b</span>), set <span className="mono">OLLAMA_MODEL</span> in the server settings file, then restart ABN.
            </div>
          ) : (
            <Chat key={convId ?? "new"} conversationId={convId} initial={d.msgs} />
          )}
          <p className="small faint mt">
            ABN AI runs on your own server and only reads — it can&apos;t change anything — and it sees only what your role allows. Every number, date and load or invoice number in an answer is checked against the data it looked up;
            anything it couldn&apos;t match is flagged as unverified.
          </p>
        </div>
      </div>
    </>
  );
}
