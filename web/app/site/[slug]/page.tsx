import { notFound } from "next/navigation";
import { anon } from "@/lib/db";
import { PublicSiteView, type PublicSiteData } from "../PublicSiteView";

export const dynamic = "force-dynamic";

export async function generateMetadata(props: PageProps<"/site/[slug]">) {
  const { slug } = await props.params;
  const [row] = /^[a-z0-9][a-z0-9-]{1,48}$/i.test(slug) ? await anon<{ site: PublicSiteData | null }>("select app.public_site($1) as site", [slug.toLowerCase()]) : [];
  return { title: { absolute: row?.site?.name ?? "Not found" }, description: row?.site?.about?.slice(0, 160) ?? undefined };
}

export default async function PublicSiteSlugPage(props: PageProps<"/site/[slug]">) {
  const { slug } = await props.params;
  if (!/^[a-z0-9][a-z0-9-]{1,48}$/i.test(slug)) notFound();
  const [row] = await anon<{ site: PublicSiteData | null }>("select app.public_site($1) as site", [slug.toLowerCase()]);
  if (!row?.site) notFound();
  return <PublicSiteView site={row.site} />;
}
