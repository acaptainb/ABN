import type { NextConfig } from "next";

// ABN is an internal, signed-in app: every page reads live data for the
// current user, so pages render dynamically on each request.
const nextConfig: NextConfig = {
  cacheComponents: false,
  partialPrefetching: false,
  serverExternalPackages: ["pg"],
  experimental: { serverActions: { bodySizeLimit: "25mb" } },
};

export default nextConfig;
