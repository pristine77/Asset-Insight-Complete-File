/*
  "Not inspected (stolen)" (owner 2026-12-23, contract 826311: two stolen
  Kubotas appraised from the insured's pre-loss photos). The report always
  certified that an inspection took place, which is untrue for a unit nobody
  could see. The choice is made per unit:

    inspection_status   on the report for unit 1, on the unit for units 2 on;
                        blank means inspected, as every earlier report is.
    inspectionStatus    the same choice inside that unit's assessment inputs,
                        set by the server from the field above and present only
                        when chosen, so other reports' inputs and saved
                        research checkpoints stay exactly as they were.

  A unit that was not inspected has no as-is value, repair estimate or net
  recovery of its own: there is nothing to see, sell or repair. What the
  appraiser types still prints.
*/
export const SALVAGE_NOT_INSPECTED_STOLEN = "not_inspected_stolen";
export type SalvageInspectionStatus = typeof SALVAGE_NOT_INSPECTED_STOLEN;

export const salvageNotInspected = (value: unknown): boolean => value === SALVAGE_NOT_INSPECTED_STOLEN;
