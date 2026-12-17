import mongoose, { Schema } from "mongoose";

// An upload is not a report. A partial manifest never enters the review or job
// queues. Only the small resumable manifest expires here, never an R2 original.
export type SalvageUploadFile = {
  fileId: string;
  fieldname: "images" | "unit_images";
  name: string;
  type: string;
  size: number;
  lastModified?: number;
  sha256?: string;
};

export type SalvageUpload = {
  _id: string;
  owner: string;
  reportId: string;
  detailsJson: string;
  prefix: string;
  r2Bucket: string;
  r2PublicBaseUrl: string;
  files: SalvageUploadFile[];
  expiresAt: Date;
};

const fileSchema = new Schema<SalvageUploadFile>({
  fileId: { type: String, required: true }, fieldname: { type: String, required: true },
  name: { type: String, required: true }, type: { type: String, required: true },
  size: { type: Number, required: true }, lastModified: Number, sha256: String,
}, { _id: false });
const schema = new Schema<SalvageUpload>({
  _id: { type: String, required: true },
  owner: { type: String, required: true },
  reportId: { type: String, required: true },
  detailsJson: { type: String, required: true },
  prefix: { type: String, required: true },
  r2Bucket: { type: String, required: true },
  r2PublicBaseUrl: { type: String, required: true },
  files: { type: [fileSchema], required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
}, { versionKey: false });
export default mongoose.model<SalvageUpload>("SalvageUploadSession", schema);
