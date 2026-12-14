// One config drives every admin section: list, add, edit, archive, history.
// Column names here are the only ones the save action will ever write.

export type FieldType =
  | "text" | "textarea" | "number" | "money" | "percent" | "date" | "bool"
  | "select" | "ref" | "tags" | "json" | "password" | "perms";

export type Field = {
  name: string;
  label: string;
  type: FieldType;
  required?: boolean;
  options?: { value: string; label: string }[];
  ref?: { table: string; label: string; where?: string; pk?: string };   // pk: when the key column isn't id
  hint?: string;
  list?: boolean;         // show in list view
  createOnly?: boolean;   // can't change after creation
  editOnly?: boolean;     // only on the edit form
  virtual?: boolean;      // not a column; used by a section hook
  default?: string;
  full?: boolean;
};

export type Section = {
  key: string;
  table: string;
  title: string;
  singular: string;
  pk?: string;
  description: string;
  fields: Field[];
  orderBy: string;
  search?: string[];          // text columns searched by the list's search box
  archive?: "active" | "end_date" | null;
  canCreate?: boolean;
  area: string;               // permission area: view = `${area}.view`, add = .create, change = .edit, delete = .manage
  editPerm?: string;          // overrides the permission needed to add/change
  detailLink?: (id: number | string) => string;
  group: "Fleet" | "Money" | "System";
};

const opt = (...xs: [string, string][]) => xs.map(([value, label]) => ({ value, label }));
const ENTITY = { table: "entities", label: "short_name" };
const TRUCK = { table: "trucks", label: "unit_no" };
const PERSON = { table: "people", label: "full_name" };

export const BUDGET_BUCKETS = opt(["revenue", "Revenue"], ["driver_pay", "Driver pay"], ["owner_pay", "Owner pay"], ["fuel", "Fuel"], ["truck_payment", "Truck payment"],
  ["insurance", "Insurance"], ["repairs", "Repairs"], ["trailer", "Trailer"], ["other", "Tolls, ELD, other"], ["overhead", "Overhead"]);

