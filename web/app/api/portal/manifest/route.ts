import { NextResponse } from "next/server";

/** Dedicated PWA manifest for drivers so "ABN Driver" installs separately and opens at /portal. */
export function GET() {
  return NextResponse.json(
    {
      id: "/portal",
      name: "ABN Driver",
      short_name: "ABN Driver",
      description: "Loads, stops, papers, and pay for ABN drivers.",
      start_url: "/portal",
      scope: "/portal",
      display: "standalone",
      orientation: "portrait-primary",
      background_color: "#09090B",
      theme_color: "#09090B",
      icons: [
        { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
        { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
        { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
      ],
    },
    {
      headers: {
        "content-type": "application/manifest+json; charset=utf-8",
        "cache-control": "public, max-age=3600",
      },
    },
  );
}
