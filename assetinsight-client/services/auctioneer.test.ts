import { beforeEach, describe, expect, it, vi } from "vitest";
import API from "@/lib/api";
import { AuctioneerService, arrivalPhotoSendErrorMessage, auctioneerReopenErrorMessage } from "./auctioneer";

vi.mock("@/lib/api", () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

const contactPayloads = [
  {
    source: "root camelCase",
    fields: { consignorName: "  Northfield Consignor  ", salespersonName: "  Sam Sales  " },
  },
  {
    source: "root snake_case",
    fields: { consignor_name: "  Northfield Consignor  ", salesperson_name: "  Sam Sales  " },
  },
  {
    source: "contract camelCase",
    fields: { contract: { consignorName: "  Northfield Consignor  ", salespersonName: "  Sam Sales  " } },
  },
  {
    source: "contract snake_case",
    fields: { contract: { consignor_name: "  Northfield Consignor  ", salesperson_name: "  Sam Sales  " } },
  },
];

describe("AuctioneerService incoming", () => {
  beforeEach(() => {
    vi.mocked(API.get).mockReset();
    vi.mocked(API.post).mockReset();
  });

  it("keeps every normalized proposal row from the backend items contract", async () => {
    vi.mocked(API.get).mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          items: [
            {
              cycleKey: "proposal:825291",
              contractId: "contract-825291",
              contractNo: 825291,
              customerName: "Proposal customer one",
              eventTitle: "ProposalInAssetInsight",
              location: "London",
              kind: "unknown",
              lotCount: 0,
              status: "available",
            },
            {
              cycleKey: "proposal:825295",
              contractId: "contract-825295",
              contractNo: 825295,
              customerName: "Proposal customer two",
              eventTitle: "ProposalInAssetInsight",
              location: "Manchester",
              kind: "scheduleA",
              lotCount: 3,
              status: "available",
            },
          ],
        },
      },
    });

    const items = await AuctioneerService.getIncoming();

    expect(items.map((item) => item.contractNo)).toEqual([
      "825291",
      "825295",
    ]);
    expect(items.map((item) => item.kind)).toEqual(["unknown", "scheduleA"]);
    expect(API.get).toHaveBeenCalledWith("/auctioneer/incoming", { params: { includeSalvage: "1" } });
    expect(vi.mocked(API.get).mock.calls[0]?.[1]).not.toHaveProperty(
      "params.userId"
    );
  });

  it.each(contactPayloads)("keeps distinct, trimmed incoming contact names from $source", async ({ fields }) => {
    vi.mocked(API.get).mockResolvedValueOnce({
      data: { data: { items: [{
        cycleKey: "cycle-1",
        contractId: "contract-1",
        customerName: "Independent Customer",
        claimedBy: { username: "Assigned Appraiser" },
        ...fields,
      }] } },
    });

    const [item] = await AuctioneerService.getIncoming();

    expect(item).toMatchObject({
      customerName: "Independent Customer",
      consignorName: "Northfield Consignor",
      salespersonName: "Sam Sales",
      claimedBy: { username: "Assigned Appraiser" },
    });
  });

  it("keeps missing or malformed incoming contacts unknown without inferring other roles", async () => {
    const malformed = [undefined, null, "", " \t ", 42, false, ["Wrong Person"], { name: "Wrong Person" }];
    vi.mocked(API.get).mockResolvedValueOnce({
      data: { data: { items: malformed.map((value, index) => ({
        cycleKey: `cycle-${index}`,
        contractId: `contract-${index}`,
        customerName: "Customer is not consignor",
        claimedBy: { username: "Claimant is not salesperson" },
        salesperson: { name: "Unmapped salesperson object" },
        consignor: { name: "Unmapped consignor object" },
        consignorName: value,
        consignor_name: value,
        salespersonName: value,
        salesperson_name: value,
        contract: {
          consignorName: value,
          consignor_name: value,
          salespersonName: value,
          salesperson_name: value,
          customer: { name: "Another customer" },
        },
      })) } },
    });

    const items = await AuctioneerService.getIncoming();

    expect(items).toHaveLength(malformed.length);
    for (const item of items) {
      expect(item.consignorName).toBeUndefined();
      expect(item.salespersonName).toBeUndefined();
      expect(item.customerName).toBe("Customer is not consignor");
    }
  });

  it.each(["root", "contract", "contractSnapshot"])("preserves the complete incoming description from %s", async (source) => {
    const description = `Equipment <img src=x> ${"A".repeat(5000)}`;
    const fields = source === "root" ? { description: `  ${description}  ` } : { [source]: { description: `  ${description}  ` } };
    vi.mocked(API.get).mockResolvedValueOnce({ data: { data: { items: [{ cycleKey: "cycle-1", contractId: "contract-1", ...fields }] } } });

    const [item] = await AuctioneerService.getIncoming();

    expect(item.description).toBe(description);
  });

  it("keeps missing and malformed descriptions unknown rather than borrowing customer or lot text", async () => {
    const malformed = [undefined, null, "", " \t ", 42, false, ["Wrong description"], { text: "Wrong description" }];
    vi.mocked(API.get).mockResolvedValueOnce({ data: { data: { items: malformed.map((description, index) => ({
      cycleKey: `description-${index}`, contractId: `contract-${index}`, description,
      customerName: "Independent customer", contract: { description }, lots: [{ description: "Lot description" }],
    })) } } });

    const items = await AuctioneerService.getIncoming();

    expect(items).toHaveLength(malformed.length);
    items.forEach((item) => expect(item.description).toBeUndefined());
  });

  describe.each(["getSetup", "claim", "continueWorkItem"] as const)("%s contract metadata", (operation) => {
    async function readSetup(fields: Record<string, unknown>) {
      const response = {
        data: { data: {
          workItemId: "work-1",
          contractId: "contract-1",
          contractNo: "CV-100",
          customerName: "Independent Customer",
          claimedBy: { username: "Assigned Appraiser" },
          ...fields,
        } },
      };
      if (operation === "getSetup") {
        vi.mocked(API.get).mockResolvedValueOnce(response);
        return AuctioneerService.getSetup("work-1");
      }
      vi.mocked(API.post).mockResolvedValueOnce(response);
      return operation === "claim"
        ? AuctioneerService.claim("cycle-1", "asset")
        : AuctioneerService.continueWorkItem("work-1", "report-accepted");
    }

    it.each(contactPayloads)("preserves trimmed contact names from $source", async ({ fields }) => {
      const setup = await readSetup(fields);

      expect(setup.contract).toMatchObject({
        customerName: "Independent Customer",
        consignorName: "Northfield Consignor",
        salespersonName: "Sam Sales",
      });
    });

    it.each(["root", "contract", "snapshot"])("preserves the complete description from %s", async (source) => {
      const description = `Farm equipment <b>plain text</b> ${"B".repeat(5000)}`;
      const contract = { description: `  ${description}  ` };
      const fields = source === "root" ? contract : source === "contract" ? { contract } : { snapshot: { contract } };

      const setup = await readSetup(fields);

      expect(setup.contract.description).toBe(description);
      expect(setup.lots).toEqual([]);
    });

    it("does not stringify malformed or infer absent descriptions", async () => {
      for (const description of [undefined, null, "", " \t ", 42, false, ["Wrong description"], { text: "Wrong description" }]) {
        const setup = await readSetup({ description, contract: { description }, customerName: "Independent customer" });
        expect(setup.contract.description).toBeUndefined();
      }
    });

    it("does not infer missing contacts or stringify malformed canonical values", async () => {
      for (const fields of [{}, {
        consignorName: { name: "Wrong Consignor" },
        consignor_name: 42,
        salespersonName: ["Wrong Salesperson"],
        salesperson_name: false,
        contract: { consignorName: null, consignor_name: "  ", salespersonName: {}, salesperson_name: "" },
        consignor: { name: "Unmapped consignor object" },
        salesperson: { name: "Unmapped salesperson object" },
      }]) {
        const setup = await readSetup(fields);

        expect(setup.contract.consignorName).toBeUndefined();
        expect(setup.contract.salespersonName).toBeUndefined();
        expect(setup.contract.customerName).toBe("Independent Customer");
      }
    });
  });

  it.each([
    { fields: { status: "reportCreated", reportId: "report-1" }, status: "report_created" },
    { fields: { state: "in_progress", report_id: "report-1" }, status: "claimed" },
  ])("normalizes setup status and report identity from $fields", async ({ fields, status }) => {
    vi.mocked(API.get).mockResolvedValueOnce({
      data: { success: true, data: { workItemId: "work-1", ...fields } },
    });

    const setup = await AuctioneerService.getSetup("work-1");

    expect(setup).toMatchObject({ workItemId: "work-1", status, reportId: "report-1" });
  });

  it("keeps absent setup status and report identity unknown", async () => {
    vi.mocked(API.get).mockResolvedValueOnce({
      data: { success: true, data: { workItemId: "work-1" } },
    });

    const setup = await AuctioneerService.getSetup("work-1");

    expect(setup.status).toBeUndefined();
    expect(setup.reportId).toBeUndefined();
  });

  /*
   * Owner, 2026-10-31: "US sales come through as USD" and the valuation must be
   * done in the right currency. The sale's currency arrives with the contract;
   * only a three-letter code is taken.
   */
  it.each([["usd", "USD"], ["CAD", "CAD"], ["US dollars", undefined], [undefined, undefined]])(
    "reads the sale currency %j from the contract as %j",
    async (currency, expected) => {
      vi.mocked(API.get).mockResolvedValueOnce({
        data: { data: { workItemId: "work-1", contract: { id: "contract-1", contractNo: "825639", currency } } },
      });
      const setup = await AuctioneerService.getSetup("work-1");
      expect(setup.contract.currency).toBe(expected);
    },
  );

  it.each([true, false, undefined, "true"])("trusts only a boolean upload-resume capability: %j", async (canResumeUpload) => {
    vi.mocked(API.get).mockResolvedValueOnce({ data: { data: { workItemId: "work-1", canResumeUpload } } });
    const setup = await AuctioneerService.getSetup("work-1");
    expect(setup.canResumeUpload).toBe(typeof canResumeUpload === "boolean" ? canResumeUpload : undefined);
  });

  it("continues the exact work item and accepted report with the normalized server setup", async () => {
    vi.mocked(API.post).mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          work_item_id: "work-next",
          cycle_key: "cycle-1",
          kind: "unknown",
          report_type: "lot_listing",
          client_submission_id: "submission-next",
          status: "claimed",
          contract: {
            id: "contract-1",
            contract_no: "CTR-100",
            customer_name: "Example Customer",
            location: "London",
          },
          lots: [],
        },
      },
    });

    const setup = await AuctioneerService.continueWorkItem("work/1 ?", "report-accepted");

    expect(API.post).toHaveBeenCalledExactlyOnceWith(
      "/auctioneer/work-items/work%2F1%20%3F/continue",
      { reportId: "report-accepted" }
    );
    expect(setup).toMatchObject({
      workItemId: "work-next",
      cycleKey: "cycle-1",
      kind: "unknown",
      reportType: "lotListing",
      clientSubmissionId: "submission-next",
      status: "claimed",
      contract: { id: "contract-1", contractNo: "CTR-100", customerName: "Example Customer" },
      lots: [],
    });
    expect(API.get).not.toHaveBeenCalled();
  });

  it("repeats continuation with the same work item and accepted report identity", async () => {
    vi.mocked(API.post).mockResolvedValue({
      data: {
        success: true,
        data: {
          workItemId: "work-next",
          clientSubmissionId: "submission-next",
          status: "claimed",
        },
      },
    });

    const first = await AuctioneerService.continueWorkItem("work-1", "report-accepted");
    const retry = await AuctioneerService.continueWorkItem("work-1", "report-accepted");

    expect(API.post).toHaveBeenCalledTimes(2);
    expect(vi.mocked(API.post).mock.calls).toEqual([
      ["/auctioneer/work-items/work-1/continue", { reportId: "report-accepted" }],
      ["/auctioneer/work-items/work-1/continue", { reportId: "report-accepted" }],
    ]);
    expect(retry).toEqual(first);
    expect(retry.clientSubmissionId).toBe("submission-next");
  });

  it("propagates continuation failure without retrying or fetching another setup", async () => {
    const failure = {
      response: { status: 409, data: { code: "REPORT_NOT_ACCEPTED", message: "Report is not accepted." } },
    };
    vi.mocked(API.post).mockRejectedValueOnce(failure);

    await expect(
      AuctioneerService.continueWorkItem("work-1", "report-accepted")
    ).rejects.toBe(failure);

    expect(API.post).toHaveBeenCalledExactlyOnceWith(
      "/auctioneer/work-items/work-1/continue",
      { reportId: "report-accepted" }
    );
    expect(API.get).not.toHaveBeenCalled();
  });
});

