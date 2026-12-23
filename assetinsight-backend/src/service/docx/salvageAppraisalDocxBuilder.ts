import { AlignmentType, Bookmark, BorderStyle, Document, ExternalHyperlink, Footer, Header, HeadingLevel,
  HorizontalPositionRelativeFrom, ImageRun, InternalHyperlink, LeaderType, Packer, Paragraph, SimpleField, Table,
  TableCell, TableLayoutType, TableRow, TabStopType, TextRun, VerticalPositionRelativeFrom, WidthType } from "docx";
import fs from "node:fs/promises";
import path from "node:path";
import { buildSalvageAppraisalView, salvageCoverIndexes, salvageReportUnits } from "../salvageAppraisalView.js";
import { renderSalvageDocxCover } from "../salvagePdfService.js";
import { prepareSalvagePhotos } from "../salvageImagePreparation.js";
import { damageMarksByPhoto } from "../../utils/salvageDamageMarks.js";
import { prepareSalvageExportAttachments, type SalvageExportPage } from "../salvageAppraisalExport.js";
import { safeSalvageReportLink, salvageReportSections, salvageReportRowNeedsSplit } from "../salvageReportSections.js";
import { formatSalvageDate, normalizeSalvageReportData } from "../salvageReportData.js";

type Json = Record<string, any>;
type Block = Paragraph | Table;
const width = 9865; // A4, 18 mm margins.
const border = { style: BorderStyle.SINGLE, size: 4, color: "D9DDE3" };
// A bold line is a heading over the table or text after it, so it stays on that page.
const p = (text: unknown, bold = false) => new Paragraph({ spacing: { after: 90 }, keepNext: bold || undefined, children: String(text ?? "").split(/\r?\n/)
  .flatMap((line, index) => [...(index ? [new TextRun({ break: 1 })] : []), new TextRun({ text: line, bold })]) });
// Compact cells (8 pt, narrow margins) let wide tables keep amounts such as
// $138,500.00 on one line: the itemized estimate and the unit schedule.
const small = (text: unknown, bold: boolean) => new Paragraph({ spacing: { after: 0 }, children: String(text ?? "").split(/\r?\n/)
  .flatMap((line, index) => [...(index ? [new TextRun({ break: 1, size: 16 })] : []), new TextRun({ text: line, bold, size: 16 })]) });
const cell = (text: unknown, heading = false, compact = false) => new TableCell({
  margins: compact ? { top: 60, bottom: 60, left: 55, right: 55 } : { top: 85, bottom: 85, left: 100, right: 100 },
  shading: heading ? { fill: "EEF0F2" } : undefined, children: [compact ? small(text, heading) : p(text, heading)] });
function table(rows: unknown[][], header = false, weights?: number[], compact = false): Table {
  const count = Math.max(1, ...rows.map((row) => row.length));
  const columns = weights?.length === count ? weights : Array.from({ length: count }, () => 1);
  const total = columns.reduce((sum, value) => sum + value, 0);
  return new Table({ width: { size: width, type: WidthType.DXA }, layout: TableLayoutType.FIXED,
    columnWidths: columns.map((value, index) => {
      const before = columns.slice(0, index).reduce((sum, column) => sum + column, 0);
      return Math.round((before + value) / total * width) - Math.round(before / total * width);
    }),
    borders: { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border },
    rows: rows.map((row, index) => new TableRow({ tableHeader: header && index === 0,
      cantSplit: !salvageReportRowNeedsSplit(row.map((value) => String(value ?? ""))),
      children: row.map((value) => cell(value, header && index === 0, compact)) })) });
}
function picture(photo: SalvageExportPage, title: string, maxWidth = 645, maxHeight = 600): Paragraph {
  const scale = Math.min(1, maxWidth / photo.width, maxHeight / photo.height);
  return new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 100 }, children: [new ImageRun({ type: photo.type || "jpg", data: photo.buffer,
    transformation: { width: Math.round(photo.width * scale), height: Math.round(photo.height * scale) },
    altText: { name: title, title, description: title } })] });
}
const link = (url: string) => new Paragraph({ children: safeSalvageReportLink(url)
  ? [new ExternalHyperlink({ link: url, children: [new TextRun({ text: url, color: "A91D33", underline: {} })] })] : [new TextRun(url)] });

