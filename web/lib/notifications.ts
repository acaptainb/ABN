export const NOTIFICATION_KINDS: Record<string, string> = {
  late_risk: "Late risk (ETA past the appointment)",
  stop_update: "Arrivals and deliveries (from GPS)",
  detention: "Waiting too long at a stop (detention)",
  gps_silent: "GPS signal lost while on a load",
  pod_missing: "Missing POD after delivery",
  ai_inbox: "New items in the AI inbox",
  expiring: "Expiring registrations, insurance, CDLs, medical cards, documents",
  maintenance_due: "Maintenance due or overdue",
  alerts: "New money-leak alerts",
  load_assigned: "My new loads (drivers)",
  insight: "Insights (unusual costs, MPG drops, losing lanes, idle trucks…)",
  driver_message: "Messages and paperwork from drivers",
};
