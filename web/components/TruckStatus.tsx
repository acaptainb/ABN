import Link from "next/link";

const LABEL: Record<string, [string, string]> = {
  on_load: ["On a load", "cyan"], available: ["Available", "green"], maintenance: ["In the shop", "yellow"],
  out_of_service: ["Out of service", "orange"], inactive: ["Inactive", ""],
};

export function TruckStatus({ s, load, loadId }: { s: string | null; load?: string | null; loadId?: number | null }) {
  const [label, tone] = LABEL[s ?? "inactive"] ?? [s ?? "—", ""];
  return (
    <span className="row small" style={{ gap: 6, flexWrap: "nowrap" }}>
      <span className={`dot-status ${tone}`} />
      {s === "on_load" && loadId ? <Link href={`/dispatch/loads/${loadId}`}>{label} #{load}</Link> : label}
    </span>
  );
}
