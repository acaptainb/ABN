// Runs once when the ABN server starts: background jobs (email reader, document text).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startBackgroundJobs } = await import("./lib/background");
    startBackgroundJobs();
  }
}
