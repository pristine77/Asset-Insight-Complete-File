/*
   FILLING THE SALVAGE FORM FROM AN APPRAISAL (owner 2026-12-19)

   "can the add Salvage option so user can do salvage report?" ... "Since this
   report came through Appraisal in A2". An Appraisal pushed to one person may
   be claimed on the phone as a Salvage report. As on the website
   (assetinsight-client/components/forms/salvage/auctioneerSalvagePrefill.ts),
   what the contract already says fills the Salvage fields that mean the same:

     contract number              -> File number
     date pushed to Asset Insight -> Date received
     customer company or name     -> Company name ("Prepared for" on the report)
     customer address             -> Company address
     Schedule A item 1            -> unit 1 (name, year, make, model, VIN, reading)
     Schedule A items 2 to 10     -> units 2 to 10, each with its own photos on the form

   Claim, policy, adjuster and insured are typed by the appraiser. Every value
   is cut to the length the server accepts (service/salvageAppraisalFields.ts).
*/
import type { AuctioneerAppraisalItem, AuctioneerSalvageSetup } from '../../services/auctioneerService';

/** Units after the first that a Salvage report holds (server SALVAGE_MAX_ADDITIONAL_UNITS). */
export const SALVAGE_MAX_ADDITIONAL_UNITS = 9;

const LIMITS = { unit_label: 120, year: 10, make: 120, item_model: 120, vin: 64, hours: 120 } as const;

export interface SalvageUnitIdentity {
  unit_label?: string;
  year?: string;
  make?: string;
  item_model?: string;
  vin?: string;
  hours?: string;
}

export interface AuctioneerSalvagePrefill {
  fileNumber: string;
  dateReceived?: string;
  companyName?: string;
  companyAddress?: string;
  currency: 'CAD' | 'USD';
  /** Schedule A item 1, sent as the report's own unit. */
  unit: SalvageUnitIdentity;
  /** Schedule A items 2 to 10, sent as units 2 onward. */
  units: SalvageUnitIdentity[];
  itemCount: number;
  itemsNotAdded: number;
  contractNo: string;
  customerLabel: string;
  /** Each item as one short line, for the form's Appraisal note. */
  itemLines: string[];
}

const text = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
const clip = (value: string, limit: number): string => value.slice(0, limit).trim();

/** The day a value falls on, as yyyy-mm-dd on this phone. */
export function salvageFormDate(value: string | undefined): string | undefined {
  const raw = text(value);
  if (!raw) return undefined;
  // A plain date is already the day; parsing it would shift it across midnight UTC.
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return undefined;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function reading(item: AuctioneerAppraisalItem): string {
  const hours = text(item.hoursShowing);
  const odometer = text(item.odometerShowing);
  return [hours ? `Hours: ${hours}` : '', odometer ? `Odometer: ${odometer}` : ''].filter(Boolean).join(' · ');
}

function identity(item: AuctioneerAppraisalItem): string {
  return [text(item.year), text(item.make), text(item.model)].filter(Boolean).join(' ');
}

/** One Schedule A item as a Salvage unit's details. Empty fields are left out. */
export function salvageUnitFromItem(item: AuctioneerAppraisalItem): SalvageUnitIdentity {
  const fields: SalvageUnitIdentity = {
    unit_label: clip(text(item.description) || identity(item) || `Schedule A item ${item.itemNumber}`, LIMITS.unit_label),
    year: clip(text(item.year), LIMITS.year),
    make: clip(text(item.make), LIMITS.make),
    item_model: clip(text(item.model), LIMITS.item_model),
    vin: clip(text(item.serialNumber), LIMITS.vin),
    hours: clip(reading(item), LIMITS.hours),
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value)) as SalvageUnitIdentity;
}

function itemLine(item: AuctioneerAppraisalItem): string {
  const name = identity(item);
  const description = text(item.description);
  const serial = text(item.serialNumber);
  const what = name && description && name !== description ? `${name} – ${description}` : name || description || `Item ${item.itemNumber}`;
  return serial ? `${what} (S/N ${serial})` : what;
}

export function auctioneerSalvagePrefill(setup: AuctioneerSalvageSetup | null | undefined): AuctioneerSalvagePrefill | null {
  if (!setup || setup.kind !== 'salvageAppraisal' || setup.reportType !== 'salvage') return null;
  const appraisal = setup.salvageAppraisal;
  const customer = appraisal.customer || {};
  const contractNo = text(appraisal.contractNumber) || text(setup.contract.contractNo);
  const customerLabel = text(customer.company) || text(customer.name) || text(setup.contract.customerName);
  const [first, ...rest] = appraisal.items;
  return {
    fileNumber: contractNo,
    dateReceived: salvageFormDate(appraisal.sentAt) || salvageFormDate(appraisal.contractDate),
    ...(customerLabel ? { companyName: customerLabel } : {}),
    ...(text(customer.address) ? { companyAddress: text(customer.address) } : {}),
    currency: appraisal.currency === 'USD' ? 'USD' : 'CAD',
    unit: first ? salvageUnitFromItem(first) : {},
    units: rest.slice(0, SALVAGE_MAX_ADDITIONAL_UNITS).map(salvageUnitFromItem),
    itemCount: appraisal.items.length,
    itemsNotAdded: Math.max(0, appraisal.items.length - SALVAGE_MAX_ADDITIONAL_UNITS - 1),
    contractNo,
    customerLabel,
    itemLines: appraisal.items.slice(0, SALVAGE_MAX_ADDITIONAL_UNITS + 1).map(itemLine),
  };
}
