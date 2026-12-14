import { anon } from "@/lib/db";
import { PublicSiteView, type PublicSiteData } from "./PublicSiteView";

export const dynamic = "force-dynamic";
export const metadata = { title: "Carrier Website" };

export default async function PublicSiteIndexPage() {
  const [row] = await anon<{ site: PublicSiteData | null }>("select app.public_site(null) as site");
  return <PublicSiteView site={row?.site ?? null} />;
}
