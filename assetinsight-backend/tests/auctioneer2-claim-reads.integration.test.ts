/**
 * A claim reads only the Proposal it claims (owner, 2026-12-08, contract
 * 826109): Riley's claim failed with "Auctioneer 2.0 did not respond before
 * the timeout" on the website and the phone. Each claim re-read the Schedule A
 * list of every Proposal Riley had, about 20 calls at once while Auctioneer
 * 2.0 was slow, and waited for the slowest. See loadClaimSource in
 * src/service/auctioneer2IntegrationService.ts.
 */
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { Auctioneer2ClientError } from "../src/service/auctioneer2Client.js";

const upstream = vi.hoisted(() => ({
  listIncomingContracts: vi.fn(),
  listIncomingTasks: vi.fn(),
  listReassignedAwayTasks: vi.fn(),
  getContractLots: vi.fn(),
  getLot: vi.fn(),
  getContractScheduleAItems: vi.fn(),
}));

vi.mock("../src/service/auctioneer2Client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/service/auctioneer2Client.js")>();
  return {
    ...actual,
    listIncomingContracts: upstream.listIncomingContracts,
    listIncomingTasks: upstream.listIncomingTasks,
    listReassignedAwayTasks: upstream.listReassignedAwayTasks,
    getContractLots: upstream.getContractLots,
    getLot: upstream.getLot,
    getContractScheduleAItems: upstream.getContractScheduleAItems,
    listSalvageAppraisals: async () => [],
  };
});

let mongo: MongoMemoryServer;
let User: typeof import("../src/models/user.model.js")["default"];
let AuctioneerWorkItem: typeof import("../src/models/auctioneerWorkItem.model.js")["default"];
let integration: typeof import("../src/service/auctioneer2IntegrationService.js");

const originalEnv = {
  baseUrl: process.env.AUCTIONEER2_API_BASE_URL,
  apiKey: process.env.AUCTIONEER2_API_KEY,
  enabled: process.env.AUCTIONEER2_FEATURE_ENABLED,
};

const CLAIMED = "contract-826109";
const OTHERS = ["contract-826101", "contract-826102"];

/** A Proposal as Auctioneer 2.0 lists it for Riley. */
function proposal(id: string, rileyId: string) {
  const contractNumber = id.replace("contract-", "");
  return {
    id,
    contractNumber,
    customerName: `Customer ${contractNumber}`,
    description: "2015 Nissan Altima",
    eventId: `event-${contractNumber}`,
    eventTitle: "Weekly Auto Sale",
    eventDate: "2026-12-15",
    hasScheduleA: false,
    hasUnknownLots: true,
    status: "ProposalInAssetInsight",
    assignedUserId: rileyId,
    assignedUserName: "Riley Argue",
    assetInsightTaskCompleted: false,
  };
}

async function createRiley() {
  const user = await User.create({
    email: "riley@example.test",
    username: "Riley Argue",
    password: await bcrypt.hash("Password123!", 4),
    authProvider: "email",
    isVerified: true,
  });
  return String(user._id);
}

/** Riley's three Proposals, and the Incoming key of the one he claims. */
async function rileysIncoming() {
  const riley = await createRiley();
  upstream.listIncomingContracts.mockResolvedValue([...OTHERS, CLAIMED].map((id) => proposal(id, riley)));
  const rows: any[] = await integration.listAuctioneerIncoming(true, riley);
  const row = rows.find((item) => item.contractId === CLAIMED);
  expect(row).toBeTruthy();
  expect(rows).toHaveLength(3);
  // The claim comes later, when nothing is cached any more.
  integration.clearAuctioneer2IncomingCacheForTests();
  vi.clearAllMocks();
  upstream.listIncomingContracts.mockResolvedValue([...OTHERS, CLAIMED].map((id) => proposal(id, riley)));
  return { riley, cycleKey: String(row.cycleKey) };
}

const scheduleAReads = () => upstream.getContractScheduleAItems.mock.calls.map(([contractId]) => contractId);

