import { useState } from "react";
import {
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import MixedSection from "./MixedSection";
import type { MixedLot } from "./types";

const photo = (name: string, index: number) =>
  new File(["photo-" + index], name, {
    type: "image/jpeg",
    lastModified: index + 1,
  });

function Harness({
  initial = [],
  allowVideo = true,
  maxTotalImages,
  analysisImageLimit,
  sourceMappedLots,
  unknownNumberOfLots,
  photosOnly,
  onChange,
}: {
  initial?: MixedLot[];
  allowVideo?: boolean;
  maxTotalImages?: number;
  analysisImageLimit?: number;
  sourceMappedLots?: boolean;
  unknownNumberOfLots?: boolean;
  photosOnly?: boolean;
  onChange?: (lots: MixedLot[]) => void;
}) {
  const [lots, setLots] = useState(initial);
  return (
    <>
      <button type="button" onClick={() => setLots([])}>
        Parent reset
      </button>
      <output data-testid="main-count">
        {lots.reduce((sum, lot) => sum + lot.files.length, 0)}
      </output>
      <output data-testid="lot-count">{lots.length}</output>
      <output data-testid="lot-metadata">{JSON.stringify(lots.map(({id, source, mode}) => ({id, source, mode})))}</output>
      <MixedSection
        value={lots}
        onChange={(next) => { setLots(next); onChange?.(next); }}
        allowVideo={allowVideo}
        maxTotalImages={maxTotalImages}
        analysisImageLimit={analysisImageLimit}
        sourceMappedLots={sourceMappedLots}
        unknownNumberOfLots={unknownNumberOfLots}
        photosOnly={photosOnly}
      />
    </>
  );
}

describe("MixedSection workflow", () => {
  beforeEach(() => {
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn((file: File) => "blob:test/" + file.name),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
  });

  it("requires a lot and mode before upload actions are enabled", () => {
    render(<Harness />);

    expect(screen.getByText("Create your first lot")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^add photos$/i })
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /new lot/i }));
    const addPhotos = screen.getByRole("button", { name: /^add photos$/i });
    expect(addPhotos).toBeDisabled();

    fireEvent.click(screen.getByRole("radio", { name: /bundle/i }));
    expect(addPhotos).toBeEnabled();
  });

  it("adds a distinct Schedule A split without inheriting the parent's lot number", () => {
    render(<Harness sourceMappedLots initial={[{
      id: "original", files: [], extraFiles: [], coverIndex: 0, mode: "single_lot",
      source: { key: "line-1", lotId: "upstream-1", lotNumber: "100", locked: true, severalLots: true },
    }]} />);
    fireEvent.click(screen.getByRole("button", { name: /add lot to this line/i }));
    const rows = JSON.parse(screen.getByTestId("lot-metadata").textContent || "[]");
    expect(rows).toHaveLength(2);
    expect(rows[0].source).toMatchObject({ key: "line-1", lotNumber: "100", locked: true });
    expect(rows[1].source).toMatchObject({ parentKey: "line-1", lotId: "upstream-1", locked: false });
    expect(rows[1].source.key).not.toBe("line-1");
    expect(rows[1].source.lotNumber).toBeUndefined();
    expect(rows[1].mode).toBe("single_lot");
  });

  /*
     Owner 2026-10-28: Auctioneer refuses extra lots split off a Schedule A
     item that is not ticked "Several lots", so only those lines offer it.
  */
  describe("Schedule A Several lots", () => {
    const line = (id: string, key: string, lotNumber: string, severalLots?: boolean): MixedLot => ({
      id, files: [], extraFiles: [], coverIndex: 0, mode: "single_lot",
      source: { key, lotId: `upstream-${key}`, lotNumber, label: `Lot ${lotNumber}`, locked: true, ...(severalLots ? { severalLots } : {}) },
    });

    it("hides the add button and the tag on a line that is not ticked Several lots", () => {
      render(<Harness sourceMappedLots initial={[line("only", "line-1", "100")]} />);

      expect(screen.queryByRole("button", { name: /add lot to this line/i })).not.toBeInTheDocument();
      expect(screen.queryByText("Several lots")).not.toBeInTheDocument();
      expect(screen.getByTestId("lot-count")).toHaveTextContent("1");
    });

    it("tags only the ticked lines and follows the lot being worked on", () => {
      render(<Harness sourceMappedLots initial={[line("ticked", "line-1", "100", true), line("plain", "line-2", "101")]} />);

      // The last lot opens first: a plain line, so nothing can be added to it.
      expect(screen.queryByRole("button", { name: /add lot to this line/i })).not.toBeInTheDocument();
      const tabs = screen.getAllByRole("tab");
      expect(within(tabs[0]).getByText("Several lots")).toBeInTheDocument();
      expect(within(tabs[1]).queryByText("Several lots")).not.toBeInTheDocument();

      fireEvent.click(tabs[0]);
      expect(screen.getByRole("button", { name: /add lot to this line/i })).toBeInTheDocument();
      // Tab and active-lot heading.
      expect(screen.getAllByText("Several lots")).toHaveLength(2);
    });

    it("resolves a split of a split to the original line's tick", () => {
      render(<Harness sourceMappedLots initial={[line("ticked", "line-1", "100", true)]} />);

      fireEvent.click(screen.getByRole("button", { name: /add lot to this line/i }));
      // The split is now the lot being worked on and can be split again.
      fireEvent.click(screen.getByRole("button", { name: /add lot to this line/i }));

      const rows = JSON.parse(screen.getByTestId("lot-metadata").textContent || "[]");
      expect(rows).toHaveLength(3);
      expect(rows[1].source).toMatchObject({ parentKey: "line-1", severalLots: true });
      expect(rows[2].source).toMatchObject({ parentKey: "line-1", severalLots: true });
      // The tag marks the line, not the lots added beneath it.
      const tabs = screen.getAllByRole("tab");
      expect(within(tabs[0]).getByText("Several lots")).toBeInTheDocument();
      expect(within(tabs[2]).queryByText("Several lots")).not.toBeInTheDocument();
    });

    // Owner 2026-12-23, contract 826131: "Unknown Number of Lots" in Auctioneer 2.0.
    it("adds any number of lots beside the assigned one on an unknown number of lots", () => {
      render(<Harness sourceMappedLots unknownNumberOfLots initial={[line("assigned", "line-1", "2741", true)]} />);

      expect(screen.queryByText("Several lots")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /add lot to this line/i })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /new lot/i }));
      fireEvent.click(screen.getByRole("button", { name: /new lot/i }));

      const rows = JSON.parse(screen.getByTestId("lot-metadata").textContent || "[]");
      expect(rows).toHaveLength(3);
      expect(rows[0].source).toMatchObject({ key: "line-1", lotNumber: "2741", locked: true });
      for (const row of rows.slice(1)) {
        expect(row).toMatchObject({ mode: "single_lot", source: { parentKey: "line-1", lotId: "upstream-line-1", locked: false } });
        expect(row.source.key).toMatch(/^line-1:split:/);
      }
      expect(rows[1].source.key).not.toBe(rows[2].source.key);
      const tabs = screen.getAllByRole("tab");
      expect(tabs[0]).toHaveTextContent("Lot 2741");
      expect(tabs[1]).toHaveTextContent("Added lot 1");
      expect(tabs[2]).toHaveTextContent("Added lot 2");
    });

    it("keeps New lot on a form that is not Schedule A", () => {
      render(<Harness initial={[line("unknown", "unknown-1", "100")]} />);

      expect(screen.getByRole("button", { name: /new lot/i })).toBeInTheDocument();
      expect(screen.queryByText("Several lots")).not.toBeInTheDocument();
    });
  });

  it("explains the terminal lot-number card and high-number sampling policy", () => {
    render(
      <Harness
        initial={[
          {
            id: "lot-1",
            files: [photo("asset.jpg", 1), photo("lot-number.jpg", 2)],
            extraFiles: [],
            coverIndex: 0,
            mode: "single_lot",
          },
        ]}
      />
    );

    expect(
      screen.getByText(/lot-number card as the final main photo/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /Bundle lots numbered 1000 or higher, only the first 10 main photos are analyzed for asset details/i
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /If no valid number is found, lots follow their current order; you can edit each number in Preview/i
      )
    ).toBeInTheDocument();
  });

  it("enforces a combined per-lot photo boundary and locks mode after upload", async () => {
    const { container } = render(<Harness maxTotalImages={2} />);
    fireEvent.click(screen.getByRole("button", { name: /new lot/i }));
    fireEvent.click(screen.getByRole("radio", { name: /bundle/i }));

    const input = container.querySelector<HTMLInputElement>(
      'input[aria-label="Add main photos"]'
    );
    expect(input).not.toBeNull();
    fireEvent.change(input!, {
      target: {
        files: [photo("one.jpg", 1), photo("two.jpg", 2), photo("three.jpg", 3)],
      },
    });

    await waitFor(() =>
      expect(screen.getByTestId("main-count")).toHaveTextContent("2")
    );
    expect(screen.getByRole("radio", { name: /per item/i })).toBeDisabled();
  });

  it("hides every video surface for Lot Listing and explains the 50-photo analysis boundary", () => {
    const files = Array.from({ length: 51 }, (_, index) =>
      photo("photo-" + index + ".jpg", index)
    );
    render(
      <Harness
        initial={[
          {
            id: "lot-1",
            files,
            extraFiles: [],
            videoFiles: [new File(["video"], "clip.mp4", { type: "video/mp4" })],
            coverIndex: 0,
            mode: "single_lot",
          },
        ]}
        allowVideo={false}
        analysisImageLimit={50}
      />
    );

    expect(
      screen.getByText(
        /At most the first 50 main photos are analyzed\. All 51 main photos remain included/i
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByLabelText("Add report-only videos")
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/1 video/i)).not.toBeInTheDocument();
  });

  it("syncs a parent reset and supports the eight-second media undo", async () => {
    const file = photo("undo.jpg", 1);
    render(
      <Harness
        initial={[
          {
            id: "lot-1",
            files: [file],
            extraFiles: [],
            coverIndex: 0,
            mode: "single_lot",
          },
        ]}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove undo.jpg" }));
    await waitFor(() =>
      expect(screen.getByTestId("main-count")).toHaveTextContent("0")
    );
    fireEvent.click(screen.getByRole("button", { name: /undo/i }));
    await waitFor(() =>
      expect(screen.getByTestId("main-count")).toHaveTextContent("1")
    );

    fireEvent.click(screen.getByRole("button", { name: /parent reset/i }));
    await waitFor(() =>
      expect(screen.getByText("Create your first lot")).toBeInTheDocument()
    );
  });

  /*
   * Owner, 2026-11-28, circling the "..." beside Camera: "can the hidden functions
   * in that marked area be permanently visible so no need for the ...?"
   */
  it("shows the lot's other actions as buttons, with no ... menu", () => {
    render(<Harness initial={[{ id: "lot-1", files: [photo("first.jpg", 1)], extraFiles: [], coverIndex: 0, mode: "single_lot" }]} />);
    const actions = screen.getByTestId("lot-actions");
    expect(within(actions).getAllByRole("button").map((button) => button.getAttribute("aria-label") || button.textContent?.trim()))
      .toEqual(["Add video", "Download lot ZIP", "Remove lot"]);
    // Report-only sits beside Camera on the first row (owner, 2026-11-28).
    const camera = screen.getByRole("button", { name: "Camera" });
    expect(camera.parentElement).toContainElement(screen.getByRole("button", { name: "Add report-only photos" }));
    expect(screen.queryByRole("button", { name: /More actions for lot/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("removes the selected lot after confirmation", async () => {
    render(
      <Harness
        initial={[
          {
            id: "lot-1",
            files: [photo("first.jpg", 1)],
            extraFiles: [],
            coverIndex: 0,
            mode: "single_lot",
          },
          {
            id: "lot-2",
            files: [photo("second.jpg", 2)],
            extraFiles: [],
            coverIndex: 0,
            mode: "single_lot",
          },
        ]}
      />
    );

    // Remove lot is a button in view now, not behind "..." (owner, 2026-11-28).
    fireEvent.click(screen.getByRole("button", { name: "Remove lot" }));

    const dialog = await screen.findByRole("dialog", { name: "Remove this lot?" });
    expect(dialog.parentElement).toHaveStyle({ zIndex: "120" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove lot" }));

    await waitFor(() =>
      expect(screen.getByTestId("lot-count")).toHaveTextContent("1")
    );
    expect(screen.queryByText("second.jpg")).not.toBeInTheDocument();
  });
});

/*
  Arrival Photos (owner, 2026-11-04): "no need to create more lot. Just A
  camera option needed", then "Show the three options". The section holds one
  lot of its own: the three mode options, a Camera button and the photos.
*/
describe("Arrival Photos (photos only)", () => {
  beforeEach(() => {
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn((file: File) => "blob:test/" + file.name),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
  });

  it("offers no lots to create: one lot of its own, the three options, and a Camera button", async () => {
    render(<Harness photosOnly allowVideo={false} />);

    await waitFor(() => expect(screen.getByTestId("lot-count")).toHaveTextContent("1"));
    expect(screen.getByText("Capture mode")).toBeInTheDocument();
    expect(screen.queryByText("Analysis mode")).not.toBeInTheDocument();
    expect(screen.queryByText("Value the photos together as one lot.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /New lot/ })).not.toBeInTheDocument();
    expect(screen.queryByText("Create your first lot")).not.toBeInTheDocument();
    for (const option of ["Bundle", "Per item", "Per photo"]) {
      expect(screen.getByRole("radio", { name: new RegExp(option) })).toBeInTheDocument();
    }
    expect(screen.getByText("Select a mode to enable photo and camera actions.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Add photos/ })).not.toBeInTheDocument();
    const camera = screen.getByRole("button", { name: "Camera" });
    expect(camera).toBeDisabled();

    fireEvent.click(screen.getByRole("radio", { name: /Bundle/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Camera" })).toBeEnabled());
    expect(JSON.parse(screen.getByTestId("lot-metadata").textContent || "[]")[0].mode).toBe("single_lot");
  });

  it("uploads existing photos beside the camera's, after a mode is chosen", async () => {
    render(<Harness photosOnly allowVideo={false} />);
    await waitFor(() => expect(screen.getByTestId("lot-count")).toHaveTextContent("1"));
    const folder = screen.getByRole("button", { name: "Upload photos" });
    expect(folder).toBeDisabled();
    expect(screen.getByTestId("arrival-empty-choices")).toHaveTextContent("Choose photos");
    fireEvent.click(screen.getByRole("radio", { name: /Bundle/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Upload photos" })).toBeEnabled());
    const input = screen.getByLabelText("Choose arrival photos from your device") as HTMLInputElement;
    expect(input.accept).toBe("image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp");
    expect(input.multiple).toBe(true);
    expect(input.hasAttribute("webkitdirectory")).toBe(false);
    const pick = vi.spyOn(input, "click");
    fireEvent.click(folder);
    expect(pick).toHaveBeenCalledOnce();
    fireEvent.change(input, { target: { files: [] } });
    expect(screen.getByText("0 photos added")).toBeInTheDocument();
    const big = new File(["x"], "huge.jpg", { type: "image/jpeg" });
    Object.defineProperty(big, "size", { value: 21 * 1024 * 1024 });
    fireEvent.change(input, { target: { files: [photo("yard-1.jpg", 1), photo("yard-2.jpg", 2), big,
      new File(["x"], "scan.pdf", { type: "application/pdf" })] } });
    await waitFor(() => expect(screen.getByText("2 photos added")).toBeInTheDocument());
    expect(screen.queryByText("huge.jpg")).not.toBeInTheDocument();
  });

  it("restores missing MIME metadata for accepted manual photos without changing their bytes", async () => {
    const changed = vi.fn();
    render(<Harness photosOnly allowVideo={false} onChange={changed} />);
    await waitFor(() => expect(screen.getByTestId("lot-count")).toHaveTextContent("1"));
    fireEvent.click(screen.getByRole("radio", { name: /Bundle/ }));
    const original = [
      new File(["original-jpeg"], "yard.JPEG", { lastModified: 42 }),
      new File(["original-png"], "yard.PNG", { lastModified: 43 }),
      new File(["original-webp"], "yard.webp", { lastModified: 44 }),
      photo("already-typed.jpg", 8),
    ];
    fireEvent.change(screen.getByLabelText("Choose arrival photos from your device"), { target: { files: original } });
    await waitFor(() => expect(screen.getByText("4 photos added")).toBeInTheDocument());
    const files: File[] = changed.mock.lastCall![0][0].files;
    expect(files.map(file => file.type)).toEqual(["image/jpeg", "image/png", "image/webp", "image/jpeg"]);
    expect(files[3]).toBe(original[3]);
    const bytes = (file: File) => new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(Array.from(new Uint8Array(reader.result as ArrayBuffer)));
      reader.readAsArrayBuffer(file);
    });
    for (let i = 0; i < original.length; i++) {
      expect(files[i].name).toBe(original[i].name);
      expect(files[i].lastModified).toBe(original[i].lastModified);
      expect(await bytes(files[i])).toEqual(await bytes(original[i]));
    }
  });

  it("shows every photo taken, main and extra, with Remove only", async () => {
    render(
      <Harness
        photosOnly
        allowVideo={false}
        initial={[
          {
            id: "taken",
            files: [photo("one.jpg", 1), photo("two.jpg", 2)],
            extraFiles: [photo("three.jpg", 3)],
            coverIndex: 0,
            mode: "per_item",
          },
        ]}
      />
    );

    expect(screen.getByText("3 photos added")).toBeInTheDocument();
    expect(screen.getAllByText("Photo")).toHaveLength(3);
    expect(screen.queryByRole("button", { name: /as cover image/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Edit focus areas/ })).not.toBeInTheDocument();
    // Photos already on the form are kept: no lot is replaced.
    expect(screen.getByTestId("lot-count")).toHaveTextContent("1");

    fireEvent.click(screen.getByRole("button", { name: "Remove three.jpg" }));
    await waitFor(() => expect(screen.getByText("2 photos added")).toBeInTheDocument());
  });

  it("takes away the lot it made when Arrival Photos is turned off while it is empty", async () => {
    const view = render(<Harness photosOnly allowVideo={false} />);
    await waitFor(() => expect(screen.getByTestId("lot-count")).toHaveTextContent("1"));

    view.rerender(<Harness photosOnly={false} allowVideo={false} />);
    await waitFor(() => expect(screen.getByTestId("lot-count")).toHaveTextContent("0"));
    expect(screen.getByText("Create your first lot")).toBeInTheDocument();
  });
});