/*
   Owner 2026-10-28: a successor work item on a Schedule A contract names the
   items its lots may be sent against, and each Schedule A lot says whether it
   may come back as several lots. Older servers send none of it.
*/
describe.each(["getSetup", "claim", "continueWorkItem"] as const)("%s Schedule A item fields", (operation) => {
  beforeEach(() => {
    vi.mocked(API.get).mockReset();
    vi.mocked(API.post).mockReset();
  });

  async function readSetup(fields: Record<string, unknown>) {
    const response = {
      data: { success: true, data: {
        workItemId: "work-1",
        contractId: "contract-1",
        contractNo: "CV-100",
        ...fields,
      } },
    };
    if (operation === "getSetup") {
      vi.mocked(API.get).mockResolvedValueOnce(response);
      return AuctioneerService.getSetup("work-1");
    }
    vi.mocked(API.post).mockResolvedValueOnce(response);
    return operation === "claim"
      ? AuctioneerService.claim("cycle-1", "asset")
      : AuctioneerService.continueWorkItem("work-1", "report-accepted");
  }

  it("defaults every new field when an older server omits them", async () => {
    const setup = await readSetup({
      kind: "scheduleA",
      lots: [{ sourceKey: "line-1", lot: { id: "lot-1", title: "2021 Ford F150" } }],
    });

    expect(setup.requiresScheduleAItem).toBe(false);
    expect(setup.scheduleAChoices).toEqual([]);
    expect(setup.lots).toHaveLength(1);
    expect(setup.lots[0].severalLots).toBe(false);
    expect(setup.lots[0]).not.toHaveProperty("scheduleALineId");
    expect(setup.lots[0]).not.toHaveProperty("scheduleAItemTitle");
  });

  it("keeps the required flag and well-formed choices in server order", async () => {
    const setup = await readSetup({
      kind: "unknown",
      requiresScheduleAItem: true,
      scheduleAChoices: [
        { lineId: " line-2 ", title: " Misc Shop Tools ", parentLotId: " lot-20 " },
        { lineId: "line-1", title: "2021 Ford F150", parentLotId: "lot-10" },
      ],
      lots: [],
    });

    expect(setup.requiresScheduleAItem).toBe(true);
    expect(setup.scheduleAChoices).toEqual([
      { lineId: "line-2", title: "Misc Shop Tools", parentLotId: "lot-20" },
      { lineId: "line-1", title: "2021 Ford F150", parentLotId: "lot-10" },
    ]);
  });

  it("drops malformed and repeated choices instead of guessing", async () => {
    const setup = await readSetup({
      requiresScheduleAItem: true,
      scheduleAChoices: [
        null,
        "lot-1",
        { title: "No line", parentLotId: "lot-1" },
        { lineId: "line-2", title: "  ", parentLotId: "lot-2" },
        { lineId: "line-3", title: "No parent lot" },
        { lineId: "line-4", title: "Numeric parent", parentLotId: 44 },
        { lineId: { id: "line-5" }, title: "Object line", parentLotId: "lot-5" },
        { lineId: "line-6", title: "Kept", parentLotId: "lot-6" },
        { lineId: "line-7", title: "Same parent lot", parentLotId: "lot-6" },
      ],
    });

    expect(setup.scheduleAChoices).toEqual([
      { lineId: "line-6", title: "Kept", parentLotId: "lot-6" },
    ]);
  });

  it.each([
    { requiresScheduleAItem: "true", scheduleAChoices: { lineId: "line-1", title: "Item", parentLotId: "lot-1" } },
    { requiresScheduleAItem: 1, scheduleAChoices: null },
  ])("trusts only a boolean flag and an array of choices: %j", async (fields) => {
    const setup = await readSetup(fields);

    expect(setup.requiresScheduleAItem).toBe(false);
    expect(setup.scheduleAChoices).toEqual([]);
  });

  // Owner 2026-12-23, contract 826131.
  it("says a contract has an unknown number of lots only when the server says true", async () => {
    expect((await readSetup({ kind: "scheduleA", unknownNumberOfLots: true })).unknownNumberOfLots).toBe(true);
    for (const value of [undefined, false, "true", 1]) {
      expect(await readSetup({ kind: "scheduleA", unknownNumberOfLots: value })).not.toHaveProperty("unknownNumberOfLots");
    }
  });

  it("reads Several lots and the item names from each lot, as given or wrapped", async () => {
    const setup = await readSetup({
      kind: "scheduleA",
      lots: [
        { sourceKey: "line-1", severalLots: true, scheduleALineId: " line-1 ", scheduleAItemTitle: " 2021 Ford F150 ", lot: { id: "lot-1" } },
        { sourceKey: "line-2", lot: { id: "lot-2", severalLots: true, scheduleALineId: "line-2", scheduleAItemTitle: "Misc Shop Tools" } },
        { sourceKey: "line-3", severalLots: "true", scheduleALineId: "  ", scheduleAItemTitle: 7, lot: { id: "lot-3" } },
      ],
    });

    expect(setup.lots.map((lot) => lot.severalLots)).toEqual([true, true, false]);
    expect(setup.lots[0]).toMatchObject({ scheduleALineId: "line-1", scheduleAItemTitle: "2021 Ford F150" });
    expect(setup.lots[1]).toMatchObject({ scheduleALineId: "line-2", scheduleAItemTitle: "Misc Shop Tools" });
    expect(setup.lots[2]).not.toHaveProperty("scheduleALineId");
    expect(setup.lots[2]).not.toHaveProperty("scheduleAItemTitle");
  });
});

