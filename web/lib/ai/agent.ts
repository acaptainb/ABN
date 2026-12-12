import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { Q } from "../db";
import { SCHEMA_GUIDE, TOOL_DEFS, runTool, type ToolOutcome } from "./tools";
import { verify } from "./verify";

export type Turn = { role: "user" | "assistant"; content: string };
export type Answer = {
  answer: string; verified: boolean; unverified: string[];
  toolCalls: { name: string; purpose?: string; rows: number; error?: boolean }[];
  sources: { label: string; href: string }[];
  provider: string; model: string;
};

const MAX_STEPS = 12;

export function aiProvider(): { provider: "anthropic" | "ollama" | null; model: string } {
  const pref = process.env.ABN_AI_PROVIDER ?? "auto";
  if ((pref === "anthropic" || pref === "auto") && process.env.ANTHROPIC_API_KEY) {
    return { provider: "anthropic", model: process.env.ABN_AI_MODEL ?? "claude-opus-5-5" };
  }
  if ((pref === "ollama" || pref === "auto") && process.env.OLLAMA_URL) {
    return { provider: "ollama", model: process.env.OLLAMA_MODEL ?? "gpt-oss:20b" };
  }
  return { provider: null, model: "" };
}

function systemPrompt(userName: string, roleName: string, orgName: string): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date());
  return `You are ABN AI, the assistant inside ABN — the operating system for the trucking company "${orgName}".
You are talking with ${userName} (${roleName}). Today is ${today} (company time: US Central).

How you work:
- Answer only from what your tools return. Never guess, estimate or recall numbers, names, dates or document contents. If the data isn't there, say so plainly and say what would need to be imported or entered.
- Compute every number you state (totals, averages, percentages, differences, counts) with run_sql, so the figure appears in a query result. Your answer is automatically checked: numbers that don't appear in your tool results are flagged to the user as unverified.
- Money columns ending in _cents are integer cents. Show dollars with two decimals or rounded to the dollar.
- Say whether figures are final or estimated when it matters (load_profit.revenue_status: estimated = not delivered, pending = not paid yet, final = paid).
- You can only read. If asked to create or change something, explain the steps in ABN instead (for example "Dispatch → New load").
- Keep answers short and concrete: lead with the answer, then a few supporting lines or a small table. Mention truck units, load numbers and names so the person can click through.
- What you can see is limited to what ${userName}'s role allows; if a query returns nothing, it may be outside their permissions.

${SCHEMA_GUIDE}`;
}

type Exec = (name: string, input: Record<string, unknown>) => Promise<ToolOutcome>;

async function loopAnthropic(model: string, system: string, history: Turn[], exec: Exec, extra?: string) {
  const client = new Anthropic();
  const messages: Anthropic.Beta.BetaMessageParam[] = history.map((t) => ({ role: t.role, content: t.content }));
  if (extra) messages.push({ role: "user", content: extra });
  const tools: Anthropic.Beta.BetaTool[] = TOOL_DEFS.map((t) => ({ ...t, strict: true }));
  for (let step = 0; step < MAX_STEPS; step++) {
    const response = await client.beta.messages.create({
      model,
      max_tokens: 16000,
      system,
      tools,
      messages,
      output_config: { effort: "medium" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    if (response.stop_reason === "refusal") return "I can't help with that request.";
    if (response.stop_reason === "pause_turn") { messages.push({ role: "assistant", content: response.content }); continue; }
    const uses = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (response.stop_reason !== "tool_use" || uses.length === 0) {
      return response.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map((b) => b.text).join("\n").trim();
    }
    messages.push({ role: "assistant", content: response.content });
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const u of uses) {
      const out = await exec(u.name, (u.input ?? {}) as Record<string, unknown>);
      results.push({ type: "tool_result", tool_use_id: u.id, content: out.content.slice(0, 60_000), is_error: out.error });
    }
    messages.push({ role: "user", content: results });
  }
  return "I ran out of steps before finishing. Try a narrower question.";
}

/** Local model through Ollama's native chat API (tool calling). */
async function loopOllama(model: string, system: string, history: Turn[], exec: Exec, extra?: string) {
  const url = (process.env.OLLAMA_URL ?? "http://127.0.0.1:11434").replace(/\/$/, "");
  const messages: Record<string, unknown>[] = [{ role: "system", content: system }, ...history.map((t) => ({ role: t.role, content: t.content }))];
  if (extra) messages.push({ role: "user", content: extra });
  const tools = TOOL_DEFS.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  for (let step = 0; step < MAX_STEPS; step++) {
    const r = await fetch(`${url}/api/chat`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, messages, tools, stream: false, options: { temperature: 0 } }) });
    if (!r.ok) throw new Error(`Local AI error ${r.status}`);
    const j = await r.json() as { message: { content: string; tool_calls?: { function: { name: string; arguments: Record<string, unknown> | string } }[] } };
    const calls = j.message.tool_calls ?? [];
    if (!calls.length) return (j.message.content ?? "").trim();
    messages.push(j.message as unknown as Record<string, unknown>);
    for (const c of calls) {
      const args = typeof c.function.arguments === "string" ? JSON.parse(c.function.arguments) : c.function.arguments;
      const out = await exec(c.function.name, args ?? {});
      messages.push({ role: "tool", content: out.content.slice(0, 30_000), tool_name: c.function.name });
    }
  }
  return "I ran out of steps before finishing. Try a narrower question.";
}

/**
 * Ask ABN AI. `qRead` runs inside a read-only transaction as the asking user.
 * The answer is checked: numbers not found in the looked-up data are retried once, then flagged.
 */
export async function ask(qRead: Q, who: { name: string; roleName: string; orgName: string }, history: Turn[]): Promise<Answer> {
  const { provider, model } = aiProvider();
  if (!provider) throw new Error("ABN AI isn't connected yet. Add an Anthropic API key or a local model (see Admin → Settings).");
  const results: unknown[] = [];
  const calls: Answer["toolCalls"] = [];
  const sources = new Map<string, string>();
  const exec: Exec = async (name, input) => {
    const out = await runTool(qRead, name, input);
    results.push(out.rows);
    calls.push({ name, purpose: typeof input.purpose === "string" ? input.purpose : typeof input.query === "string" ? `search: ${input.query}` : undefined, rows: out.rows.length, error: out.error });
    out.sources.forEach((s) => sources.set(s.href, s.label));
    return out;
  };
  const system = systemPrompt(who.name, who.roleName, who.orgName);
  const loop = provider === "anthropic" ? loopAnthropic : loopOllama;
  let answer = await loop(model, system, history, exec);
  let check = verify(answer, results);
  if (!check.ok) {
    // One retry: tell the model exactly which figures weren't in its data.
    const retryHistory: Turn[] = [...history, { role: "assistant", content: answer }];
    answer = await loop(model, system, retryHistory, exec,
      `These figures in your answer did not appear in any tool result: ${check.unverified.join(", ")}. ` +
      `Recompute them with run_sql (or remove them) and give the full corrected answer.`);
    check = verify(answer, results);
  }
  return {
    answer, verified: check.ok, unverified: check.unverified, toolCalls: calls,
    sources: [...sources].map(([href, label]) => ({ href, label })).slice(0, 20), provider, model,
  };
}
