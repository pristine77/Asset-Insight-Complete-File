import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { MissingDraftMedia } from "@/services/reportDrafts";
import MissingDraftMediaPanel, { leftOutPhotosMessage } from "./MissingDraftMediaPanel";

const missing: MissingDraftMedia[] = [
  { clientFileId: "a", lotId: "lot-2", lotLabel: "2", slot: "main", position: 10, name: "20261117_100502.jpg", size: 3 },
  { clientFileId: "b", lotId: "lot-2", lotLabel: "2", slot: "main", position: 11, name: "20261117_100511.jpg", size: 3 },
  { clientFileId: "c", lotId: "lot-7", lotLabel: "7", slot: "extra", position: 1, name: "20261117_101233.jpg", size: 3 },
];

function Harness({ onOpen }: { onOpen: (matched: Map<string, File>) => void }) {
  const [matched, setMatched] = useState(new Map<string, File>());
  return (
    <MissingDraftMediaPanel missing={missing} total={289} matched={matched} onMatchedChange={setMatched} onOpen={() => onOpen(matched)} />
  );
}

describe("photos that never finished uploading (contract 94726)", () => {
  it("says what is missing, takes the photos chosen again, and opens with what was found", () => {
    const onOpen = vi.fn();
    render(<Harness onOpen={onOpen} />);
    expect(screen.getByText(/3 of 289 photos were never uploaded/)).toBeInTheDocument();
    expect(screen.getByText(/and the other 286 photos/)).toBeInTheDocument();
    expect(screen.getByTestId("missing-photos-found")).toHaveTextContent("0 of 3 found");
    expect(screen.getByText(/photo 10 \(20261117_100502\.jpg\), photo 11/)).toBeInTheDocument();
    expect(screen.getByText(/report-only photo 1 \(20261117_101233\.jpg\)/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Choose the missing photos"), {
      target: {
        files: [
          new File(["abc"], "20261117_100502.jpg", { type: "image/jpeg" }),
          new File(["abc"], "20261117_101233.jpg", { type: "image/jpeg" }),
          new File(["abc"], "unrelated.jpg", { type: "image/jpeg" }),
        ],
      },
    });

    expect(screen.getByTestId("missing-photos-found")).toHaveTextContent("2 of 3 found");
    expect(screen.getByText("Still missing (1)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open draft without 1 photo" }));
    expect([...onOpen.mock.calls[0][0].keys()].sort()).toEqual(["a", "c"]);
  });

  it("offers a plain Open once every photo is found", () => {
    render(<Harness onOpen={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Choose the missing photos"), {
      target: { files: missing.map((item) => new File(["abc"], item.name, { type: "image/jpeg" })) },
    });
    expect(screen.getByTestId("missing-photos-found")).toHaveTextContent("3 of 3 found");
    expect(screen.getByRole("button", { name: "Open draft" })).toBeInTheDocument();
    expect(screen.queryByText(/Still missing/)).not.toBeInTheDocument();
  });

  it("names the photos left out once the draft is open", () => {
    expect(leftOutPhotosMessage(missing.slice(1))).toBe(
      "Opened without 2 photos that never finished uploading: Lot 2 photo 11 (20261117_100511.jpg), Lot 7 report-only photo 1 (20261117_101233.jpg). Add them to their lots before submitting."
    );
  });
});