/*
   Assigned users close their OWN part of a contract; Auctioneer completes it
   once every assigned person has closed theirs (owner, 2026-10-02).
*/
describe("AuctioneerService contract close", () => {
  beforeEach(() => {
    vi.mocked(API.get).mockReset();
    vi.mocked(API.post).mockReset();
  });

  it("keeps the delivery's contract, close scope and close outcome", async () => {
    vi.mocked(API.get).mockResolvedValueOnce({
      data: {
        success: true,
        data: [
          {
            workItemId: "work-1",
            contractId: "contract-1",
            contractNo: "C-1",
            state: "sent",
            canCompleteContract: true,
            contractCompletionScope: "user",
            completeContract: true,
            contractClosedAt: "2026-10-02T12:00:00.000Z",
            contractTaskCompleted: false,
          },
          { workItemId: "work-2", state: "ready", contractCompletionScope: "everyone", contractTaskCompleted: "yes" },
        ],
      },
    });

    const [closed, unknown] = await AuctioneerService.getDeliveries();

    expect(closed).toMatchObject({
      contractId: "contract-1",
      contractCompletionScope: "user",
      completeContract: true,
      contractClosedAt: "2026-10-02T12:00:00.000Z",
      contractTaskCompleted: false,
    });
    // Unknown scopes and malformed flags read as unknown, never as a close.
    expect(unknown.contractCompletionScope).toBeUndefined();
    expect(unknown.contractTaskCompleted).toBeUndefined();
    expect(unknown.contractClosedAt).toBeUndefined();
    expect(unknown.contractId).toBeUndefined();
  });

  it("keeps an acknowledged Proposal review receipt without requiring a Proposal list", async () => {
    const proposalReturn = {
      returnedAt: "2026-12-04T11:00:00.000Z",
      itemCount: 1,
      remainsInAssetInsight: true,
    };
    vi.mocked(API.get).mockResolvedValueOnce({
      data: {
        success: true,
        data: [
          { workItemId: "old-proposal", state: "sent", proposalReturn },
          { workItemId: "pending", state: "sending", proposalReturn },
          { workItemId: "invalid", state: "sent", proposalReturn: { ...proposalReturn, itemCount: "1" } },
          { workItemId: "normal", state: "sent", destination: "LottingBoard" },
        ],
      },
    });

    const [confirmed, ...others] = await AuctioneerService.getDeliveries();
    expect(confirmed.proposalReturn).toEqual(proposalReturn);
    for (const delivery of others) expect(delivery.proposalReturn).toBeUndefined();
  });

  it("closes the signed-in user's part without sending who they are", async () => {
    vi.mocked(API.post).mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          contractId: "contract/1",
          contractNo: "C-1",
          closedAt: "2026-10-02T12:00:00.000Z",
          taskCompleted: true,
          alreadyCompleted: false,
          userStatus: "completed",
        },
      },
    });

    await expect(AuctioneerService.closeContractPart("contract/1")).resolves.toEqual({
      contractId: "contract/1",
      contractNo: "C-1",
      closedAt: "2026-10-02T12:00:00.000Z",
      taskCompleted: true,
      alreadyCompleted: false,
      userStatus: "completed",
    });
    expect(API.post).toHaveBeenCalledExactlyOnceWith(
      "/auctioneer/contracts/contract%2F1/close-my-part",
      {},
      { _retry: true, timeout: 30_000 }
    );
  });

  it.each([0, "reopened-epoch-2"])("closes with the exact saved access revision: %s", async (revision) => {
    vi.mocked(API.post).mockResolvedValueOnce({ data: { success: true, data: {
      contractId: "contract-1", closedAt: "2026-10-03T12:00:00.000Z",
      taskCompleted: false, alreadyCompleted: false, userStatus: "completed",
    } } });
    await AuctioneerService.closeContractPart("contract-1", revision);
    expect(API.post).toHaveBeenCalledExactlyOnceWith("/auctioneer/contracts/contract-1/close-my-part",
      { accessRevision: revision }, { _retry: true, timeout: 30_000 });
  });

  it.each([undefined, "old-revision"])("preserves a capture-epoch refusal for close revision %s", async (revision) => {
    const refusal = { response: { status: 409, data: { code: "auctioneer_contract_capture_changed" } } };
    vi.mocked(API.post).mockRejectedValueOnce(refusal);
    await expect(AuctioneerService.closeContractPart("contract-1", revision)).rejects.toBe(refusal);
    expect(API.post).toHaveBeenCalledTimes(1);
  });

  it("reads the actual delivery epoch without borrowing a current contract revision", async () => {
    vi.mocked(API.get).mockResolvedValueOnce({ data: { data: { items: [
      { workItemId: "old", state: "sent", contract: { accessRevision: "new-contract-revision" } },
      { workItemId: "new", state: "sent", accessRevision: "saved-revision" },
    ] } } });
    const deliveries = await AuctioneerService.getDeliveries();
    expect(deliveries[0].accessRevision).toBeUndefined();
    expect(deliveries[1].accessRevision).toBe("saved-revision");
  });

  it("keeps optional reopen metadata without treating malformed values as permission", async () => {
    vi.mocked(API.get).mockResolvedValueOnce({ data: { data: { items: [
      { contractId: "c-1", reopenUntil: "2026-10-27T15:00:00.000Z", eventTime: "09:00", eventClosed: false, accessRevision: 0 },
      { contractId: "c-2", reopenUntil: {}, eventTime: [], eventClosed: "false", accessRevision: {} },
    ] } } });
    const [valid, malformed] = await AuctioneerService.getIncoming();
    expect(valid).toMatchObject({ reopenUntil: "2026-10-27T15:00:00.000Z", eventTime: "09:00", eventClosed: false, accessRevision: 0 });
    expect(malformed).toMatchObject({ reopenUntil: undefined, eventTime: undefined, eventClosed: undefined, accessRevision: undefined });
    expect(valid).not.toHaveProperty("reopen");
  });

  it("reads fresh capture permission without trusting or sending a client user", async () => {
    vi.mocked(API.get).mockResolvedValueOnce({ data: { success: true, data: {
      reopen: { allowed: true, reason: null, reopenUntil: "2026-10-27T15:00:00.000Z" }, accessRevision: "revision-2",
    } } });
    await expect(AuctioneerService.getCapturePermission("contract/1")).resolves.toMatchObject({
      reopen: { allowed: true, reason: null, reopenUntil: "2026-10-27T15:00:00.000Z" }, accessRevision: "revision-2",
    });
    expect(API.get).toHaveBeenCalledExactlyOnceWith("/auctioneer/contracts/contract%2F1/capture-permission");
  });

  it("retains a durable pending reopen check independently of allowed", async () => {
    vi.mocked(API.get).mockResolvedValueOnce({ data: { success: true, data: {
      confirmationPending: true, reopen: { allowed: false, reason: null, reopenUntil: null },
    } } });
    await expect(AuctioneerService.getCapturePermission("contract-1")).resolves.toMatchObject({
      confirmationPending: true, reopen: { allowed: false, reopenUntil: null },
    });
  });

  it.each([
    { success: false, data: { reopen: { allowed: true } } },
    { success: true, data: { reopen: { allowed: "true" } } },
    { success: true, data: { contractId: "other", reopen: { allowed: true } } },
    { success: true, data: {} },
  ])("rejects malformed or mismatched permission: %j", async (data) => {
    vi.mocked(API.get).mockResolvedValueOnce({ data });
    await expect(AuctioneerService.getCapturePermission("contract-1")).rejects.toThrow("permission could not be confirmed");
  });

  it.each([
    { reopened: true, alreadyOpen: false, accessRevision: 0 },
    { reopened: false, alreadyOpen: true, accessRevision: "new-revision" },
  ])("accepts exact reopen receipts and suppresses authentication replay: %j", async (outcome) => {
    vi.mocked(API.post).mockResolvedValueOnce({ data: { success: true, data: { contractId: "contract/1", ...outcome } } });
    await expect(AuctioneerService.reopenContractPart("contract/1")).resolves.toEqual({ contractId: "contract/1", ...outcome });
    expect(API.post).toHaveBeenCalledExactlyOnceWith("/auctioneer/contracts/contract%2F1/reopen", {}, { _retry: true, timeout: 30_000 });
  });

  it.each([
    { contractId: "other" }, { reopened: false }, { alreadyOpen: true },
    { accessRevision: undefined }, { accessRevision: "" }, { accessRevision: {} },
    { reopened: "true" },
  ])("rejects unrelated or incomplete reopen receipts: %j", async (overrides) => {
    vi.mocked(API.post).mockResolvedValueOnce({ data: { success: true, data: {
      contractId: "contract-1", reopened: true, alreadyOpen: false, accessRevision: 2, ...overrides,
    } } });
    await expect(AuctioneerService.reopenContractPart("contract-1")).rejects.toThrow("Re-opening was not confirmed");
    expect(API.post).toHaveBeenCalledTimes(1);
  });

  it("never presents raw reopen transport errors or an unknown server code", () => {
    for (const error of [
      new Error("Request failed with status code 409 at http://127.0.0.1/private"),
      { response: { status: 409, data: { code: "UNKNOWN", message: "http://localhost/private" } } },
      { response: { status: 409, data: { code: "toString" } } },
      { response: { data: { message: { secret: "hidden" } } } },
    ]) {
      expect(auctioneerReopenErrorMessage(error)).toBe("Re-opening was not confirmed. Refresh Incoming to check this contract before trying again. Your existing reports are unchanged.");
    }
  });

  // Owner 2026-12-17 (contract 826258): the real reason, everywhere.
  it("shows the server's own reason for a refusal without a known code", () => {
    expect(auctioneerReopenErrorMessage({ response: { status: 409, data: { code: "auctioneer_contract_delivery_unfinished",
      message: "Finish or resolve the existing delivery before reopening this contract." } } }))
      .toBe("Finish or resolve the existing delivery before reopening this contract.");
    expect(auctioneerReopenErrorMessage({ response: { status: 502, data: { code: "auctioneer2_upstream_error",
      message: "Auctioneer 2.0 rejected the request with status 404: Contract not found." } } }))
      .toBe("Auctioneer 2.0 rejected the request with status 404: Contract not found.");
  });

  it("rejects a missing outcome and propagates a refusal unchanged", async () => {
    vi.mocked(API.post).mockResolvedValueOnce({ data: { success: true, data: {} } });
    await expect(AuctioneerService.closeContractPart("contract-1")).rejects.toThrow("Contract completion was not confirmed");

    const refusal = { response: { status: 404, data: { code: "auctioneer_contract_assignment_not_found" } } };
    vi.mocked(API.post).mockRejectedValueOnce(refusal);
    await expect(AuctioneerService.closeContractPart("contract-2")).rejects.toBe(refusal);
  });

  it.each([
    { contractId: "another-contract" }, { closedAt: "invalid" }, { closedAt: undefined },
    { taskCompleted: "true" }, { alreadyCompleted: undefined },
    { userStatus: "active" }, { userStatus: null },
  ])("rejects incomplete or unrelated close receipts: %j", async (overrides) => {
    vi.mocked(API.post).mockResolvedValueOnce({ data: { success: true, data: {
      contractId: "contract-1", closedAt: "2026-10-03T12:00:00.000Z",
      taskCompleted: false, alreadyCompleted: false, userStatus: "completed", ...overrides,
    } } });
    await expect(AuctioneerService.closeContractPart("contract-1")).rejects.toThrow("Contract completion was not confirmed");
    expect(API.post).toHaveBeenCalledTimes(1);
  });

  it.each([
    { taskCompleted: false, userStatus: "revoked" },
    { taskCompleted: true, userStatus: null },
  ])("accepts confirmed revoked or whole-contract outcomes: %j", async (outcome) => {
    vi.mocked(API.post).mockResolvedValueOnce({ data: { success: true, data: {
      contractId: "contract-1", closedAt: "2026-10-03T12:00:00.000Z", alreadyCompleted: false, ...outcome,
    } } });
    await expect(AuctioneerService.closeContractPart("contract-1")).resolves.toMatchObject(outcome);
  });
});

