import mongoose, { Schema } from "mongoose";

/**
 * A contract Auctioneer says it no longer has, while somebody here still holds
 * work on it (service/auctioneerMissingContractService.ts).
 */
const schema = new Schema({
  // Auctioneer's contract id.
  _id: { type: String, required: true },
  contractNo: String,
  // The people whose Incoming still shows it.
  users: { type: [Schema.Types.ObjectId], default: [] },
  missingSince: { type: Date, required: true },
  checkedAt: { type: Date, required: true },
});

export default mongoose.models.AuctioneerMissingContract ||
  mongoose.model("AuctioneerMissingContract", schema);