export const SECTIONS: Section[] = [
  {
    key: "companies", table: "entities", area: "settings", title: "Companies", singular: "company", group: "Fleet",
    description: "The LLCs. Every truck, person, load and transaction belongs to one.",
    orderBy: "id", search: ["name", "short_name"], archive: "active",
    fields: [
      { name: "name", label: "Legal name", type: "text", required: true, list: true },
      { name: "short_name", label: "Short name", type: "text", required: true, list: true },
      { name: "usdot", label: "USDOT", type: "text", list: true },
      { name: "mc", label: "MC", type: "text" },
      { name: "address", label: "Address", type: "text", full: true, hint: "Shown on settlement letterhead" },
      { name: "phone", label: "Phone", type: "text" },
      { name: "tonu_enabled", label: "TONU loads pay (Relay)", type: "bool", list: true, hint: "Turn on only for the Amazon Relay company" },
      { name: "active", label: "Active", type: "bool", default: "true", list: true },
    ],
  },
  {
    key: "trucks", table: "trucks", area: "fleet", title: "Trucks", singular: "truck", group: "Fleet",
    description: "Power units. The truck is the unit every dollar attaches to.",
    orderBy: "unit_no", search: ["unit_no", "vin", "plate", "toll_transponder"], archive: "active",
    detailLink: (id) => `/trucks/${id}`,
    fields: [
      { name: "unit_no", label: "Unit number", type: "text", required: true, list: true },
      { name: "entity_id", label: "Company", type: "ref", ref: ENTITY, required: true, list: true },
      { name: "ownership", label: "Ownership", type: "select", required: true, list: true, options: opt(["company", "Company"], ["owner_op", "Owner-operator"]) },
      { name: "status", label: "Status", type: "select", required: true, default: "available", list: true, hint: "“On a load” is set automatically by dispatch", options: opt(["available", "Available"], ["maintenance", "Under maintenance"], ["out_of_service", "Out of service"], ["inactive", "Inactive"]) },
      { name: "tank_capacity_gal", label: "Tank capacity (gal)", type: "number", required: true, list: true, hint: "Total of both tanks. Used by fuel rule F1" },
      { name: "eld_device_id", label: "ELD device ID", type: "text", hint: "Panda vehicle id; maps ELD miles to this truck" },
      { name: "gps_device_id", label: "GPS device ID", type: "text", hint: "Tracker / Traccar id — connect later" },
      { name: "toll_transponder", label: "Toll transponder", type: "text", hint: "PrePass / Bestpass / I-PASS / E-ZPass tag #. Used by toll import & rule T1" },
      { name: "vin", label: "VIN", type: "text" },
      { name: "year", label: "Year", type: "number" },
      { name: "make", label: "Make", type: "text", list: true },
      { name: "model", label: "Model", type: "text" },
      { name: "plate", label: "Plate", type: "text" },
      { name: "plate_state", label: "Plate state", type: "text" },
      { name: "registration_expires", label: "Registration expires", type: "date", list: true },
      { name: "insurance_policy", label: "Insurance policy #", type: "text" },
      { name: "insurance_expires", label: "Insurance expires", type: "date" },
      { name: "inspection_expires", label: "Annual inspection due", type: "date" },
      { name: "odometer", label: "Odometer (mi)", type: "number" },
      { name: "odometer_at", label: "Odometer read on", type: "date" },
      { name: "in_service_date", label: "In service", type: "date", required: true },
      { name: "out_of_service_date", label: "Out of service", type: "date" },
      { name: "active", label: "Active", type: "bool", default: "true", list: true },
      { name: "notes", label: "Notes", type: "textarea", full: true },
    ],
  },
  {
    key: "facilities", table: "facilities", area: "dispatch", title: "Facilities", singular: "facility", group: "Fleet",
    description: "Shippers, receivers and docks. Confirmed geofence pins drive automatic arrival/departure and detention.",
    orderBy: "confirmed asc, name", search: ["name", "city", "state", "address"],
    detailLink: (id) => `/dispatch/facilities?id=${id}`,
    fields: [
      { name: "name", label: "Name", type: "text", required: true, list: true },
      { name: "address", label: "Street address", type: "text", full: true },
      { name: "city", label: "City", type: "text", required: true, list: true },
      { name: "state", label: "State", type: "text", required: true, list: true },
      { name: "zip", label: "ZIP", type: "text" },
      { name: "lat", label: "Latitude", type: "number", list: true },
      { name: "lon", label: "Longitude", type: "number", list: true },
      { name: "radius_mi", label: "Geofence radius (mi)", type: "number", default: "0.5", list: true },
      { name: "confirmed", label: "Pin confirmed", type: "bool", list: true },
      { name: "notes", label: "Dock notes", type: "textarea", full: true },
    ],
  },
  {
    key: "people", table: "people", area: "drivers", title: "People", singular: "person", group: "Fleet",
    description: "Company drivers and owner-operators. Each person belongs to one company.",
    orderBy: "full_name", search: ["full_name", "phone", "email"], archive: "active",
    detailLink: (id) => `/people/${id}`,
    fields: [
      { name: "full_name", label: "Full name", type: "text", required: true, list: true },
      { name: "aliases", label: "Aliases", type: "tags", hint: "Every spelling used on load sheets, comma-separated (e.g. B. Akbarov)", list: true, full: true },
      { name: "role", label: "Role", type: "select", required: true, list: true, options: opt(["driver", "Company driver"], ["owner", "Owner-operator"]) },
      { name: "status", label: "Status", type: "select", required: true, default: "active", list: true, options: opt(["active", "Active"], ["on_leave", "On leave"], ["inactive", "Inactive"]) },
      { name: "employment_type", label: "Employment", type: "select", options: opt(["company_driver", "Company driver"], ["owner_operator", "Owner-operator"], ["employee", "Office employee"], ["contractor", "Contractor"]) },
      { name: "entity_id", label: "Company", type: "ref", ref: ENTITY, required: true, list: true },
      { name: "phone", label: "Phone", type: "text" },
      { name: "email", label: "Email", type: "text" },
      { name: "hire_date", label: "Hire date", type: "date", required: true },
      { name: "license_number", label: "CDL number", type: "text" },
      { name: "license_state", label: "CDL state", type: "text" },
      { name: "license_class", label: "CDL class", type: "text" },
      { name: "license_expires", label: "CDL expires", type: "date", list: true },
      { name: "medical_card_expires", label: "Medical card expires", type: "date", list: true },
      { name: "address", label: "Address", type: "text", full: true },
      { name: "emergency_contact", label: "Emergency contact", type: "text", full: true },
      { name: "end_date", label: "End date", type: "date" },
      { name: "active", label: "Active", type: "bool", default: "true", list: true },
      { name: "notes", label: "Notes", type: "textarea", full: true },
    ],
  },
  {
    key: "assignments", table: "truck_assignments", area: "fleet", title: "Assignments", singular: "assignment", group: "Fleet",
    description: "Who is on which truck, when. Dated — never overwrite, end and start a new one.",
    orderBy: "coalesce(end_date, 'infinity') desc, start_date desc", archive: "end_date",
    fields: [
      { name: "truck_id", label: "Truck", type: "ref", ref: TRUCK, required: true, list: true },
      { name: "person_id", label: "Person", type: "ref", ref: PERSON, required: true, list: true },
      { name: "seat", label: "Seat", type: "select", required: true, list: true, options: opt(["solo", "Solo"], ["team_a", "Team A"], ["team_b", "Team B"]) },
      { name: "pay_tier_id", label: "Pay tier", type: "ref", ref: { table: "pay_tiers", label: "case basis when 'percent' then label || ' (' || percent || '%)' when 'per_load' then label || ' ($' || round(rate_cents / 100.0, 2) || '/load)' else label || ' (' || round(rate_cents, 2) || '¢/mi)' end" }, required: true, list: true },
      { name: "start_date", label: "Start date", type: "date", required: true, list: true },
      { name: "end_date", label: "End date", type: "date", list: true, hint: "Last day on this truck. Empty = current" },
      { name: "notes", label: "Notes", type: "textarea", full: true },
    ],
  },
  {
    key: "fuel-cards", table: "fuel_cards", area: "fleet", title: "Fuel cards", singular: "fuel card", group: "Fleet",
    description: "Which card is on which truck, when. Fuel transactions are matched to trucks through this list.",
    orderBy: "status, provider, last4", search: ["last4", "label"], archive: "end_date",
    fields: [
      { name: "provider", label: "Provider", type: "select", required: true, list: true, options: opt(["TCS", "TCS"], ["Mudflap", "Mudflap"], ["Other", "Other"]) },
      { name: "last4", label: "Last 4", type: "text", required: true, list: true },
      { name: "label", label: "Label", type: "text", list: true },
      { name: "truck_id", label: "Truck", type: "ref", ref: TRUCK, list: true },
      { name: "person_id", label: "Person", type: "ref", ref: PERSON, list: true },
      { name: "start_date", label: "Start date", type: "date", required: true, list: true },
      { name: "end_date", label: "End date", type: "date", list: true },
      { name: "status", label: "Status", type: "select", required: true, default: "active", list: true, options: opt(["active", "Active"], ["lost", "Lost — alert on any later use"], ["closed", "Closed"]) },
    ],
  },
  {
    key: "recurring-costs", table: "recurring_costs", area: "fleet", title: "Recurring costs", singular: "recurring cost", group: "Money",
    description: "Truck payment, insurance, IFTA/ELD, trailer rent. Owner-charged costs show up on that owner's settlement review.",
    orderBy: "coalesce(end_date, 'infinity') desc, truck_id", archive: "end_date",
    fields: [
      { name: "truck_id", label: "Truck", type: "ref", ref: TRUCK, required: true, list: true },
      { name: "person_id", label: "Person (optional)", type: "ref", ref: PERSON, list: true },
      { name: "type", label: "Type", type: "select", required: true, list: true, options: opt(["truck_payment", "Truck payment"], ["insurance", "Insurance"], ["ifta_eld", "IFTA / ELD"], ["trailer_rent", "Trailer rent"], ["permit", "Permit"], ["other", "Other"]) },
      { name: "amount_cents", label: "Amount", type: "money", required: true, list: true },
      { name: "target_cap_cents", label: "Escrow cap", type: "money", hint: "Stops deducting once cumulative deductions reach this cap (optional)" },
      { name: "frequency", label: "Frequency", type: "select", required: true, list: true, options: opt(["per_period", "Every pay period"], ["monthly", "Monthly"], ["annual", "Annual"], ["one_time", "One time"]) },
      { name: "charge_to", label: "Charge to", type: "select", required: true, list: true, options: opt(["company", "Company pays"], ["owner", "Deduct from owner"]) },
      { name: "start_date", label: "Start date", type: "date", required: true, list: true },
      { name: "end_date", label: "End date", type: "date", list: true },
      { name: "effective_date", label: "Change takes effect", type: "date", virtual: true, editOnly: true, hint: "If you change the amount, the old record ends the day before this date and a new one starts" },
      { name: "notes", label: "Notes", type: "textarea", full: true },
    ],
  },
  {
    key: "pay-tiers", table: "pay_tiers", area: "settlements", editPerm: "settlements.manage", title: "Pay tiers", singular: "pay tier", group: "Money",
    description: "Standard pay: percent of revenue, a fixed amount per load, or per loaded mile. Changing one never rewrites past settlements.",
    orderBy: "role, percent desc", archive: "active",
    fields: [
      { name: "code", label: "Code", type: "text", required: true, list: true, createOnly: true },
      { name: "label", label: "Label", type: "text", required: true, list: true },
      { name: "role", label: "Role", type: "select", required: true, list: true, options: opt(["driver", "Company driver"], ["owner", "Owner-operator"]) },
      { name: "basis", label: "Pay type", type: "select", required: true, default: "percent", list: true, options: opt(["percent", "Percent of load revenue"], ["per_load", "Fixed amount per load"], ["per_mile", "Per loaded mile"]) },
      { name: "percent", label: "Percent of gross", type: "percent", list: true, hint: "For percent pay" },
      { name: "rate_cents", label: "Rate in cents", type: "number", list: true, hint: "Per load: e.g. 40000 = $400 · Per mile: e.g. 65 = 65¢/mi" },
      { name: "extra_stop_cents", label: "Extra stop pay", type: "money", required: true, default: "0", hint: "Paid for each stop after the first pickup and the delivery. Leave 0 for none." },
      { name: "team_model", label: "Team model", type: "select", required: true, list: true, options: opt(["none", "None (solo)"], ["owner_split_50", "Owner team: one net split 50/50"], ["driver_independent", "Driver team: each gets own % of combined gross"]) },
      { name: "effective_date", label: "Effective date", type: "date", required: true, list: true },
      { name: "confirm", label: "Type the tier code to confirm a change", type: "text", virtual: true, editOnly: true },
      { name: "active", label: "Active", type: "bool", default: "true", list: true },
    ],
  },
  {
    key: "pay-overrides", table: "person_pay_overrides", area: "settlements", title: "Pay overrides", singular: "pay override", group: "Money",
    description: "Per-person exceptions to the standard tier, with dates and a reason.",
    orderBy: "start_date desc", archive: "end_date",
    fields: [
      { name: "person_id", label: "Person", type: "ref", ref: PERSON, required: true, list: true },
      { name: "basis", label: "Pay type", type: "select", required: true, default: "percent", list: true, options: opt(["percent", "Percent of load revenue"], ["per_load", "Fixed amount per load"], ["per_mile", "Per loaded mile"]) },
      { name: "percent", label: "Percent of gross", type: "percent", list: true, hint: "For percent pay" },
      { name: "rate_cents", label: "Rate in cents", type: "number", list: true, hint: "Per load: 40000 = $400 · Per mile: 65 = 65¢/mi" },
      { name: "start_date", label: "Start date", type: "date", required: true, list: true },
      { name: "end_date", label: "End date", type: "date", list: true },
      { name: "reason", label: "Reason", type: "text", required: true, list: true, full: true },
    ],
  },
  {
    key: "trailers", table: "trailers", area: "fleet", title: "Trailers", singular: "trailer", group: "Fleet",
    description: "Trailers, compliance dates, and which truck usually pulls them.",
    orderBy: "number", search: ["number", "vin", "license_plate"], archive: "active",
    fields: [
      { name: "number", label: "Number", type: "text", required: true, list: true },
      { name: "type", label: "Type", type: "select", required: true, list: true, options: opt(["reefer", "Reefer"], ["dry", "Dry van"], ["other", "Other"]) },
      { name: "owned_by", label: "Owned by", type: "select", required: true, list: true, options: opt(["company", "Company"], ["owner_op", "Owner-operator"], ["leased", "Leased"]) },
      { name: "status", label: "Status", type: "select", default: "available", list: true, options: opt(["available", "Available"], ["maintenance", "In shop"], ["out_of_service", "Out of service"], ["inactive", "Inactive"]) },
      { name: "truck_id", label: "Usually on truck", type: "ref", ref: TRUCK, list: true },
      { name: "make", label: "Make", type: "text" },
      { name: "model_year", label: "Year", type: "number" },
      { name: "vin", label: "VIN", type: "text" },
      { name: "license_plate", label: "Plate", type: "text" },
      { name: "plate_state", label: "Plate state", type: "text" },
      { name: "registration_expires", label: "Registration expires", type: "date", list: true },
      { name: "inspection_expires", label: "Annual inspection expires", type: "date", list: true },
      { name: "reefer_hours", label: "Reefer hours", type: "number" },
      { name: "active", label: "Active", type: "bool", default: "true", list: true },
      { name: "notes", label: "Notes", type: "textarea", full: true },
    ],
  },
  {
    key: "bank-accounts", table: "bank_accounts", area: "finance", title: "Bank accounts & cards", singular: "account", group: "Money",
    description: "Every account or card that touches the business. Each import is tied to one.",
    orderBy: "institution, last4", search: ["institution", "nickname", "last4"], archive: "active",
    fields: [
      { name: "institution", label: "Institution", type: "text", required: true, list: true },
      { name: "nickname", label: "Nickname", type: "text", required: true, list: true },
      { name: "last4", label: "Last 4", type: "text", required: true, list: true },
      { name: "entity_id", label: "Company", type: "ref", ref: ENTITY, list: true },
      { name: "kind", label: "Kind", type: "select", required: true, list: true, options: opt(["checking", "Checking"], ["savings", "Savings"], ["credit_card", "Credit card"], ["fuel_card", "Fuel card account"]) },
      { name: "import_format", label: "Statement format", type: "select", required: true, default: "generic", options: opt(["generic", "Generic CSV"], ["wells_fargo", "Wells Fargo CSV"], ["bank_of_america", "Bank of America CSV"], ["chase", "Chase CSV"], ["amex", "American Express CSV"]) },
      { name: "is_business", label: "Business account", type: "bool", default: "true", list: true },
      { name: "active", label: "Active", type: "bool", default: "true", list: true },
    ],
  },
  {
    key: "categories", table: "categories", area: "finance", title: "Categories", singular: "category", group: "Money",
    description: "Expense and revenue categories, each mapped to a P&L bucket.",
    orderBy: "kind, name", search: ["name"], archive: "active",
    fields: [
      { name: "name", label: "Name", type: "text", required: true, list: true },
      { name: "parent_id", label: "Parent", type: "ref", ref: { table: "categories", label: "name" } },
      { name: "kind", label: "Kind", type: "select", required: true, list: true, options: opt(["revenue", "Revenue"], ["cost", "Cost"], ["transfer", "Transfer"], ["personal", "Personal"], ["ignore", "Ignore"]) },
      { name: "pnl_bucket", label: "P&L bucket", type: "select", list: true, options: opt(["revenue", "Revenue"], ["fuel", "Fuel"], ["truck_payment", "Truck payment"], ["insurance", "Insurance"], ["repairs", "Repairs"], ["trailer", "Trailer"], ["tolls_eld_other", "Tolls, ELD, other"], ["driver_pay", "Driver pay"], ["owner_pay", "Owner pay"], ["overhead", "Overhead"]) },
      { name: "deductible_pct", label: "Deductible % (CPA export)", type: "percent", default: "100", list: true },
      { name: "active", label: "Active", type: "bool", default: "true", list: true },
    ],
  },
  {
    key: "rules", table: "category_rules", area: "finance", title: "Categorization rules", singular: "rule", group: "Money",
    description: "Bank rows are categorized by the first matching rule (lowest priority number first). Rules never overwrite a human's choice.",
    orderBy: "priority, pattern", search: ["pattern"], archive: "active",
    fields: [
      { name: "pattern", label: "Text contains", type: "text", required: true, list: true, hint: "Case-insensitive" },
      { name: "match_field", label: "Match on", type: "select", required: true, default: "description", list: true, options: opt(["description", "Description"], ["payee", "Payee"]) },
      { name: "category_id", label: "Category", type: "ref", ref: { table: "categories", label: "name" }, required: true, list: true },
      { name: "truck_id", label: "Assign to truck", type: "ref", ref: TRUCK, list: true },
      { name: "entity_id", label: "Assign to company", type: "ref", ref: ENTITY },
      { name: "is_personal", label: "Mark as personal", type: "bool" },
      { name: "priority", label: "Priority", type: "number", required: true, default: "100", list: true },
      { name: "active", label: "Active", type: "bool", default: "true", list: true },
    ],
  },
  {
    key: "vendors", table: "vendors", area: "finance", title: "Vendors", singular: "vendor", group: "Money",
    description: "Known payees. Outgoing payments to anyone not here or on the roster raise alert B1.",
    orderBy: "name", search: ["name"], archive: "active",
    fields: [
      { name: "name", label: "Name", type: "text", required: true, list: true },
      { name: "aliases", label: "Other spellings", type: "tags", list: true, full: true },
      { name: "category_id", label: "Usual category", type: "ref", ref: { table: "categories", label: "name" }, list: true },
      { name: "active", label: "Active", type: "bool", default: "true", list: true },
    ],
  },
  {
    key: "factoring-companies", table: "factoring_companies", area: "finance", editPerm: "finance.edit",
    title: "Factoring companies", singular: "factoring company", group: "Money",
    description: "Factoring partners (e.g. OTR Solutions). Controls advance %, fee %, recourse days, and pay-to notice on sold invoices.",
    orderBy: "active desc, name", search: ["name"], archive: "active",
    fields: [
      { name: "name", label: "Name", type: "text", required: true, list: true },
      { name: "advance_pct", label: "Advance %", type: "percent", required: true, list: true, hint: "e.g. 95" },
      { name: "fee_pct", label: "Fee %", type: "percent", required: true, list: true, hint: "e.g. 2.5" },
      { name: "recourse_days", label: "Recourse days", type: "number", list: true, hint: "Leave empty for non-recourse" },
      { name: "remit_to", label: "Remit-to instructions", type: "textarea", full: true, hint: "Printed on invoices sold to this factoring company" },
      { name: "active", label: "Active", type: "bool", default: "true", list: true },
      { name: "notes", label: "Notes", type: "textarea", full: true },
    ],
  },
  {
    key: "budgets", table: "budgets", area: "finance", title: "Budgets", singular: "budget", group: "Money",
    description: "Planned monthly amount per company and cost type. It holds until a newer one for the same company and type. See Reports → Budget.",
    orderBy: "entity_id, bucket, from_month desc",
    fields: [
      { name: "entity_id", label: "Company", type: "ref", ref: ENTITY, required: true, list: true },
      { name: "bucket", label: "Type", type: "select", required: true, list: true, options: BUDGET_BUCKETS },
      { name: "from_month", label: "From month", type: "date", required: true, list: true, hint: "Any day of the month: it is saved as the 1st" },
      { name: "amount_cents", label: "Per month", type: "money", required: true, list: true, hint: "0 = nothing planned" },
      { name: "note", label: "Note", type: "text", list: true, full: true },
    ],
  },
  {
    key: "targets", table: "profit_targets", area: "finance", title: "Profit targets", singular: "target", group: "Money",
    description: "Expected monthly net profit. Feeds the “Gap vs. expected” card.",
    orderBy: "month desc",
    fields: [
      { name: "month", label: "Month (first day)", type: "date", required: true, list: true, hint: "Use the 1st of the month" },
      { name: "entity_id", label: "Company", type: "ref", ref: ENTITY, list: true, hint: "Empty = all companies" },
      { name: "target_net_cents", label: "Target net profit", type: "money", required: true, list: true },
      { name: "basis", label: "How it was worked out", type: "textarea", full: true, list: true },
    ],
  },
  {
    key: "alert-settings", table: "alert_rule_settings", area: "settings", pk: "rule_code", title: "Alert rules", singular: "alert rule", group: "System",
    description: "Turn rules on and off and tune thresholds. Changes apply the next time rules run.",
    orderBy: "rule_code", canCreate: false,
    fields: [
      { name: "rule_code", label: "Code", type: "text", list: true, createOnly: true },
      { name: "name", label: "Name", type: "text", required: true, list: true },
      { name: "description", label: "Description", type: "text", required: true, full: true },
      { name: "enabled", label: "Enabled", type: "bool", list: true },
      { name: "severity", label: "Severity", type: "select", required: true, list: true, options: opt(["low", "Low"], ["med", "Medium"], ["high", "High"]) },
      { name: "params", label: "Thresholds (JSON)", type: "json", list: true, full: true },
    ],
  },
  {
    key: "alert-exceptions", table: "alert_exceptions", area: "alerts", editPerm: "alerts.approve", title: "Alert exceptions", singular: "exception", group: "System",
    description: "Known cases a rule should stay quiet about. Easiest to add from the alert itself.",
    orderBy: "active desc, id desc", archive: "active",
    fields: [
      { name: "rule_code", label: "Rule", type: "ref", ref: { table: "alert_rule_settings", label: "rule_code || ' · ' || name", pk: "rule_code" }, required: true, list: true },
      { name: "truck_id", label: "Truck", type: "ref", ref: TRUCK, list: true, hint: "Give at least a truck, a person or a text" },
      { name: "person_id", label: "Person", type: "ref", ref: PERSON, list: true },
      { name: "text_contains", label: "Alert contains", type: "text", list: true, hint: "At least 4 letters, e.g. a payee" },
      { name: "max_cents", label: "Still alert above", type: "money", list: true },
      { name: "until", label: "Until", type: "date", list: true, hint: "Empty = no end" },
      { name: "reason", label: "Reason", type: "text", required: true, list: true, full: true },
      { name: "active", label: "Active", type: "bool", default: "true", list: true },
    ],
  },
  {
    key: "settings", table: "settings", area: "settings", pk: "key", title: "Settings", singular: "setting", group: "System",
    description: "Pay period length and start day, overhead allocation (\"miles\" or \"equal\"), time zone.",
    orderBy: "key",
    fields: [
      { name: "key", label: "Key", type: "text", required: true, list: true, createOnly: true },
      { name: "value", label: "Value (JSON)", type: "json", required: true, list: true },
    ],
  },
  {
    key: "users", table: "users", area: "employees", title: "Users", singular: "user", group: "System",
    description: "Everyone who can sign in. No shared logins. Deactivate instead of deleting.",
    orderBy: "active desc, name", search: ["name", "email"], archive: "active",
    fields: [
      { name: "name", label: "Name", type: "text", required: true, list: true },
      { name: "email", label: "Email", type: "text", required: true, list: true },
      { name: "position", label: "Position", type: "text", list: true, hint: "e.g. Dispatcher, Accountant, Safety manager" },
      { name: "role_id", label: "Role", type: "ref", ref: { table: "roles", label: "name" }, required: true, list: true, hint: "Edit what each role can do in Admin → Roles" },
      { name: "person_id", label: "Linked driver record", type: "ref", ref: PERSON, hint: "For drivers: links their login to their own loads, pay and documents" },
      { name: "password", label: "Password (optional)", type: "password", virtual: true, hint: "Leave empty to send an invite link instead — the person picks their own password" },
      { name: "viewer_from", label: "Viewer access from", type: "date" },
      { name: "viewer_to", label: "Viewer access to", type: "date" },
      { name: "active", label: "Active", type: "bool", default: "true", list: true },
      { name: "last_sign_in", label: "Last sign-in", type: "text", list: true, createOnly: true, virtual: true },
    ],
  },
  {
    key: "customers", table: "customers", area: "dispatch", title: "Customers & brokers", singular: "customer", group: "Fleet",
    description: "Brokers, shippers and Amazon. Loads, invoices and documents link to them.",
    orderBy: "active desc, name", search: ["name", "mc", "contact_name", "email"], archive: "active",
    fields: [
      { name: "name", label: "Name", type: "text", required: true, list: true },
      { name: "kind", label: "Type", type: "select", required: true, default: "broker", list: true, options: opt(["broker", "Broker"], ["shipper", "Shipper"], ["amazon", "Amazon Relay"], ["other", "Other"]) },
      { name: "mc", label: "MC #", type: "text", list: true },
      { name: "contact_name", label: "Contact", type: "text", list: true },
      { name: "email", label: "Email", type: "text" },
      { name: "verified_domains", label: "Verified email domains", type: "tags", hint: "Comma-separated broker domains (e.g. tql.com) for anti-spoofing" },
      { name: "phone", label: "Phone", type: "text", list: true },
      { name: "address", label: "Address", type: "text", full: true },
      { name: "payment_terms_days", label: "Pays within (days)", type: "number", default: "30", list: true },
      { name: "credit_limit_cents", label: "Credit limit", type: "money", list: true },
      { name: "active", label: "Active", type: "bool", default: "true", list: true },
      { name: "notes", label: "Notes", type: "textarea", full: true },
    ],
  },
  {
    key: "roles", table: "roles", area: "employees", editPerm: "employees.manage", title: "Roles and permissions", singular: "role", group: "System",
    description: "What each role can see and do. Changes apply on the next page load. The owner role always has full access.",
    orderBy: "is_owner desc, name",
    fields: [
      { name: "name", label: "Role name", type: "text", required: true, list: true },
      { name: "key", label: "Short key", type: "text", required: true, createOnly: true, list: true, hint: "Lowercase, no spaces (e.g. safety_manager)" },
      { name: "description", label: "Description", type: "text", list: true, full: true },
      { name: "perms", label: "Permissions", type: "perms", full: true },
    ],
  },
  {
    key: "lane-floors", table: "lane_floors", area: "dispatch", title: "Lane rate floors", singular: "lane floor", group: "Fleet",
    description: "Minimum rate per mile or flat rate by state-to-state lane (use * for any state). Warns on new loads and AI inbox rate cons.",
    orderBy: "active desc, origin_state, dest_state", search: ["origin_state", "dest_state", "equipment"], archive: "active",
    fields: [
      { name: "origin_state", label: "Origin state", type: "text", required: true, list: true, hint: "2-letter state (e.g. IL) or * for any" },
      { name: "dest_state", label: "Dest state", type: "text", required: true, list: true, hint: "2-letter state (e.g. TX) or * for any" },
      { name: "equipment", label: "Equipment (optional)", type: "text", list: true, hint: "e.g. Reefer 53 (empty = any)" },
      { name: "min_rate_per_mile_cents", label: "Min cents / mile", type: "number", list: true, hint: "e.g. 240 = $2.40/mi" },
      { name: "min_flat_cents", label: "Min flat rate", type: "money", list: true, hint: "Minimum total rate ($)" },
      { name: "active", label: "Active", type: "bool", default: "true", list: true },
      { name: "notes", label: "Notes", type: "textarea", full: true },
    ],
  },
];

export const sectionByKey = (k: string) => SECTIONS.find((s) => s.key === k);

/** Permission names for a section (strings, so this file stays usable in client components). */
export const secPerms = (s: Section) => ({
  view: `${s.area}.view`,
  create: s.editPerm ?? `${s.area}.create`,
  edit: s.editPerm ?? `${s.area}.edit`,
  remove: `${s.area}.manage`,
});
