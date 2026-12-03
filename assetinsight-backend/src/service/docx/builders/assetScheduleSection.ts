import {
  AlignmentType,
  BorderStyle,
  HeadingLevel,
  ImageRun,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
  convertInchesToTwip,
} from "docx";
import sharp from "sharp";
import { buildScheduleRows, type AssetScheduleRow } from "../../assetSchedulePdfService.js";
import { resolveAssetValuationCodes } from "../../../utils/assetValuationSelection.js";
import { assetScheduleAmountWidth } from "../../../utils/assetScheduleAmountWidth.js";
import { fetchImageBuffer, prefetchImages, withCompactDocxImages } from "./utils.js";
import { isLargeMergedReport, reportDocumentImageBudget } from "../../../utils/reportDocumentImageBudget.js";

/**
 * Creates the landscape Schedule A table from the same canonical rows used by
 * the PDF service. Sharing normalization prevents DOCX/PDF value or ordering
 * drift; this module owns only Word layout and resilient image embedding.
 */
type ScheduleBlock = Paragraph | Table;

const BLACK = "000000";
const WHITE = "FFFFFF";
const LINE = "6B7280";
const LIGHT_LINE = "D1D5DB";
const CELL_SIDE_MARGIN_TW = 35;
const PICTURE_CELL_MARGIN_TW = 20;
// Word layout uses twips. docx image dimensions use pixels at 96 dpi.
const TWIPS_PER_PIXEL = convertInchesToTwip(1) / 96;
// `docx` font sizes are half-points. The previous value of 12 produced 6 pt
// text, which was too small to read in a full-page Schedule A printout.
const SCHEDULE_HEADER_FONT_SIZE = 16; // 8 pt
const SCHEDULE_BODY_FONT_SIZE = 18; // 9 pt
const SCHEDULE_SERIAL_FONT_SIZE = 16; // 8 pt keeps common VINs legible in their narrow column.

function border(color = LIGHT_LINE, size = 2) {
  return { style: BorderStyle.SINGLE, size, color };
}

function noBorder() {
  return { style: BorderStyle.NONE, size: 0, color: WHITE };
}

function headerText(text: string): Paragraph {
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 0, after: 0 },
    children: [
      new TextRun({
        text,
        bold: true,
        color: WHITE,
        size: SCHEDULE_HEADER_FONT_SIZE,
        font: "Times New Roman",
      }),
    ],
  });
}

function bodyText(
  text: string,
  opts?: {
    bold?: boolean;
    alignment?: (typeof AlignmentType)[keyof typeof AlignmentType];
    size?: number;
  }
): Paragraph {
  return new Paragraph({
    alignment: opts?.alignment,
    spacing: { before: 0, after: 0 },
    children: [
      new TextRun({
        text: text || "",
        bold: opts?.bold,
        size: opts?.size ?? SCHEDULE_BODY_FONT_SIZE,
        font: "Times New Roman",
      }),
    ],
  });
}

function makeHeaderCell(text: string, width: number): TableCell {
  return new TableCell({
    width: { size: width, type: WidthType.DXA },
    shading: { type: ShadingType.CLEAR, fill: BLACK },
    borders: {
      top: border(BLACK, 4),
      bottom: border(BLACK, 4),
      left: border(BLACK, 2),
      right: border(BLACK, 2),
    },
    margins: { top: 45, bottom: 45, left: CELL_SIDE_MARGIN_TW, right: CELL_SIDE_MARGIN_TW },
    verticalAlign: VerticalAlign.CENTER,
    children: [headerText(text)],
  });
}

function makeBodyCell(
  children: Array<Paragraph | Table>,
  width: number,
  opts?: { alignCenter?: boolean; strongBottom?: boolean }
): TableCell {
  return new TableCell({
    width: { size: width, type: WidthType.DXA },
    borders: {
      top: noBorder(),
      bottom: border(opts?.strongBottom ? LINE : LIGHT_LINE, opts?.strongBottom ? 4 : 2),
      left: noBorder(),
      right: noBorder(),
    },
    margins: { top: 45, bottom: 45, left: CELL_SIDE_MARGIN_TW, right: CELL_SIDE_MARGIN_TW },
    verticalAlign: VerticalAlign.TOP,
    children: children.length
      ? children
      : [bodyText("", { alignment: opts?.alignCenter ? AlignmentType.CENTER : undefined })],
  });
}

function fitImageInsideBox(
  sourceWidth: number,
  sourceHeight: number,
  maxWidth: number,
  maxHeight: number
): { width: number; height: number } {
  // Never upscale evidence images. Preserving aspect ratio avoids distortion,
  // while the fixed bounding box keeps every schedule row within its column.
  const ratio = Math.min(maxWidth / sourceWidth, maxHeight / sourceHeight, 1);
  return {
    width: Math.max(1, Math.floor(sourceWidth * ratio)),
    height: Math.max(1, Math.floor(sourceHeight * ratio)),
  };
}