/** The full appraisal, with editable body text and separate uploaded page images. */
export async function generateSalvageAppraisalDocx(report: Json): Promise<Buffer> {
  const lang = report.language === "fr" || report.language === "es" ? report.language : "en";
  const view = buildSalvageAppraisalView(report, lang), L = view.labels;
  const currency = view.currency;
  const money = (value: number | null) => value === null ? L.notEstablished
    : new Intl.NumberFormat(lang === "fr" ? "fr-CA" : lang === "es" ? "es-ES" : "en-CA", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
  const attachments = await prepareSalvageExportAttachments(report);
  const units = salvageReportUnits(report);
  const photos = [];
  for (const [index, unit] of units.entries()) photos.push(await prepareSalvagePhotos(unit.imageUrls || [], { reportPhotoCount: units.reduce((total, u) => total + (u.imageUrls?.length || 0), 0),
    damageMarks: damageMarksByPhoto(unit.damage_marks || [], (unit.imageUrls || []).length), cleanCopyIndexes: index === 0 ? salvageCoverIndexes(unit) : [],
  }));
  const body: Block[] = [], contents: { title: string; anchor: string }[] = [];
  const heading = (title: string, anchor?: string, pageBreakBefore = false) => {
    if (anchor) contents.push({ title, anchor });
    body.push(new Paragraph({ heading: HeadingLevel.HEADING_1, pageBreakBefore, keepNext: true, children: anchor
      ? [new Bookmark({ id: anchor, children: [new TextRun(title)] })] : [new TextRun(title)] }));
  };
  const rows = (values: { label: string; value: string }[]) => table(values.map((row) => [row.label, row.value]));
  const profile = () => {
    if (attachments.signature) body.push(picture(attachments.signature, "Appraiser signature", 230, 80));
    body.push(p([view.appraiser.name, view.appraiser.designation].filter(Boolean).join(", "), true),
      p([view.appraiser.title, view.appraiser.company].filter(Boolean).join(" · ")),
      p([view.appraiser.phone, view.appraiser.email].filter(Boolean).join(" · ")),
      p(`${L.signed} · ${formatSalvageDate(report.report_date, lang)}`));
  };
  const assignmentPairs: string[][] = [];
  for (let index = 0; index < view.assignmentRows.length; index += 2) {
    const first = view.assignmentRows[index], second = view.assignmentRows[index + 1];
    assignmentPairs.push([first.label, first.value, second?.label || "", second?.value || ""]);
  }
  const pairs = (values: { label: string; value: string }[]) => {
    const out: string[][] = [];
    for (let index = 0; index < values.length; index += 2) out.push([values[index].label, values[index].value, values[index + 1]?.label || "", values[index + 1]?.value || ""]);
    return out;
  };
  const amountOr = (value: number | null, blank = "") => value === null ? blank : money(value);
  // A stolen unit nobody inspected says "Not applicable", not "Not established" (salvageInspectionStatus.ts).
  const salvageOf = (unit: (typeof view.units)[number]) => unit.salvage === null && unit.notInspected ? unit.salvageText : money(unit.salvage);
  heading(L.reportSummary, "salvage-summary");
  body.push(table(view.figures.map((figure) => [figure.label, figure.count !== undefined ? String(figure.count) : figure.text || money(figure.amount), figure.note || ""])));
  if (view.reportRows.length) body.push(p(L.reportDetails, true), table(pairs(view.reportRows)));
  body.push(p(L.assignment, true), table(assignmentPairs), p(L.opinion, true), rows([{ label: L.type, value: view.opinion.type }, { label: L.comments, value: view.opinion.comments }]),
    p(L.units, true), table([["#", L.unit, L.status, view.totalValueLabel, L.reserve, L.salvage],
      ...view.units.map((unit) => [unit.number, [unit.label, unit.name].filter(Boolean).join(" — "), unit.status, money(unit.valueAmount), money(unit.reserve), salvageOf(unit)]),
      ["", L.total, "", money(view.totals.value), money(view.totals.reserve), view.units.every((unit) => unit.notInspected) && view.totals.salvage === null ? L.notApplicable : money(view.totals.salvage)]], true, [5, 31, 13, 17, 17, 17]));
  // Several units: one line each, as the company's bin list (owner's samples, 2026-12-05).
  if (view.schedule) {
    body.push(p(L.unitSchedule, true), table([["#", L.unit, L.year, L.make, L.model, L.serial, L.repairCost, L.limit, L.replacement, L.acv],
      ...view.units.map((unit) => [unit.number, [unit.label, unit.status].filter(Boolean).join(" — "), unit.schedule.year, unit.schedule.make, unit.schedule.model,
        unit.schedule.serial, amountOr(unit.schedule.repairCost, "—"), unit.schedule.limit, amountOr(unit.schedule.replacementCost, "—"), amountOr(unit.schedule.acv, "—")]),
      ["", L.total, "", "", "", "", amountOr(view.schedule.totals.repairCost, "—"), "", amountOr(view.schedule.totals.replacementCost, "—"), amountOr(view.schedule.totals.acv, "—")]],
    true, [3.5, 15, 5.5, 9, 8.5, 12, 11.5, 9, 12.5, 11.5], true));
  }
  // The next report date is a row of Report Details; the comments keep their paragraphs (owner sample 95596, 2026-12-05).
  if (view.comments) body.push(p(L.comments, true), ...view.commentParagraphs.map((paragraph) => p(paragraph)));
  profile();
  for (const [index, unit] of view.units.entries()) {
    heading(unit.heading, unit.anchor, true);
    body.push(p(unit.name, true), p(L.unitDetails, true), rows(unit.detailsRows), p(unit.inspectionHeading, true), rows(unit.inspectionRows), p(L.damage, true), rows(unit.damageRows),
      p(`${L.repairable}: ${unit.repairableText ? unit.repairableText : unit.repairable === "yes" ? L.yes : unit.repairable === "no" ? L.no : L.tbd}`),
      p(L.repairEstimate, true), table(unit.repairLines.map((line) => [line.label, unit.notInspected && line.amount === null && line.text ? line.text : money(line.amount)])), p(unit.repairNote),
      p(L.valuation, true), rows([{ label: unit.valueBasis === "replacement" ? L.replacement : L.acv, value: money(unit.valueAmount) },
        ...(unit.otherValue ? [{ label: unit.otherValue.label, value: money(unit.otherValue.amount) }] : []),
        { label: L.references, value: unit.references }, { label: L.reserve, value: money(unit.reserve) }, { label: L.salvage, value: salvageOf(unit) }]));
    // The itemized repair estimate and the ACV worksheet (owner's samples, 2026-12-05).
    const itemized = unit.itemized;
    if (itemized) {
      const headers = ["#", L.description, ...(itemized.showPartNumber ? [L.partNo] : []), L.qty, L.price, L.lineTotal,
        ...(itemized.showBetterment ? [`${L.bettermentPct} ${itemized.bettermentRateText}`] : []), ...(itemized.showMisc ? [L.misc] : []),
        ...(itemized.showLabour ? [L.hours, L.labour] : [])];
      const weights = [3.5, 24, ...(itemized.showPartNumber ? [11] : []), 5, 11, 11, ...(itemized.showBetterment ? [11] : []), ...(itemized.showMisc ? [10] : []), ...(itemized.showLabour ? [6.5, 11] : [])];
      body.push(p(`${L.itemized} — ${L.unit} ${unit.number}`, true), table([headers, ...itemized.lines.map((line) => [line.number, line.description,
        ...(itemized.showPartNumber ? [line.partNumber] : []), line.quantity, amountOr(line.price), amountOr(line.total),
        ...(itemized.showBetterment ? [line.betterment === null ? "" : `−${money(line.betterment)}`] : []), ...(itemized.showMisc ? [amountOr(line.misc)] : []),
        ...(itemized.showLabour ? [line.hours, amountOr(line.labour)] : [])])], true, weights, true));
      if (itemized.labourRate !== null) body.push(p(`${L.labourRate} ${money(itemized.labourRate)} ${L.perHour}.`));
      if (itemized.showBetterment) body.push(p(`${L.bettermentOnParts}: ${itemized.bettermentRateText}.`));
      if (itemized.estimateNote) body.push(p(itemized.estimateNote));
    }
    if (unit.repairNotes) body.push(p(L.notes, true), p(unit.repairNotes));
    const sheet = unit.acvWorksheet;
    if (sheet) {
      body.push(p(`${L.acvWorksheet} — ${L.unit} ${unit.number}`, true),
        rows([{ label: L.acv, value: amountOr(sheet.roundedValue, L.notEstablished) }, ...(sheet.ageYears !== null ? [{ label: L.age, value: `${sheet.ageYears} ${L.years}` }] : [])]),
        p(L.decliningBalance, true),
        table([[L.component, L.replacement, L.annualRate, L.retained], ...sheet.rows.map((row) => [row.name, amountOr(row.replacementCost, "—"), row.rateText, amountOr(row.retained, "—")]),
          [L.totalBeforeRounding, amountOr(sheet.totalReplacementCost, "—"), "", amountOr(sheet.totalRetained, "—")]], true, [40, 22, 16, 22]),
        p(`${sheet.depreciation === null ? "" : `${L.totalDepreciation}: ${money(sheet.depreciation)}. `}${L.roundedNote} ${L.acvMethod}`));
      if (sheet.basisNotes) body.push(p(L.valuationBasis, true), p(sheet.basisNotes));
      if (sheet.rateSupport) body.push(p(L.rateSupport, true), p(sheet.rateSupport));
    }
    const market = unit.market;
    // As the PDF: a unit without market research lists its comparable sales only (owner sample 95596, 2026-12-05).
    if (!unit.researched && market.comparables.length) {
      body.push(p(`${L.comparableSales} — ${L.unit} ${unit.number}`, true), table([[L.description, L.location, L.askingPrice],
        ...market.comparables.map((comp) => [comp.title, comp.location, comp.price === null ? "—" : money(comp.price)])], true, [55, 25, 20]));
      for (const comp of market.comparables) if (comp.url) body.push(p(comp.title), link(comp.url));
    }
    if (unit.researched) {
      body.push(p(L.marketAnalysis, true));
      // Every comparable side by side when the report lists more than one (salvageMarketView.ts).
      for (const chart of market.charts) {
        const count = chart.comparables.length;
        const weights = [15, 19, ...chart.comparables.flatMap(() => [(66 / count) * 0.6, (66 / count) * 0.4])];
        body.push(p(chart.heading, true), table([["", market.labels.clientVehicle, ...chart.comparables.flatMap((comp) => [comp.heading, market.labels.adjustmentShort])],
          ...chart.groups.flatMap((group) => group.rows.map((row) => [row.label, row.client, ...row.cells.flatMap((item) => [
            item.amount === undefined ? item.text : item.amount === null ? "—" : money(item.amount),
            item.adjustment === null ? item.adjustmentText || "" : money(item.adjustment)])]))], true, weights, true));
      }
      if (!market.charts.length) for (const group of market.groups) body.push(p(group.heading, true), table([[market.labels.description, market.labels.clientVehicle, market.comparableHeading, market.labels.adjustments], ...group.rows.map((row) => [row.label, row.client,
        row.comparableAmount === undefined ? row.comparable : row.comparableAmount === null ? "—" : money(row.comparableAmount),
        row.adjustment === null ? row.adjustmentText || "—" : money(row.adjustment)])], true));
      body.push(p(market.labels.ledgerHeading, true), table(market.ledger.map((line) => [line.label, line.detail || "", line.amount === null ? line.text || L.notEstablished : money(line.amount)])),
        ...(market.recovery.length || !unit.notInspected ? [p(market.labels.recoveryHeading, true), table(market.recovery.map((line) => [line.label, line.detail || "", line.amount === null ? line.text || L.notEstablished : money(line.amount)]))] : []));
      if (market.comparables.length) body.push(p(market.labels.comparables, true), table([[market.labels.vehicle, market.labels.price, market.labels.adjusted, market.labels.location, market.labels.status], ...market.comparables.map((comp) => [comp.title, money(comp.price), money(comp.adjustedPrice), comp.location, comp.verification])], true));
      for (const comp of market.comparables) if (comp.url) body.push(p(comp.title), link(comp.url));
      for (const [label, paragraphs] of [[market.labels.special, market.notes.special], [market.labels.providedBy, market.notes.providedBy], [market.labels.process, market.notes.process], [market.labels.general, market.notes.general]] as [string, string[]][]) {
        if (paragraphs.length) body.push(p(label, true), ...paragraphs.map((value) => p(value)));
      }
      body.push(p(market.notes.researchArea), p(market.notes.clientComments));
    }
    // Preserve all saved assessment references, repair inputs and scoped notes,
    // including content which is more detailed than the concise PDF market view.
    // A unit without research has none: its tables would only read "Not reported".
    if (unit.researched) {
      const enrichment = salvageReportSections(normalizeSalvageReportData(units[index]));
      for (const section of [...enrichment.body, ...enrichment.references]) {
        body.push(p(section.title, true), ...section.paragraphs.map((value) => p(value)));
        for (const item of section.tables) body.push(table([item.headers, ...item.rows], true));
      }
    }
    if (photos[index].length) {
      heading(`${L.photographs} — ${L.unit} ${index + 1}`, undefined, true);
      // The company's photo-page header and a caption per photo (owner's samples, 2026-12-05).
      body.push(p(`${unit.photoPageHeading}${unit.photoHeader ? ` · ${unit.photoHeader}` : ""}`));
      for (const [photoIndex, photo] of photos[index].entries()) {
        const caption = unit.photoCaptions[photoIndex];
        body.push(new Paragraph({ keepNext: true, children: [new TextRun({ text: `${L.photo} ${photoIndex + 1} / ${photos[index].length}`, bold: true }),
          ...(caption ? [new TextRun({ text: `. ${caption}` })] : [])] }),
          // Two photos to a page, as on the company's photo pages (owner sample 95596, 2026-12-05).
          picture(photo, `${L.unit} ${index + 1} ${L.photo} ${photoIndex + 1}`, 560, 380));
      }
    }
  }
  heading(L.definitions, "salvage-definitions", true); body.push(rows(view.definitions));
  heading(L.limitations, "salvage-limitations"); body.push(...view.limitations.map((value) => p(value)));
  heading(L.certification, "salvage-certification", true); body.push(...view.certification.map((value, index) => p(`${index + 1}. ${value}`))); profile();
  const attached = [...(attachments.cv ? [attachments.cv] : []), ...attachments.appendices];
  for (const [index, attachment] of attached.entries()) {
    for (const [pageIndex, page] of attachment.pages.entries()) {
      heading(`${attachment.title} — ${L.page} ${pageIndex + 1} / ${attachment.pages.length}`, pageIndex === 0 ? `salvage-attachment-${index}` : undefined, true);
      if (pageIndex === 0) { body.push(link(attachment.url)); if (attachment.note) body.push(p(attachment.note)); }
      body.push(picture(page, `${attachment.title} page ${pageIndex + 1}`, 640, pageIndex === 0 ? 720 : 770));
    }
  }
  // The cover is a full-page picture of the PDF's cover (templates/salvage-cover.html,
  // 2026-11-29): Word cannot lay a panel over a full-bleed photo. Its values are in the body too.
  const coverPlate = await renderSalvageDocxCover(report, photos[0]);
  const coverTitle = `${view.title} — cover`;
  const cover: Block[] = [new Paragraph({ spacing: { before: 0, after: 0 }, children: [new ImageRun({ type: "png", data: coverPlate,
    transformation: { width: 210 * 96 / 25.4, height: 297 * 96 / 25.4 },
    floating: { horizontalPosition: { relative: HorizontalPositionRelativeFrom.PAGE, offset: 0 },
      verticalPosition: { relative: VerticalPositionRelativeFrom.PAGE, offset: 0 }, behindDocument: true, allowOverlap: true, layoutInCell: false },
    altText: { name: coverTitle, title: coverTitle, description: coverTitle } })] })];
  const toc = [new Paragraph({ text: lang === "fr" ? "Table des matières" : lang === "es" ? "Índice" : "Contents", heading: HeadingLevel.TITLE }), ...contents.map((entry) => new Paragraph({
    spacing: { after: 120 }, tabStops: [{ type: TabStopType.RIGHT, position: width - 20, leader: LeaderType.DOT }],
    children: [new InternalHyperlink({ anchor: entry.anchor, children: [new TextRun(entry.title)] }), new TextRun("\t"), new SimpleField(`PAGEREF ${entry.anchor} \\h`)],
  }))];
  const footer = new Footer({ children: [new Paragraph({ children: [new TextRun(`${view.brand.name} · ${report.file_number || ""} · `), new SimpleField("PAGE")] })] });
  let logo: Buffer | undefined; try { logo = await fs.readFile(path.resolve(process.cwd(), view.brand.logoFile)); } catch { /* Text branding remains. */ }
  const header = new Header({ children: [logo ? picture({ buffer: logo, width: 1000, height: 250, type: "png" }, view.brand.name, 180, 45) : p(view.brand.name, true)] });
  const properties = { page: { size: { width: 11906, height: 16838 }, margin: { top: 1134, bottom: 1134, left: 1020, right: 1020 } } };
  return Packer.toBuffer(new Document({ creator: "Asset Insight", title: view.title, features: { updateFields: true },
    styles: { default: { document: { run: { font: "Arial", size: 20 }, paragraph: { spacing: { after: 100 } } } },
      paragraphStyles: [{ id: "Heading1", name: "Heading 1", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: "Arial", size: 26, bold: true, color: "A91D33" }, paragraph: { spacing: { before: 240, after: 140 }, keepNext: true } },
      { id: "Title", name: "Title", basedOn: "Normal", next: "Normal", run: { font: "Arial", size: 38, bold: true, color: "202126" } }] },
    sections: [{ properties: { page: { ...properties.page, margin: { top: 0, bottom: 0, left: 0, right: 0 } } },
      headers: { default: new Header({ children: [] }) }, footers: { default: new Footer({ children: [] }) }, children: cover }, { properties, headers: { default: header }, footers: { default: footer }, children: toc }, { properties, headers: { default: header }, footers: { default: footer }, children: body }] }));
}
