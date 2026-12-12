// Load statuses (VISION §3.4) and how they move forward.
export const STATUSES = [
  "new", "available", "assigned", "dispatched", "in_transit", "at_pickup", "picked_up",
  "at_delivery", "delivered", "completed", "cancelled", "on_hold",
] as const;
export type LoadStatus = (typeof STATUSES)[number];

export const STATUS_LABEL: Record<LoadStatus, string> = {
  new: "New", available: "Available", assigned: "Assigned", dispatched: "Dispatched", in_transit: "In transit",
  at_pickup: "At pickup", picked_up: "Picked up", at_delivery: "At delivery", delivered: "Delivered",
  completed: "Completed", cancelled: "Cancelled", on_hold: "On hold",
};

export const ACTIVE: LoadStatus[] = ["assigned", "dispatched", "in_transit", "at_pickup", "picked_up", "at_delivery"];
export const OPEN: LoadStatus[] = ["new", "available", ...ACTIVE, "delivered", "on_hold"];

/** The usual next step from each status. */
export const NEXT: Partial<Record<LoadStatus, LoadStatus>> = {
  new: "assigned", available: "assigned", assigned: "dispatched", dispatched: "at_pickup", at_pickup: "picked_up",
  picked_up: "in_transit", in_transit: "at_delivery", at_delivery: "delivered", delivered: "completed",
};

/** Simple progress for the bar on load cards (0..1). */
export const PROGRESS: Record<LoadStatus, number> = {
  new: 0, available: 0, assigned: 0.08, dispatched: 0.15, at_pickup: 0.25, picked_up: 0.35, in_transit: 0.6,
  at_delivery: 0.85, delivered: 1, completed: 1, cancelled: 0, on_hold: 0,
};

export function statusTone(s: string): string {
  if (s === "cancelled") return "";
  if (s === "on_hold") return "warn";
  if (s === "new" || s === "available") return "info";
  if (s === "delivered" || s === "completed") return "ok";
  return "live";
}
