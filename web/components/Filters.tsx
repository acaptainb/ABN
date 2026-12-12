"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

export function Filters({ entities, showMonth = true }: { entities: { id: number; short_name: string }[]; showMonth?: boolean }) {
  const path = usePathname();
  const sp = useSearchParams();
  const router = useRouter();
  const co = sp.get("co") ?? "";
  const now = new Date();
  const m = sp.get("m") ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const link = (k: string, v: string) => {
    const p = new URLSearchParams(sp.toString());
    if (v) p.set(k, v); else p.delete(k);
    return `${path}?${p}`;
  };
  return (
    <div className="filters">
      <div className="seg" role="group" aria-label="Company">
        <Link href={link("co", "")} className={!co ? "on" : ""}>All</Link>
        {entities.map((e) => (
          <Link key={e.id} href={link("co", String(e.id))} className={co === String(e.id) ? "on" : ""}>{e.short_name}</Link>
        ))}
      </div>
      {showMonth && (
        <input type="month" aria-label="Month" value={m} onChange={(e) => e.target.value && router.push(link("m", e.target.value))} />
      )}
    </div>
  );
}