describe("arrival photo receipts", () => {
  const files = [new File(["one"], "one.jpg", { type: "image/jpeg" }), new File(["two"], "two.jpg", { type: "image/jpeg" })];
  beforeEach(() => { vi.mocked(API.get).mockReset(); vi.mocked(API.post).mockReset(); });
  it.each([
    { success: false }, {}, { success: true, data: {} },
    { success: true, data: { sent: 1, stored: 1, skipped: 0, photoCount: 1 } },
    { success: true, data: { sent: 2, stored: 0, skipped: 0, photoCount: 0 } },
    { success: true, data: { sent: 2, stored: 2, skipped: 0, photoCount: 1 } },
    { success: true, data: { sent: 2, stored: 3, skipped: -1, photoCount: 3 } },
    { success: true, data: { sent: "2", stored: 2, skipped: 0, photoCount: 2 } },
  ])("refuses an unconfirmed or partial receipt %#", async (data) => {
    vi.mocked(API.post).mockResolvedValue({ data });
    const progress = vi.fn();
    await expect(AuctioneerService.sendArrivalPhotos("request-one", files, progress)).rejects.toThrow(/did not confirm/);
    expect(progress).not.toHaveBeenCalledWith(100);
  });
  it("accepts acknowledged originals and already-stored retry photos", async () => {
    const data = { sent: 2, stored: 0, skipped: 2, photoCount: 6 };
    vi.mocked(API.post).mockResolvedValue({ data: { success: true, data } });
    const progress = vi.fn();
    await expect(AuctioneerService.sendArrivalPhotos("request-one", files, progress)).resolves.toEqual(data);
    expect(progress).toHaveBeenLastCalledWith(100);
  });
  it("holds upload progress below completion until a receipt arrives", async () => {
    vi.mocked(API.post).mockImplementation(async (_url, _body, config) => {
      config?.onUploadProgress?.({ loaded: 100, total: 100 } as never);
      throw new Error("lost response");
    });
    const progress = vi.fn();
    await expect(AuctioneerService.sendArrivalPhotos("request-one", files, progress)).rejects.toThrow("lost response");
    expect(progress).toHaveBeenLastCalledWith(95);
  });
  it("does not call the server with oversized photo counts", async () => {
    await expect(AuctioneerService.sendArrivalPhotos("request-one", Array(61).fill(files[0]))).rejects.toThrow(/60/);
    expect(API.post).not.toHaveBeenCalled();
  });
  it.each([{ success: false, data: [] }, {}, { success: true, data: {} }])("does not turn a malformed list into an empty queue %#", async (data) => {
    vi.mocked(API.get).mockResolvedValue({ data });
    await expect(AuctioneerService.getArrivalPhotoRequests()).rejects.toThrow(/could not be confirmed/);
  });
});

