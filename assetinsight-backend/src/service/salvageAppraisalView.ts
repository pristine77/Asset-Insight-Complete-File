/**
 * The Salvage appraisal report as a full MCD Appraisals report (owner,
 * 2026-11-01). The owner supplied three of the company's current appraisal
 * reports (files 71763, 75949, 76047) and asked for their content in the new
 * report, more sections to make it professional, and uploaded documents as
 * appendices. Decisions (2026-11-01): MCD Appraisals branding; the appraiser's
 * signature block and CV come from a profile set once; appendices are PDFs or
 * photos; one report covers several units; every page is A4.
 *
 * Shape, following the company's reports:
 *   - Report Summary: the assignment (insurer, claim, adjuster, insured,
 *     policy, loss), "Our opinion – cause of loss", every unit with its status,
 *     value, recommended reserve and salvage value (with totals), comments,
 *     follow-up and the signed appraiser block.
 *   - One section per unit: unit details (type, year, make, model, VIN, limit
 *     of insurance, coverage, deductible, licence plate), our inspection,
 *     damage (repairable yes / no / to be determined, repair facility), the
 *     repair estimate (parts, less betterment, labour, shop supplies,
 *     miscellaneous, taxes, total), Actual Cash Value or Replacement Cost with
 *     our opinion and references, recommended reserve and salvage value; then,
 *     when the market research ran for that unit, the comparison with
 *     Comparable 1 and the value calculations (service/salvageMarketView.ts).
 *   - Definitions, limiting conditions, the appraiser's certification, the
 *     appraiser's CV and the uploaded appendices (A, B, C ...).
 *
 * Unit 1 is the report's own top-level fields (every existing report has
 * exactly that unit); units 2 onward are report.additional_units, each with
 * the same field names. Nothing here invents a value: anything not supplied
 * prints as "Not established" or is left out.
 */
import { buildSalvageMarketView, type SalvageMarketView } from "./salvageMarketView.js";
import { salvageCurrencyName, salvageReportCurrency } from "./salvageReportCurrency.js";
import { localizedSalvageSystemMessage } from "./salvageReportLanguage.js";
import { refreshReviewedSalvageUnitIdentity } from "./salvageUnitResearch.js";
import { salvageNotInspected } from "./salvageInspectionStatus.js";

type Lang = "en" | "fr" | "es";
type Json = Record<string, any>;

/** The brand on the report (owner, 2026-11-01: "MCD Appraisals"). */
export const SALVAGE_REPORT_BRAND = { name: "MCD Appraisals", website: "mcdappraisals.com", logoFile: "public/mcd-appraisals-logo.png" } as const;

/**
 * The cover (owner, 2026-11-29: the new cover design with the McDougall
 * Appraisals logo and the branches along the foot). Until that logo file is
 * added, the cover falls back to the MCD Appraisals logo above.
 */
export const SALVAGE_COVER_BRAND = {
  name: "McDougall Appraisals",
  // The logo with its white background removed (owner, 2026-12-05: "clean up
  // the white around the logo"), and a white copy, red accents kept, that
  // sits straight on the cover photo. Both are cut from
  // mcdougall-appraisals-logo.png.
  logoFile: "public/mcdougall-appraisals-logo-cutout.png",
  logoOnPhotoFile: "public/mcdougall-appraisals-logo-white.png",
  branches: ["Regina", "Saskatoon", "Brandon", "Winnipeg", "Nisku", "Calgary", "Alvarado TX"],
} as const;

/** Fields that describe one unit; unit 1 reads them from the report itself. */
export const SALVAGE_UNIT_FIELDS = [
  "unit_label", "item_type", "year", "make", "item_model", "vin", "licence_plate", "limit_of_insurance", "coverage", "deductible",
  "item_condition", "hours", "pre_existing_damage", "inspection_comments", "damage_description", "damage_comments", "is_repairable",
  "loss_status", "repair_facility", "repair_facility_comments", "repair_items", "repair_estimate", "repair_summary",
  "repair_estimate_appendix", "value_basis", "actual_cash_value", "replacement_cost", "replacement_cost_references",
  "recommended_reserve", "appraiser_reserve", "salvage_value", "imageUrls", "damage_marks", "cover_image_urls", "assessment", "assessment_inputs",
  "specialty_data", "aiExtractedDetails", "valuation", "comparableItems",
  "repair_notes", "betterment_rate", "photo_captions", "acv_worksheet", "labour_breakdown", "labour_rate_default",
  "shop_supplies_rate", "tax_rate", "inspection_status",
] as const;

export interface Row { label: string; value: string }
/**
 * One line of the itemized repair estimate (owner's samples, 2026-12-05):
 * parts with their part number, quantity, price and betterment; labour with
 * its hours; other charges (mileage, freight) as miscellaneous.
 */
