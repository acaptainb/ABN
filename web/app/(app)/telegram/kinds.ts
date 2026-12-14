export const KINDS: Record<string, string> = {
  breakdown: "Breakdown", repair_cost: "Repair cost", delay: "Delay", accident: "Accident", ticket: "Ticket or inspection", detention: "Detention", fuel: "Fuel", money: "Money", days_off: "Days off",
  load_status: "Load status", facility: "Shipper / receiver", other: "Other",
};
export const URGENT = new Set(["breakdown", "accident"]);
/** Where a kept fact usually has to be entered as well. ABN never does this by itself. */
export function followUp(f: { kind: string; truck_id: number | null; person_id: number | null }): { href: string; label: string } | null {
  switch (f.kind) {
    case "accident": return { href: "/safety/accidents/new", label: "Record the accident" };
    case "ticket": return { href: "/safety/inspections/new", label: "Record the inspection" };
    case "breakdown": case "repair_cost": return { href: f.truck_id ? `/maintenance?truck=${f.truck_id}` : "/maintenance", label: "Record the repair" };
    case "days_off": return { href: "/time-off", label: "Enter the days off" };
    case "money": return f.person_id ? { href: `/people/${f.person_id}?tab=ledger`, label: "Open the driver’s ledger" } : null;
    case "facility": return { href: "/dispatch/facilities", label: "Add to the facility" };
    default: return null;
  }
}
