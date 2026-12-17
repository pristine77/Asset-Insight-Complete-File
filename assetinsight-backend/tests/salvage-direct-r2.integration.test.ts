import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as r2 from "../src/utils/r2Storage/r2Upload.js";
import ReportJob from "../src/models/reportJob.model.js";
import SalvageReport from "../src/models/salvage.model.js";
import { getReportPreviewPayloadById } from "../src/service/reportPreviewService.js";
import Upload from "../src/models/salvageUploadSession.model.js";
let mongo: MongoMemoryServer;
let app: Awaited<typeof import("../src/app.js")>["default"];
let User: typeof import("../src/models/user.model.js")["default"];
let owner: string;
const priorDevice = process.env.DEVICE_APPROVAL_ENFORCEMENT;
const details = {
  report_date: "2026-09-06", file_number: "QA-SALVAGE-001", date_received: "2026-09-06",
  claim_number: "QA-CLAIM-001", policy_number: "QA-POLICY-001", appraiser_name: "QA Appraiser",
  appraiser_phone: "1234567890", appraiser_email: "appraiser@example.test", adjuster_name: "QA Adjuster",
  insured_name: "QA Insured", company_name: "QA Company", company_address: "QA Address",
  appraiser_comments: "Compatibility test", next_report_due: "2026-09-07", language: "en", currency: "CAD",
};
const auth = (id = owner) => `Bearer ${jwt.sign({ id }, process.env.JWT_SECRET!, { expiresIn: "30m" })}`;
beforeAll(async () => {
  process.env.DEVICE_APPROVAL_ENFORCEMENT = "off";
  mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri());
  ({ default: app } = await import("../src/app.js"));
  ({ default: User } = await import("../src/models/user.model.js"));
});
beforeEach(async () => {
  await mongoose.connection.db!.dropDatabase();
  owner = String((await User.create({ email: "salvage-qa@example.test", username: "QA", companyName: "QA", authProvider: "email",
    password: "isolated-password", isVerified: true, role: "user" }))._id);
});
afterAll(async () => {
  await mongoose.disconnect(); await mongo.stop();
  if (priorDevice === undefined) delete process.env.DEVICE_APPROVAL_ENFORCEMENT; else process.env.DEVICE_APPROVAL_ENFORCEMENT = priorDevice;
});