export interface ItemizedLine {
  number: number; description: string; partNumber: string; quantity: string; price: number | null; total: number | null;
  betterment: number | null; hours: string; labour: number | null; misc: number | null;
  /** The quantity or hours are still the software's estimate (salvageAssessment.ts). */
  estimate: boolean;
}
export interface ItemizedView {
  lines: ItemizedLine[];
  showPartNumber: boolean; showBetterment: boolean; showLabour: boolean; showMisc: boolean;
  bettermentRateText: string;
  /** The hourly rate when every labour line uses the same one. */
  labourRate: number | null;
  /** The footnote for lines marked as software estimates; "" when there are none. */
  estimateNote: string;
}
/** The declining-balance Actual Cash Value worksheet (owner's samples, 2026-12-05). */
export interface AcvWorksheetView {
  ageYears: number | null;
  rows: { name: string; replacementCost: number | null; rateText: string; retained: number | null }[];
  totalReplacementCost: number | null;
  totalRetained: number | null;
  depreciation: number | null;
  roundedValue: number | null;
  basisNotes: string;
  rateSupport: string;
}
export interface AppendixView { id: string; letter: string; anchor: string; title: string; kind: "pdf" | "image"; url: string; pageCount: number; note: string }
export interface UnitView {
  number: number;
  anchor: string;
  heading: string;
  /** The appraiser's name for the unit ("Heavy Truck #807"), or its type. */
  label: string;
  name: string;
  status: string;
  detailsRows: Row[];
  inspectionRows: Row[];
  damageRows: Row[];
  repairable: "yes" | "no" | "tbd";
  /** Printed instead of the Yes / No / To Be Determined boxes ("Not applicable"); "" prints the boxes. */
  repairableText: string;
  /** "Not inspected (stolen)" (salvageInspectionStatus.ts): the headings and rows below say so. */
  notInspected: boolean;
  /** "Our Inspection", or "Unit Not Inspected". */
  inspectionHeading: string;
  /** The photo pages' heading: inspection photographs and their date, or photographs supplied. */
  photoPageHeading: string;
  repairLines: { label: string; amount: number | null; text?: string; kind?: "minus" | "total" }[];
  repairNote: string;
  valueBasis: "acv" | "replacement";
  valueAmount: number | null;
  valueNote: string;
  /** "Software estimate — low confidence…" when the printed value is the research's estimate (2026-12-12). */
  valueEstimateNote: string;
  confidence: { level: string; reasons: string } | null;
  references: string;
  reserve: number | null;
  reserveText: string;
  salvage: number | null;
  salvageText: string;
  salvageEstimateNote: string;
  market: SalvageMarketView;
  /** True when the market research ran for this unit (Comparable 1 and the calculations print). */
  researched: boolean;
  photoCount: number;
  /** The value on the other basis, when known (Replacement Cost beside an ACV opinion, or the reverse). */
  otherValue: { label: string; amount: number; estimateNote?: string } | null;
  itemized: ItemizedView | null;
  repairNotes: string;
  acvWorksheet: AcvWorksheetView | null;
  /** One caption per photo, in photo order ("" where none was written). */
  photoCaptions: string[];
  /** The photo pages' running header: our file, the insured and the unit. */
  photoHeader: string;
  /** The unit's line in the unit schedule. */
  schedule: { year: string; make: string; model: string; serial: string; limit: string; repairCost: number | null; replacementCost: number | null; acv: number | null };
}
export interface SalvageAppraisalView {
  currency: string;
  totalValueLabel: string;
  brand: typeof SALVAGE_REPORT_BRAND;
  reportNumberText: string;
  title: string;
  subject: string;
  /** The front sheet's first block: report number, appraiser, telephone, email and inspection date. */
  reportRows: Row[];
  inspectionDate: string;
  /** Several units: one line each with year, make, model, serial and values, and the totals. */
  schedule: { totals: { repairCost: number | null; replacementCost: number | null; acv: number | null } } | null;
  coverLines: string[];
  /** The cover page's own text (2026-11-29 design): every box, worked out once for PDF and Word. */
  cover: {
    eyebrow: string;
    subtitle: string;
    fields: Row[];
    confidential: string;
    branches: string;
  };
  assignmentRows: Row[];
  opinion: { type: string; comments: string };
  comments: string;
  /** The comments in paragraphs, as typed (a blank line starts a new one). */
  commentParagraphs: string[];
  followUp: string;
  figures: { label: string; amount: number | null; note?: string; accent?: boolean; count?: number; text?: string }[];
  units: UnitView[];
  totals: { value: number | null; reserve: number | null; salvage: number | null };
  appraiser: { name: string; designation: string; title: string; phone: string; email: string; company: string };
  definitions: Row[];
  certification: string[];
  limitations: string[];
  appendices: AppendixView[];
  labels: Record<string, string>;
}

