"use client";

import { useMemo, useRef } from "react";

/*
   "UNSAVED CHANGES" ONLY AFTER A CHANGE (owner, 2026-11-28, "do 5-9").

   A brand-new Lot Listing showed "Unsaved changes" in its header before
   anything was typed: the inspection location and currency the form detects
   on open were counted as edits. The Asset form and the Lot Listing form now
   share one rule, kept here so both behave the same:

   - A form is "untouched" when it opens, when a draft has been restored (as
     loaded) and when it has been cleared or reset for the next report.
   - It stops being untouched when the user changes something (types, picks,
     adds a lot or a photo, toggles, re-detects the location) or asks to save.
   - While it is untouched, a value the form fills in by itself (the detected
     location and currency, the signed-in appraiser, a restored draft's
     location named on open) is part of that starting point and does not
     show the chip.
   - Once it has been touched, such a fill does show it: the saved draft, or
     the save under way, would no longer match the form.

   Nothing about what is saved changes. Each form still advances its draft
   revision for every fill, so the next save carries every value as before.
*/
export type UntouchedForm = {
  /** True while the user has changed nothing since the form opened or was restored or reset. */
  isUntouched: () => boolean;
  /** The user changed something or asked to save. */
  touch: () => void;
  /** The form is as opened again: new, restored as loaded, or cleared. */
  reset: () => void;
};

export function useUntouchedForm(): UntouchedForm {
  const untouchedRef = useRef(true);
  // One stable object, so callbacks that use it never need to be recreated.
  return useMemo(
    () => ({
      isUntouched: () => untouchedRef.current,
      touch: () => {
        untouchedRef.current = false;
      },
      reset: () => {
        untouchedRef.current = true;
      },
    }),
    []
  );
}
