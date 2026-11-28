// Owner, 2026-11-27: "anywhere there is a count of Lot, Images, you add Video".
// Each admin count of lots and images shows videos right after images, in the
// same style, and always (0 included). The server fields are covered by the
// backend's tests/report-video-counts.integration.test.ts.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

// Windows checkouts use CRLF; compare with LF so the patterns match on any machine.
const source = (path) => readFileSync(new URL(`../app/components/${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("Stats: tiles, employee table, phone cards, drawer and both CSVs show Videos after Images", () => {
  const page = source("stats/EmployeeStatsDashboard.tsx");
  assert.match(page, /\{ label: "Total images", [^\n]+\n\s*\{ label: "Total videos", value: number\(data\.summary\.totalVideos\), icon: VideoIcon \}/);
  assert.match(page, /\["Images","images"\],\["Videos","videos"\]/);
  assert.match(page, /<Box>\{employee\.images\}<\/Box><Box>\{employee\.videos \?\? 0\}<\/Box>/);
  // Ten sortable measure columns now (Videos added), so the header and cells stay aligned.
  assert.match(page, /repeat\(10,minmax\(60px,\.72fr\)\) 42px/);
  assert.match(page, /\{employee\.images\} images<\/Typography><Typography fontSize=\{11\}>\{employee\.videos \?\? 0\} videos<\/Typography>/);
  assert.match(page, /\$\{number\(data\.employee\.images\)\} images`\} \/>\s*<Chip size="small" label=\{`\$\{number\(data\.employee\.videos\)\} videos`\} \/>/);
  assert.match(page, /'Reports','Lots','Images','Videos'\]/);
  assert.match(page, /"1\.2fr repeat\(7, minmax\(64px, \.7fr\)\)"/);
  assert.match(page, /<Box>\{row\.images\}<\/Box><Box>\{row\.videos \?\? 0\}<\/Box>/);
  assert.equal(page.match(/\{report\.imageCount\} images - \{report\.videoCount \?\? 0\} videos/g)?.length, 2);
  assert.match(page, /"Lots","Images","Videos","Avg Lots\/Report"/);
  assert.match(page, /row\.images,row\.videos \?\? 0,row\.averageLotsPerReport/);
  assert.match(page, /"Date","Reports","Lots","Images","Videos","Active Creators"/);
  assert.match(page, /row\.images,row\.videos \?\? 0,row\.activeCreators/);
  assert.match(page, /type SortKey = "reports" \| "lots" \| "images" \| "videos" \|/);
});

test("Stats: the daily throughput chart plots Videos beside Lots and Images", () => {
  const charts = source("stats/PerformanceCharts.tsx");
  assert.match(charts, /\{ label: "Images", [^\n]+\n(?:\s*\/\/[^\n]*\n)*\s*\{ label: "Videos", data: data\.daily\.map\(\(row\) => row\.videos \?\? 0\)/);
  const types = source("stats/types.ts");
  assert.match(types, /images: number;\n(?:\s*\/\/[^\n]*\n)*\s*videos: number;\n\s*averageLotsPerReport/);
  assert.match(types, /totalImages: number;\n\s*totalVideos: number;/);
  assert.match(types, /imageCount: number;\n\s*videoCount: number;/);
});

test("Preview Reports: Workload shows videos on cards and in the table, 0 included", () => {
  const page = source("preview-reports/PreviewReportsPage.tsx");
  assert.match(page, /WORKLOAD<\/Typography><Typography[^>]*>\{report\.lotCount\} lots · \{report\.imageCount\} images · \{report\.videoCount \?\? 0\} videos</);
  assert.match(page, /\{report\.imageCount\} images · \{report\.videoCount \?\? 0\} videos<\/Typography><\/TableCell>/);
  assert.match(source("preview-reports/previewReportTypes.ts"), /imageCount: number;\n(?:\s*\/\/[^\n]*\n)*\s*videoCount: number;\n\s*lotNumbers/);
});

test("Draft previews: Draft Media always shows videos, never only when above 0", () => {
  const panel = source("preview-reports/DraftPreviewsPanel.tsx");
  assert.match(panel, /\{draft\.lotCount\} lots · \{draft\.imageCount\} images · \{draft\.videoCount \?\? 0\} videos/);
  assert.match(panel, /\{draft\.imageCount\} images · \{draft\.videoCount \?\? 0\} videos/);
  // The old conditional `{draft.videoCount ? ` · N videos` : ""}` hid 0.
  assert.doesNotMatch(panel, /draft\.videoCount \? `/);
});

test("Released appraisal insights: Lots / images / videos and each high-value lot's videos", () => {
  const insights = source("released-appraisals/ReleasedAppraisalInsights.tsx");
  assert.match(insights, /\["Lots \/ images \/ videos", `\$\{payload\.staticInsights\.lotCount\} \/ \$\{payload\.staticInsights\.imageCount\} \/ \$\{payload\.staticInsights\.videoCount\}`\]/);
  assert.match(insights, /videoCount: Number\(staticInsights\?\.videoCount \|\| 0\)/);
  assert.match(insights, /\{lot\.imageCount\} images · \{Number\(lot\.videoCount \|\| 0\)\} videos/);
  assert.doesNotMatch(insights, /"Lots \/ images"/);
});
