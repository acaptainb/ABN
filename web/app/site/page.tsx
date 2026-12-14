import { anon } from "@/lib/db";
import { PublicSiteView, type PublicSiteData } from "./PublicSiteView";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const [row] = await anon<{ site: PublicSiteData | null }>("select app.public_site(null) as site");
  return { title: { absolute: row?.site?.name ?? "Not published" }, description: row?.site?.about?.slice(0, 160) ?? undefined };
}

export default async function PublicSiteIndexPage() {
  const [row] = await anon<{ site: PublicSiteData | null }>("select app.public_site(null) as site");
  return <PublicSiteView site={row?.site ?? null} />;
}
