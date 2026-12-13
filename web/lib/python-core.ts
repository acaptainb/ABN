import { spawn } from "node:child_process";
import path from "node:path";

const ROOT = path.resolve(process.cwd(), "..");

export type PyResult = { ok: boolean; json?: Record<string, unknown> & { created?: number }; error?: string };

const PASS = ["ABN_AI_PROVIDER", "OLLAMA_URL", "OLLAMA_MODEL", "OLLAMA_NUM_CTX", "OLLAMA_KEEP_ALIVE", "OLLAMA_THINK", "OLLAMA_NUM_PREDICT", "ABN_OCR_THREADS", "ABN_AI_FIXTURE_DIR",
  "GMAIL_USER", "GMAIL_APP_PASSWORD", "IMAP_HOST", "FMCSA_WEBKEY", "ABN_GEOCODER", "ABN_DEMO_GPS_SPEED", "ABN_WORKER_VERBOSE"];
export const pythonBin = () => path.resolve(process.cwd(), process.env.ABN_PYTHON ?? "../ingest/.venv/bin/python");
export const CLI = path.join(ROOT, "ingest", "cli.py");
/** Only the settings the Python side needs are passed through (never the whole environment). */
export function pyEnv(userId?: number): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "", DATABASE_URL: process.env.DATABASE_URL ?? "", NODE_ENV: process.env.NODE_ENV,
    // the bot token goes only to the background worker, not to commands run for a user
    ...(userId ? { ABN_USER_ID: String(userId) } : process.env.TELEGRAM_BOT_TOKEN ? { TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN } : {}),
    ...Object.fromEntries(PASS.filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
  };
}
export { ROOT };

/** Run the Python ingest CLI as a user. The CLI prints one JSON object. (No server-only import: also used by background jobs.) */
export function runPython(args: string[], userId: number, timeoutMs = 120_000): Promise<PyResult> {
  return new Promise((resolve) => {
    const child = spawn(pythonBin(), ["-I", CLI, ...args], { cwd: ROOT, env: pyEnv(userId) });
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
