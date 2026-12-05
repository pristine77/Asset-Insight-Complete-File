import { describe, expect, it } from "vitest";
import { checkedSoftwareLine, isSoftwareDraft, salvageHasSoftwareDrafts } from "./salvageSoftwareDrafts";

// The preview's rule for "still a software draft" (owner, 2026-12-05), matching the server's.
describe("isSoftwareDraft", () => {
  const drafts = { appraiser_comments: "Front damage.", repair_notes: "PST n/a.", tax_rate: 13, photo_captions: ["Serial plate.", ""] };

  it("compares text trimmed and never treats a blank draft as one", () => {
    expect(isSoftwareDraft("appraiser_comments", "  Front damage.\n", drafts)).toBe(true);
    expect(isSoftwareDraft("appraiser_comments", "Front damage, confirmed.", drafts)).toBe(false);
    expect(isSoftwareDraft("repair_notes", "", { repair_notes: "  " })).toBe(false);
    expect(isSoftwareDraft("repair_notes", "PST n/a.", undefined)).toBe(false);
  });

  it("compares the tax rate as a number, and a blank box is never a draft", () => {
    expect(isSoftwareDraft("tax_rate", 13, drafts)).toBe(true);
    expect(isSoftwareDraft("tax_rate", "13.0", drafts)).toBe(true);
    expect(isSoftwareDraft("tax_rate", 12, drafts)).toBe(false);
    expect(isSoftwareDraft("tax_rate", null, drafts)).toBe(false);
    expect(isSoftwareDraft("tax_rate", " ", { tax_rate: 0 })).toBe(false);
    expect(isSoftwareDraft("tax_rate", 0, { tax_rate: 0 })).toBe(true);
  });

  it("compares each photo caption with its own draft, spaces evened out", () => {
    expect(isSoftwareDraft("photo_captions", [" Serial   plate. ", ""], drafts, 0)).toBe(true);
    expect(isSoftwareDraft("photo_captions", "Serial plate.", drafts, 0)).toBe(true);
    expect(isSoftwareDraft("photo_captions", ["Serial plate.", ""], drafts, 1)).toBe(false);
    expect(isSoftwareDraft("photo_captions", ["VIN plate."], drafts, 0)).toBe(false);
    expect(isSoftwareDraft("photo_captions", ["Serial plate."], drafts)).toBe(false);
  });

  it("finds drafts left in the report, its units or unit 1's estimated lines", () => {
    expect(salvageHasSoftwareDrafts({ appraiser_comments: "Edited.", software_drafts: drafts })).toBe(false);
    expect(salvageHasSoftwareDrafts({ photo_captions: ["Serial plate."], software_drafts: drafts })).toBe(true);
    expect(salvageHasSoftwareDrafts({ additional_units: [{ tax_rate: 11, software_drafts: { tax_rate: 11 } }] })).toBe(true);
    expect(salvageHasSoftwareDrafts({}, { labourItems: [{ description: "Fit", hours: 1, rate: null, referenceIds: [], appraiserReason: null, estimate: "software" }] })).toBe(true);
  });

  it("marks a line checked by dropping the estimate and rewriting only the software's wording", () => {
    const line = { description: "Bumper", quantity: 1, unitPrice: null, referenceIds: [], appraiserReason: "Software estimate from photo 3; check before relying on it.", estimate: "software" as const };
    expect(checkedSoftwareLine(line)).toEqual({ description: "Bumper", quantity: 1, unitPrice: null, referenceIds: [], appraiserReason: "Software estimate from photo 3; checked by the appraiser." });
    expect(checkedSoftwareLine({ ...line, appraiserReason: "Dealer quote." })).toEqual({ description: "Bumper", quantity: 1, unitPrice: null, referenceIds: [], appraiserReason: "Dealer quote." });
    expect(line.estimate).toBe("software");
  });
});
