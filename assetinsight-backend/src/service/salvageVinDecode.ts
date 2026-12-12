/*
  Year, make, model and trim decoded from the subject's VIN (owner, 2026-12-12:
  report 11111 had the VIN on the door label but the trunk badge was under snow,
  so year and model stayed blank and no comparables were searched).

  The decoder is the public NHTSA vPIC service the Asset report already uses. It
  is called with the VIN alone, never names, claim numbers or addresses, and its
  answer fills only fields that are still blank: what the appraiser typed and
  what the photos read always win. A VIN that does not decode clean (wrong check
  digit, incomplete, unknown manufacturer) fills nothing.
*/
import axios from "axios";

export interface SalvageVinDecode {
  vin: string;
  source: "NHTSA vPIC";
  decodedAt: string;
  /** The public decoder page for this VIN, printed in the reference register. */
  url: string;
  /** Standard vehicle-detail keys (salvageVehicleDetails.ts) with decoded values. */
  values: Record<string, string>;
}

const VPIC_BASE = process.env.VPIC_BASE_URL || "https://vpic.nhtsa.dot.gov/api";
const FULL_VIN = /^[A-HJ-NPR-Z0-9]{17}$/;
// vPIC error codes that still describe the VIN exactly: 0 decoded clean;
// 14 some optional characters have no manufacturer data.
const CLEAN_CODES = new Set(["0", "14"]);

const value = (row: Record<string, unknown>, key: string): string | null => {
  const text = typeof row[key] === "string" ? (row[key] as string).trim() : "";
  return text && !/^(?:not applicable|n\/a|null|0)$/i.test(text) ? text.slice(0, 150) : null;
};
/** "DODGE" → "Dodge"; short all-capital brands (BMW, GMC, KIA) stay as written. */
function makeName(make: string): string {
  return make.length <= 3 ? make : make.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, gap: string, letter: string) => gap + letter.toUpperCase());
}
function displacement(litres: string | null): string | null {
  const amount = litres === null ? NaN : Number(litres);
  return Number.isFinite(amount) && amount > 0 && amount < 30 ? `${amount.toFixed(1)} L` : null;
}

/** Maps one vPIC DecodeVinValues row to vehicle-detail fields; null if it is not a clean decode. */
export function salvageVinDecodeValues(row: Record<string, unknown>): Record<string, string> | null {
  const codes = String(row.ErrorCode ?? "").split(/[\s,]+/).filter(Boolean);
  if (!codes.length || codes.some((code) => !CLEAN_CODES.has(code))) return null;
  const year = Number(value(row, "ModelYear"));
  const make = value(row, "Make"), model = value(row, "Model");
  if (!Number.isInteger(year) || year < 1981 || year > new Date().getUTCFullYear() + 2 || !make || !model) return null;
  const cylinders = Number(value(row, "EngineCylinders"));
  const entries: [string, string | null][] = [
    ["year", String(year)], ["make", makeName(make)], ["model", model],
    ["trim", value(row, "Trim") || value(row, "Series")],
    ["bodyType", value(row, "BodyClass")], ["driveType", value(row, "DriveType")],
    ["engineDisplacement", displacement(value(row, "DisplacementL"))],
    ["engineCylinders", Number.isInteger(cylinders) && cylinders > 0 && cylinders <= 16 ? String(cylinders) : null],
    ["fuelType", value(row, "FuelTypePrimary")], ["transmission", value(row, "TransmissionStyle")],
  ];
  return Object.fromEntries(entries.filter((entry): entry is [string, string] => entry[1] !== null));
}

/** Decodes a full 17-character VIN; null when it is malformed, unclear or the service is unavailable. */
export async function decodeSalvageVin(vin: string | null, deadlineAt = Date.now() + 10_000): Promise<SalvageVinDecode | null> {
  const subject = String(vin || "").replace(/\s/g, "").toUpperCase();
  if (!FULL_VIN.test(subject)) return null;
  const timeout = Math.min(8_000, deadlineAt - Date.now());
  if (timeout <= 0) return null;
  const url = `${VPIC_BASE}/vehicles/DecodeVinValues/${encodeURIComponent(subject)}?format=json`;
  try {
    const response = await axios.get(url, { timeout });
    const rows = (response.data as { Results?: unknown })?.Results;
    const row = Array.isArray(rows) && rows[0] && typeof rows[0] === "object" ? rows[0] as Record<string, unknown> : null;
    const values = row && salvageVinDecodeValues(row);
    return values ? { vin: subject, source: "NHTSA vPIC", decodedAt: new Date().toISOString(),
      url: `https://vpic.nhtsa.dot.gov/decoder/Decoder?VIN=${subject}`, values } : null;
  } catch {
    // No VIN or provider error object in logs; the report goes on without the decode.
    console.warn("[salvage] VIN decode unavailable");
    return null;
  }
}

/** Accepts only a stored decode with the shape above (it is saved inside the report). */
export function normalizeSalvageVinDecode(raw: unknown): SalvageVinDecode | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  const vin = typeof item.vin === "string" ? item.vin.toUpperCase() : "";
  if (!FULL_VIN.test(vin) || item.source !== "NHTSA vPIC" || !item.values || typeof item.values !== "object") return null;
  const values = Object.fromEntries(Object.entries(item.values as Record<string, unknown>)
    .filter(([key, entry]) => /^[a-zA-Z]{2,30}$/.test(key) && typeof entry === "string" && entry.trim())
    .map(([key, entry]) => [key, (entry as string).trim().slice(0, 150)]));
  const decodedAt = typeof item.decodedAt === "string" && Number.isFinite(Date.parse(item.decodedAt)) ? item.decodedAt : new Date(0).toISOString();
  return Object.keys(values).length ? { vin, source: "NHTSA vPIC", decodedAt, url: `https://vpic.nhtsa.dot.gov/decoder/Decoder?VIN=${vin}`, values } : null;
}
