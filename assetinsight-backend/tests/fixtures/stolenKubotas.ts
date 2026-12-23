import { buildSalvageAssessment } from "../../src/service/salvageAssessment.js";

/*
  Two stolen Kubotas appraised from the insured's photos (owner 2026-12-23,
  contract 826311): a tractor and a side-by-side, each with its own listings.
  All values are made up.
*/
type Json = Record<string, any>;
export const STOLEN = "not_inspected_stolen";

export function listing(id: string, subject: Json, changes: Json = {}) {
  const ref = `ref-${id}`;
  const data: Json = { id, basket: "pre_loss", title: `${subject.year} ${subject.make} ${subject.model} ${id}`, url: `https://dealer.example.ca/${id}`, sourceName: "Prairie Dealer",
    listingId: id, vin: null, year: subject.year, make: subject.make, model: subject.model, trim: subject.trim ?? null, powertrain: subject.powertrain ?? null,
    odometer: subject.odometer, odometerUnit: subject.odometerUnit, condition: "Used, good working order", brand: null, location: "Saskatoon", province: "SK", country: "CA",
    eventDate: "2026-12-10", price: 40000, currency: "CAD", priceBasis: "asking", verification: "verified", referenceIds: [ref], adjustments: [], evidence: {}, ...changes };
  const quote = `${data.year} ${data.make} ${data.model} with ${data.odometer} ${data.odometerUnit === "hr" ? "hours" : "km"}. ${data.condition} in ${data.location}. Asking CAD ${data.price} on ${data.eventDate}.`;
  for (const field of ["year", "make", "model", "condition", "odometer", "location", "price", "currency", "priceBasis", "eventDate"]) data.evidence[field] = { referenceId: ref, quote };
  return { data, ref: { id: ref, kind: "web", url: data.url, title: data.title, publisher: "Prairie Dealer", accessedAt: "2026-12-20", excerpt: quote, photoIds: [] } };
}

export const software = (description: string, amount: number | null) => ({ description, amount, referenceIds: [], estimate: "software",
  appraiserReason: amount === null ? "Not priced by the software; enter the amount in Research." : `Software adjustment: ${description}.` });

const base = { province: "SK", market: "Regina", effectiveDate: "2026-12-20", lossType: "Theft" };
export const tractor = { ...base, year: 2021, make: "Kubota", model: "L6060", trim: "HSTC", powertrain: "Diesel, hydrostatic, 4WD", odometer: 640, odometerUnit: "hr",
  condition: "Good working order in the photographs supplied: clean cab, loader and rear tires with even wear, no visible damage." };
export const sideBySide = { ...base, year: 2022, make: "Kubota", model: "RTV-X1140", trim: null, powertrain: "Diesel, 4WD", odometer: 310, odometerUnit: "hr",
  condition: "Good condition in the photographs supplied." };

export const tractorListings = () => [
  listing("T1", tractor, { odometer: 820, price: 58900, location: "Saskatoon", adjustments: [software("Hours: 180 hr more", 1200)] }),
  listing("T2", tractor, { odometer: 410, price: 64500, year: 2022, location: "Brandon", province: "MB", adjustments: [software("Model year: 2022 to 2021", -2500), software("Hours: 230 hr less", -1500)] }),
  listing("T3", tractor, { odometer: 1100, price: 54900, year: 2020, location: "Red Deer", province: "AB", adjustments: [software("Model year: 2020 to 2021", 2200), software("Hours: 460 hr more", 2800)] }),
  listing("T4", tractor, { odometer: 700, price: 61000, location: "Regina", adjustments: [software("Front snow blower included with this listing", -3500)] }),
  listing("T5", tractor, { odometer: 560, price: 60500, location: "Lethbridge", province: "AB" }),
  // Found and checked, but with a difference nobody has priced: listed, and not used for the value.
  listing("T6", tractor, { odometer: 600, price: 47900, location: "Dauphin", province: "MB", adjustments: [software("Cab not fitted", null)] }),
];
export const sideBySideListings = () => [
  listing("S1", sideBySide, { odometer: 280, price: 23900 }),
  listing("S2", sideBySide, { odometer: 450, price: 21900, location: "Swift Current", adjustments: [software("Hours: 140 hr more", 700)] }),
  listing("S3", sideBySide, { odometer: 190, price: 25500, location: "Winnipeg", province: "MB", adjustments: [software("Hours: 120 hr less", -600)] }),
];

export const assess = (inputs: Json, items: ReturnType<typeof listing>[], options: Json = {}) => buildSalvageAssessment({ inputs: inputs as any,
  candidates: items.map((item) => item.data) as any, references: items.map((item) => item.ref) as any, generatedAt: "2026-12-20T12:00:00Z", ...options });

/** The report of both units. Pass what each unit's inspection choice is; "" is inspected. */
export function kubotaReport(first = STOLEN, second = STOLEN, photos: { first: string[]; second: string[] } = { first: ["https://photos.example.ca/tractor-1.jpg"], second: ["https://photos.example.ca/rtv-1.jpg"] }): Json {
  const status = (value: string) => value ? { inspection_status: value } : {};
  const inputs = (value: Json, choice: string) => ({ ...value, ...(choice ? { inspectionStatus: choice } : {}) });
  const tractorAssessment = assess(inputs(tractor, first), tractorListings());
  const sideAssessment = assess(inputs(sideBySide, second), sideBySideListings());
  return {
    report_number: "SV-1001", file_number: "SAMPLE-1", report_date: "2026-12-23", inspection_date: "2026-12-22", date_of_loss: "2026-12-12", reported_loss_type: "Theft",
    currency: "CAD", language: "en", insured_name: "Sample Insured", unit_label: "Tractor", item_type: "Tractor", year: "2021", make: "Kubota", item_model: "L6060",
    vin: "61234", hours: "640", item_condition: tractor.condition, imageUrls: photos.first, ...status(first), assessment: tractorAssessment, assessment_inputs: tractorAssessment.inputs,
    additional_units: [{ id: "unit-2", unit_label: "Side-by-side", item_type: "Utility Vehicle", year: "2022", make: "Kubota", item_model: "RTV-X1140", vin: "A5678", hours: "310",
      item_condition: sideBySide.condition, imageUrls: photos.second, ...status(second), assessment: sideAssessment, assessment_inputs: sideAssessment.inputs }],
  };
}
