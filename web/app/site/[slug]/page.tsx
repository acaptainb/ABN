import { notFound } from "next/navigation";
import { anon } from "@/lib/db";
import { PublicSiteView, type PublicSiteData } from "../PublicSiteView";

export const dynamic = "force-dynamic";
export const metadata = { title: "Carrier Website" };

export default async function PublicSiteSlugPage(props: PageProps<"/site/[slug]">) {
  const { slug } = await props.params;
  if (!/^[a-z0-9][a-z0-9-]{1,48}$/i.test(slug)) notFound();
  const [row] = await anon<{ site: PublicSiteData | null }>("select app.public_site($1) as site", [slug.toLowerCase()]);
  if (!row?.site) notFound();
  return <PublicSiteView site={row.site} />;
}
