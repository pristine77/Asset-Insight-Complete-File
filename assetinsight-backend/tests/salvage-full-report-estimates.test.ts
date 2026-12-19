import { describe, expect, it } from "vitest";
import { buildSalvageAssessment, projectSalvageAssessmentLegacyFields, refreshSalvageAssessment, validateSalvageAssessment } from "../src/service/salvageAssessment.js";
import { buildSalvageVehicleDetails } from "../src/service/salvageVehicleDetails.js";
import { normalizeSalvageVinDecode, salvageVinDecodeValues } from "../src/service/salvageVinDecode.js";
import { buildSalvageReportEnrichment } from "../src/service/salvageReportEnrichment.js";
import { localizedSalvageMethod, localizedSalvageSystemMessage } from "../src/service/salvageReportLanguage.js";

/*
  Owner, 2026-12-12: report 11111 (VIN on the door label, trunk badge under snow)
  came out with every value "Unavailable". A Salvage report must still come out
  full when details are missing: the VIN fills year/model/trim, and values and
  costs nobody entered become labelled software estimates at Low confidence.
*/
const VIN = "1B3LC56B49N537773";
const vpicRow = { ErrorCode: "0", ModelYear: "2009", Make: "DODGE", Model: "Avenger", Trim: "SXT", Series: "JS", BodyClass: "Sedan/Saloon",
  DriveType: "FWD/Front-Wheel Drive", DisplacementL: "2.4", EngineCylinders: "4", FuelTypePrimary: "Gasoline", TransmissionStyle: "" };
const decode = { vin: VIN, source: "NHTSA vPIC", decodedAt: "2026-12-12T15:22:00.000Z", url: `https://vpic.nhtsa.dot.gov/decoder/Decoder?VIN=${VIN}`,
  values: salvageVinDecodeValues(vpicRow)! };
const reason = "Software estimate from photos 1, 6; check before relying on it.";
const subject = { province: "SK", market: "Prince Albert", effectiveDate: "2026-12-12", condition: "Collision damage", lossType: "Collision",
  vehicleOverrides: { vin: VIN, make: "Dodge" }, odometer: 180000, odometerUnit: "km",
  repairItems: [{ description: "Replace hood", quantity: 1, unitPrice: 450, appraiserReason: reason, estimate: "software" }],
  labourItems: [{ description: "Fit hood", hours: 5.5, rate: null, appraiserReason: reason, estimate: "software" }],
  sellerCosts: { fees: null, transport: null, storage: null, disposal: null } };
const estimates = { generatedAt: "2026-12-12T15:24:00.000Z",
  preLoss: { amount: 4200, low: 3500, high: 5000, rationale: "Typical Saskatchewan asking prices for a 2009 Avenger SXT with high mileage." },
  asIs: { amount: 900, low: 600, high: 1200, rationale: "Similar front-damaged sedans at Canadian salvage auctions." },
  labourRate: { amount: 125, rationale: "Typical Saskatchewan collision shop rate." },
  sellerCosts: { fees: { amount: 150, rationale: "Typical salvage auction seller fee." }, transport: { amount: 200, rationale: "Tow to the yard." },
    storage: { amount: 60, rationale: "Two weeks of yard storage." }, disposal: { amount: 0, rationale: "Sold whole; no disposal." } } };
