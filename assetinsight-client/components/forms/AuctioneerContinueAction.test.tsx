import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { advanceAuthSession } from "@/lib/auth-storage";
import AuctioneerContinueAction, { closeLottingQuestion } from "./AuctioneerContinueAction";

describe("imported lot creation actions", () => {
  it("keeps close as form submission and continuation as a separate explicit intent", () => {
    const close = vi.fn();
    const next = vi.fn();
    render(<form onSubmit={(event) => { event.preventDefault(); close(); }}>
      <AuctioneerContinueAction disabled={false} onClick={next} contractNo="SR0099" />
    </form>);
    fireEvent.click(screen.getByRole("button", { name: "Create Lot & Close" }));
    // Close asks first (owner, 2026-11-27); Yes submits the form.
    fireEvent.click(screen.getByRole("button", { name: "Yes, Create Lot & Close" }));
    expect(close).toHaveBeenCalledOnce();
    expect(next).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Create Lot & Continue" }));
    expect(next).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(screen.getByText(/after upload acceptance/i)).toHaveTextContent(/review each preview/i);
    expect(screen.getByRole("button", { name: "Create Lot & Close" })).toHaveAttribute("title", expect.stringContaining("contract stays open"));
  });

  it("disables both creation intents during an upload or draft save", () => {
    render(<AuctioneerContinueAction disabled onClick={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Create Lot & Close" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Create Lot & Continue" })).toBeDisabled();
  });
});

/*
 * Owner, 2026-11-27: "anywhere there is 'Create Lot and Close', a pop up says
 * something like Are you sure you have completed Lotting the Contract?"
 */
describe("Create Lot & Close asks first", () => {
  const mount = () => {
    const close = vi.fn();
    render(<form onSubmit={(event) => { event.preventDefault(); close(); }}>
      <input aria-label="Description" />
      <AuctioneerContinueAction disabled={false} onClick={vi.fn()} contractNo="SR0099" />
    </form>);
    return { close };
  };

  it("names the contract, and submits nothing until Yes", () => {
    const { close } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Create Lot & Close" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("Finished lotting this contract?");
    expect(dialog).toHaveTextContent("Are you sure you have completed lotting Contract SR0099?");
    expect(close).not.toHaveBeenCalled();
  });

  it("No keeps lotting: the question closes and nothing is submitted", () => {
    const { close } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Create Lot & Close" }));
    fireEvent.click(screen.getByRole("button", { name: "No, keep lotting" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(close).not.toHaveBeenCalled();
  });

  it("Enter in a field asks too, instead of submitting", () => {
    const { close } = mount();
    // Implicit submission clicks the form's submit button, which asks.
    fireEvent.click(screen.getByRole("button", { name: "Create Lot & Close" }));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(close).not.toHaveBeenCalled();
  });

  it("drops approval from the previous account session", () => {
    const { close } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Create Lot & Close" }));
    advanceAuthSession();
    fireEvent.click(screen.getByRole("button", { name: "Yes, Create Lot & Close" }));
    expect(close).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("cannot submit or continue while confirmation is open and the form becomes busy", () => {
    const close = vi.fn();
    const renderForm = (disabled: boolean) => (
      <form onSubmit={(event) => { event.preventDefault(); close(); }}>
        <AuctioneerContinueAction disabled={disabled} onClick={vi.fn()} />
      </form>
    );
    const { rerender } = render(renderForm(false));
    fireEvent.click(screen.getByRole("button", { name: "Create Lot & Close" }));
    expect(screen.getByRole("button", { name: "No, keep lotting" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Create Lot & Continue" })).toBeDisabled();
    rerender(renderForm(true));
    const confirm = screen.getByRole("button", { name: "Yes, Create Lot & Close" });
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(close).not.toHaveBeenCalled();
  });

  it("falls back to 'this contract' with no number", () => {
    expect(closeLottingQuestion(undefined)).toBe("Are you sure you have completed lotting this contract? Create Lot & Close sends this lot and closes the form.");
    expect(closeLottingQuestion(" 825984 ")).toContain("Contract 825984?");
  });
});
