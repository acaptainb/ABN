import type { NextConfig } from "next";

// ABN is an internal, signed-in app: every page reads live data for the
// current user, so pages render dynamically on each request.
const nextConfig: NextConfig = {
  // the DEMO server builds into its own folder so it can run next to the real one
  distDir: process.env.NEXT_DIST_DIR || ".next",
  cacheComponents: false,
  partialPrefetching: false,
  serverExternalPackages: ["pg", "libpg-query"],
  experimental: { serverActions: { bodySizeLimit: "25mb" } },
};

export default nextConfig;
