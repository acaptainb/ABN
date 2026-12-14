import Link from "next/link";
import { mcNumber } from "@/lib/format";
import { PublicForms } from "./PublicForms";

export type PublicSiteData = {
  org_id: number;
  slug: string;
  name: string;
  headline: string | null;
  about: string | null;
  services: string | null;
  lanes_served: string | null;
  equipment_summary: string | null;
  contact_phone: string | null;
  contact_email: string | null;
  hiring_open: boolean;
  hiring_pitch: string | null;
  announcements: string | null;
  carriers: { name: string; usdot: string | null; mc: string | null }[];
};

export function PublicSiteView({ site }: { site: PublicSiteData | null }) {
  if (!site) {
    return (
      <div className="min-h-screen bg-[#09090B] text-zinc-100 flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-lg border border-[#27272A] bg-[#111114] p-6 text-center space-y-3">
          <h1 className="text-lg font-semibold">Carrier Website Not Published</h1>
          <p className="text-xs text-zinc-400">
            This public site is not published yet. Fleet staff can configure and publish it under Admin → Public Website.
          </p>
          <div className="pt-2">
            <Link href="/login" className="btn primary inline-flex">Staff sign-in</Link>
          </div>
        </div>
      </div>
    );
  }

  // Only what the company wrote itself. A section left empty stays off the page: never a claim nobody made.
  const facts = ([["Services", site.services], ["Lanes", site.lanes_served], ["Equipment", site.equipment_summary]] as [string, string | null][]).filter((f): f is [string, string] => Boolean(f[1]));
  return (
    <div className="min-h-screen bg-[#09090B] text-zinc-100">
      <header className="border-b border-[#27272A] bg-[#111114]">
        <div className="mx-auto max-w-5xl px-6 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="brand-mark">{site.name.slice(0, 1).toUpperCase()}</div>
            <div>
              <div className="text-base font-semibold tracking-tight">{site.name}</div>
              <div className="text-xs text-zinc-400">
                {site.carriers.map((c) => `${c.name}${c.usdot ? ` · USDOT ${c.usdot}` : ""}${c.mc ? ` · ${mcNumber(c.mc)}` : ""}`).join("  |  ")}
              </div>
            </div>
          </div>
          <nav className="flex items-center gap-4 text-xs text-zinc-300">
            {facts.length > 0 && <a href="#services" className="hover:text-white">Services</a>}
            <a href="#quote" className="hover:text-white">Request Quote</a>
            {site.hiring_open && <a href="#careers" className="hover:text-white">Careers</a>}
            <Link href="/login" className="rounded border border-[#27272A] bg-[#18181B] px-3 py-1.5 font-medium hover:border-zinc-600">
              Staff Sign-In
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-6 py-8 space-y-8">
        <section className="rounded-lg border border-[#27272A] bg-[#111114] p-7">
          <div className="flex flex-wrap items-start justify-between gap-6">
            <div className="max-w-2xl space-y-3">
              <h1 className="text-2xl font-bold tracking-tight text-zinc-50">
                {site.headline || site.name}
              </h1>
              {site.about && <p className="text-sm leading-relaxed text-zinc-300 whitespace-pre-wrap">{site.about}</p>}
            </div>
            {(site.contact_phone || site.contact_email) && (
              <div className="rounded-md border border-[#27272A] bg-[#09090B] p-4 text-xs space-y-1.5 min-w-[220px]">
                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500">Contact</div>
                {site.contact_phone && <a href={`tel:${site.contact_phone.replace(/[^\d+]/g, "")}`} className="block font-mono text-sm font-semibold text-zinc-100">{site.contact_phone}</a>}
                {site.contact_email && <a href={`mailto:${site.contact_email}`} className="block text-zinc-300">{site.contact_email}</a>}
              </div>
            )}
          </div>
          {site.announcements && (
            <div className="mt-5 rounded-md border border-blue-500/30 bg-blue-500/10 px-4 py-3 text-xs text-blue-200 whitespace-pre-wrap">
              <strong className="mr-1.5 uppercase tracking-wider text-[10px]">Update:</strong>
              {site.announcements}
            </div>
          )}
        </section>

        {facts.length > 0 && (
          <section id="services" className="grid gap-4 md:grid-cols-3">
            {facts.map(([title, text]) => (
              <div key={title} className="rounded-lg border border-[#27272A] bg-[#111114] p-5">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">{title}</h2>
                <p className="mt-2 text-sm leading-relaxed text-zinc-200 whitespace-pre-wrap">{text}</p>
              </div>
            ))}
          </section>
        )}

        {site.hiring_pitch && (
          <section className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 p-5">
            <div className="text-xs font-semibold uppercase tracking-wider text-emerald-400">Driver Opportunities</div>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-200 whitespace-pre-wrap">{site.hiring_pitch}</p>
          </section>
        )}

        <PublicForms slug={site.slug} hiringOpen={site.hiring_open} />
      </main>

      <footer className="border-t border-[#27272A] py-6 text-center text-xs text-zinc-500">
        {site.name}
      </footer>
    </div>
  );
}
