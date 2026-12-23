/**
 * The market-driven layout of the Salvage PDF (owner, 2026-11-01: "I thought i
 * shared this style in the past for Salvage report. Why has it change?" ...
 * "yes bring it back"). The reference is a market-driven valuation the owner
 * supplied (a 2018 Peterbilt 389): administrative data, a VIN block, the
 * client vehicle set beside Comparable 1 with an adjustment on each line, an
 * adjustment ledger down to the adjusted market value, then valuation notes.
 * This was the report's shape from 16 Sep until the 25 Oct export replaced it.
 *
 * This module turns a report into that view. The canonical (v2) assessment is
 * used when present: its vehicle details, its selected pre-loss comparables
 * and their adjustments, its value conclusions, repairs and net recovery.
 * Older reports fall back to their saved specialty data and listings. Nothing
 * here invents a value: anything not established prints as not established.
 * Only McDougall branding is used; no third-party marks or wording. The owner
 * asked for the same method in McDougall's own look and words (2026-11-01:
 * "change a little from the style so it doesnt look like we copy"), so the
 * section names, ledger lines and the figures summary are our own.
 */

import { salvageCurrencyName, salvageReportCurrency } from "./salvageReportCurrency.js";
import { localizedSalvageMethod } from "./salvageReportLanguage.js";
import { salvageNotInspected } from "./salvageInspectionStatus.js";

type Lang = "en" | "fr" | "es";
type Json = Record<string, any>;

export interface MarketRow {
  label: string; client: string; comparable: string; adjustment: number | null;
  /** Printed in the Adjustments column when there is no amount ("Not priced", "None"). */
  adjustmentText?: string;
  /** A money amount for the comparable column (its price, its adjusted price). */
  comparableAmount?: number | null;
  total?: boolean;
}
export interface MarketGroup { heading: string; rows: MarketRow[] }
/*
  The side-by-side chart (owner 2026-12-23: "a full side-by-side chart of all
  the comparables for each unit"): the subject beside every comparable in the
  Market Evidence list, each with its own Adjustments column down to its
  adjusted price. When some were found but not used for the value, a row says
  so. An A4 page fits three, so more run on in further charts, pre-loss first,
  then as-is, under the numbers the value tables use. A unit with one
  comparable keeps the single comparison (`groups`) and has no chart.
*/
export interface MarketChartCell { text: string; amount?: number | null; adjustment: number | null; adjustmentText?: string }
export interface MarketChartRow { label: string; client: string; cells: MarketChartCell[]; total?: boolean }
export interface MarketChart {
  heading: string;
  comparables: { number: number; heading: string }[];
  groups: { heading: string; rows: MarketChartRow[] }[];
}
/** How many comparables one chart holds. */
export const SALVAGE_CHART_COMPARABLES = 3;
export interface LedgerLine { label: string; detail?: string; amount: number | null; text?: string; kind?: "total" | "net" | "minus" }
export interface SummaryFigure { label: string; amount: number | null; note?: string; accent?: boolean }
export interface MarketComparable {
  number: number; title: string; basket: string; location: string; date: string; basis: string;
  price: number | null; adjustedPrice: number | null; verification: string; source: string; url: string | null; selected: boolean;
}
export interface SalvageMarketView {
  canonical: boolean;
  subjectLine: string;
  /** The same vehicle in its own case, for the cover. */
  subjectName: string;
  contactLines: string[];
  claimRows: { label: string; value: string }[];
  inspectionRows: { label: string; value: string }[];
  vinRows: { label: string; value: string }[];
  comparableHeading: string;
  groups: MarketGroup[];
  charts: MarketChart[];
  summary: SummaryFigure[];
  /** How the pre-loss value was reached, for the report summary. */
  valueBasis: string;
  ledger: LedgerLine[];
  recovery: LedgerLine[];
  repairRows: { description: string; quantity: string; amount: number | null }[];
  repairTotal: number | null;
  comparables: MarketComparable[];
  notes: { special: string[]; providedBy: string[]; process: string[]; researchArea: string; clientComments: string;
    comparable: { label: string; value: string }[]; general: string[] };
  labels: Record<string, string>;
}

