export type AuctioneerTarget = {
  id: string;
  reportType: "lotListing" | "asset";
  contractNo: string;
};

export type AuctioneerMatch = {
  state: "available" | "connected" | "queued" | "sending" | "sent" | "blocked";
  contractNo: string;
  reportLot: string;
  auctioneerLot: string;
  title: string;
  serial: string;
  photoCount: number;
  revision: string;
  message: string;
};

export const destinationNames = {
  LottingBoard: "Posting Board",
  OpToDoBoard: "Operations To-Do Board",
};

export function auctioneerTarget(canRecover: boolean, group: {
  key: string;
  reportType: string;
  contract_no?: string;
  approvalStatus?: string;
  release_status?: string;
  adminArchivedAt?: string | null;
  files_ready?: boolean;
  generation_state?: string;
}): AuctioneerTarget | null {
  const reportType = group.reportType === "LotListing" ? "lotListing" : group.reportType === "Asset" ? "asset" : null;
  if (!canRecover || !reportType || !group.contract_no?.trim() || !/^[a-f\d]{24}$/i.test(group.key)
    || group.adminArchivedAt || group.approvalStatus !== "approved" || group.release_status !== "released"
    || group.files_ready !== true || group.generation_state !== "ready") return null;
  return { id: group.key, reportType, contractNo: group.contract_no.trim() };
}

/** Never offer a mutation on a partially decoded or mismatched result. */
export function isAuctioneerMatch(data: unknown, target: AuctioneerTarget): data is AuctioneerMatch {
  if (!data || typeof data !== "object") return false;
  const row = data as Record<string, unknown>;
  if (row.contractNo !== target.contractNo || typeof row.state !== "string"
    || !["available", "connected", "queued", "sending", "sent", "blocked"].includes(row.state)
    || !["reportLot", "auctioneerLot", "title", "serial", "revision", "message"].every(key => typeof row[key] === "string")
    || !Number.isSafeInteger(row.photoCount) || Number(row.photoCount) < 0) return false;
  if (row.state === "available" || row.state === "connected") {
    return /^[0-9a-f]{64}$/.test(String(row.revision)) && Boolean(String(row.auctioneerLot).trim()) && Boolean(String(row.serial).trim());
  }
  return true;
}