// Owner 2026-12-08 (contract 826121): a send waiting to try again by itself.
describe("AuctioneerService send waiting to try again", () => {
  beforeEach(() => {
    vi.mocked(API.get).mockReset();
  });

  it("keeps the retry time only while the send is queued and the time is real", async () => {
    const reason = "Auctioneer 2.0 did not respond before the timeout.";
    vi.mocked(API.get).mockResolvedValueOnce({
      data: {
        success: true,
        data: [
          { workItemId: "waiting", state: "queued", retryAt: "2026-12-08T18:05:00.000Z", retryReason: reason },
          { workItemId: "failed", state: "failed", retryAt: "2026-12-08T18:05:00.000Z", retryReason: reason, error: reason },
          { workItemId: "garbled", state: "queued", retryAt: "soon" },
          { workItemId: "plain", state: "queued" },
        ],
      },
    });

    const [waiting, failed, garbled, plain] = await AuctioneerService.getDeliveries();

    expect(waiting).toMatchObject({ state: "queued", retryAt: "2026-12-08T18:05:00.000Z", retryReason: reason });
    expect(failed).toMatchObject({ state: "failed", error: reason });
    expect(failed.retryAt).toBeUndefined();
    expect(garbled.retryAt).toBeUndefined();
    expect(plain.retryAt).toBeUndefined();
    expect(plain.retryReason).toBeUndefined();
  });
});