const build = (inputs: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => buildSalvageAssessment({
  inputs: { ...subject, ...inputs }, photoFindings: [{ photoId: "photo-001", status: "analyzed", observations: ["Hood buckled."], facts: [], uncertainties: [] }],
  vehiclePhotoExtraction: true, vinDecode: decode, softwareEstimates: estimates, generatedAt: "2026-12-12T15:21:49.292Z", ...extra });

describe("VIN decode", () => {
  it("maps a clean vPIC answer to vehicle-detail fields", () => {
    expect(decode.values).toEqual({ year: "2009", make: "Dodge", model: "Avenger", trim: "SXT", bodyType: "Sedan/Saloon",
      driveType: "FWD/Front-Wheel Drive", engineDisplacement: "2.4 L", engineCylinders: "4", fuelType: "Gasoline" });
    expect(salvageVinDecodeValues({ ...vpicRow, Make: "BMW" })!.make).toBe("BMW");
  });
  it("fills nothing from a VIN that does not decode clean", () => {
    expect(salvageVinDecodeValues({ ...vpicRow, ErrorCode: "1" })).toBeNull();
    expect(salvageVinDecodeValues({ ...vpicRow, ErrorCode: "0,6" })).toBeNull();
    expect(salvageVinDecodeValues({ ...vpicRow, Model: "" })).toBeNull();
    expect(normalizeSalvageVinDecode({ ...decode, vin: "SHORT" })).toBeNull();
    expect(normalizeSalvageVinDecode({ ...decode, source: "elsewhere" })).toBeNull();
  });
  it("fills only blank fields, and only while the report carries the decoded VIN", () => {
    const photos = [{ photoId: "photo-004", status: "analyzed", observations: [], uncertainties: [],
      facts: [{ field: "vin", value: VIN, evidence: `VIN ${VIN} on the door label`, source: "observed" }, { field: "make", value: "Dodge", evidence: "Badge reads Dodge", source: "observed" }] }];
    const details = buildSalvageVehicleDetails({ photoFindings: photos, photoIds: ["photo-004"], overrides: { trim: "R/T" }, decoded: decode });
    const value = (key: string) => details.fields.find((item) => item.key === key)!;
    expect(value("year")).toMatchObject({ value: "2009", status: "decoded" });
    expect(value("model")).toMatchObject({ value: "Avenger", status: "decoded" });
    expect(value("make")).toMatchObject({ value: "Dodge", status: "observed" });
    expect(value("trim")).toMatchObject({ value: "R/T", status: "manual" });
    const otherVin = buildSalvageVehicleDetails({ photoFindings: photos, photoIds: ["photo-004"], overrides: { vin: "1FTFW1ET1EFA12345" }, decoded: decode });
    expect(otherVin.fields.find((item) => item.key === "year")).toMatchObject({ value: null, status: "unknown" });
  });
  it("warns when a photo reading differs from the decode", () => {
    const photos = [{ photoId: "photo-001", status: "analyzed", observations: [], uncertainties: [],
      facts: [{ field: "model", value: "Charger", evidence: "Badge reads Charger", source: "observed" }] }];
    const details = buildSalvageVehicleDetails({ photoFindings: photos, photoIds: ["photo-001"], overrides: { vin: VIN }, decoded: decode });
    expect(details.fields.find((item) => item.key === "model")).toMatchObject({ value: "Charger", status: "observed" });
    expect(details.warnings).toContain("Model: the photo reading differs from the VIN decode (Avenger); review is required.");
  });
  it("accepts a photo reading of any alternative the decoder lists (report 11111: Sedan vs Sedan/Saloon)", () => {
    const fact = (field: string, value: string) => ({ field, value, evidence: `Visible: ${value}`, source: "observed" });
    const read = (facts: unknown[], values: Record<string, string> = decode.values) => buildSalvageVehicleDetails({ photoIds: ["photo-001"], overrides: { vin: VIN },
      photoFindings: [{ photoId: "photo-001", status: "analyzed", observations: [], uncertainties: [], facts }], decoded: { ...decode, values } }).warnings;
    expect(read([fact("bodyType", "Sedan"), fact("driveType", "FWD")]).filter((warning) => warning.includes("VIN decode"))).toEqual([]);
    const suv = { ...decode.values, bodyType: "Sport Utility Vehicle (SUV)/Multi-Purpose Vehicle (MPV)" };
    expect(read([fact("bodyType", "SUV")], suv).filter((warning) => warning.includes("VIN decode"))).toEqual([]);
    expect(read([fact("bodyType", "Sport Utility Vehicle")], suv).filter((warning) => warning.includes("VIN decode"))).toEqual([]);
    expect(read([fact("bodyType", "Coupe")])).toContain("Body Type: the photo reading differs from the VIN decode (Sedan/Saloon); review is required.");
  });
});

describe("Full report at a stated confidence", () => {
  it("uses the decoded identity and the software's estimates where nothing was entered", () => {
    const report = build();
    expect(report.inputs).toMatchObject({ year: 2009, make: "Dodge", model: "Avenger", trim: "SXT" });
    expect(report.valuations.preLoss).toMatchObject({ amount: 4200, low: 3500, high: 5000, status: "software_estimate", priceBasis: null, comparableIds: [] });
    expect(report.valuations.asIs).toMatchObject({ amount: 900, status: "software_estimate" });
    // The saved estimate says CAD 125; the software's standard rate of CAD 150 is used instead (owner, 2026-12-19).
    expect(report.repairs.labour[0]).toMatchObject({ rate: 150, rateEstimated: true, total: 825 });
    expect(report.repairs).toMatchObject({ total: 1275, status: "complete" });
    expect(report.softwareEstimates?.labourRate).toEqual({ amount: 150, rationale: "Standard software labour rate of CA$150 per hour; confirm the shop's rate." });
    expect(report.netRecovery).toMatchObject({ gross: 900, total: 490, status: "complete" });
    expect(report.netRecovery.deductions.fees).toMatchObject({ amount: 150, estimate: "software", appraiserReason: "Software estimate: Typical salvage auction seller fee." });
    expect(report.netRecovery.deductions.disposal).toMatchObject({ amount: 0, estimate: "software" });
    expect(report.confidence?.level).toBe("Low");
    expect(report.confidence?.reasons).toContain("The pre-loss value is a software estimate; no comparable sale or listing qualified.");
    const codes = report.limitations.map((item) => item.code);
    expect(codes).toEqual(expect.arrayContaining(["PRE_LOSS_SOFTWARE_ESTIMATE", "AS_IS_SOFTWARE_ESTIMATE", "LABOUR_RATE_SOFTWARE_ESTIMATE", "SELLER_COSTS_SOFTWARE_ESTIMATE"]));
    expect(codes).not.toContain("PRE_LOSS_INSUFFICIENT_COMPARABLES");
    expect(codes).not.toContain("SUBJECT_IDENTITY_INCOMPLETE");
  });

  it("lets anything the appraiser entered win over an estimate", () => {
    const documented = { description: "Seller fee", amount: 300, referenceIds: [], appraiserReason: "Auction house invoice, December 2026." };
    const report = build({ labourRate: 140, sellerCosts: { ...subject.sellerCosts, fees: documented },
      overrides: { preLoss: { description: "Appraiser value", amount: 5200, referenceIds: [], appraiserReason: "Dealer quote for a comparable 2009 Avenger." }, asIs: null } });
    expect(report.repairs.labour[0]).toMatchObject({ rate: 140, total: 770 });
    expect(report.repairs.labour[0].rateEstimated).toBeUndefined();
    expect(report.netRecovery.deductions.fees).toMatchObject({ amount: 300 });
    expect(report.netRecovery.deductions.fees?.estimate).toBeUndefined();
    expect(report.valuations.preLoss).toMatchObject({ amount: 5200, status: "appraiser_override" });
  });

  it("keeps the estimates through preview edits and validation", () => {
    const report = build();
    const edited = refreshSalvageAssessment(report, { ...report.inputs, labourRate: 110 });
    expect(edited.valuations.asIs).toMatchObject({ amount: 900, status: "software_estimate" });
    expect(edited.repairs.labour[0]).toMatchObject({ rate: 110, total: 605 });
    expect(edited.softwareEstimates).toEqual(report.softwareEstimates);
    expect(validateSalvageAssessment(report)).toEqual({ valid: true, errors: [] });
    const stale = refreshSalvageAssessment(report, { ...report.inputs, vehicleOverrides: { vin: VIN, make: "Dodge", model: "Caliber" } });
    expect(stale.stale).toBe(true);
    expect(stale.confidence?.reasons).toContain("Vehicle details changed after the research; research again.");
  });

  it("rebuilds a report saved with a model-guessed rate (CA$105) at the standard CA$150", () => {
    const saved = build({}, { softwareEstimates: { ...estimates, labourRate: { amount: 105, rationale: "Typical Ontario collision shop rate." } } });
    const rebuilt = refreshSalvageAssessment({ ...saved, softwareEstimates: { ...estimates, labourRate: { amount: 105, rationale: "Typical Ontario collision shop rate." } } } as any, saved.inputs);
    expect(rebuilt.repairs.labour[0]).toMatchObject({ rate: 150, rateEstimated: true, total: 825 });
    expect(rebuilt.softwareEstimates?.labourRate?.amount).toBe(150);
    expect((projectSalvageAssessmentLegacyFields(rebuilt) as any).labour_rate_default).toBe(150);
  });

  it("stays Unavailable only when no estimate exists (older reports)", () => {
    const report = build({}, { softwareEstimates: undefined });
    expect(report.valuations.asIs).toMatchObject({ amount: null, status: "insufficient_evidence" });
    expect(report.repairs.status).toBe("incomplete");
    expect(report.confidence?.level).toBe("Low");
  });

  it("prints the confidence, statuses and estimate labels in the report", () => {
    const report = build();
    const legacy = projectSalvageAssessmentLegacyFields(report) as any;
    expect(legacy.valuation).toMatchObject({ confidence_level: "Low", fairMarketValue: "CAD 900.00", status: "software_estimate" });
    expect(legacy.labour_rate_default).toBe(150);
    const sections = buildSalvageReportEnrichment({ ...legacy, assessment: report, language: "en", currency: "CAD" }).sections;
    const summary = sections.find((item) => item.id === "executive-summary")!.tables[0].rows;
    expect(summary).toContainEqual(["Pre-loss market value", expect.stringContaining("4,200"), "Software estimate — low confidence"]);
    expect(summary.find((row) => row[0] === "Confidence level")).toEqual(["Confidence level", "Low", expect.stringContaining("software estimate")]);
    const vehicle = sections.find((item) => item.id === "vehicle-specifications")!.tables[0].rows;
    expect(vehicle.find((row) => row[0] === "Model")).toEqual(["Model", "Avenger", "Decoded from the VIN (NHTSA vPIC)", expect.any(String)]);
    const costs = sections.find((item) => item.id === "repair-provenance")!.tables[1].rows;
    expect(costs.find((row) => row[0] === "Fit hood")![1]).toContain("software-estimated rate");
    const calc = sections.find((item) => item.id === "valuation-calculations")!.tables[0].rows;
    const fees = calc.find((row) => row[0] === "Seller fees")![1];
    expect(fees).toContain("Software estimate: Typical salvage auction seller fee.");
    expect(fees).not.toContain("Software estimate: Software estimate");
    expect(calc.some((row) => row[0] === "Estimated range")).toBe(true);
  });

  it("translates the new wording", () => {
    expect(localizedSalvageSystemMessage("The as-is salvage value rests on 2 comparables; three or more support a firmer value.", "fr"))
      .toBe("La valeur de récupération en l’état repose sur 2 comparables; trois ou plus appuient une valeur plus ferme.");
    expect(localizedSalvageMethod({ status: "software_estimate", method: "Software estimate (low confidence): Similar sedans.", priceBasis: null, comparableIds: [] }, "es"))
      .toBe("Estimación del software (confianza baja): Similar sedans.");
    expect(localizedSalvageMethod({ status: "limited_evidence", method: "Low confidence: sold-price median of 1 eligible comparable; three or more support a firmer value. Range is the observed minimum–maximum, not a confidence interval.", priceBasis: "sold", comparableIds: ["c"] }, "fr"))
      .toContain("médiane des prix de vente de 1 comparable admissible");
  });
});

it("does not describe manual values as verified sales when no comparables qualified", () => {
  const recorded = (amount: number) => ({ description: "Documented", amount, referenceIds: [], appraiserReason: "Appraiser documented in file." });
  const report = build({ overrides: { preLoss: recorded(5200), asIs: recorded(1200) },
    repairItems: [{ description: "Hood", unitPrice: 200, quantity: 1, appraiserReason: "Quoted by supplier." }], labourItems: [],
    sellerCosts: { fees: recorded(50), transport: recorded(10), storage: recorded(0), disposal: recorded(0) } });
  expect(report.valuations.asIs.status).toBe("appraiser_override");
  expect(report.confidence?.level).toBe("Low");
  expect(report.confidence?.reasons).toContain("The pre-loss value was entered by the appraiser.");
  expect(report.confidence?.reasons.join(" ")).not.toContain("three or more verified sales");
  expect(localizedSalvageSystemMessage(report.confidence!.reasons[0], "fr")).toContain("évaluateur");
});