const LABELS: Record<Lang, Record<string, string>> = {
  en: {
    title: "Salvage Appraisal Report", report: "Report", reportSummary: "Report Summary", assignment: "Assignment",
    opinion: "Our Opinion – Cause of Loss", type: "Type", comments: "Comments", followUp: "Follow-Up", nextReport: "Next report due",
    units: "Units Appraised", unit: "Unit", status: "Status", value: "Value", reserve: "Recommended Reserve", salvage: "Salvage Value",
    total: "Total", lessDeductible: "less the deductible", unitDetails: "Unit Details", inspection: "Our Inspection", damage: "Damage",
    repairEstimate: "Repair Estimate", valuation: "Valuation", acv: "Actual Cash Value", replacement: "Replacement Cost",
    ourOpinion: "Our opinion", references: "References", repairable: "Repairable", yes: "Yes", no: "No", tbd: "To Be Determined",
    marketAnalysis: "Market Analysis", photographs: "Photographs", definitions: "Definitions", limitations: "Limiting Conditions",
    certification: "Appraiser's Certification", cv: "Appraiser Profile", appendices: "Appendices", appendix: "Appendix",
    pages: "pages", page: "page", signed: "Signed", date: "Date", notEstablished: "Not established", preparedFor: "Prepared for",
    confidence: "Confidence level", High: "High", Medium: "Medium", Low: "Low",
    softwareEstimateNote: "Software estimate — low confidence. Verify before relying on it.", limitedEvidenceNote: "Based on fewer than three comparables — low confidence.",
    preparedBy: "Prepared by", claim: "Claim", file: "Our file", reportDate: "Report date", lossDate: "Date of loss", units_count: "units",
    seeAppendix: "See Appendix", photo: "Photo", noPhotos: "No photographs supplied", vehicle: "Vehicle",
    coverEyebrow: "Salvage Valuation", claimNo: "Claim No.", location: "Location", appraiserLabel: "Appraiser",
    coverConfidential: "Confidential — for the named client only",
    reportDetails: "Report Details", telephone: "Telephone", email: "Email", inspectionDate: "Date of Inspection",
    unitSchedule: "Unit Schedule", year: "Year", make: "Make", model: "Model", serial: "Serial #", repairCost: "Repair Cost",
    limit: "Limit of Insurance", itemized: "Itemized Repair Estimate", description: "Description", partNo: "Part #", qty: "Qty",
    price: "Price", lineTotal: "Total", bettermentPct: "Betterment", hours: "Hours", labour: "Labour", misc: "Misc.",
    labourRate: "Labour is billed at", perHour: "per hour", bettermentOnParts: "Betterment on parts", notes: "Notes",
    acvWorksheet: "Actual Cash Value Worksheet", decliningBalance: "Declining-balance calculation", component: "Component",
    annualRate: "Annual rate", retained: "Retained value", totalBeforeRounding: "Total before rounding", age: "Age",
    years: "years", totalDepreciation: "Total depreciation", roundedNote: "The final Actual Cash Value is rounded to the nearest 100.",
    acvMethod: "Each component's replacement cost is multiplied by (1 minus its annual depreciation rate) raised to the power of the unit's age in years.",
    valuationBasis: "Valuation basis", rateSupport: "Depreciation rate support", inspectionPhotographs: "Inspection Photographs",
    comparableSales: "Comparable Sales", askingPrice: "Asking Price",
    estimateNote: "* Quantity, hours, price or labour rate estimated by the software; not yet confirmed by the appraiser.",
    shopSuppliesOfLabour: "of labour",
    inspectionNone: "Unit Not Inspected", notInspected: "Not inspected (reported stolen)", reportedStolen: "Reported Stolen", notApplicable: "Not applicable",
    inspectionRow: "Inspection", conditionBefore: "Condition Before the Loss", preLossPhotographs: "Pre-Loss Photographs Supplied",
    notInspectedText: "This unit was reported stolen and was not inspected. Its details come from the photographs, documents and information supplied.",
    photosSupplied: "{n} supplied, taken before the loss; none were taken at an inspection",
    stolenDamage: "Reported stolen. No damage was inspected.", stolenRepair: "No repair estimate: the unit was reported stolen and was not inspected.",
  },
  fr: {
    title: "Rapport d'évaluation de récupération", report: "Rapport", reportSummary: "Sommaire du rapport", assignment: "Mandat",
    opinion: "Notre opinion – cause du sinistre", type: "Type", comments: "Commentaires", followUp: "Suivi", nextReport: "Prochain rapport",
    units: "Unités évaluées", unit: "Unité", status: "Statut", value: "Valeur", reserve: "Réserve recommandée", salvage: "Valeur de récupération",
    total: "Total", lessDeductible: "moins la franchise", unitDetails: "Détails de l'unité", inspection: "Notre inspection", damage: "Dommages",
    repairEstimate: "Estimation des réparations", valuation: "Évaluation", acv: "Valeur au jour du sinistre", replacement: "Coût de remplacement",
    ourOpinion: "Notre opinion", references: "Références", repairable: "Réparable", yes: "Oui", no: "Non", tbd: "À déterminer",
    marketAnalysis: "Analyse du marché", photographs: "Photographies", definitions: "Définitions", limitations: "Conditions limitatives",
    certification: "Attestation de l'évaluateur", cv: "Profil de l'évaluateur", appendices: "Annexes", appendix: "Annexe",
    pages: "pages", page: "page", signed: "Signé", date: "Date", notEstablished: "Non établi", preparedFor: "Préparé pour",
    confidence: "Niveau de confiance", High: "Élevé", Medium: "Moyen", Low: "Faible",
    softwareEstimateNote: "Estimation du logiciel — confiance faible. À vérifier avant de s'y fier.", limitedEvidenceNote: "Fondé sur moins de trois comparables — confiance faible.",
    preparedBy: "Préparé par", claim: "Sinistre", file: "Notre dossier", reportDate: "Date du rapport", lossDate: "Date du sinistre", units_count: "unités",
    seeAppendix: "Voir l'annexe", photo: "Photo", noPhotos: "Aucune photographie fournie", vehicle: "Véhicule",
    coverEyebrow: "Évaluation de récupération", claimNo: "N° de sinistre", location: "Emplacement", appraiserLabel: "Évaluateur",
    coverConfidential: "Confidentiel — réservé au client désigné",
    reportDetails: "Détails du rapport", telephone: "Téléphone", email: "Courriel", inspectionDate: "Date de l'inspection",
    unitSchedule: "Liste des unités", year: "Année", make: "Marque", model: "Modèle", serial: "N° de série", repairCost: "Coût de réparation",
    limit: "Limite d'assurance", itemized: "Estimation détaillée des réparations", description: "Description", partNo: "N° de pièce", qty: "Qté",
    price: "Prix", lineTotal: "Total", bettermentPct: "Plus-value", hours: "Heures", labour: "Main-d'œuvre", misc: "Divers",
    labourRate: "Main-d'œuvre facturée à", perHour: "l'heure", bettermentOnParts: "Plus-value sur les pièces", notes: "Notes",
    acvWorksheet: "Calcul de la valeur au jour du sinistre", decliningBalance: "Calcul de l'amortissement dégressif", component: "Composant",
    annualRate: "Taux annuel", retained: "Valeur résiduelle", totalBeforeRounding: "Total avant arrondi", age: "Âge",
    years: "ans", totalDepreciation: "Amortissement total", roundedNote: "La valeur au jour du sinistre finale est arrondie à la centaine près.",
    acvMethod: "Le coût de remplacement de chaque composant est multiplié par (1 moins son taux d'amortissement annuel) élevé à la puissance de l'âge de l'unité en années.",
    valuationBasis: "Base d'évaluation", rateSupport: "Justification des taux d'amortissement", inspectionPhotographs: "Photographies d'inspection",
    comparableSales: "Ventes comparables", askingPrice: "Prix demandé",
    estimateNote: "* Quantité, heures, prix ou taux de main-d'œuvre estimés par le logiciel; pas encore confirmés par l'évaluateur.",
    shopSuppliesOfLabour: "de la main-d'œuvre",
    inspectionNone: "Unité non inspectée", notInspected: "Non inspectée (déclarée volée)", reportedStolen: "Déclarée volée", notApplicable: "Sans objet",
    inspectionRow: "Inspection", conditionBefore: "État avant le sinistre", preLossPhotographs: "Photographies fournies, prises avant le sinistre",
    notInspectedText: "Cette unité a été déclarée volée et n'a pas été inspectée. Ses détails proviennent des photographies, des documents et des renseignements fournis.",
    photosSupplied: "{n} fournies, prises avant le sinistre; aucune n'a été prise lors d'une inspection",
    stolenDamage: "Déclarée volée. Aucun dommage n'a été inspecté.", stolenRepair: "Aucune estimation des réparations : l'unité a été déclarée volée et n'a pas été inspectée.",
  },
  es: {
    title: "Informe de tasación de salvamento", report: "Informe", reportSummary: "Resumen del informe", assignment: "Encargo",
    opinion: "Nuestra opinión – causa de la pérdida", type: "Tipo", comments: "Comentarios", followUp: "Seguimiento", nextReport: "Próximo informe",
    units: "Unidades tasadas", unit: "Unidad", status: "Estado", value: "Valor", reserve: "Reserva recomendada", salvage: "Valor de salvamento",
    total: "Total", lessDeductible: "menos el deducible", unitDetails: "Detalles de la unidad", inspection: "Nuestra inspección", damage: "Daños",
    repairEstimate: "Estimación de reparación", valuation: "Valoración", acv: "Valor real en efectivo", replacement: "Costo de reposición",
    ourOpinion: "Nuestra opinión", references: "Referencias", repairable: "Reparable", yes: "Sí", no: "No", tbd: "Por determinar",
    marketAnalysis: "Análisis de mercado", photographs: "Fotografías", definitions: "Definiciones", limitations: "Condiciones limitantes",
    certification: "Certificación del tasador", cv: "Perfil del tasador", appendices: "Anexos", appendix: "Anexo",
    pages: "páginas", page: "página", signed: "Firmado", date: "Fecha", notEstablished: "No establecido", preparedFor: "Preparado para",
    confidence: "Nivel de confianza", High: "Alto", Medium: "Medio", Low: "Bajo",
    softwareEstimateNote: "Estimación del software — confianza baja. Verifíquela antes de confiar en ella.", limitedEvidenceNote: "Basado en menos de tres comparables — confianza baja.",
    preparedBy: "Preparado por", claim: "Reclamación", file: "Nuestro expediente", reportDate: "Fecha del informe", lossDate: "Fecha de la pérdida", units_count: "unidades",
    seeAppendix: "Ver el anexo", photo: "Foto", noPhotos: "No se aportaron fotografías", vehicle: "Vehículo",
    coverEyebrow: "Valoración de salvamento", claimNo: "N.º de reclamación", location: "Ubicación", appraiserLabel: "Tasador",
    coverConfidential: "Confidencial — solo para el cliente nombrado",
    reportDetails: "Datos del informe", telephone: "Teléfono", email: "Correo electrónico", inspectionDate: "Fecha de inspección",
    unitSchedule: "Lista de unidades", year: "Año", make: "Marca", model: "Modelo", serial: "N.º de serie", repairCost: "Costo de reparación",
    limit: "Límite del seguro", itemized: "Estimación detallada de reparación", description: "Descripción", partNo: "N.º de pieza", qty: "Cant.",
    price: "Precio", lineTotal: "Total", bettermentPct: "Mejora", hours: "Horas", labour: "Mano de obra", misc: "Varios",
    labourRate: "Mano de obra facturada a", perHour: "por hora", bettermentOnParts: "Mejora sobre las piezas", notes: "Notas",
    acvWorksheet: "Cálculo del valor real en efectivo", decliningBalance: "Cálculo de saldo decreciente", component: "Componente",
    annualRate: "Tasa anual", retained: "Valor retenido", totalBeforeRounding: "Total antes de redondear", age: "Antigüedad",
    years: "años", totalDepreciation: "Depreciación total", roundedNote: "El valor real en efectivo final se redondea a la centena más cercana.",
    acvMethod: "El costo de reposición de cada componente se multiplica por (1 menos su tasa de depreciación anual) elevado a la antigüedad de la unidad en años.",
    valuationBasis: "Base de valoración", rateSupport: "Justificación de las tasas de depreciación", inspectionPhotographs: "Fotografías de inspección",
    comparableSales: "Ventas comparables", askingPrice: "Precio solicitado",
    estimateNote: "* Cantidad, horas, precio o tarifa de mano de obra estimados por el software; aún no confirmados por el tasador.",
    shopSuppliesOfLabour: "de la mano de obra",
    inspectionNone: "Unidad no inspeccionada", notInspected: "No inspeccionada (declarada robada)", reportedStolen: "Declarada robada", notApplicable: "No aplicable",
    inspectionRow: "Inspección", conditionBefore: "Estado antes de la pérdida", preLossPhotographs: "Fotografías aportadas, tomadas antes de la pérdida",
    notInspectedText: "Esta unidad fue declarada robada y no se inspeccionó. Sus datos provienen de las fotografías, los documentos y la información aportados.",
    photosSupplied: "{n} aportadas, tomadas antes de la pérdida; ninguna se tomó en una inspección",
    stolenDamage: "Declarada robada. No se inspeccionó ningún daño.", stolenRepair: "Sin estimación de reparación: la unidad fue declarada robada y no se inspeccionó.",
  },
};

