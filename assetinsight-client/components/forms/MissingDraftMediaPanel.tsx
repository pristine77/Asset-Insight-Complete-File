"use client";

import { useRef } from "react";
import { FormAlert, formClassNames, primaryButtonClass, secondaryButtonClass } from "./ui/FormUI";
import { matchMissingDraftMedia, type MissingDraftMedia } from "@/services/reportDrafts";

type Props = {
  missing: MissingDraftMedia[];
  /** Every photo the draft lists. */
  total: number;
  /** Photos chosen so far, by the saved photo each stands in for. */
  matched: Map<string, File>;
  onMatchedChange: (matched: Map<string, File>) => void;
  onOpen: () => void;
};

const slotWord = (slot: MissingDraftMedia["slot"]) =>
  slot === "extra" ? "report-only photo" : slot === "video" ? "video" : "photo";

/**
 * A draft whose photos partly never reached storage (owner 2026-12-08,
 * contract 94726): says which, lets the user choose them again, and opens the
 * draft with them in their lots, or without any still missing. See PHOTOS
 * THAT NEVER REACHED STORAGE in services/reportDrafts.ts.
 */
export default function MissingDraftMediaPanel({ missing, total, matched, onMatchedChange, onOpen }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const stillMissing = missing.filter((item) => !matched.has(item.clientFileId));
  const byLot = new Map<string, MissingDraftMedia[]>();
  for (const item of stillMissing) {
    const lot = byLot.get(item.lotId) || [];
    lot.push(item);
    byLot.set(item.lotId, lot);
  }
  const left = stillMissing.length;

  return (
    <FormAlert tone="warning" title="Some photos in this draft never finished uploading">
      <div className="space-y-3">
        <p>
          {missing.length} of {total} photos were never uploaded, so they cannot be loaded. Every lot and its
          details{total > missing.length ? `, and the other ${total - missing.length} photos,` : ""} are saved.
        </p>
        <p>
          If you still have these photos, on this computer or your phone, choose them here. Each one goes back
          into its lot and place, matched by its file name. You can select a whole folder of photos: only the
          missing ones are used.
        </p>
        <input
          ref={input}
          type="file"
          multiple
          accept="image/*,video/*"
          className="sr-only"
          aria-label="Choose the missing photos"
          onChange={(event) => {
            const files = Array.from(event.target.files || []);
            event.target.value = "";
            if (files.length) onMatchedChange(matchMissingDraftMedia(missing, files, matched));
          }}
        />
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className={secondaryButtonClass} onClick={() => input.current?.click()}>
            Choose photos
          </button>
          <p className="font-semibold text-[var(--app-text)]" data-testid="missing-photos-found">
            {missing.length - left} of {missing.length} found
          </p>
        </div>
        {left ? (
          <details>
            <summary className="cursor-pointer font-semibold text-[var(--app-text)]">
              Still missing ({left})
            </summary>
            <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto">
              {[...byLot.values()].map((items) => (
                <li key={items[0].lotId}>
                  <span className="font-semibold text-[var(--app-text)]">Lot {items[0].lotLabel}:</span>{" "}
                  {items.map((item) => `${slotWord(item.slot)} ${item.position} (${item.name})`).join(", ")}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        <div className="space-y-2">
          <button type="button" className={formClassNames(primaryButtonClass)} onClick={onOpen}>
            {left ? `Open draft without ${left} photo${left === 1 ? "" : "s"}` : "Open draft"}
          </button>
          {left ? (
            <p>
              Photos left out are taken off this draft when it next saves. You can add them to their lots again
              afterwards.
            </p>
          ) : null}
        </div>
      </div>
    </FormAlert>
  );
}

/** The note shown once a draft is open without some of its photos. */
export function leftOutPhotosMessage(leftOut: MissingDraftMedia[]): string {
  const listed = leftOut.slice(0, 12).map((item) => `Lot ${item.lotLabel} ${slotWord(item.slot)} ${item.position} (${item.name})`);
  const more = leftOut.length > listed.length ? `, and ${leftOut.length - listed.length} more` : "";
  const one = leftOut.length === 1;
  return `Opened without ${leftOut.length} photo${one ? "" : "s"} that never finished uploading: ${listed.join(", ")}${more}. Add ${one ? "it to its lot" : "them to their lots"} before submitting.`;
}