const files = (n: number, main = n) => Array.from({ length: n }, (_, index) => ({
  fileId: 'photo-' + index, name: 'duplicate.jpg', type: 'image/jpeg', size: 6 * 1024 * 1024, fieldname: index < main ? 'images' : 'unit_images'
}));
const body = (n: number) => ({ details: { ...details, client_submission_id: 'direct-500' }, files: files(n) });
const start = (payload: any) => request(app).post('/api/salvage/upload-session').set('Authorization', auth()).send(payload);
const finish = (id: string, token = auth()) => request(app).post('/api/salvage/upload-session/' + id + '/complete').set('Authorization', token).send({ imageUrls: ['https://attacker.invalid/'] });
function storage() {
  const missing = new Set<string>();
  const sign = vi.spyOn(r2, 'createR2PresignedPutUrl').mockImplementation(async (_b, key) => 'https://bucket.r2.cloudflarestorage.com/' + key);
  const head = vi.spyOn(r2, 'headR2Object').mockImplementation(async (_b, key) => {
    if (missing.has(key.split('/').pop()!)) throw Object.assign(new Error('missing'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
    return { size: 6 * 1024 * 1024, contentType: 'image/jpeg', etag: '"verified"' };
  });
  const range = vi.spyOn(r2,'readR2ObjectRange').mockResolvedValue(Buffer.from([255,216,255,224]));
  return { missing, sign, head, range };
}
import { afterEach } from 'vitest';
afterEach(() => { vi.restoreAllMocks(); });

it('admits a 3 GB ordered manifest, resumes one missing PUT, survives lost acknowledgements and never queues partial media', async () => {
  const { missing, sign, head, range } = storage();
  const payload = body(500);
  Object.assign(payload.files[0], {sha256: 'a'.repeat(64)});
  Object.assign(payload.details, { imageUrls: ['https://fake.invalid'], damage_marks: [{ photoIndex: 499, loops: [{points:[[0,0],[0.2,0],[0.2,0.2],[0,0.2]]}] }] });
  const first = await start(payload);
  expect(first.status, JSON.stringify(first.body).slice(0,140)).toBe(200);
  const { sessionId, files: targets } = first.body.data;
  expect(targets).toHaveLength(500);
  expect(head).not.toHaveBeenCalled();
  expect(sign.mock.calls[0][4]).toMatchObject({ contentLength: payload.files[0].size, preventOverwrite: true, bindContentType: true, checksumSHA256: targets[0].headers['x-amz-checksum-sha256'] });
  expect(targets[0].headers['If-None-Match']).toBe('*');
  expect(targets[499].uploadUrl).toMatch(/\/500.jpg$/);
  missing.add('500.jpg');
  expect((await finish(sessionId)).status).toBe(409);
  expect(await ReportJob.countDocuments()).toBe(0);
  expect(await SalvageReport.countDocuments()).toBe(0);
  const resumed = await start(payload);
  expect(resumed.body.data.sessionId).toBe(sessionId);
  expect(resumed.body.data.files.filter((f:any)=>f.uploaded)).toHaveLength(499);
  missing.clear();
  const [a,b] = await Promise.all([finish(sessionId),finish(sessionId)]);
  expect(a.status, JSON.stringify(a.body)).toBe(202);
  expect(b.status, JSON.stringify(b.body)).toBe(202);
  expect(a.body).toMatchObject({accepted:true,phase:'processing',reportId:b.body.reportId,jobId:b.body.jobId});
  const saved:any = await SalvageReport.findOne().select('+source_files').lean();
  expect(saved.source_files || []).toHaveLength(0);
  expect(saved.imageUrls).toHaveLength(500);
  expect(saved.imageUrls[499]).toMatch(/^https:\/\/assetinsight.test\/salvage\/.*\/500.jpg$/);
  expect(saved.damage_marks[0].photoIndex).toBe(499);
  expect(range.mock.calls.every(c => c[3] <= 64 && c[4] === '"verified"')).toBe(true);
  expect((await start(payload)).body.data).toMatchObject({alreadyQueued:true,reportId:a.body.reportId,files:[]});
  expect((await finish(sessionId)).status).toBe(202);
  expect((await start(body(2))).status).toBe(409);
  expect(await SalvageReport.countDocuments()).toBe(1);
  expect(await ReportJob.countDocuments()).toBe(1);
});

it('verifies session ownership, expiry, file metadata, photo signature and assignment before acceptance', async () => {
  const { head,range } = storage();
  const { sessionId } = (await start(body(1))).body.data;
  const other = await User.create({ email:'other-owner@example.test',username:'Other', companyName:'Other',authProvider:'email',password:'test-only',isVerified:true,role:'user'});
  expect((await finish(sessionId,auth(String(other._id)))).status).toBe(404);
  expect(head).not.toHaveBeenCalled();
  head.mockResolvedValueOnce({size:22,contentType:'image/jpeg',etag:'other'});
  expect((await finish(sessionId)).status).toBe(409);
  range.mockResolvedValueOnce(Buffer.from('<html>'));
  expect((await finish(sessionId)).status).toBe(400);
  await Upload.updateOne({_id:sessionId},{$set:{expiresAt:new Date(0)}});
  expect((await finish(sessionId)).status).toBe(404);
  expect((await start({ ...body(1), details:{...body(1).details,auctioneer_work_item_id:String(new mongoose.Types.ObjectId())} })).status).toBe(404);
  expect(await SalvageReport.countDocuments()).toBe(0);
});

it('keeps the additional units and their own opted-in research separate, including admin previews',async()=>{
  storage();
  const payload = {details:{...body(1).details, additional_units:[{photo_count:1,research:false},{photo_count:498}]},files:files(500,1)};
  const first = await start(payload);
  const accepted = await finish(first.body.data.sessionId);
  expect(accepted.status, JSON.stringify(accepted.body)).toBe(202);
  const report:any=await SalvageReport.findById(accepted.body.reportId).lean();
  expect(report.imageUrls).toHaveLength(1);
  expect(report.additional_units[0]).toMatchObject({research:false,imageUrls:[expect.stringMatching(/002.jpg$/)]});
  expect(report.additional_units[1].imageUrls).toHaveLength(498);
  expect(report.additional_units[1].imageUrls.at(-1)).toMatch(/500.jpg$/);
  const preview:any=await getReportPreviewPayloadById(accepted.body.reportId);
  expect(preview.data.additional_unit_photos[1].image_urls).toHaveLength(498);
  expect(JSON.stringify(preview.data)).not.toContain('uploadUrl');
});

it('refuses the 501st photo, forged kinds, duplicate IDs, invalid counts, missing fields and oversize objects before signing', async()=>{
  const {sign}=storage();
  for(const p of [
    body(501),body(0),{...body(2),files:[files(1)[0],files(1)[0]]},
    {...body(1),files:files(1,0)},{...body(1),details:{...body(1).details,claim_number:''}},
    ...[{size:26*1024*1024},{size:0},{fieldname:'videos'},{type:'image/svg+xml'},{sha256:'x'}].map(x=>({...body(1),files:[{...files(1)[0],...x}]}))
  ]) expect((await start(p)).status).toBe(400);
  expect(sign).not.toHaveBeenCalled();
  expect(await Upload.countDocuments()).toBe(0);
});
