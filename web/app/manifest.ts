import type { MetadataRoute } from "next";

// Installable on Windows/macOS/phones: Edge or Chrome → "Install ABN" gives it its own window and taskbar icon.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "ABN Fleet Ledger",
    short_name: "ABN",
    description: "True profit per truck, per month.",
    start_url: "/",
    display: "standalone",
    background_color: "#09090B",
    theme_color: "#09090B",
    icons: [
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