describe("claiming a Proposal from Incoming", () => {
  it("reads the list of the Proposal being claimed, not every Proposal the user has", async () => {
    const { riley, cycleKey } = await rileysIncoming();

    const claim = await integration.claimAuctioneerIncoming(cycleKey, riley, "asset");

    expect(claim.workItemId).toBeTruthy();
    const workItem: any = await AuctioneerWorkItem.findById(claim.workItemId).lean();
    expect(workItem).toMatchObject({ status: "claimed", contract: { id: CLAIMED } });
    expect(String(workItem.claimedBy)).toBe(riley);
    expect(scheduleAReads().length).toBeGreaterThan(0);
    expect(new Set(scheduleAReads())).toEqual(new Set([CLAIMED]));
    // Still a fresh contract list: the claim does not go on an old read.
    expect(upstream.listIncomingContracts).toHaveBeenCalledTimes(1);
  });

  it("is not held up by another Proposal whose list Auctioneer 2.0 is slow to give", async () => {
    const { riley, cycleKey } = await rileysIncoming();
    upstream.getContractScheduleAItems.mockImplementation(async (contractId: string) => {
      if (contractId === OTHERS[0]) return new Promise(() => undefined);
      return { contractId, hasScheduleA: false, items: [] };
    });

    const claim = await integration.claimAuctioneerIncoming(cycleKey, riley, "asset");

    expect(claim.workItemId).toBeTruthy();
    expect(scheduleAReads()).not.toContain(OTHERS[0]);
  });

  it("still refuses the claim when the contract list itself times out", async () => {
    const { riley, cycleKey } = await rileysIncoming();
    upstream.listIncomingContracts.mockRejectedValue(
      new Auctioneer2ClientError("Auctioneer 2.0 did not respond before the timeout.", {
        statusCode: 504,
        code: "auctioneer2_timeout",
      })
    );

    await expect(integration.claimAuctioneerIncoming(cycleKey, riley, "asset")).rejects.toMatchObject({
      code: "auctioneer2_timeout",
    });
    expect(await AuctioneerWorkItem.countDocuments()).toBe(0);
  });

  it("keeps another contract's tasks out of the claimed Proposal", async () => {
    const { riley, cycleKey } = await rileysIncoming();
    upstream.listIncomingTasks.mockResolvedValue([
      { id: "task-other", contractId: OTHERS[1], contractNumber: "826102", lotId: "lot-other", assignedUserId: riley },
    ]);

    const claim = await integration.claimAuctioneerIncoming(cycleKey, riley, "asset");

    const workItem: any = await AuctioneerWorkItem.findById(claim.workItemId).lean();
    expect(workItem.snapshot.tasks).toEqual([]);
    expect(upstream.getLot).not.toHaveBeenCalledWith("lot-other");
  });
});

beforeAll(async () => {
  process.env.AUCTIONEER2_API_BASE_URL = "https://auctioneer.example/api/external";
  process.env.AUCTIONEER2_API_KEY = "test-secret";
  process.env.AUCTIONEER2_FEATURE_ENABLED = "true";
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  ({ default: User } = await import("../src/models/user.model.js"));
  ({ default: AuctioneerWorkItem } = await import("../src/models/auctioneerWorkItem.model.js"));
  integration = await import("../src/service/auctioneer2IntegrationService.js");
});

beforeEach(async () => {
  await mongoose.connection.db!.dropDatabase();
  await AuctioneerWorkItem.createIndexes();
  vi.clearAllMocks();
  integration.clearAuctioneer2IncomingCacheForTests();
  upstream.listIncomingContracts.mockResolvedValue([]);
  upstream.listIncomingTasks.mockResolvedValue([]);
  upstream.listReassignedAwayTasks.mockResolvedValue([]);
  upstream.getLot.mockImplementation(async (lotId: string) => ({ rowGuid: lotId, contractId: CLAIMED }));
  upstream.getContractLots.mockResolvedValue([]);
  upstream.getContractScheduleAItems.mockImplementation(async (contractId: string) => ({ contractId, hasScheduleA: false, items: [] }));
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
  process.env.AUCTIONEER2_API_BASE_URL = originalEnv.baseUrl;
  process.env.AUCTIONEER2_API_KEY = originalEnv.apiKey;
  process.env.AUCTIONEER2_FEATURE_ENABLED = originalEnv.enabled;
});