describe("AuctioneerService notes on a send that went through", () => {
  beforeEach(() => {
    vi.mocked(API.get).mockReset();
  });

  // Owner 2026-12-19 ("let the report go through"): a sent delivery says what
  // went differently, and whether the user's part is still open.
  it("keeps notes and the open part only on a sent delivery", async () => {
    const note = "Lot number 82 is already used by another lot in Auctioneer, so this lot went in under Auctioneer's own number.";
    vi.mocked(API.get).mockResolvedValueOnce({
      data: {
        success: true,
        data: [
          { workItemId: "sent", state: "sent", partLeftOpen: true, notes: [note, "", 7, "x".repeat(601)] },
          { workItemId: "failed", state: "failed", partLeftOpen: true, notes: [note] },
          { workItemId: "plain", state: "sent" },
        ],
      },
    });

    const [sent, failed, plain] = await AuctioneerService.getDeliveries();

    expect(sent).toMatchObject({ state: "sent", partLeftOpen: true, notes: [note] });
    expect(failed.partLeftOpen).toBeUndefined();
    expect(failed.notes).toBeUndefined();
    expect(plain.partLeftOpen).toBeUndefined();
    expect(plain.notes).toBeUndefined();
  });
});

// Owner 2026-12-26: the office deleted the lot in Auctioneer, or pushed it again.
describe("AuctioneerService on a lot deleted in Auctioneer", () => {
  beforeEach(() => {
    vi.mocked(API.get).mockReset();
    vi.mocked(API.post).mockReset();
  });

  it("reads it on Incoming rows and on failed deliveries only", async () => {
    const message = "This lot was removed in Auctioneer. Ask the office to push it again.";
    vi.mocked(API.get).mockResolvedValueOnce({ data: { success: true, data: [
      { cycleKey: "a", status: "report_created", lotRemoved: { message } },
      { cycleKey: "b", status: "report_created", lotPushedAgain: true },
      { cycleKey: "c", status: "report_created", lotRemoved: {}, lotPushedAgain: "yes" },
    ] } });
    const [removed, again, plain] = await AuctioneerService.getIncoming();
    expect(removed.lotRemoved).toEqual({ message });
    expect(again.lotPushedAgain).toBe(true);
    expect(plain).not.toHaveProperty("lotRemoved");
    expect(plain).not.toHaveProperty("lotPushedAgain");

    vi.mocked(API.get).mockResolvedValueOnce({ data: { success: true, data: [
      { workItemId: "a", state: "failed", canSend: false, error: message, lotRemoved: { inIncoming: true } },
      { workItemId: "b", state: "failed", canSend: true, lotPushedAgain: true },
      { workItemId: "c", state: "sent", lotRemoved: { inIncoming: true }, lotPushedAgain: true },
    ] } });
    const [first, second, sent] = await AuctioneerService.getDeliveries();
    expect(first).toMatchObject({ lotRemoved: true, canSend: false, error: message });
    expect(second).toMatchObject({ lotPushedAgain: true, canSend: true });
    expect(sent).not.toHaveProperty("lotRemoved");
    expect(sent).not.toHaveProperty("lotPushedAgain");
  });

  it("asks the server to take one out of Incoming", async () => {
    vi.mocked(API.post).mockResolvedValueOnce({ data: { success: true, data: {} } });
    await AuctioneerService.removeFromIncoming("work/1");
    expect(API.post).toHaveBeenCalledExactlyOnceWith("/auctioneer/work-items/work%2F1/remove-from-incoming");
  });
});