const LABELS: Record<Lang, Record<string, string>> = {
  en: {
    title: "Salvage Valuation Report", admin: "Claim and Inspection", vinAnalysis: "VIN Check",
    specialty: "Vehicle Comparison", clientVehicle: "Subject Vehicle", adjustments: "Adjustments",
    gridPrice: "Price", totalAdjustments: "Total adjustments", gridAdjustedPrice: "Adjusted price", notPriced: "Not priced", noAdjustments: "None",
    ledgerHeading: "Pre-Loss Market Value", recoveryHeading: "Salvage Recovery", damage: "Damage and Repair",
    comparables: "Market Evidence", notes: "Appraiser Notes", about: "About This Report", photos: "Photographs",
    special: "Notable adjustments", providedBy: "Information received", process: "How the value was reached",
    researchArea: "Market searched", clientComments: "Appraiser comments", comparable: "Comparable 1 details", general: "Limitations",
    preparedFor: "Prepared for", preparedBy: "Prepared by McDougall Auctioneers", inspection: "Inspection",
    compAfter: "Comparable 1 after adjustments", preLossValue: "Pre-loss market value", asIsValue: "As-is salvage value",
    comparableN: "Comparable {n}", comparableAfter: "Comparable {n} after adjustments", medianOf: "Middle (median) of {n} adjusted prices",
    range: "Range", notVerified: "Not verified", priceAsking: "Asking price", priceSold: "Sold price",
    netRecovery: "Net recovery", repairShare: "Repair estimate as a share of pre-loss value", ofPreLoss: "of pre-loss value",
    valuation: "Valuation", basisOfValue: "Basis of value",
    estimatedRange: "Estimated range", softwareEstimate: "Software estimate",
    less: "Less", fees: "Selling fees", transportCost: "Transport", storage: "Storage", disposal: "Disposal",
    claim: "Claim", lossDate: "Loss Date", lossType: "Loss Type", policy: "Policy", file: "File", reportDate: "Report Date",
    inspectionType: "Inspection Type", repairable: "Repairable", brand: "Documented Brand", photosSupplied: "Photographs Supplied",
    vin: "VIN", vinSource: "Source", vinHistory: "History", description: "Description", qty: "Qty / Hours", amount: "Amount",
    vehicle: "Vehicle", location: "Location", date: "Date", basis: "Price Basis", price: "Price", adjusted: "Adjusted",
    status: "Status", notEstablished: "Not established", none: "None", page: "Page", photo: "Photo",
    vehicleDescription: "Vehicle Description", engine: "Engine", transmission: "Transmission", specifications: "Specifications",
    condition: "Condition", priceHeading: "Price", totalRepair: "Total repair estimate",
    chartPreLoss: "Pre-Loss Comparables", chartAsIs: "As-Is Salvage Comparables", adjustmentShort: "Adj.",
    source: "Source", checked: "Checked", listedPrice: "Listed Price", usedInValue: "Used for the Value", yes: "Yes", no: "No", notInspectedStolen: "Not inspected (reported stolen)",
  },
  fr: {
    title: "Rapport d'évaluation de récupération", admin: "Sinistre et inspection", vinAnalysis: "Vérification du NIV",
    specialty: "Comparaison du véhicule", clientVehicle: "Véhicule évalué", adjustments: "Ajustements",
    gridPrice: "Prix", totalAdjustments: "Total des ajustements", gridAdjustedPrice: "Prix ajusté", notPriced: "Non chiffré", noAdjustments: "Aucun",
    ledgerHeading: "Valeur marchande avant sinistre", recoveryHeading: "Récupération", damage: "Dommages et réparations",
    comparables: "Données du marché", notes: "Notes de l'évaluateur", about: "À propos de ce rapport", photos: "Photographies",
    special: "Ajustements notables", providedBy: "Renseignements reçus", process: "Méthode d'évaluation",
    researchArea: "Marché consulté", clientComments: "Commentaires de l'évaluateur", comparable: "Détails du comparable 1", general: "Limites",
    preparedFor: "Préparé pour", preparedBy: "Préparé par McDougall Auctioneers", inspection: "Inspection",
    compAfter: "Comparable 1 après ajustements", preLossValue: "Valeur marchande avant sinistre", asIsValue: "Valeur de récupération en l'état",
    comparableN: "Comparable {n}", comparableAfter: "Comparable {n} après ajustements", medianOf: "Médiane de {n} prix ajustés",
    range: "Fourchette", notVerified: "Non vérifié", priceAsking: "Prix demandé", priceSold: "Prix de vente",
    netRecovery: "Récupération nette", repairShare: "Réparations en % de la valeur avant sinistre", ofPreLoss: "de la valeur avant sinistre",
    valuation: "Évaluation", basisOfValue: "Fondement de la valeur",
    estimatedRange: "Fourchette estimée", softwareEstimate: "Estimation du logiciel",
    less: "Moins", fees: "Frais de vente", transportCost: "Transport", storage: "Entreposage", disposal: "Élimination",
    claim: "Sinistre", lossDate: "Date du sinistre", lossType: "Type de sinistre", policy: "Police", file: "Dossier", reportDate: "Date du rapport",
    inspectionType: "Type d'inspection", repairable: "Réparable", brand: "Marque documentée", photosSupplied: "Photographies fournies",
    vin: "NIV", vinSource: "Source", vinHistory: "Historique", description: "Description", qty: "Qté / heures", amount: "Montant",
    vehicle: "Véhicule", location: "Lieu", date: "Date", basis: "Base du prix", price: "Prix", adjusted: "Ajusté",
    status: "Statut", notEstablished: "Non établi", none: "Aucun", page: "Page", photo: "Photo",
    vehicleDescription: "Description du véhicule", engine: "Moteur", transmission: "Transmission", specifications: "Spécifications",
    condition: "État", priceHeading: "Prix", totalRepair: "Estimation totale des réparations",
    chartPreLoss: "Comparables avant sinistre", chartAsIs: "Comparables de récupération", adjustmentShort: "Ajust.",
    source: "Source", checked: "Vérification", listedPrice: "Prix affiché", usedInValue: "Utilisé pour la valeur", yes: "Oui", no: "Non", notInspectedStolen: "Non inspecté (déclaré volé)",
  },
  es: {
    title: "Informe de valoración de salvamento", admin: "Siniestro e inspección", vinAnalysis: "Verificación del VIN",
    specialty: "Comparación del vehículo", clientVehicle: "Vehículo evaluado", adjustments: "Ajustes",
    gridPrice: "Precio", totalAdjustments: "Total de ajustes", gridAdjustedPrice: "Precio ajustado", notPriced: "Sin precio", noAdjustments: "Ninguno",
    ledgerHeading: "Valor de mercado previo al siniestro", recoveryHeading: "Recuperación", damage: "Daños y reparación",
    comparables: "Evidencia de mercado", notes: "Notas del tasador", about: "Acerca de este informe", photos: "Fotografías",
    special: "Ajustes destacados", providedBy: "Información recibida", process: "Cómo se obtuvo el valor",
    researchArea: "Mercado consultado", clientComments: "Comentarios del tasador", comparable: "Detalles del comparable 1", general: "Limitaciones",
    preparedFor: "Preparado para", preparedBy: "Preparado por McDougall Auctioneers", inspection: "Inspección",
    compAfter: "Comparable 1 tras ajustes", preLossValue: "Valor de mercado previo al siniestro", asIsValue: "Valor de salvamento en su estado",
    comparableN: "Comparable {n}", comparableAfter: "Comparable {n} tras ajustes", medianOf: "Mediana de {n} precios ajustados",
    range: "Rango", notVerified: "No verificado", priceAsking: "Precio solicitado", priceSold: "Precio de venta",
    netRecovery: "Recuperación neta", repairShare: "Reparación como % del valor previo", ofPreLoss: "del valor previo al siniestro",
    valuation: "Valoración", basisOfValue: "Base del valor",
    estimatedRange: "Rango estimado", softwareEstimate: "Estimación del software",
    less: "Menos", fees: "Gastos de venta", transportCost: "Transporte", storage: "Almacenamiento", disposal: "Eliminación",
    claim: "Reclamación", lossDate: "Fecha del siniestro", lossType: "Tipo de pérdida", policy: "Póliza", file: "Expediente", reportDate: "Fecha del informe",
    inspectionType: "Tipo de inspección", repairable: "Reparable", brand: "Marca documentada", photosSupplied: "Fotografías aportadas",
    vin: "VIN", vinSource: "Origen", vinHistory: "Historial", description: "Descripción", qty: "Cant. / horas", amount: "Importe",
    vehicle: "Vehículo", location: "Ubicación", date: "Fecha", basis: "Base del precio", price: "Precio", adjusted: "Ajustado",
    status: "Estado", notEstablished: "No establecido", none: "Ninguno", page: "Página", photo: "Foto",
    vehicleDescription: "Descripción del vehículo", engine: "Motor", transmission: "Transmisión", specifications: "Especificaciones",
    condition: "Condición", priceHeading: "Precio", totalRepair: "Estimación total de reparación",
    chartPreLoss: "Comparables previos al siniestro", chartAsIs: "Comparables de salvamento", adjustmentShort: "Ajuste",
    source: "Fuente", checked: "Verificación", listedPrice: "Precio publicado", usedInValue: "Usado para el valor", yes: "Sí", no: "No", notInspectedStolen: "No inspeccionado (declarado robado)",
  },
};

