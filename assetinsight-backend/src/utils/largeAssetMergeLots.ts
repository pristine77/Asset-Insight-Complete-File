import { deflateRawSync, inflateRawSync } from "node:zlib";

export const LARGE_ASSET_MERGE_MAX_LOTS = 5_000;
export const LARGE_ASSET_MERGE_MAX_IMAGES = 50_000;
// Leave space below MongoDB's document limit for the generated files and
// workflow metadata that are added after a merge is created.
export const LARGE_ASSET_MERGE_BSON_BUDGET = 15 * 1024 * 1024;
const MAX_EXPANDED_LOT_BYTES = 96 * 1024 * 1024;
export const PACKED_MERGE_LOTS_FIELD = "_packed_merge_lots_v1";
const storedMergeFields = new WeakMap<object, { preview_data: any; lots: any }>();

// Keep the fields used by Mongo filters/projections and the metadata used by
// report-list aggregations. Full lot fields are restored on model reads.
const LOT_SUMMARY_FIELDS = [
  "lot_id", "lot_number", "lotNumber", "title", "description", "serial_number",
  "categories", "condition", "estimated_value", "sub_mode", "quantity",
  "image_index", "image_indexes", "extra_image_indexes",
  "video_urls", "auctioneer_source_key", "auctioneer_source_parent_key",
  "schedule_a_parent_lot_id", "merge_source_report_id", "merge_source_lot_id",
  "merge_source_lot_number",
];

export function summarizeLargeAssetMergeLots(lots: any[]): any[] {
  return lots.map((lot) => {
    const summary: Record<string, unknown> = {};
    for (const key of LOT_SUMMARY_FIELDS) {
      if (lot?.[key] !== undefined) summary[key] = lot[key];
    }
    const detection = lot?.analysis_metadata?.bundle_lot_number_detection;
    if (detection !== undefined) {
      summary.analysis_metadata = { bundle_lot_number_detection: detection };
    }
    return summary;
  });
}

export function encodeLargeAssetMergeLots(lots: any[]): Buffer {
  if (lots.length > LARGE_ASSET_MERGE_MAX_LOTS) {
    throw Object.assign(new Error("An Asset merge can contain up to 5,000 lots."), {
      statusCode: 413, code: "ASSET_MERGE_LIMIT_EXCEEDED",
    });
  }
  const serialized = Buffer.from(JSON.stringify(lots), "utf8");
  if (serialized.length > MAX_EXPANDED_LOT_BYTES) {
    throw Object.assign(new Error("This merge contains too much lot metadata to save safely."), {
      statusCode: 413, code: "ASSET_MERGE_METADATA_LIMIT_EXCEEDED",
    });
  }
  return deflateRawSync(serialized, { level: 6 });
}

export function compactLargeAssetMergePreview(preview: any) {
  const lots = preview.lots;
  return {
    ...preview,
    lots: summarizeLargeAssetMergeLots(lots),
    [PACKED_MERGE_LOTS_FIELD]: encodeLargeAssetMergeLots(lots),
  };
}

export function storedAssetMergeField(report: any, field: "preview_data" | "lots"): any {
  const stored = storedMergeFields.get(report);
  return stored ? stored[field] : report[field];
}

export function expandLargeAssetMergeLots(report: any, retainStoredFields = false): void {
  const preview = report?.preview_data;
  const packed = preview?.[PACKED_MERGE_LOTS_FIELD];
  if (!packed) return;
  const bytes = Buffer.isBuffer(packed) ? packed
    : packed._bsontype === "Binary" && typeof packed.value === "function" ? packed.value()
      : null;
  if (!bytes) return;
  const lots = JSON.parse(inflateRawSync(
    bytes,
    { maxOutputLength: MAX_EXPANDED_LOT_BYTES }
  ).toString("utf8"));
  if (!Array.isArray(lots) || lots.length !== preview.lots?.length) {
    throw new Error("Stored Asset merge lots do not match their index.");
  }
  if (retainStoredFields) {
    storedMergeFields.set(report, { preview_data: { ...preview }, lots: report.lots });
  }
  preview.lots = lots;
  delete preview[PACKED_MERGE_LOTS_FIELD];
  if (Array.isArray(report.lots)) report.lots = lots;
}
