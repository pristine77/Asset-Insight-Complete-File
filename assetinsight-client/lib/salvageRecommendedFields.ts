/*
   BOXES A GOOD SALVAGE REPORT NEEDS (owner 2026-12-19)

   "Can you mark the textbox that is needed to produce a good report so user
   knows to complete it? Dont make it a blocker if not filler."

   Required boxes (red *) stop a save; these never do. They are marked
   "Recommended" while empty, so the appraiser sees what makes the report
   stronger. Anything typed, "N/A" or "Unknown" included, is the appraiser's
   answer and clears the mark:

     - what research starts from: unit 1's year, make, model and VIN (when
       they stay unknown the report's confidence drops, salvageAssessment.ts
       salvageConfidence; once researched they are corrected in the Research
       tab), and the hour / km reading the report prints for the unit;
     - what finds the right comparable sales: the market province and city,
       and the type of loss;
     - what the report prints about the loss: date of loss, date of
       inspection, our opinion of the cause, and the damage seen.

   A required box holding a stand-in such as "Not provided" passes the save,
   but the report then prints it; it is marked the same way so the real value
   gets entered.
*/

/** The note a recommended box shows while it is empty. */
export const SALVAGE_RECOMMENDED_NOTE = "Recommended for a stronger report. You can save without it.";
/** The note a required box shows while it holds a stand-in value. */
export const SALVAGE_STAND_IN_NOTE = "Add the real value for a stronger report.";

/** Words that stand in for a value the appraiser did not have. */
const STAND_IN = /^(not provided|not available|n\/?a|unknown|tbd|to be determined|-+)$/i;

const text = (value: unknown): string =>
  typeof value === "string" || typeof value === "number" ? String(value).trim() : "";

/** True when the box is empty. */
export function salvageBoxEmpty(value: unknown): boolean {
  return !text(value);
}

/** True when the box holds only a stand-in such as "Not provided". */
export function salvageStandIn(value: unknown): boolean {
  return STAND_IN.test(text(value));
}

