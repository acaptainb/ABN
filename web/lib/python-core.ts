import { spawn } from "node:child_process";
import path from "node:path";

const ROOT = path.resolve(process.cwd(), "..");

export type PyResult = { ok: boolean; json?: Record<string, unknown> & { created?: number }; error?: string };

/** Run the Python ingest CLI as a user. The CLI prints one JSON object. (No server-only import: also used by background jobs.) */
export function runPython(args: string[], userId: number, timeoutMs = 120_000): Promise<PyResult> {
  const py = path.resolve(process.cwd(), process.env.ABN_PYTHON ?? "../ingest/.venv/bin/python");
  return new Promise((resolve) => {
    const child = spawn(py, ["-I", path.join(ROOT, "ingest", "cli.py"), ...args], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH ?? "", DATABASE_URL: process.env.DATABASE_URL ?? "", ABN_USER_ID: String(userId), NODE_ENV: process.env.NODE_ENV,
        // AI + email settings the background reader needs (only these are passed through)
        ...Object.fromEntries(["ANTHROPIC_API_KEY", "ABN_AI_PROVIDER", "ABN_AI_MODEL", "OLLAMA_URL", "OLLAMA_MODEL", "ABN_AI_FIXTURE_DIR",
          "GMAIL_USER", "GMAIL_APP_PASSWORD", "IMAP_HOST"].filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
      },
    });
    let out = "", err = "";
    const timer = setTimeout(() => { child.kill(); resolve({ ok: false, error: "timed out" }); }, timeoutMs);
    child.stdout.on("data", (b) => (out += b));
    child.stderr.on("data", (b) => (err += b));
    child.on("error", (e) => { clearTimeout(timer); resolve({ ok: false, error: `Python not found (${e.message}). Run ingest/setup.sh.` }); });
    child.on("close", (code) => {
      clearTimeout(timer);
      const last = out.trim().split("\n").pop() ?? "";
      try {
        const json = JSON.parse(last);
        resolve(code === 0 && !json.error ? { ok: true, json } : { ok: false, json, error: json.error ?? err.slice(-500) });
      } catch {
        resolve({ ok: false, error: (err || out).slice(-800) || `exit ${code}` });
      }
    });
  });
}