const text = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "string") return value.trim();
  return "";
};
const first = (...values: unknown[]): string => values.map(text).find(Boolean) || "";
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const object = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});
const list = (value: unknown): any[] => (Array.isArray(value) ? value : []);
const odometerText = (value: unknown, unit: unknown) => {
  const n = num(value);
  const label = text(unit) === "hr" ? "hours" : text(unit);
  return n === null ? "" : `${n.toLocaleString("en-CA")} ${label}`.trim();
};

/** Long notes are shortened in the side-by-side chart's narrow columns; the unit's own section prints them whole. */
const clipped = (value: string, limit = 220): string => {
  if (value.length <= limit) return value;
  const cut = value.slice(0, limit);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), limit - 40)).trimEnd()}…`;
};

/** How a listing is labelled: one used without passing every check is Not verified (owner 2026-12-19). */
function checkedLabel(c: Json): string {
  if (c.verification === "appraiser_supplied") return "Appraiser supplied";
  if (c.selected && c.eligible === false) return "Not verified";
  return c.verification === "verified" ? "Source checked" : "Not verified";
}

/** Which table row an adjustment belongs to, from its description. */
function adjustmentRow(description: string): string | null {
  const d = description.toLowerCase();
  // Drive first: "AWD to FWD" is the drive type, not the engine (owner 2026-12-19).
  if (/\b(?:awd|fwd|rwd|4wd|2wd|4x4|4x2|all[- ]wheel|front[- ]wheel|rear[- ]wheel|four[- ]wheel|drive ?(?:type|train|line))\b/.test(d)) return "driveType";
  if (/odometer|mileage|kilomet|\bkm\b|\bmiles?\b|hours? meter|^hours?\b/.test(d)) return "odometer";
  if (/engine|horsepower|\bhp\b|displacement/.test(d)) return "engineModel";
  if (/transmission|gearbox|gear/.test(d)) return "transmission";
  if (/brand|title|salvage|rebuilt|branding/.test(d)) return "brand";
  if (/condition|damage|wear|tire|tyre/.test(d)) return "condition";
  if (/\byear\b|model year|\bage\b/.test(d)) return "year";
  // Whole words: "Aftermarket wheels" is not the location (2026-12-20).
  if (/\b(?:location|region|freight|transport|province|market)\b/.test(d)) return "location";
  if (/trim|equipment|option|accessor|sleeper|cab|body|package|feature/.test(d)) return "trim";
  return null;
}

const BASIS: Record<string, string> = { sold: "Sold", asking: "Asking", reserve: "Reserve", current_bid: "Current bid", unknown: "Unknown" };

export function buildSalvageMarketView(report: Json, lang: Lang = "en"): SalvageMarketView {
  const L = LABELS[lang] || LABELS.en;
  const assessment = object(report.assessment);
  const canonical = assessment.schemaVersion === 2;
  const inputs = object(canonical ? assessment.inputs : report.assessment_inputs);
  const details = new Map<string, any>(list(object(assessment.vehicleDetails).fields).map((field: any) => [field.key, field]));
  const fieldValue = (key: string) => text(details.get(key)?.value);
  const odometerField = fieldValue("odometer");
  const observedOdometer = odometerField ? num(Number(odometerField)) : null;
  const year = first(fieldValue("year"), inputs.year, report.year);
  const make = first(fieldValue("make"), inputs.make, report.make);
  const model = first(fieldValue("model"), inputs.model, report.item_model);
  const trim = first(fieldValue("trim"), inputs.trim);
  const bodyType = first(fieldValue("bodyType"), report.item_type);
  // A part already contained in another (trim "Wrecker", body "Wrecker / tow truck") is said once.
  const subjectParts = [year, make, model, trim, bodyType].filter(Boolean);
  const subjectName = subjectParts.filter((part, index) => !subjectParts.some((other, j) => j !== index && other.length > part.length
    && other.toLowerCase().includes(part.toLowerCase()))).join(" ");
  const subjectLine = subjectName.toUpperCase();

  const contactLines = [report.adjuster_name, report.insured_name, report.company_name, report.company_address].map(text).filter(Boolean);
  const claimRows = [
    { label: L.claim, value: text(report.claim_number) },
    { label: L.lossDate, value: text(report.date_of_loss).slice(0, 10) },
    { label: L.lossType, value: first(inputs.lossType, report.reported_loss_type) },
    { label: L.policy, value: text(report.policy_number) },
    { label: L.file, value: text(report.file_number) },
  ];
  const photoCount = list(report.imageUrls).length;
  const notInspected = salvageNotInspected(report.inspection_status);
  const inspectionRows = [
    { label: L.inspectionType, value: notInspected ? L.notInspectedStolen : photoCount ? "Photographic" : L.notEstablished },
    { label: L.photosSupplied, value: String(photoCount) },
    { label: L.repairable, value: first(report.is_repairable, "To Be Determined") },
    { label: L.brand, value: first(inputs.documentedBrand, L.notEstablished) },
  ];
  const vinValue = first(fieldValue("vin"), inputs.vin, report.vin);
  const vinField = details.get("vin");
  const vinRows = [
    { label: L.vin, value: vinValue && !/^not\s*(visible|found)$/i.test(vinValue) ? vinValue : L.notEstablished },
    { label: L.vinSource, value: vinField?.status === "manual" ? "Entered by the appraiser"
      : vinField?.status === "observed" ? "Read from the photographs" : vinValue ? "Supplied" : "Not readable in the photographs" },
    { label: L.vinHistory, value: "Not checked in this report" },
  ];

  // Never present a rejected candidate as the basis for a software estimate.
  const valuations = object(assessment.valuations);
  const pre = object(valuations.preLoss), asIs = object(valuations.asIs);
  const method = (v: Json) => localizedSalvageMethod({ status: text(v.status), method: text(v.method),
    priceBasis: text(v.priceBasis) || null, comparableIds: list(v.comparableIds) }, lang);
  const pool = list(canonical ? assessment.comparables : []).concat(list(canonical ? assessment.candidates : []));
  // A selected listing that is not fully checked may stand in (owner 2026-12-19,
  // EVERY REPORT HAS COMPARABLES); a fully checked one is preferred.
  const preLoss = pre.status === "software_estimate" ? [] : pool.filter((c: any) =>
    c?.basket === "pre_loss" && (c.selected || (c.eligible !== false && c.verification !== "unverified")));
  // The listings each value was worked out from, numbered as the report lists
  // them: pre-loss first, then as-is, fully checked ones first. Each one's
  // adjustments add up to its adjusted price and the middle of those prices is
  // the value, so the report prints them linked (owner 2026-12-20).
  const byId = new Map(pool.map((c: any) => [c?.id, c]));
  const usedBy = (value: Json): Json[] => {
    if (!canonical || !["supported", "provisional", "limited_evidence"].includes(text(value.status))) return [];
    const used = [...new Set(list(value.comparableIds))].map((id) => byId.get(id)).filter((c): c is Json => Boolean(c));
    return [...used.filter((c) => c.eligible !== false), ...used.filter((c) => c.eligible === false)];
  };
  const usedPre = usedBy(pre), usedAsIs = usedBy(asIs);
  const numberOf = new Map<string, number>([...usedPre, ...usedAsIs].map((c, index) => [String(c.id), index + 1]));
  // Every listing the report shows. The ones the values use come first, in the
  // numbers the value tables give them.
  const listed: Json[] = [...new Map(pool.map((c: any) => [c.id, c])).values()].filter((c: any) => (c.verification !== "unverified" || c.selected)
      // Salvage sales found before a unit was marked stolen are no evidence of anything in its report.
      && !(notInspected && c.basket === "as_is" && num(asIs.amount) === null))
    .sort((a: any, b: any) => (numberOf.get(String(a.id)) ?? Infinity) - (numberOf.get(String(b.id)) ?? Infinity)
      || Number(b.selected) - Number(a.selected) || String(a.basket).localeCompare(String(b.basket)));
  // Which ones the values were worked out from: said in the charts only when some were not.
  const usedIds = new Set([...usedPre, ...usedAsIs].map((c: any) => String(c.id)));
  const someUnused = usedIds.size > 0 && listed.some((c) => !usedIds.has(String(c.id)));
  const listNumber = new Map<string, number>(listed.map((c, index) => [String(c.id), index + 1]));
  const comp: Json | null = usedPre[0] || preLoss.find((c: any) => c.selected && c.eligible !== false) || preLoss.find((c: any) => c.selected)
    || preLoss.find((c: any) => c.eligible) || preLoss[0] || null;

  /** The subject beside one comparable, row by row; every row keeps its key, so several can be set side by side. */
  type GridRow = MarketRow & { key: string };
  const gridFor = (comp: Json | null): { heading: string; rows: GridRow[] }[] => {
    // Every adjustment of a comparable is printed in its Adjustments column (owner
    // 2026-12-20, file 11111): on the row of what it adjusts, or on a row of its
    // own; a difference the software could not price says so.
    const rowAdjust = new Map<string, number>(), rowUnpriced = new Set<string>();
    const unmatched: { description: string; amount: number | null }[] = [];
    for (const adjustment of list(comp?.adjustments)) {
      const description = text(adjustment?.description);
      const amount = num(adjustment?.amount);
      const row = adjustmentRow(description);
      if (!row) unmatched.push({ description, amount });
      else if (amount === null) rowUnpriced.add(row);
      else rowAdjust.set(row, (rowAdjust.get(row) || 0) + amount);
    }
    const row = (key: string, label: string, client: string, comparable = ""): GridRow => {
      const adjustment = rowAdjust.get(key) ?? null;
      return { key, label, client, comparable, adjustment, ...(adjustment === null && rowUnpriced.has(key) ? { adjustmentText: L.notPriced } : {}) };
    };
    const applied = list(comp?.adjustments).filter((adjustment: any) => num(adjustment?.amount) !== null);
    const adjustmentSum = applied.reduce((sum: number, adjustment: any) => sum + adjustment.amount, 0);
    const compAdjusted = num(comp?.adjustedPrice);
    const compPrice = compAdjusted === null ? num(comp?.price) : Math.round((compAdjusted - adjustmentSum) * 100) / 100;
    const specs = [...details.values()].filter((field: any) => String(field.key).startsWith("spec:") && text(field.value))
      .map((field: any) => row(field.key, field.label, text(field.value)));
    return [
      { heading: L.vehicleDescription, rows: [
        row("year", "Year", year, text(comp?.year)),
        row("make", "Make", make, text(comp?.make)),
        row("model", "Model", model, text(comp?.model)),
        row("trim", "Trim", trim, text(comp?.trim)),
        row("category", "Category", fieldValue("category")),
        row("bodyType", "Body Type", bodyType),
        row("driveType", "Drive Type", fieldValue("driveType")),
        row("odometer", "Odometer", odometerText(observedOdometer ?? inputs.odometer, fieldValue("odometerUnit") || inputs.odometerUnit),
          odometerText(comp?.odometer, comp?.odometerUnit)),
        row("brand", "Brand / Title", first(inputs.documentedBrand, L.notEstablished), text(comp?.brand)),
        row("location", "Location", [inputs.market, inputs.province].map(text).filter(Boolean).join(", "),
          [comp?.location, comp?.province].map(text).filter(Boolean).join(", ")),
      ] },
      { heading: L.engine, rows: [
        row("engineMake", "Engine Make", fieldValue("engineMake")),
        // Equipment seldom has an engine model on record; its own power line then faces the listings'.
        row("engineModel", "Engine Model", fieldValue("engineModel") || (comp?.powertrain ? text(inputs.powertrain) : ""), text(comp?.powertrain)),
        row("engineDisplacement", "Engine Size", fieldValue("engineDisplacement")),
        row("engineCylinders", "Cylinders", fieldValue("engineCylinders")),
        row("fuelType", "Fuel Type", fieldValue("fuelType")),
      ] },
      { heading: L.transmission, rows: [row("transmission", "Transmission", fieldValue("transmission"))] },
      ...(specs.length ? [{ heading: L.specifications, rows: specs }] : []),
      { heading: L.condition, rows: [
        row("condition", "Condition", first(inputs.condition, report.item_condition), text(comp?.condition)),
        row("damage", "Damage", first(inputs.damageDescription, report.damage_description)),
      ] },
      { heading: L.priceHeading, rows: [
        row("basis", "Price Basis", "", comp ? BASIS[comp.priceBasis] || "Unknown" : ""),
        row("eventDate", "Sale / Listing Date", "", text(comp?.eventDate)),
        ...(comp ? [
          { key: "price", label: L.gridPrice, client: "", comparable: "", comparableAmount: compPrice, adjustment: null },
          // A name used twice on one listing keeps both rows.
          ...unmatched.map((item, index) => ({ key: `adjustment:${item.description.toLowerCase()}:${unmatched.slice(0, index).filter((other) => other.description.toLowerCase() === item.description.toLowerCase()).length}`, label: item.description, client: "", comparable: "", adjustment: item.amount,
            ...(item.amount === null ? { adjustmentText: L.notPriced } : {}) })),
          { key: "totalAdjustments", label: L.totalAdjustments, client: "", comparable: "", adjustment: applied.length ? adjustmentSum : null,
            ...(applied.length ? {} : { adjustmentText: L.noAdjustments }) },
          { key: "adjustedPrice", label: L.gridAdjustedPrice, client: "", comparable: "", comparableAmount: compAdjusted ?? compPrice, adjustment: null, total: true },
        ] : []),
      ] },
    ];
  };
  /** One chart of up to three comparables, from their single comparisons. */
  const chartFor = (heading: string, comps: Json[]): MarketChart => {
    const grids = comps.map(gridFor);
    const extra = (key: string, label: string, values: string[], client = "") =>
      ({ key, label, client, cells: values.map((value): MarketChartCell => ({ text: value, adjustment: null })), total: false });
    const foreign = comps.some((c) => text(c.currency) && text(c.currency) !== "CAD");
    const groups = grids[0].map((group, groupIndex) => {
      // The same rows for every comparable; an adjustment only one of them has gets
      // its own row, above the total.
      const keys: string[] = [];
      const all = grids.flatMap((grid) => grid[groupIndex].rows);
      for (const row of all) if (!row.key.startsWith("adjustment:") && !keys.includes(row.key)) keys.push(row.key);
      const own = [...new Set(all.filter((row) => row.key.startsWith("adjustment:")).map((row) => row.key))];
      if (own.length) keys.splice(keys.indexOf("totalAdjustments"), 0, ...own);
      const rows = keys.map((key) => {
        const found = grids.map((grid) => grid[groupIndex].rows.find((row) => row.key === key));
        const base = found.find(Boolean)!;
        const long = key === "condition" || key === "damage";
        const client = long ? clipped(base.client) : base.client;
        return { key, label: base.label, client, total: Boolean(base.total), cells: found.map((row): MarketChartCell => {
          const value = row ? (long ? clipped(row.comparable) : row.comparable) : "";
          return { text: value, adjustment: row?.adjustment ?? null, ...(row?.adjustmentText ? { adjustmentText: row.adjustmentText } : {}),
            ...(row && row.comparableAmount !== undefined ? { amount: row.comparableAmount } : {}) };
        }) };
      });
      if (groupIndex === 0 && comps.some((c) => text(c.vin))) rows.push(extra("vin", L.vin, comps.map((c) => text(c.vin)), vinRows[0].value));
      if (rows.some((row) => row.key === "price")) {
        rows.unshift(extra("source", L.source, comps.map((c) => text(c.sourceName))), extra("checked", L.checked, comps.map(checkedLabel)),
          ...(someUnused ? [extra("used", L.usedInValue, comps.map((c) => usedIds.has(String(c.id)) ? L.yes : L.no))] : []));
        if (foreign) rows.splice(rows.findIndex((row) => row.key === "price"), 0, extra("listedPrice", L.listedPrice, comps.map((c) => num(c.price) === null ? ""
          : `${text(c.currency)} ${c.price.toLocaleString("en-CA")}${num(c.fx?.cadPerUnit) === null ? "" : ` × ${c.fx.cadPerUnit}`}`.trim())));
      }
      return { heading: group.heading, rows: rows.filter((row) => row.client || row.cells.some((c) => c.text || c.adjustment !== null || c.adjustmentText
        || (c.amount !== undefined && c.amount !== null)))
        // Where the subject has a value, a listing that does not state its own says "—".
        .map(({ key: _key, ...row }) => ({ ...row, cells: row.cells.map((c) => c.text || c.amount !== undefined || !row.client ? c : { ...c, text: "—" }) })) };
    }).filter((group) => group.rows.length);
    const numbers = comps.map((c) => listNumber.get(String(c.id)) ?? 0);
    const inOrder = numbers.length > 1 && numbers.every((number, index) => number === numbers[0] + index);
    return { heading: `${heading} ${inOrder ? `${numbers[0]}–${numbers[numbers.length - 1]}` : numbers.join(", ")}`, groups,
      comparables: comps.map((_, index) => ({ number: numbers[index], heading: L.comparableN.replace("{n}", String(numbers[index])) })) };
  };

  let groups: MarketGroup[];
  let charts: MarketChart[] = [];
  if (canonical) {
    // Rows with nothing on either side are left out, as the reference does.
    groups = gridFor(comp).map((group) => ({ ...group, rows: group.rows.filter((r) => r.client || r.comparable || r.adjustment !== null
      || r.adjustmentText || (r.comparableAmount !== undefined && r.comparableAmount !== null)).map(({ key: _key, ...r }) => r) }))
      .filter((group) => group.rows.length);
    if (listed.length > 1) charts = ([[L.chartPreLoss, "pre_loss"], [L.chartAsIs, "as_is"]] as const).flatMap(([heading, basket]) => {
      const comps = listed.filter((c) => c.basket === basket);
      const size = Math.ceil(comps.length / Math.max(1, Math.ceil(comps.length / SALVAGE_CHART_COMPARABLES)));
      return comps.flatMap((_, index) => index % size ? [] : [chartFor(heading, comps.slice(index, index + size))]);
    });
  } else {
    const sd = object(report.specialty_data || object(report.aiExtractedDetails).specialty_data);
    const client = object(sd.client_vehicle), compMap = object(sd.comparable_1), adj = object(sd.adjustments);
    const labels = [...new Set([...Object.keys(client), ...Object.keys(compMap), ...Object.keys(adj)])];
    groups = labels.length ? [{ heading: L.vehicleDescription, rows: labels.map((label) => ({
      label, client: text(client[label]), comparable: text(compMap[label]), adjustment: num(adj[label]),
    })) }] : [];
  }

  const ledger: LedgerLine[] = [];
  const recovery: LedgerLine[] = [];
  // The figures printed in the summary strip under the masthead.
  const summary: SummaryFigure[] = [];
  // Each listing's price, its adjustment lines and its adjusted price.
  const chain = (used: Json[], into: LedgerLine[]) => {
    for (const c of used) {
      const n = String(numberOf.get(String(c.id)));
      const applied = list(c.adjustments).filter((a: any) => num(a?.amount) !== null);
      const unpriced = list(c.adjustments).filter((a: any) => num(a?.amount) === null);
      const adjusted = num(c.adjustedPrice);
      const price = adjusted === null ? num(c.price) : Math.round((adjusted - applied.reduce((sum: number, a: any) => sum + a.amount, 0)) * 100) / 100;
      const basis = c.priceBasis === "sold" ? L.priceSold : c.priceBasis === "asking" ? L.priceAsking : BASIS[c.priceBasis] || "";
      into.push({ label: `${L.comparableN.replace("{n}", n)} · ${text(c.title)}`, amount: price,
        detail: [basis, c.eligible === false && c.verification !== "appraiser_supplied" ? L.notVerified : ""].filter(Boolean).join(" · ") || undefined });
      for (const a of applied) into.push({ label: text(a.description) || L.adjustments, detail: text(a.appraiserReason) || (a.estimate === "software" ? L.softwareEstimate : undefined), amount: a.amount });
      for (const a of unpriced) into.push({ label: text(a.description) || L.adjustments, detail: text(a.appraiserReason) || undefined, amount: null, text: L.notPriced });
      if (applied.length) into.push({ label: L.comparableAfter.replace("{n}", n), amount: adjusted, kind: "total" });
    }
  };
  const rangeOf = (v: Json) => num(v.low) !== null && num(v.high) !== null ? `${v.low.toLocaleString("en-CA")}–${v.high.toLocaleString("en-CA")}` : "";
  const medianDetail = (v: Json, used: Json[]) => [L.medianOf.replace("{n}", String(used.length)), rangeOf(v) ? `${L.range} ${rangeOf(v)}` : ""].filter(Boolean).join(" · ");
  if (canonical) {
    if (usedPre.length) chain(usedPre, ledger);
    else if (comp) {
      ledger.push({ label: `${BASIS[comp.priceBasis] || "Listed"} price, Comparable 1`, amount: num(comp.price) });
      for (const adjustment of list(comp.adjustments)) {
        ledger.push({ label: text(adjustment.description) || "Adjustment", detail: text(adjustment.appraiserReason) || undefined, amount: num(adjustment.amount) });
      }
      ledger.push({ label: L.compAfter, amount: num(comp.adjustedPrice) ?? num(comp.price), kind: "total" });
    }
    const range = num(pre.low) !== null && num(pre.high) !== null
      ? `${pre.low.toLocaleString("en-CA")}–${pre.high.toLocaleString("en-CA")}` : "";
    const rangeDetail = pre.status === "software_estimate" ? `${L.softwareEstimate} · ${L.estimatedRange} ${range}`
      : `Range ${range} from ${list(pre.comparableIds).length} comparable(s)`;
    ledger.push({ label: L.preLossValue, detail: usedPre.length > 1 ? medianDetail(pre, usedPre) : range ? rangeDetail : method(pre) || undefined,
      amount: num(pre.amount), text: num(pre.amount) === null ? L.notEstablished : undefined, kind: "net" });

    const net = object(assessment.netRecovery);
    const deductions = object(net.deductions);
    // A stolen unit nobody inspected has nothing to recover unless the appraiser enters it.
    const recovers = !notInspected || num(asIs.amount) !== null;
    chain(usedAsIs, recovery);
    if (recovers) recovery.push({ label: L.asIsValue, detail: usedAsIs.length > 1 ? medianDetail(asIs, usedAsIs) : method(asIs) || undefined, amount: num(asIs.amount),
      text: num(asIs.amount) === null ? L.notEstablished : undefined, ...(usedAsIs.length ? { kind: "total" as const } : {}) });
    if (recovers) for (const [key, label] of [["fees", L.fees], ["transport", L.transportCost], ["storage", L.storage], ["disposal", L.disposal]] as const) {
      const cost = object(deductions[key]);
      if (num(cost.amount) !== null) recovery.push({ label, detail: cost.estimate === "software" ? L.softwareEstimate : text(cost.description) || undefined,
        amount: num(cost.amount), kind: "minus" });
    }
    if (recovers) recovery.push({ label: L.netRecovery, amount: num(net.total), text: num(net.total) === null ? L.notEstablished : undefined, kind: "net" });
    const repairs = object(assessment.repairs);
    const share = num(repairs.total) !== null && num(pre.amount) ? Math.round(repairs.total / pre.amount * 100) : null;
    if (share !== null && recovers) recovery.push({ label: L.repairShare, amount: null, text: `${share}%` });
    summary.push(
      { label: L.preLossValue, amount: num(pre.amount), accent: true },
      { label: L.asIsValue, amount: num(asIs.amount) },
      { label: L.netRecovery, amount: num(net.total) },
      { label: L.totalRepair, amount: num(repairs.total), note: share === null ? undefined : `${share}% ${L.ofPreLoss}` },
    );
  } else {
    const valuation = object(report.valuation);
    ledger.push({ label: "Fair Market Value", amount: num(Number(String(valuation.fairMarketValue || "").replace(/[^0-9.-]/g, ""))) });
    for (const [key, label] of [["actual_cash_value", "Actual Cash Value"], ["replacement_cost", "Replacement Cost"], ["recommended_reserve", "Recommended Reserve"]] as const) {
      if (num(report[key]) !== null) ledger.push({ label, amount: num(report[key]) });
    }
    summary.push(...ledger.filter((line) => line.amount !== null).map((line, index) => ({ label: line.label, amount: line.amount, accent: index === 0 })));
  }

  // Repairs: the assessment's parts, labour and charges; older reports' rows.
  const repairs = object(assessment.repairs);
  const repairRows = canonical
    ? [
      ...list(repairs.parts).map((p: any) => ({ description: text(p.description), quantity: num(p.quantity) === null ? "" : String(p.quantity), amount: num(p.total) })),
      ...list(repairs.labour).map((l: any) => ({ description: text(l.description), quantity: num(l.hours) === null ? "" : `${l.hours} h`, amount: num(l.total) })),
      ...list(repairs.charges).map((c: any) => ({ description: text(c.description), quantity: "", amount: num(c.amount) })),
    ].filter((r) => r.description)
    : list(report.repair_items).map((p: any) => ({ description: text(p.name), quantity: text(p.quantity), amount: num(p.line_total) }));
  const repairTotal = canonical ? num(repairs.total) : num(object(report.repair_estimate).total);

  const comparables: MarketComparable[] = canonical
    ? listed.map((c: any, index) => ({
        number: index + 1, title: text(c.title), basket: c.basket === "pre_loss" ? "Pre-loss" : "As-is salvage",
        location: [c.location, c.province].map(text).filter(Boolean).join(", "), date: text(c.eventDate),
        basis: BASIS[c.priceBasis] || "Unknown", price: num(c.price), adjustedPrice: num(c.adjustedPrice),
        verification: checkedLabel(c),
        source: text(c.sourceName), url: text(c.url) || null, selected: Boolean(c.selected),
      }))
    : list(report.comparableItems).map((c: any, index) => ({
      number: index + 1, title: text(c.title), basket: "Market", location: text(c.location), date: "", basis: "",
      price: num(c.price_numeric), adjustedPrice: null, verification: "", source: "", url: text(c.link) || null, selected: false,
    }));

  const special = [
    ...list(comp?.adjustments).filter((a: any) => text(a.appraiserReason)).map((a: any) => `${text(a.description)}: ${text(a.appraiserReason)}`),
    ...(["preLoss", "asIs"] as const).flatMap((key) => {
      const override = object(object(inputs.overrides)[key]);
      return num(override.amount) !== null ? [`Appraiser ${key === "preLoss" ? "pre-loss" : "as-is"} value: ${text(override.description)} ${text(override.appraiserReason)}`.trim()] : [];
    }),
  ];
  const providedBy = [
    `Loss vehicle information was provided by ${first(report.adjuster_name, report.insured_name, "the client")}${report.company_name ? ` for ${text(report.company_name)}` : ""}`.replace(/\.?$/, "."),
    `All values are in ${salvageCurrencyName(salvageReportCurrency(report))}.`,
  ];
  const process = canonical ? [
    "Public Canadian market listings were researched for comparable vehicles, in the subject's market first and nationally where needed.",
    "Each comparable's price and details were checked against the listing it came from. When fewer than three listings passed every check, listings that could not be fully checked, or that differ from the subject, were also used; they are marked Not verified and the value is Low confidence.",
    "Differences from the subject, such as drive type, trim or kilometres, are priced as adjustments to each comparable's price.",
    // Pre-loss and as-is often share one method sentence; say it once.
    ...new Set([method(pre), notInspected && num(asIs.amount) === null ? "" : method(asIs)]),
  ].filter(Boolean) : ["The valuation is based on the subject data and comparable listings available when the report was generated."];
  const areas = [...new Set(comparables.map((c) => c.location).filter(Boolean))];
  const researchArea = [inputs.market, inputs.province].map(text).filter(Boolean).join(", ")
    ? `Subject market: ${[inputs.market, inputs.province].map(text).filter(Boolean).join(", ")}.${areas.length ? ` Comparables were found in ${areas.join("; ")}.` : ""}`
    : areas.length ? `Comparables were found in ${areas.join("; ")}.` : L.notEstablished;
  const comparableDetails = comp ? [
    { label: "Vehicle", value: text(comp.title) },
    { label: "Source", value: text(comp.sourceName) },
    { label: "Listing", value: text(comp.listingId) },
    { label: "Location", value: [comp.location, comp.province].map(text).filter(Boolean).join(", ") },
    { label: "Date", value: text(comp.eventDate) },
    { label: "Price", value: num(comp.price) === null ? "" : `${BASIS[comp.priceBasis] || ""} CAD ${comp.price.toLocaleString("en-CA")}`.trim() },
    { label: "Checked", value: comp.verification === "appraiser_supplied" ? "Supplied by the appraiser" : comp.eligible === false ? "Not verified" : comp.verification === "verified" ? "Price and details checked against the listing" : "Not verified" },
  ].filter((entry) => entry.value) : [];
  const general = [
    ...list(assessment.limitations).map((limit: any) => text(limit.message)).filter(Boolean),
    ...(notInspected && !repairRows.length ? [] : ["Repair costs are shown separately and are provisional unless supported by a quotation."]),
  ];

  return {
    canonical, subjectLine, subjectName, contactLines, claimRows, inspectionRows, vinRows,
    comparableHeading: comp ? "Comparable 1" : "Comparable",
    groups, charts, summary, valueBasis: canonical ? method(pre) : "", ledger, recovery, repairRows, repairTotal, comparables,
    notes: { special, providedBy, process, researchArea, clientComments: first(report.appraiser_comments, "No additional comments were reported."),
      comparable: comparableDetails, general },
    labels: L,
  };
}
