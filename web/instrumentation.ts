// Runs once when the ABN server starts: launches the background worker (on-time engine, reminders, email, document text).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startBackgroundJobs } = await import("./lib/background");
    startBackgroundJobs();
    const { startPush } = await import("./lib/push-dispatch");
    startPush();
  }
}