async function buildScheduleImageRun(
  buffer: Buffer,
  maxWidth: number,
  maxHeight: number
): Promise<ImageRun | null> {
  try {
    const photo = sharp(buffer);
    const metadata = await photo.metadata();
    const sourceType = metadata.format === "jpeg" ? "jpg" : metadata.format;
    const type = sourceType === "jpg" || sourceType === "png" || sourceType === "gif"
      ? sourceType
      : metadata.hasAlpha ? "png" : "jpg";
    const needsOrientation = metadata.orientation !== undefined && metadata.orientation !== 1;
    const data = sourceType === type && !needsOrientation
      ? buffer
      : await photo.autoOrient().toFormat(type === "jpg" ? "jpeg" : type).toBuffer();
    const { width, height } = metadata.autoOrient;
    return new ImageRun({ type, data, transformation: fitImageInsideBox(width, height, maxWidth, maxHeight) });
  } catch {
    return null;
  }
}

function selectSchedulePhotoUrls(row: AssetScheduleRow): string[] {
  // Schedule A intentionally budgets at most two unique images per asset. The
  // capture workflow uses the first photo for the complete asset and the final
  // photo for its serial number, so keep those endpoints of the saved order.
  const uniqueUrls = Array.from(new Set((row.image_urls || [row.image_url || ""]).filter(Boolean)));
  return uniqueUrls.length > 1
    ? [uniqueUrls[0], uniqueUrls[uniqueUrls.length - 1]]
    : uniqueUrls;
}

async function buildPictureGrid(urls: string[], pictureWidth: number): Promise<Table | Paragraph> {
  if (urls.length === 0) return bodyText("N/A", { alignment: AlignmentType.LEFT });

  const columnWidth = Math.floor((pictureWidth - 2 * CELL_SIDE_MARGIN_TW) / urls.length);
  const maxImageWidth = Math.max(1, Math.floor((columnWidth - 2 * PICTURE_CELL_MARGIN_TW) / TWIPS_PER_PIXEL));
  const maxImageHeight = 112;

  const cells: TableCell[] = [];
  for (const url of urls) {
    const buffer = await fetchImageBuffer(url);
    const imageRun = buffer ? await buildScheduleImageRun(buffer, maxImageWidth, maxImageHeight) : null;
    cells.push(
      new TableCell({
        width: { size: columnWidth, type: WidthType.DXA },
        borders: { top: noBorder(), bottom: noBorder(), left: noBorder(), right: noBorder() },
        margins: { top: 20, bottom: 20, left: PICTURE_CELL_MARGIN_TW, right: PICTURE_CELL_MARGIN_TW },
        verticalAlign: VerticalAlign.CENTER,
        children: [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 0, after: 0 },
            children: imageRun
              ? [imageRun]
              : [new TextRun({ text: "N/A", size: 10, font: "Times New Roman" })],
          }),
        ],
      })
    );
  }

  return new Table({
    width: { size: columnWidth * urls.length, type: WidthType.DXA },
    layout: TableLayoutType.FIXED,
    columnWidths: urls.map(() => columnWidth),
    rows: [new TableRow({ children: cells })],
  });
}

export async function buildAssetScheduleSection(
  reportData: any,
  contentWidthTw = convertInchesToTwip(10)
): Promise<ScheduleBlock[]> {
  const scheduleRows = buildScheduleRows(reportData);
  if (isLargeMergedReport(reportData)) {
    const budget = reportDocumentImageBudget(scheduleRows.length * 2, 320);
    return withCompactDocxImages(budget, () => buildScheduleTable(reportData, scheduleRows, contentWidthTw));
  }
  return buildScheduleTable(reportData, scheduleRows, contentWidthTw);
}

