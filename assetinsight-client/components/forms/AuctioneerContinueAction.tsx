import { useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { captureAuthSession, isAuthSessionCurrent, type AuthSessionSnapshot } from "@/lib/auth-storage";
import { ConfirmDialog, formClassNames, primaryButtonClass, secondaryButtonClass } from "./ui/FormUI";

/**
 * Owner, 2026-11-27: "anywhere there is 'Create Lot and Close', a pop up says
 * something like Are you sure you have completed Lotting the Contract?" Close
 * ends the lotting session for the contract, so it is asked first; Create Lot
 * & Continue is not. The phone app asks the same (its confirmCloseLotting).
 */
export const CLOSE_LOTTING_TITLE = "Finished lotting this contract?";

export function closeLottingQuestion(contractNo?: string | number | null): string {
  const contract = contractNo === undefined || contractNo === null || String(contractNo).trim() === ""
    ? "this contract"
    : `Contract ${String(contractNo).trim()}`;
  return `Are you sure you have completed lotting ${contract}? Create Lot & Close sends this lot and closes the form.`;
}

export default function AuctioneerContinueAction({
  disabled,
  onClick,
  contractNo,
}: {
  disabled: boolean;
  onClick: () => void;
  /** Named in the question ("Contract SR0099"). */
  contractNo?: string | number | null;
}) {
  const closeButton = useRef<HTMLButtonElement>(null);
  const [confirmation, setConfirmation] = useState<AuthSessionSnapshot | null>(null);
  const cancel = useCallback(() => {
    setConfirmation(null);
    closeButton.current?.focus();
  }, []);
  const focusCancel = useCallback((dialog: HTMLDivElement | null) => {
    dialog?.querySelector("[data-keep-lotting]")?.closest("button")?.focus();
  }, []);
  return (
    <div className="flex w-full flex-wrap items-center justify-end gap-2 border-t border-[var(--app-border)] pt-3">
      <p className="text-xs leading-5 text-[var(--app-text-muted)]">
        Continue opens a fresh lot after upload acceptance. Review each preview before generating files.
      </p>
      {/*
        Still the form's submit button, so Enter in a field asks too: the
        click (or Enter) only opens the question; Yes submits the form with
        this button as the submitter, exactly as the click used to.
      */}
      <button
        ref={closeButton}
        type="submit"
        className={formClassNames(primaryButtonClass, "w-full sm:w-auto")}
        disabled={disabled}
        title="Create this lot and close this form; the auction contract stays open"
        onClick={(event) => {
          event.preventDefault();
          if (!disabled && !confirmation) setConfirmation(captureAuthSession());
        }}
      >
        Create Lot &amp; Close
      </button>
      <button
        type="button"
        className={formClassNames(secondaryButtonClass, "w-full sm:w-auto")}
          disabled={disabled || confirmation !== null}
        onClick={onClick}
        title="Create this lot, then open a fresh form for the same contract while processing continues"
      >
        Create Lot &amp; Continue
      </button>
      {confirmation && createPortal(
        <div ref={focusCancel}>
          <ConfirmDialog
            open
            title={CLOSE_LOTTING_TITLE}
            description={closeLottingQuestion(contractNo)}
            confirmLabel="Yes, Create Lot & Close"
            cancelLabel={<span data-keep-lotting>No, keep lotting</span>}
            tone="warning"
            confirmDisabled={disabled}
            onConfirm={() => {
              cancel();
              const button = closeButton.current;
              if (!button || button.disabled || disabled || !isAuthSessionCurrent(confirmation)) return;
              button.form?.requestSubmit(button);
            }}
            onCancel={cancel}
          />
        </div>,
        document.body
      )}
    </div>
  );
}