describe("Change report type", () => {
  beforeEach(() => {
    vi.mocked(API.post).mockReset();
  });

  it("asks the server to change the job's report and answers with the new report", async () => {
    vi.mocked(API.post).mockResolvedValueOnce({ data: { success: true, data: {
      workItemId: "work-1", reportType: "lotListing", reportId: "listing-new", previousReportType: "asset",
      previousReportId: "asset-old", alreadyChanged: false,
    } } } as any);

    const result = await AuctioneerService.changeReportType("work-1", "asset-old", "lotListing");

    expect(API.post).toHaveBeenCalledWith("/auctioneer/work-items/work-1/report-type",
      { reportType: "lotListing", reportId: "asset-old" }, { timeout: 60_000 });
    expect(result).toEqual({ workItemId: "work-1", reportId: "listing-new", reportType: "lotListing", previousReportId: "asset-old" });
  });

  it.each([
    ["no success flag", { data: { workItemId: "work-1", reportType: "lotListing", reportId: "listing-new", previousReportId: "asset-old" } }],
    ["another type", { success: true, data: { workItemId: "work-1", reportType: "asset", reportId: "listing-new", previousReportId: "asset-old" } }],
    ["no new report", { success: true, data: { workItemId: "work-1", reportType: "lotListing", previousReportId: "asset-old" } }],
    ["another job", { success: true, data: { workItemId: "work-2", reportType: "lotListing", reportId: "listing-new", previousReportId: "asset-old" } }],
  ])("refuses an answer with %s", async (_label, body) => {
    vi.mocked(API.post).mockResolvedValueOnce({ data: body } as any);

    await expect(AuctioneerService.changeReportType("work-1", "asset-old", "lotListing"))
      .rejects.toThrow("The report type change was not confirmed.");
  });
});

/*
   Owner 2026-12-11: a whole-contract Proposal shared by several people sends
   each report to its Originator, who merges them into the one report that goes
   back. sharedProposal is checked rather than trusted.
*/
describe("shared Proposal", () => {
  const at = "2026-12-11T12:00:00.000Z";
  const row = {
    cycleKey: "proposal-contract:826200:user-1",
    contractId: "contract-826200",
    contractNo: "826200",
    customerName: "Proposal customer",
    eventTitle: "ProposalInAssetInsight",
    location: "Regina",
    kind: "unknown",
    lotCount: 0,
    status: "report_created",
  };
  async function readRows(sharedProposals: unknown[]) {
    vi.mocked(API.get).mockResolvedValueOnce({
      data: { success: true, data: { items: sharedProposals.map((sharedProposal, index) => ({ ...row, cycleKey: `${row.cycleKey}:${index}`, sharedProposal })) } },
    } as any);
    return (await AuctioneerService.getIncoming()).map((item) => item.sharedProposal);
  }

  beforeEach(() => {
    vi.mocked(API.get).mockReset();
    vi.mocked(API.post).mockReset();
  });

  it("keeps a well-formed person's and Originator's details", async () => {
    const [person, sent, originator] = await readRows([
      { originator: { id: "user-pat", name: "  Pat Lee  ", isMe: false }, canSendToOriginator: true },
      { originator: { id: "user-pat", name: "Pat Lee", isMe: false }, sentToOriginator: { at } },
      {
        originator: { id: "user-1", name: "Alex Morgan", isMe: true },
        received: [{ workItemId: "work-a", fromName: "Shane Mooyman", reportId: "report-a", at, merged: true }],
        merged: { reportId: "merged-1", at },
      },
    ]);
    expect(person).toEqual({ originator: { id: "user-pat", name: "Pat Lee", isMe: false }, canSendToOriginator: true });
    expect(sent).toEqual({ originator: { id: "user-pat", name: "Pat Lee", isMe: false }, sentToOriginator: { at } });
    expect(originator).toEqual({
      originator: { id: "user-1", name: "Alex Morgan", isMe: true },
      received: [{ workItemId: "work-a", fromName: "Shane Mooyman", reportId: "report-a", at, merged: true }],
      merged: { reportId: "merged-1", at },
    });
  });

  it("drops a sharedProposal without a well-formed Originator", async () => {
    const rows = await readRows([
      null,
      "Pat Lee",
      [{ originator: { id: "user-pat", name: "Pat Lee", isMe: false } }],
      { canSendToOriginator: true },
      { originator: { id: "user-pat", name: "Pat Lee", isMe: "false" }, canSendToOriginator: true },
      { originator: { id: "user-pat", name: "   ", isMe: false }, canSendToOriginator: true },
      { originator: { id: "user-pat", name: "P".repeat(201), isMe: false }, canSendToOriginator: true },
      { originator: { id: "user pat/../x", name: "Pat Lee", isMe: false }, canSendToOriginator: true },
      { originator: { id: 42, name: "Pat Lee", isMe: false }, canSendToOriginator: true },
      { originator: [], canSendToOriginator: true },
    ]);
    expect(rows).toEqual(Array(10).fill(undefined));
  });

  it("keeps a sent report's merged mark only when it is exactly true", async () => {
    const [merged, notTrue, stringTrue] = await readRows([
      { originator: { id: "user-pat", name: "Pat Lee", isMe: false }, sentToOriginator: { at, merged: true } },
      { originator: { id: "user-pat", name: "Pat Lee", isMe: false }, sentToOriginator: { at, merged: false } },
      { originator: { id: "user-pat", name: "Pat Lee", isMe: false }, sentToOriginator: { at, merged: "true" } },
    ]);
    const pat = { id: "user-pat", name: "Pat Lee", isMe: false };
    expect(merged).toEqual({ originator: pat, sentToOriginator: { at, merged: true } });
    expect(notTrue).toEqual({ originator: pat, sentToOriginator: { at } });
    expect(stringTrue).toEqual({ originator: pat, sentToOriginator: { at } });
  });

  it("drops malformed parts on their own, and never offers sending a report twice", async () => {
    const [notTrue, badSent, both, personWithOriginatorFields, originator] = await readRows([
      { originator: { id: "user-pat", name: "Pat Lee", isMe: false }, canSendToOriginator: "true" },
      { originator: { id: "user-pat", name: "Pat Lee", isMe: false }, sentToOriginator: { at: "yesterday" }, canSendToOriginator: 1 },
      { originator: { id: "user-pat", name: "Pat Lee", isMe: false }, sentToOriginator: { at }, canSendToOriginator: true },
      {
        originator: { id: "user-pat", name: "Pat Lee", isMe: false },
        received: [{ workItemId: "work-a", fromName: "Shane", reportId: "report-a", at, merged: false }],
        merged: { reportId: "merged-1", at },
      },
      {
        originator: { id: "user-1", name: "Alex Morgan", isMe: true },
        canSendToOriginator: true,
        sentToOriginator: { at },
        received: [
          { workItemId: "work-a", fromName: "Shane", reportId: "report-a", at, merged: "yes" },
          { workItemId: "work-b", fromName: "", reportId: "report-b", at, merged: false },
          { workItemId: "work-c", fromName: "Riley", reportId: "report c<script>", at, merged: false },
          { workItemId: "work-d", fromName: "Dana", reportId: "report-d", at: "not a date", merged: false },
          "work-e",
          { workItemId: "work-f", fromName: "Frank", reportId: "report-f", at, merged: false },
          { workItemId: "work-f", fromName: "Frank again", reportId: "report-g", at, merged: true },
        ],
        merged: { reportId: "merged-1" },
      },
    ]);
    const pat = { id: "user-pat", name: "Pat Lee", isMe: false };
    expect(notTrue).toEqual({ originator: pat });
    expect(badSent).toEqual({ originator: pat });
    expect(both).toEqual({ originator: pat, sentToOriginator: { at } });
    expect(personWithOriginatorFields).toEqual({ originator: pat });
    expect(originator).toEqual({
      originator: { id: "user-1", name: "Alex Morgan", isMe: true },
      received: [{ workItemId: "work-f", fromName: "Frank", reportId: "report-f", at, merged: false }],
    });
  });

  it("sends to the Originator, takes back and merges, each confirmed by the server", async () => {
    vi.mocked(API.post)
      .mockResolvedValueOnce({ data: { success: true, data: { workItemId: "work-1", originatorId: "user-pat", sentToOriginator: { name: "Pat Lee", at } } } } as any)
      .mockResolvedValueOnce({ data: { success: true, data: { workItemId: "work-1", takenBack: true, originatorId: "user-pat" } } } as any)
      .mockResolvedValueOnce({ data: { success: true, data: {
        workItemId: "work-1", reportId: "merged-1", status: "processing", resumed: false, sourceCount: 3,
        mergedFrom: ["Shane Mooyman", "Riley Moss"], lotCount: 9, merge_conflicts: [],
      } } } as any);

    await expect(AuctioneerService.sendToOriginator("work-1")).resolves.toEqual({
      workItemId: "work-1", sentToOriginator: { name: "Pat Lee", at },
    });
    await expect(AuctioneerService.takeBackFromOriginator("work-1")).resolves.toEqual({ workItemId: "work-1", takenBack: true });
    await expect(AuctioneerService.mergeReceived("work-1")).resolves.toEqual({
      workItemId: "work-1", reportId: "merged-1", status: "processing", resumed: false, sourceCount: 3,
      mergedFrom: ["Shane Mooyman", "Riley Moss"], lotCount: 9,
    });
    expect(vi.mocked(API.post).mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ["/auctioneer/work-items/work-1/send-to-originator", {}],
      ["/auctioneer/work-items/work-1/take-back-from-originator", {}],
      ["/auctioneer/work-items/work-1/merge-received", {}],
    ]);
  });

  it("refuses answers that do not confirm the step, and passes refusals on unchanged", async () => {
    vi.mocked(API.post)
      .mockResolvedValueOnce({ data: { success: true, data: { workItemId: "work-2", sentToOriginator: { name: "Pat Lee", at } } } } as any)
      .mockResolvedValueOnce({ data: { success: true, data: { workItemId: "work-1" } } } as any)
      .mockResolvedValueOnce({ data: { success: true, data: { workItemId: "work-1", status: "processing" } } } as any);
    await expect(AuctioneerService.sendToOriginator("work-1")).rejects.toThrow("Sending your report was not confirmed.");
    await expect(AuctioneerService.takeBackFromOriginator("work-1")).rejects.toThrow("Taking your report back was not confirmed.");
    await expect(AuctioneerService.mergeReceived("work-1")).rejects.toThrow("The merged report was not confirmed.");

    const refusal = { response: { status: 409, data: { success: false, message: "Nobody has sent you their report for this Proposal yet.", code: "auctioneer_proposal_nothing_received" } } };
    vi.mocked(API.post).mockRejectedValueOnce(refusal);
    await expect(AuctioneerService.mergeReceived("work-1")).rejects.toBe(refusal);
  });
});

