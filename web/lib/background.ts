// Starts the ABN background worker (a separate Python process) when the web server starts,
// and restarts it if it stops. Pages never wait on it.
//   ABN_BACKGROUND=0       don't run background work at all
//   ABN_WORKER=external    the worker is run by the system service instead (home-server install)
import { spawn, type ChildProcess } from "node:child_process";
import { CLI, ROOT, pyEnv, pythonBin } from "./python-core";

const g = globalThis as unknown as { abnWorker?: { child: ChildProcess | null; stopping: boolean } };

export function startBackgroundJobs() {
  if (g.abnWorker || process.env.ABN_BACKGROUND === "0" || process.env.ABN_WORKER === "external") return;
  const state: { child: ChildProcess | null; stopping: boolean } = { child: null, stopping: false };
  g.abnWorker = state;
  let failures = 0;
  const start = () => {
    const began = Date.now();
    const child = spawn(pythonBin(), ["-I", CLI, "worker"], { cwd: ROOT, env: pyEnv(), stdio: ["ignore", "inherit", "inherit"] });
    state.child = child;
    child.on("error", (e) => console.error("[abn:worker] could not start:", e.message));
    child.on("exit", (code) => {
      state.child = null;
      if (state.stopping) return;
      failures = Date.now() - began > 60_000 ? 0 : failures + 1;
      const wait = Math.min(60_000, 2000 * 2 ** failures);
      console.error(`[abn:worker] stopped (code ${code}); restarting in ${wait / 1000}s`);
      setTimeout(start, wait);
    });
  };
  start();
  const stop = () => { state.stopping = true; state.child?.kill("SIGTERM"); };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  process.once("exit", stop);
}