const NUMBER_WORDS = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];

const text = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "string") return value.trim();
  return "";
};
const first = (...values: unknown[]): string => values.map(text).find(Boolean) || "";
const object = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});
const list = (value: unknown): any[] => (Array.isArray(value) ? value : []);
/** A money value typed as a number or as text such as "$105,000.00"; null when it holds no amount. */
export const money = (value: unknown): number | null => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const cleaned = text(value).replace(/(?:CAD|USD|EUR|GBP|CA\$|US\$|[$€£,\s])/gi, "");
  if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(cleaned)) return null;
  const amount = Number(cleaned);
  return Number.isFinite(amount) ? amount : null;
};
const sum = (values: (number | null)[]): number | null => (values.some((v) => v !== null) ? values.reduce<number>((total, v) => total + (v ?? 0), 0) : null);
const dateText = (value: unknown, lang: Lang): string => {
  const raw = text(value instanceof Date ? value.toISOString() : value);
  if (!raw) return "";
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T12:00:00Z` : raw);
  return Number.isNaN(date.getTime()) ? raw
    : date.toLocaleDateString(lang === "fr" ? "fr-CA" : lang === "es" ? "es" : "en-CA", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
};

/** Every unit of a report, each merged over the report's claim-level fields. */
export function salvageReportUnits(report: Json): Json[] {
  const claimLevel = { ...report };
  for (const key of SALVAGE_UNIT_FIELDS) delete claimLevel[key];
  delete claimLevel.additional_units;
  return [report, ...list(report.additional_units).filter((unit) => unit && typeof unit === "object")]
    .map((unit, index) => (index === 0 ? report : { ...claimLevel, ...unit }));
}

/** Cover photos: those the appraiser chose first, then the report's own order, three at most. */
export function salvageCoverIndexes(unit: any): number[] {
  const imageUrls: string[] = Array.isArray(unit?.imageUrls) ? unit.imageUrls : [];
  const preferred: number[] = Array.isArray(unit?.cover_image_urls)
    ? unit.cover_image_urls.map((url: string) => imageUrls.indexOf(url)).filter((index: number) => index >= 0)
    : [];
  return [...new Set([...preferred, ...imageUrls.map((_url, index) => index)])].slice(0, 3);
}

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
/** A percentage from 0 to 100, or null. */
const percentOf = (value: unknown): number | null => { const rate = money(value); return rate !== null && rate >= 0 && rate <= 100 ? rate : null; };
// Up to three decimals: Quebec's combined repair tax is 14.975%.
const percentText = (rate: number) => `${Number.isInteger(rate) ? rate : String(Number(rate.toFixed(3)))}%`;

/**
 * The declining-balance worksheet: each component's replacement cost times
 * (1 - annual rate) to the power of the unit's age, totalled and rounded to
 * the nearest 100 (owner's sample, file 95229). Null without components.
 */
export function buildSalvageAcvWorksheet(raw: unknown): AcvWorksheetView | null {
  const sheet = object(raw);
  const components = list(sheet.components)
    .map((c: any) => ({ name: text(c?.name), replacementCost: money(c?.replacement_cost), rate: money(c?.annual_rate) }))
    .filter((c) => c.name || c.replacementCost !== null);
  if (!components.length) return null;
  const age = money(sheet.age_years);
  const rows = components.map((c) => ({
    name: c.name || "—",
    replacementCost: c.replacementCost,
    rateText: c.rate === null ? "—" : percentText(c.rate),
    retained: c.replacementCost !== null && c.rate !== null && age !== null ? round2(c.replacementCost * (1 - c.rate / 100) ** age) : null,
  }));
  const totalReplacementCost = sum(rows.map((r) => r.replacementCost));
  const totalRetained = rows.every((r) => r.retained !== null) ? round2(sum(rows.map((r) => r.retained)) ?? 0) : null;
  return {
    ageYears: age, rows, totalReplacementCost, totalRetained,
    depreciation: totalRetained !== null && totalReplacementCost !== null ? round2(totalReplacementCost - totalRetained) : null,
    roundedValue: totalRetained === null ? null : Math.round(totalRetained / 100) * 100,
    basisNotes: text(sheet.basis_notes), rateSupport: text(sheet.rate_support),
  };
}

/**
 * The itemized repair estimate (owner's samples, files 95141 and 95596):
 * researched units list the assessment's parts, labour and charges; others
 * the parts and labour typed in the preview. Betterment applies the unit's
 * rate to each part. Null when the unit has no lines.
 */
function buildItemized(unit: Json, researched: boolean, repairs: Json, bettermentRate: number | null, L: Record<string, string>): ItemizedView | null {
  // A line whose labour rate is the software's estimate is marked too (2026-12-12).
  const estimated = (line: any) => line?.estimate === "software" || line?.rateEstimated === true;
  const parts = (researched
    ? list(repairs.parts).map((p: any) => ({ description: text(p.description), partNumber: first(p.partNumber, p.part_number, p.sku), quantity: money(p.quantity), price: money(p.unitPrice), total: money(p.total), estimate: estimated(p) }))
    : list(unit.repair_items).map((p: any) => {
      // An unpriced line ("Bearings - unpriced") prints no total, as the company's sheet does, not $0.00.
      const price = money(p.unit_price), total = money(p.line_total);
      return { description: text(p.name), partNumber: first(p.sku, p.part_number), quantity: money(p.quantity), price, total: price === null && total === 0 ? null : total, estimate: estimated(p) };
    }))
    .filter((p) => p.description || p.total);
  const labour = (researched
    ? list(repairs.labour).map((l: any) => ({ description: text(l.description), hours: money(l.hours), rate: money(l.rate), total: money(l.total), estimate: estimated(l) }))
    : list(unit.labour_breakdown).map((l: any) => ({ description: text(l.task), hours: money(l.hours), rate: money(l.rate_per_hour), total: money(l.line_total), estimate: estimated(l) })))
    .filter((l) => l.description || l.total);
  const charges = (researched ? list(repairs.charges).map((c: any) => ({ description: text(c.description), amount: money(c.amount) })) : [])
    .filter((c) => c.description || c.amount);
  if (!parts.length && !labour.length && !charges.length) return null;
  const blank = { partNumber: "", quantity: "", price: null, total: null, betterment: null, hours: "", labour: null, misc: null, estimate: false };
  // A software estimate the appraiser has not yet edited or checked is marked "*" (owner, 2026-12-05).
  const described = (description: string, estimate: boolean) => `${description || "—"}${estimate ? " *" : ""}`;
  const lines: ItemizedLine[] = [
    ...parts.map((p) => ({ ...blank, description: described(p.description, p.estimate), estimate: p.estimate, partNumber: p.partNumber, quantity: p.quantity === null ? "" : String(p.quantity),
      price: p.price, total: p.total, betterment: bettermentRate !== null && p.total !== null ? round2(p.total * bettermentRate / 100) : null })),
    ...labour.map((l) => ({ ...blank, description: described(l.description, l.estimate), estimate: l.estimate, hours: l.hours === null ? "" : String(l.hours), labour: l.total })),
    ...charges.map((c) => ({ ...blank, description: c.description || "—", misc: c.amount })),
  ].map((line, index) => ({ ...line, number: index + 1 }));
  const rates = [...new Set(labour.map((l) => l.rate).filter((rate): rate is number => rate !== null && rate > 0))];
  return {
    lines,
    showPartNumber: lines.some((line) => line.partNumber),
    showBetterment: bettermentRate !== null && parts.length > 0,
    showLabour: labour.length > 0,
    showMisc: charges.length > 0,
    bettermentRateText: bettermentRate === null ? "" : percentText(bettermentRate),
    labourRate: rates.length === 1 ? rates[0] : null,
    estimateNote: lines.some((line) => line.estimate) ? L.estimateNote : "",
  };
}

function repairableOf(value: unknown): "yes" | "no" | "tbd" {
  const v = text(value).toLowerCase();
  return v === "yes" || v === "true" ? "yes" : v === "no" || v === "false" ? "no" : "tbd";
}

function buildUnit(unit: Json, index: number, lang: Lang, L: Record<string, string>, appendixLetter: (id: unknown) => string): UnitView {
  if (index > 0) unit = refreshReviewedSalvageUnitIdentity(unit);
  const market = buildSalvageMarketView(unit, lang);
  const assessment = object(unit.assessment);
  const researched = market.canonical;
  const repairable = repairableOf(unit.is_repairable);
  const notInspected = salvageNotInspected(unit.inspection_status);
  const name = market.subjectName || [unit.year, unit.make, unit.item_model].map(text).filter(Boolean).join(" ");
  // "To Be Determined" says nothing a stolen unit's status does not.
  const status = notInspected ? first(text(unit.loss_status) === "To Be Determined" ? "" : unit.loss_status, L.reportedStolen) : first(unit.loss_status,
    repairable === "yes" ? "Repairable" : repairable === "no" ? "Constructive Total Loss" : "To Be Determined");

  const detailsRows: Row[] = [
    { label: "Type", value: first(unit.item_type) },
    { label: "Year", value: first(unit.year) },
    { label: "Make", value: first(unit.make) },
    { label: "Model", value: first(unit.item_model) },
    { label: "VIN / Serial", value: first(unit.vin) },
    { label: "Licence Plate", value: first(unit.licence_plate) },
    { label: "Limit of Insurance", value: first(unit.limit_of_insurance) },
    { label: "Coverage", value: first(unit.coverage) },
    { label: "Deductible", value: first(unit.deductible) },
  ].map((row) => ({ ...row, value: row.value || "N/A" }));
  const photoCount = list(unit.imageUrls).length;
  const inspectionRows: Row[] = [
    ...(notInspected ? [{ label: L.inspectionRow, value: L.notInspectedText }] : []),
    { label: notInspected ? L.conditionBefore : "Condition", value: first(unit.item_condition, L.notEstablished) },
    { label: "Hour / Kilometre Reading", value: first(unit.hours, market.groups.flatMap((g) => g.rows).find((r) => r.label === "Odometer")?.client, "Unable to confirm") },
    { label: "Pre-Existing Damage", value: first(unit.pre_existing_damage, "None reported") },
    { label: notInspected ? L.photographs : "Photos of Unit & Damage", value: !photoCount ? L.noPhotos
      : notInspected ? L.photosSupplied.replace("{n}", String(photoCount)) : `${photoCount} included in this report` },
    { label: L.comments, value: first(unit.inspection_comments) },
  ].filter((row) => row.value);
  const damageRows: Row[] = [
    { label: "Description of Damage", value: first(unit.damage_description, notInspected ? L.stolenDamage : L.notEstablished) },
    { label: "Repair Facility", value: first(unit.repair_facility) },
    { label: L.comments, value: first(unit.damage_comments, unit.repair_facility_comments) },
  ].filter((row) => row.value);

  // Repair estimate summary, as the company's form prints it. Parts and labour
  // come from the assessment (or an older report's estimate); betterment, shop
  // supplies, miscellaneous and taxes from the appraiser's own entries.
  const repairs = object(assessment.repairs);
  const legacy = object(unit.repair_estimate);
  const summary = object(unit.repair_summary);
  // A unit without research uses the totals the appraiser typed, else an older
  // report's own estimate (which also kept shop supplies, taxes and betterment).
  const typed = (key: string, legacyKey: string) => money(summary[key]) ?? (researched ? null : money(legacy[legacyKey]));
  const parts = researched ? sum(list(repairs.parts).map((p: any) => money(p.total))) : money(summary.parts) ?? money(legacy.parts_subtotal ?? legacy.parts);
  const labour = researched ? sum(list(repairs.labour).map((l: any) => money(l.total))) : money(summary.labour) ?? money(legacy.labour_total ?? legacy.labour);
  const charges = researched ? sum(list(repairs.charges).map((c: any) => money(c.amount))) : null;
  // A betterment rate applies to each itemized part; a betterment amount the
  // appraiser typed still wins.
  const rate = money(unit.betterment_rate);
  const bettermentRate = rate !== null && rate >= 0 && rate <= 100 ? rate : null;
  const itemized = buildItemized(unit, researched, repairs, bettermentRate, L);
  const lineBetterment = itemized?.showBetterment ? sum(itemized.lines.map((line) => line.betterment)) : null;
  const betterment = money(summary.betterment) ?? lineBetterment ?? typed("betterment", "less_betterment");
  // Shop supplies and taxes the appraiser did not type come from the unit's rates
  // (owner, 2026-12-05): shop supplies as a share of labour, taxes on the repair
  // (the tax rate is drafted from the province). A typed amount always wins.
  const shopRate = percentOf(unit.shop_supplies_rate), taxRate = percentOf(unit.tax_rate);
  // An older report stores a blank amount as 0 (salvageReportData.ts), so there a zero gives way to a rate.
  const typedUnlessRate = (key: string, rate: number | null) => {
    const amount = typed(key, key);
    return amount === 0 && rate !== null && money(summary[key]) === null ? null : amount;
  };
  const typedShop = typedUnlessRate("shop_supplies", shopRate);
  const shop = typedShop ?? (shopRate !== null && labour !== null ? round2(labour * shopRate / 100) : null);
  const misc = sum([typed("miscellaneous", "miscellaneous"), charges]);
  const typedTaxes = typedUnlessRate("taxes", taxRate);
  const taxable = sum([parts, betterment === null ? null : -Math.abs(betterment), labour, shop, misc]);
  const taxes = typedTaxes ?? (taxRate !== null && taxable !== null ? round2(Math.max(0, taxable) * taxRate / 100) : null);
  const repairTotal = sum([parts, betterment === null ? null : -Math.abs(betterment), labour, shop, misc, taxes]);
  const incompleteRepair = researched && repairs.status !== "complete";
  const appendix = appendixLetter(unit.repair_estimate_appendix);
  // A stolen unit has no repair estimate unless the appraiser entered one.
  const noRepairEstimate = notInspected && repairTotal === null && !itemized;
  const repairLines = noRepairEstimate ? [{ label: L.repairEstimate, amount: null, text: L.notApplicable }] : [
    { label: "Parts", amount: parts },
    { label: "Less Betterment", amount: betterment === null ? null : Math.abs(betterment), kind: "minus" as const },
    { label: "Labour", amount: labour },
    { label: typedShop === null && shop !== null ? `Shop Supplies (${percentText(shopRate!)} ${L.shopSuppliesOfLabour})` : "Shop Supplies", amount: shop },
    { label: "Miscellaneous", amount: misc },
    { label: typedTaxes === null && taxes !== null ? `Taxes (${percentText(taxRate!)})` : "Taxes", amount: taxes },
    { label: incompleteRepair ? "KNOWN SUBTOTAL" : L.total.toUpperCase(), amount: repairTotal, kind: "total" as const },
  ].map((line) => (line.amount === null ? { ...line, text: "—" } : line));
  const repairNote = noRepairEstimate && !appendix ? L.stolenRepair : [
    appendix ? `${L.seeAppendix} ${appendix} for the complete repair estimate.` : "",
    incompleteRepair && !noRepairEstimate ? "Known amounts only; the complete repair estimate is not established." : "",
  ].filter(Boolean).join(" ");

  const valueBasis = text(unit.value_basis).toLowerCase().startsWith("rep") ? "replacement" : "acv";
  const preLoss = money(object(object(assessment.valuations).preLoss).amount);
  // Only the legacy root normaliser used 0 for a missing value. Additional
  // units retain presence/null/zero, so an appraiser's zero or cleared value
  // must never be replaced with a prior researched amount.
  const entered = (value: unknown) => { const amount = money(value); return amount !== null && amount > 0 ? amount : null; };
  const explicitAmount = (key: string, fallback: number | null) => index > 0 && Object.prototype.hasOwnProperty.call(unit, key)
    ? money(unit[key]) : entered(unit[key]) ?? fallback;
  // The worksheet stands in only where no value was entered or researched.
  const acvWorksheet = buildSalvageAcvWorksheet(unit.acv_worksheet);
  const acvAmount = explicitAmount("actual_cash_value", preLoss) ?? acvWorksheet?.roundedValue ?? null;
  const replacementAmount = explicitAmount("replacement_cost", null) ?? acvWorksheet?.totalReplacementCost ?? null;
  const valueAmount = valueBasis === "replacement" ? replacementAmount : acvAmount;
  const otherAmount = valueBasis === "replacement" ? acvAmount : replacementAmount;
  const valueNote = valueAmount === null ? L.notEstablished : "";
  // A value taken from the research (nothing typed) says when it is an estimate.
  const estimateNote = (status: unknown) => status === "software_estimate" ? L.softwareEstimateNote : status === "limited_evidence" ? L.limitedEvidenceNote : "";
  const researchedStatus = (key: "preLoss" | "asIs") => object(object(assessment.valuations)[key]).status;
  // The first unit's actual_cash_value is projected from the assessment by
  // normalizeSalvageReportData. Additional units can have a separately typed ACV.
  const acvEstimateNote = preLoss !== null && acvAmount === preLoss && (index === 0 || !Object.prototype.hasOwnProperty.call(unit, "actual_cash_value"))
    ? estimateNote(researchedStatus("preLoss")) : "";
  const rating = object(assessment.confidence);
  const confidence = researched && ["High", "Medium", "Low"].includes(rating.level) ? {
    level: L[rating.level],
    reasons: list(rating.reasons).map((reason) => localizedSalvageSystemMessage(reason, lang)).filter(Boolean).join(" "),
  } : null;
  const sources = [...new Set(market.comparables.map((c) => c.source).filter(Boolean))];
  const references = first(unit.replacement_cost_references,
    sources.length ? `Comparable market evidence: ${sources.join(", ")} (see the market analysis for this unit).` : "");
  // The appraiser's reserve has its own field: for researched reports the
  // normaliser blanks recommended_reserve on purpose (an old AI figure is not a
  // reserve). Older reports keep printing their stored reserve; 0 there means
  // it was never entered.
  const reserve = money(unit.appraiser_reserve) ?? entered(unit.recommended_reserve);
  // A stolen unit has no salvage value of its own; its assessment holds one only
  // where the appraiser entered it (salvageAssessment.ts).
  const salvage = money(unit.salvage_value) ?? (notInspected && researchedStatus("asIs") !== "appraiser_override" ? null
    : money(object(object(assessment.valuations).asIs).amount));
  const salvageEstimateNote = salvage !== null && money(unit.salvage_value) === null ? estimateNote(researchedStatus("asIs")) : "";
  const unitLabel = first(unit.unit_label, text(unit.item_type) ? `${unit.item_type}` : "");

  return {
    number: index + 1,
    anchor: `salvage-unit-${index + 1}`,
    heading: `${L.unit} ${index + 1}${unitLabel ? ` — ${unitLabel}` : ""}`,
    // The vehicle name prints under the label only when it adds something.
    label: unitLabel, name: name.toLowerCase().replace(/\s+/g, " ") === unitLabel.toLowerCase().replace(/\s+/g, " ") ? "" : name, status, detailsRows, inspectionRows, damageRows, repairable, repairLines, repairNote,
    repairableText: notInspected && repairable === "tbd" ? L.notApplicable : "", notInspected,
    inspectionHeading: notInspected ? L.inspectionNone : L.inspection,
    photoPageHeading: notInspected ? L.preLossPhotographs
      : [L.inspectionPhotographs, dateText(unit.inspection_date, lang)].filter(Boolean).join(" / "),
    valueBasis, valueAmount, valueNote, valueEstimateNote: valueBasis === "acv" ? acvEstimateNote : "", confidence, references,
    reserve, reserveText: reserve === null ? L.notEstablished : "",
    salvage, salvageText: salvage === null ? first(unit.salvage_value, notInspected ? L.notApplicable : "N/A") : "", salvageEstimateNote,
    market, researched, photoCount,
    otherValue: otherAmount !== null && otherAmount > 0 ? { label: valueBasis === "replacement" ? L.acv : L.replacement, amount: otherAmount,
      ...(valueBasis === "replacement" && acvEstimateNote ? { estimateNote: acvEstimateNote } : {}) } : null,
    itemized,
    repairNotes: first(unit.repair_notes),
    acvWorksheet,
    photoCaptions: list(unit.photo_captions).map(text),
    photoHeader: [first(unit.file_number), first(unit.insured_name), name || unitLabel].filter(Boolean).join(" · "),
    schedule: {
      year: first(unit.year), make: first(unit.make), model: first(unit.item_model), serial: first(unit.vin, unit.serial_number),
      limit: first(unit.limit_of_insurance), repairCost: repairTotal, replacementCost: replacementAmount, acv: acvAmount,
    },
  };
}

/** "Unit 2", "Units 1 and 2", "Units 1, 2 and 4". */
function unitList(units: { number: number }[]): string {
  const numbers = units.map((unit) => String(unit.number));
  return numbers.length === 1 ? `Unit ${numbers[0]}` : `Units ${numbers.slice(0, -1).join(", ")} and ${numbers[numbers.length - 1]}`;
}

export function buildSalvageAppraisalView(report: Json, lang: Lang = "en"): SalvageAppraisalView {
  const L = LABELS[lang] || LABELS.en;
  const currency = salvageReportCurrency(report);

  // Appendices in upload order, lettered A, B, C ...
  const appendices: AppendixView[] = list(report.appendices)
    .filter((a: any) => a && text(a.url) && (a.kind === "pdf" || a.kind === "image"))
    .map((a: any, index) => {
      const letter = String.fromCharCode(65 + index);
      const pageCount = a.kind === "image" ? 1 : Math.max(1, Math.floor(Number(a.pageCount) || 1));
      return { id: text(a.id) || letter, letter, anchor: `salvage-appendix-${letter.toLowerCase()}`, title: first(a.title, `${L.appendix} ${letter}`),
        kind: a.kind, url: text(a.url), pageCount, note: first(a.note) };
    });
  const appendixLetter = (id: unknown) => appendices.find((a) => a.id === text(id))?.letter || "";

  const units = salvageReportUnits(report).map((unit, index) => buildUnit(unit, index, lang, L, appendixLetter));
  const totals = {
    value: sum(units.map((u) => u.valueAmount)),
    reserve: sum(units.map((u) => u.reserve)),
    salvage: sum(units.map((u) => u.salvage)),
  };
  const reportNumber = Math.max(1, Math.floor(Number(report.report_number) || 1));
  const profile = object(report.appraiser_profile);
  const appraiser = {
    name: first(profile.name, report.appraiser_name),
    designation: first(profile.designation),
    title: first(profile.title, "Appraiser"),
    phone: first(profile.phone, report.appraiser_phone),
    email: first(profile.email, report.appraiser_email),
    company: SALVAGE_REPORT_BRAND.name,
  };

  // The front sheet's first block, as the company's reports open (owner's
  // samples, 2026-12-05): the report's number, who appraised and how to reach
  // them, and when the inspection took place.
  const stolen = units.filter((u) => u.notInspected), inspected = units.filter((u) => !u.notInspected);
  const inspectionDate = inspected.length ? dateText(report.inspection_date, lang) : L.notInspected;
  const reportRows: Row[] = [
    { label: L.report, value: NUMBER_WORDS[reportNumber] || String(reportNumber) },
    { label: L.appraiserLabel, value: [appraiser.name, appraiser.designation].filter(Boolean).join(", ") },
    { label: L.telephone, value: appraiser.phone },
    { label: L.email, value: appraiser.email },
    { label: L.inspectionDate, value: inspectionDate },
    // The follow-up sits here rather than in its own block, so the summary and
    // signature fit on the front sheet (owner sample 95596, 2026-12-05).
    { label: L.nextReport, value: first(report.follow_up, report.next_report_due ? dateText(report.next_report_due, lang) : "", "Upon Request") },
  ].filter((row) => row.value);
  const schedule = units.length > 1 ? {
    totals: {
      repairCost: sum(units.map((u) => u.schedule.repairCost)),
      replacementCost: sum(units.map((u) => u.schedule.replacementCost)),
      acv: sum(units.map((u) => u.schedule.acv)),
    },
  } : null;

  const assignmentRows: Row[] = [
    { label: "Insurer", value: first(report.company_name) },
    { label: "Address", value: first(report.company_address) },
    { label: "Date Received", value: dateText(report.date_received, lang) },
    { label: "File / Claim Number", value: first(report.claim_number) },
    { label: "Name of Adjuster", value: first(report.adjuster_name) },
    { label: "Name of Insured", value: first(report.insured_name) },
    { label: "Policy Number", value: first(report.policy_number) },
    { label: "Date of Loss", value: dateText(report.date_of_loss, lang) },
    { label: "Reported Type of Loss", value: first(report.reported_loss_type) },
    { label: "Our File Number", value: first(report.file_number) },
    { label: "Report Date", value: dateText(report.report_date, lang) },
  ].map((row) => ({ ...row, value: row.value || "N/A" }));

  const totalValueLabel = units.every((u) => u.valueBasis === "replacement") ? L.replacement
    : units.every((u) => u.valueBasis === "acv") ? L.acv : L.value;
  const figures = [
    { label: L.reserve, amount: totals.reserve, note: L.lessDeductible, accent: true },
    { label: totalValueLabel, amount: totals.value },
    { label: L.salvage, amount: totals.salvage, ...(!inspected.length && totals.salvage === null ? { text: L.notApplicable } : {}) },
    { label: L.units, amount: null, count: units.length, note: (units.every((u) => u.notInspected) ? [...new Set(units.map((u) => u.status))] : units.map((u) => u.status)).join(" · ") },
  ];

  const definitions: Row[] = [
    { label: "Actual Cash Value", value: "The value of the property immediately before the loss: what a willing buyer would pay a willing seller for property of the same kind, age and condition, neither being under pressure to act." },
    { label: "Replacement Cost", value: "The cost, on the report date, to replace the property with new property of like kind and quality, without deduction for depreciation." },
    { label: "Constructive Total Loss", value: "A loss where the cost to repair, together with the related costs, would exceed the property's actual cash value less its salvage value, so that repair is not economical." },
    { label: "Salvage Value", value: "The amount the damaged property is expected to bring when sold as is, where is, on the report date, before selling costs unless stated." },
    { label: "Recommended Reserve", value: "The appraiser's estimate of the amount to set aside for the loss, before the deductible is applied." },
    { label: "Betterment", value: "The part of a repair that leaves the property in better condition than it was in before the loss." },
  ];
  const certification = [
    "The statements of fact in this report are true and correct to the best of my knowledge and belief.",
    "The analyses, opinions and conclusions are limited only by the limiting conditions stated in this report, and are my own impartial and unbiased professional opinions.",
    "I have no present or prospective interest in the property appraised and no personal interest in the parties involved.",
    "My engagement and compensation do not depend on the values reported, on any agreed result, or on any later event in the claim.",
    // What the appraiser signs about the inspection must be true of every unit
    // (owner 2026-12-23: two stolen Kubotas were certified as inspected).
    !stolen.length ? "The inspection described in this report was carried out by me or under my direction, and no one other than those named provided significant assistance."
      : [
        inspected.length ? `The inspection of ${unitList(inspected)} described in this report was carried out by me or under my direction.` : "",
        `I did not inspect ${inspected.length ? unitList(stolen) : units.length > 1 ? "the units described in this report" : "the property described in this report"}, which ${stolen.length > 1 ? "were" : "was"} reported stolen; my opinions on ${stolen.length > 1 ? "them" : "it"} rely on the photographs, documents and information supplied to me.`,
        "No one other than those named provided significant assistance.",
      ].filter(Boolean).join(" "),
  ];
  const marketLimitations = units.flatMap((u) => u.market.notes.general);
  const limitations = [...new Set([
    "This report is prepared for the insurer named in the assignment and for the claim identified; it is not to be used for any other purpose or by any other party without our written consent.",
    `Values are in ${salvageCurrencyName(currency)}, exclude taxes unless stated, and apply on the report date. Market conditions change.`,
    ...(inspected.length ? [`The inspection${stolen.length ? ` of ${unitList(inspected)}` : ""} was visual. It is not a mechanical, structural, title or lien inspection; damage hidden from view or found on teardown may change the repair estimate and the opinions in this report.`] : []),
    ...(stolen.length ? [`${inspected.length ? unitList(stolen) : units.length > 1 ? "The units" : "The property"} ${stolen.length > 1 ? "were" : "was"} not inspected because ${stolen.length > 1 ? "they were" : "it was"} reported stolen. The identity, equipment, usage and condition stated are those before the loss, taken from the photographs, documents and information supplied, and were not verified by an inspection. This report is not a mechanical, structural, title or lien inspection. If ${stolen.length > 1 ? "a unit" : "it"} is recovered, an inspection may change the opinions in this report.`] : []),
    "Information supplied by the insured, the insurer, repair facilities and dealers is assumed to be accurate.",
    ...marketLimitations,
  ])];

  const coverLines = units.map((u) => [u.label, u.name].filter(Boolean).join(" — "));
  // The cover's red panel: "SALVAGE VALUATION · REPORT 2611-07" uses our file
  // number when there is one, else the report's number in words. The line
  // under the title is the unit and its serial; several units are counted.
  const firstUnit = object(salvageReportUnits(report)[0]);
  const serial = first(firstUnit.vin, firstUnit.serial_number);
  const cover = {
    eyebrow: `${L.coverEyebrow} · ${L.report} ${first(report.file_number) || NUMBER_WORDS[reportNumber] || reportNumber}`,
    subtitle: units.length === 1
      ? [units[0].name, serial ? `S/N ${serial}` : ""].filter(Boolean).join(" · ")
      : `${units.length} ${L.units_count}`,
    // The design's "Inspected" box: no inspection date is recorded, so the
    // report date stands there under its own name (owner, 2026-11-29).
    fields: [
      { label: L.preparedFor, value: first(report.company_name, report.insured_name) },
      { label: L.claimNo, value: first(report.claim_number) },
      { label: L.lossDate, value: dateText(report.date_of_loss, lang) },
      { label: L.reportDate, value: dateText(report.report_date, lang) },
      { label: L.location, value: first(report.location) },
      { label: L.appraiserLabel, value: [appraiser.name, appraiser.designation].filter(Boolean).join(", ") },
    ].map((row) => ({ ...row, value: row.value || "—" })),
    confidential: L.coverConfidential,
    branches: SALVAGE_COVER_BRAND.branches.join(" · "),
  };
  return {
    currency, totalValueLabel,
    brand: SALVAGE_REPORT_BRAND,
    reportNumberText: `${L.report} ${NUMBER_WORDS[reportNumber] || reportNumber}`,
    title: L.title,
    subject: units.length === 1 ? units[0].name : `${units.length} ${L.units_count}`,
    reportRows, inspectionDate, schedule,
    coverLines: units.length > 1 ? coverLines : [],
    cover,
    assignmentRows,
    opinion: { type: first(report.cause_of_loss_summary, L.notEstablished), comments: first(report.cause_of_loss_comments, "None") },
    comments: first(report.appraiser_comments),
    commentParagraphs: first(report.appraiser_comments).split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter(Boolean),
    followUp: first(report.follow_up, report.next_report_due ? dateText(report.next_report_due, lang) : "", "Upon Request"),
    figures, units, totals, appraiser, definitions, certification, limitations, appendices,
    labels: L,
  };
}
