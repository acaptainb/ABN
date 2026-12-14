// Document categories and types (VISION §3.6)
export const DOC_TYPES: Record<string, { value: string; label: string }[]> = {
  company: [
    { value: "business_license", label: "Business license" }, { value: "registration", label: "Company registration" },
    { value: "contract", label: "Contract" }, { value: "policy", label: "Policy" }, { value: "insurance", label: "Insurance" },
    { value: "financial_report", label: "Financial report" },
    { value: "accident_report", label: "Accident report (police, insurance)" }, { value: "accident_photo", label: "Accident photo" }, { value: "roadside_report", label: "Roadside inspection report" },
    { value: "other", label: "Other" },
  ],
  driver: [
    { value: "license", label: "Driver license (CDL)" }, { value: "medical_card", label: "Medical card" },
    { value: "qualification", label: "Qualification file" }, { value: "agreement", label: "Employment / lease agreement" },
    { value: "application", label: "Employment application" }, { value: "mvr", label: "Driving record (MVR)" }, { value: "road_test", label: "Road test certificate" },
    { value: "annual_review", label: "Yearly driving record review" }, { value: "clearinghouse", label: "Clearinghouse query" }, { value: "drug_test", label: "Drug test result" },
    { value: "insurance", label: "Insurance" }, { value: "training", label: "Training / compliance" }, { value: "other", label: "Other" },
  ],
  truck: [
    { value: "registration", label: "Registration" }, { value: "insurance", label: "Insurance" }, { value: "inspection", label: "Inspection report" },
    { value: "maintenance", label: "Maintenance record" }, { value: "repair_invoice", label: "Repair invoice" }, { value: "permit", label: "Permit" },
    { value: "lease", label: "Lease agreement" }, { value: "other", label: "Other" },
  ],
  load: [
    { value: "rate_con", label: "Rate confirmation" }, { value: "load_confirmation", label: "Load confirmation" },
    { value: "bol", label: "Bill of lading (BOL)" }, { value: "pod", label: "Proof of delivery (POD)" }, { value: "invoice", label: "Invoice" },
    { value: "lumper", label: "Lumper receipt" }, { value: "scale", label: "Scale ticket" }, { value: "receipt", label: "Delivery receipt" },
    { value: "other", label: "Other" },
  ],
  financial: [
    { value: "receipt", label: "Expense receipt" }, { value: "payment", label: "Payment record" }, { value: "invoice", label: "Invoice" },
    { value: "settlement", label: "Settlement statement" }, { value: "report", label: "Accounting report" }, { value: "other", label: "Other" },
  ],
};
export const CATEGORY_LABEL: Record<string, string> = { company: "Company", driver: "Driver", truck: "Truck", load: "Load", financial: "Financial" };
export const typeLabel = (cat: string, t: string) => DOC_TYPES[cat]?.find((x) => x.value === t)?.label ?? t.replace(/_/g, " ");
export const ALLOWED_MIME = /^(application\/pdf|image\/(png|jpe?g|heic|heif|webp|gif)|text\/plain|text\/csv|application\/vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet)|application\/msword|application\/vnd\.ms-excel)$/;