describe("arrivalPhotoSendErrorMessage", () => {
  const MB = 1024 * 1024;
  const photos = (count: number, each: number) => Array.from({ length: count }, () => ({ size: each }));

  it("keeps the server's own reason", () => {
    expect(arrivalPhotoSendErrorMessage({ isAxiosError: true, response: { status: 409, data: { message: "This request was cancelled." } } }, photos(3, MB)))
      .toBe("This request was cancelled.");
  });

  it("says the photos are too large, with their size, when the browser reports only a network error", () => {
    // The gateway's 413 has no CORS headers, so the browser sees no response (Erick, 2026-12-09).
    const message = arrivalPhotoSendErrorMessage({ isAxiosError: true, request: {}, message: "Network Error" }, photos(9, 12 * MB));
    expect(message).toContain("These 9 photos are 108 MB together, more than the server accepts in one send (100 MB).");
    expect(message).toContain("Your photos are still here.");
    expect(arrivalPhotoSendErrorMessage({ isAxiosError: true, response: { status: 413, data: "<html></html>" } }, photos(2, MB)))
      .toContain("These 2 photos are too large to send together.");
  });

  it("says the connection was lost, or the send timed out, for a small selection", () => {
    expect(arrivalPhotoSendErrorMessage({ isAxiosError: true, request: {}, message: "Network Error" }, photos(9, 200_000)))
      .toContain("The connection was lost while sending");
    expect(arrivalPhotoSendErrorMessage({ isAxiosError: true, request: {}, code: "ECONNABORTED", message: "timeout of 600000ms exceeded" }, photos(9, 200_000)))
      .toContain("Sending took longer than 10 minutes");
  });

  it("gives the error number for any other unreadable answer, and keeps the app's own errors", () => {
    expect(arrivalPhotoSendErrorMessage({ isAxiosError: true, response: { status: 502, data: "<html></html>" } }, photos(1, MB)))
      .toContain("The server did not confirm the photos (error 502).");
    expect(arrivalPhotoSendErrorMessage(new Error("Auctioneer did not confirm all the photos."), photos(9, 5 * MB)))
      .toBe("Auctioneer did not confirm all the photos.");
  });
});
