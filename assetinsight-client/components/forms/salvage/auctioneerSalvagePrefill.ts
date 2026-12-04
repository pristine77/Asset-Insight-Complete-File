/*
   PREFILLING THE SALVAGE FORM FROM AN AUCTIONEER 2.0 SALVAGE APPRAISAL
   (owner 2026-12-03).

   Staff push a Salvage Appraisal contract to one Asset Insight user: "This goes
   straight to asset insight and when the user is completed, the pdf reports
   comes back to the contract as others." Claim #, policy #, adjuster and insured
   are typed in Asset Insight's Salvage form, so they are left blank here. What
   the contract already says is filled in where a Salvage field means the same:

     contract number            -> File Number (the reference the report prints)
     date pushed to Asset Insight -> Date Received
     customer company or name   -> Company Name ("Prepared for" on the report)
     customer address           -> Company Address
     Schedule A item 1          -> unit 1 (name, year, make, model, VIN, reading)
     Schedule A items 2 to 10   -> units 2 to 10, without photos

   A Salvage report holds at most 10 units; any item after the tenth is counted
   so the form can say it was not added. Every value stays editable, and each is
   cut to the length the server accepts for that field.
*/
import type { AuctioneerSalvageAppraisalItem, AuctioneerWorkItemSetup } from "@/services/auctioneer";
import { SALVAGE_MAX_ADDITIONAL_UNITS, type SalvageDetails, type SalvageUnit } from "@/services/salvage";

/** Unit 1 plus the additional units a report can hold. */
export const SALVAGE_REPORT_MAX_UNITS = SALVAGE_MAX_ADDITIONAL_UNITS + 1;

/* The server's limits for these unit fields (service/salvageAppraisalFields.ts). */
const LIMITS = { unit_label: 120, year: 10, make: 120, item_model: 120, vin: 64, hours: 120 } as const;

export type AuctioneerSalvageUnitFields = Pick<SalvageUnit, "unit_label" | "year" | "make" | "item_model" | "vin" | "hours">;

export type AuctioneerSalvagePrefill = {
  /** Merged over the form's own defaults; claim, policy, adjuster and insured are never set. */
  details: Partial<SalvageDetails>;
  /** Units 2 onward, one per Schedule A item after the first, up to the report's limit. */
  units: AuctioneerSalvageUnitFields[];
  /** Schedule A items beyond the report's 10 units. */
  itemsNotAdded: number;
  itemCount: number;
  contractNo: string;
  customerLabel: string;
  customerContact: string;
  currency: "CAD" | "USD";
};

const text = (value: unknown): string => (typeof value === "string" || typeof value === "number" ? String(value).trim() : "");
const clip = (value: string, limit: number): string => value.slice(0, limit).trim();

/** The day a value falls on, as yyyy-mm-dd in this browser's time zone. */
export function salvageFormDate(value: string | undefined): string | null {
  const raw = text(value);
  if (!raw) return null;
  // A plain date is already the day; parsing it would shift it across midnight UTC.
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The hour and odometer readings Auctioneer keeps apart, as the one reading field the report prints. */
function reading(item: AuctioneerSalvageAppraisalItem): string {
  const hours = text(item.hoursShowing);
  const odometer = text(item.odometerShowing);
  return [hours ? `Hours: ${hours}` : "", odometer ? `Odometer: ${odometer}` : ""].filter(Boolean).join(" · ");
}

/** One Schedule A item as a Salvage unit's details. Empty fields are left out. */
export function salvageUnitFromScheduleAItem(item: AuctioneerSalvageAppraisalItem): AuctioneerSalvageUnitFields {
  const identity = [text(item.year), text(item.make), text(item.model)].filter(Boolean).join(" ");
  const fields: AuctioneerSalvageUnitFields = {
    unit_label: clip(text(item.description) || identity || `Schedule A item ${item.itemNumber}`, LIMITS.unit_label),
    year: clip(text(item.year), LIMITS.year),
    make: clip(text(item.make), LIMITS.make),
    item_model: clip(text(item.model), LIMITS.item_model),
    vin: clip(text(item.serialNumber), LIMITS.vin),
    hours: clip(reading(item), LIMITS.hours),
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value)) as AuctioneerSalvageUnitFields;
}

/** The form's starting values for a Salvage Appraisal work item, or null for any other work item. */
export function auctioneerSalvagePrefill(setup: AuctioneerWorkItemSetup | null | undefined): AuctioneerSalvagePrefill | null {
  const appraisal = setup?.salvageAppraisal;
  if (!setup || setup.kind !== "salvageAppraisal" || !appraisal) return null;
  const customer = appraisal.customer || {};
  const contractNo = text(appraisal.contractNumber) || text(setup.contract.contractNo);
  const customerLabel = text(customer.company) || text(customer.name) || text(setup.contract.customerName);
  const items = appraisal.items || [];
  const [first, ...rest] = items;

  const details: Partial<SalvageDetails> = {};
  if (contractNo) details.file_number = contractNo;
  const received = salvageFormDate(appraisal.sentAt) || salvageFormDate(appraisal.contractDate);
  if (received) details.date_received = received;
  if (customerLabel) details.company_name = customerLabel;
  if (text(customer.address)) details.company_address = text(customer.address);
  if (first) Object.assign(details, salvageUnitFromScheduleAItem(first));

  return {
    details,
    units: rest.slice(0, SALVAGE_MAX_ADDITIONAL_UNITS).map(salvageUnitFromScheduleAItem),
    itemsNotAdded: Math.max(0, items.length - SALVAGE_REPORT_MAX_UNITS),
    itemCount: items.length,
    contractNo,
    customerLabel,
    customerContact: [text(customer.name) !== customerLabel ? text(customer.name) : "", text(customer.email), text(customer.phone)]
      .filter(Boolean).join(" · "),
    currency: appraisal.currency === "USD" ? "USD" : "CAD",
  };
}
