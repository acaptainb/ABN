import type { Metadata } from "next";

export const metadata: Metadata = {
  title: { default: "ABN Driver", template: "%s · ABN Driver" },
  manifest: "/api/portal/manifest",
  appleWebApp: {
    capable: true,
    title: "ABN Driver",
    statusBarStyle: "black-translucent",
  },
  icons: {
    icon: [
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon.svg", type: "image/svg+xml" },
    ],
    apple: "/icon-192.png",
  },
};

export default function PortalLayout({ children }: { children: React.ReactNode }) {
  return children;
}
