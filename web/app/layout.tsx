import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Inter } from "next/font/google";
import "./globals.css";

const geist = Geist({ variable: "--font-geist", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });
const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { default: "ABN Fleet Ledger", template: "%s · ABN" },
  description: "True profit per truck, per month.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: "#09090B", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geist.variable} ${geistMono.variable} ${inter.variable} dark`}>
      <body className="bg-[#09090B] text-zinc-100 antialiased selection:bg-blue-500/25 selection:text-zinc-100">
        {children}
      </body>
    </html>
  );
}