async function buildScheduleTable(reportData: any, scheduleRows: AssetScheduleRow[], contentWidthTw: number) {
  const valuationCodes = resolveAssetValuationCodes(reportData);
  const amountTexts = scheduleRows.flatMap((row) => row.valuations.map(({ value }) => value));
  const measureAmounts = (size: number) => amountTexts.reduce((widest, value) => Math.max(widest, assetScheduleAmountWidth(value, size / 2)), 0) * 20 + 110;
  // Leave room for titles and pictures even when all four methods are selected.
  const minimumDescriptionWidth = Math.round(contentWidthTw * 0.12);
  const minimumPictureWidth = Math.round(contentWidthTw * 0.08);
  const fixedWidth = Math.round(contentWidthTw * 0.06) + Math.round(contentWidthTw * 0.04)
    + Math.round(contentWidthTw * 0.055) + Math.round(contentWidthTw * 0.12);
  const maximumValuationWidth = valuationCodes.length > 0
    ? Math.floor((contentWidthTw - fixedWidth - minimumDescriptionWidth - minimumPictureWidth) / valuationCodes.length)
    : contentWidthTw;
  let valuationFontSize = SCHEDULE_BODY_FONT_SIZE;
  while (valuationFontSize > 16 && measureAmounts(valuationFontSize) > maximumValuationWidth) valuationFontSize--;
  const valuationWidth = Math.min(maximumValuationWidth,
    Math.max(Math.round(contentWidthTw * 0.09), Math.ceil(measureAmounts(valuationFontSize))));
  // Percent-like shares are resolved to DXA once. The picture column absorbs
  // the remainder, guaranteeing the declared column widths equal table width.
  const widths = {
    asset: Math.round(contentWidthTw * 0.06),
    year: Math.round(contentWidthTw * 0.04),
    description: Math.max(minimumDescriptionWidth, Math.min(
      Math.max(Math.round(contentWidthTw * 0.20), Math.round(contentWidthTw * 0.465) - valuationCodes.length * valuationWidth),
      contentWidthTw - fixedWidth - valuationCodes.length * valuationWidth - minimumPictureWidth,
    )),
    usage: Math.round(contentWidthTw * 0.055),
    // VINs commonly need a full line at 8 pt; borrow a small amount of width
    // from the picture column rather than splitting the final characters.
    serial: Math.round(contentWidthTw * 0.12),
  };
  const usedWidth =
    widths.asset +
    widths.year +
    widths.description +
    widths.usage +
    widths.serial + valuationCodes.length * valuationWidth;
  const pictureWidth = contentWidthTw - usedWidth;

  const blocks: ScheduleBlock[] = [];
  blocks.push(
    new Paragraph({
      text: "Schedule A",
      heading: HeadingLevel.HEADING_1,
      alignment: AlignmentType.CENTER,
      spacing: { before: 220, after: 90 },
    })
  );

  const tableRows: TableRow[] = [
    new TableRow({
      tableHeader: true,
      children: [
        makeHeaderCell("Asset #", widths.asset),
        makeHeaderCell("Year", widths.year),
        makeHeaderCell("Description", widths.description),
        makeHeaderCell("Usage", widths.usage),
        makeHeaderCell("Serial Number", widths.serial),
        ...valuationCodes.map((code) => makeHeaderCell(code, valuationWidth)),
        makeHeaderCell("Pictures", pictureWidth),
      ],
    }),
  ];

  const prefetchRows = 16;
  for (const [index, row] of scheduleRows.entries()) {
    if (index % prefetchRows === 0) {
      await prefetchImages(scheduleRows.slice(index, index + prefetchRows).flatMap(selectSchedulePhotoUrls));
    }
    const pictureGrid = await buildPictureGrid(selectSchedulePhotoUrls(row), pictureWidth);
    tableRows.push(
      new TableRow({
        cantSplit: true,
        children: [
          makeBodyCell([bodyText(row.asset_number || row.lot_number_display)], widths.asset, { strongBottom: true }),
          makeBodyCell([bodyText(row.year, { alignment: AlignmentType.CENTER })], widths.year, { strongBottom: true }),
          // Keep the Description heading; its content is the saved Title.
          makeBodyCell(
            [
              bodyText(row.description || row.title, {
                alignment: AlignmentType.LEFT,
              }),
            ],
            widths.description,
            { strongBottom: true }
          ),
          makeBodyCell([bodyText(row.usage, { alignment: AlignmentType.CENTER })], widths.usage, { strongBottom: true }),
          makeBodyCell([bodyText(row.serial_or_vin, {
            alignment: AlignmentType.CENTER,
            size: SCHEDULE_SERIAL_FONT_SIZE,
          })], widths.serial, { strongBottom: true }),
          ...row.valuations.map(({ value }) => makeBodyCell(
            [bodyText(value, { alignment: AlignmentType.CENTER, size: valuationFontSize })], valuationWidth, { strongBottom: true })),
          makeBodyCell([pictureGrid], pictureWidth, { strongBottom: true }),
        ],
      })
    );
  }

  blocks.push(
    new Table({
      width: { size: contentWidthTw, type: WidthType.DXA },
      layout: TableLayoutType.FIXED,
      columnWidths: [
        widths.asset,
        widths.year,
        widths.description,
        widths.usage,
        widths.serial,
        ...valuationCodes.map(() => valuationWidth),
        pictureWidth,
      ],
      rows: tableRows,
    })
  );

  return blocks;
}
