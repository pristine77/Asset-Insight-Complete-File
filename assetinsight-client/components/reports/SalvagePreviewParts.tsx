"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowRight, Calculator, Check, ChevronDown, ChevronUp, Lasso, MousePointerClick, Plus, Trash2 } from "lucide-react";
import { SALVAGE_NOT_INSPECTED, salvageAcvWorksheetTotals, type SalvageAcvComponent, type SalvageAcvWorksheet, type SalvageDamageMark } from "@/services/salvage";
import { isSoftwareDraft } from "@/lib/salvageSoftwareDrafts";
import type { SalvageBoxMark } from "@/lib/salvageRecommendedFields";
import { photoLoops } from "./SalvageDamageLoops";
import { atPreviewScrollEnd, previewScrollContainer } from "./PreviewSections";
import styles from "./SalvagePreviewWorkspace.module.css";

/*
  The pieces of the Salvage preview page (owner, 2026-12-05: "user can edit
  every section / money values of report in preview, regenerate and produce.
  make the preview page very clean and nice UI"): numbered cards in the
  report's own order, tabs for a unit, the itemized repair estimate, the
  declining-balance ACV worksheet and captioned photos. The money here mirrors
  how the report works it out; the server confirms every total on save.
*/

export type Json = Record<string, unknown>;
export const scalar = (value: unknown) => (typeof value === "string" || typeof value === "number" ? String(value) : "");
export const object = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});
export const rows = (value: unknown): Json[] => (Array.isArray(value) ? value.map(object) : []);
export const round = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
/** A nonnegative amount, or undefined. */
export const amount = (value: unknown): number | undefined => {
  if (value === "" || value === null || value === undefined) return undefined;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : undefined;
};
/** An amount typed as text too ("$18,500.00", "N/A" is none), as the report reads it. */
export const money = (value: unknown): number | null => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/(CA|US)?\$|,|\s/gi, "");
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  return Number(cleaned);
};
export const numberOrNull = (raw: string) => (raw.trim() === "" ? null : Number(raw));
export const formatMoney = (value: number | null | undefined, currency = "CAD") => (value === null || value === undefined || !Number.isFinite(value) ? "—"
  : value.toLocaleString("en-CA", { style: "currency", currency: /^[A-Z]{3}$/.test(currency) ? currency : "CAD" }));

export const lineTotal = (item: Json, labour: boolean, defaultRate: unknown) => {
  const quantity = amount(item[labour ? "hours" : "quantity"]);
  const rate = amount(item[labour ? "rate_per_hour" : "unit_price"]) ?? (labour ? amount(defaultRate) ?? 0 : undefined);
  return quantity !== undefined && rate !== undefined ? round(quantity * rate) : amount(item.line_total) ?? 0;
};
/** A percentage from 0 to 100, or null. */
export const percent = (value: unknown) => {
  const rate = money(value);
  return rate !== null && rate >= 0 && rate <= 100 ? rate : null;
};

/** A quiet mark on a section the software drafted; it goes once the appraiser edits the section. */
export function SoftwareDraftTag({ id, label = "Software draft", className }: { id?: string; label?: string; className?: string }) {
  return <span id={id} className={`${styles.draftTag}${className ? ` ${className}` : ""}`}>{label}</span>;
}

/**
 * A box's one tag (owner 2026-12-19: "mark every box"; the rules are in
 * lib/salvageRecommendedFields.ts salvageBoxMark). A required box shows its
 * red * instead. `empty` turns a Recommended tag amber.
 */
export function BoxTag({ mark, empty = false, id, softwareLabel, className, hidden }: {
  mark: SalvageBoxMark; empty?: boolean; id?: string; softwareLabel?: string; className?: string;
  /** When a note under the box already says it. */
  hidden?: boolean;
}) {
  const extra = className ? ` ${className}` : "";
  const aria = hidden ? { "aria-hidden": true } : {};
  if (mark === "software") return <span id={id} className={`${styles.draftTag}${extra}`} {...aria}>{softwareLabel || "Software draft"}</span>;
  if (mark === "recommended") return <span id={id} className={`${empty ? styles.recommendedTag : styles.recommendedTagDone}${extra}`} {...aria}>Recommended</span>;
  if (mark === "optional") return <span id={id} className={`${styles.optionalTag}${extra}`} {...aria}>Optional</span>;
  return null;
}

/**
 * Unit 1's typed estimate as the report totals it: a typed betterment wins
 * over the rate. Legacy amounts used 0 for blank. An explicit amount stored
 * in the repair summary wins even when it is 0.
 */
export function repairTotals(draft: Json) {
  const estimate = object(draft.repair_estimate);
  const summary = object(draft.repair_summary);
  const parts = rows(draft.repair_items);
  const labour = rows(draft.labour_breakdown);
  const partsTotal = !parts.length && estimate.parts_itemized === false ? amount(estimate.parts) ?? 0 : round(parts.reduce((sum, item) => sum + lineTotal(item, false, 0), 0));
  const labourTotal = !labour.length && estimate.labour_itemized === false ? amount(estimate.labour) ?? 0
    : round(labour.reduce((sum, item) => sum + lineTotal(item, true, draft.labour_rate_default), 0));
  const rate = percent(draft.betterment_rate);
  const lineBetterment = rate !== null && parts.length ? round(parts.reduce((sum, item) => sum + round(lineTotal(item, false, 0) * rate / 100), 0)) : null;
  const betterment = amount(summary.betterment) ?? lineBetterment ?? amount(estimate.less_betterment) ?? 0;
  const typed = (key: string) => amount(summary[key]) ?? (amount(estimate[key]) || null);
  const shopRate = percent(draft.shop_supplies_rate);
  const taxRate = percent(draft.tax_rate);
  const typedShop = typed("shop_supplies");
  const shop = typedShop ?? (shopRate !== null ? round(labourTotal * shopRate / 100) : 0);
  const miscellaneous = amount(summary.miscellaneous) ?? amount(estimate.miscellaneous) ?? 0;
  const typedTaxes = typed("taxes");
  const taxes = typedTaxes ?? (taxRate !== null ? round(Math.max(0, partsTotal - betterment + labourTotal + shop + miscellaneous) * taxRate / 100) : 0);
  return {
    partsTotal, labourTotal, rate, lineBetterment, betterment, shop, shopRate, taxes, taxRate,
    shopFromRate: typedShop === null && shopRate !== null, taxesFromRate: typedTaxes === null && taxRate !== null,
    total: round(partsTotal + labourTotal + shop + miscellaneous + taxes - betterment),
  };
}

/** A unit's value, reserve and salvage value as the report's summary adds them up. */
export function unitFigures(unit: Json, index: number) {
  const valuations = object(object(unit.assessment).valuations);
  const preLoss = money(object(valuations.preLoss).amount);
  const asIs = money(object(valuations.asIs).amount);
  const entered = (value: unknown) => { const n = money(value); return n !== null && n > 0 ? n : null; };
  const explicit = (key: string, fallback: number | null) => index > 0 && Object.prototype.hasOwnProperty.call(unit, key) ? money(unit[key]) : entered(unit[key]) ?? fallback;
  const sheet = salvageAcvWorksheetTotals(object(unit.acv_worksheet) as SalvageAcvWorksheet);
  const acv = explicit("actual_cash_value", preLoss) ?? sheet?.rounded ?? null;
  const replacement = explicit("replacement_cost", null) ?? sheet?.replacement ?? null;
  const basis = scalar(unit.value_basis).toLowerCase().startsWith("rep") ? "replacement" : "acv";
  return {
    basis, acv, replacement, value: basis === "replacement" ? replacement : acv,
    reserve: money(unit.appraiser_reserve) ?? entered(unit.recommended_reserve),
    // A stolen unit nobody inspected has none unless the appraiser enters it.
    salvage: money(unit.salvage_value) ?? (unit.inspection_status === SALVAGE_NOT_INSPECTED && object(valuations.asIs).status !== "appraiser_override" ? null : asIs),
  };
}

/** One numbered card of the preview, in the report's own order. */
export function PreviewCard({ id, number, title, description, actions, children }: {
  id: string; number?: number | string; title: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode;
}) {
  return <section id={id} className={styles.card} aria-labelledby={`${id}-title`} tabIndex={-1}>
    <div className={styles.cardHead}>
      {number !== undefined ? <span className={styles.cardNumber} aria-hidden="true">{number}</span> : null}
      <div className={styles.cardTitle}><h2 id={`${id}-title`}>{title}</h2>{description ? <p>{description}</p> : null}</div>
      {actions ? <div className={styles.cardActions}>{actions}</div> : null}
    </div>
    <div className={styles.cardBody}>{children}</div>
  </section>;
}

/** The section list beside the cards (owner, 2026-12-10: the Asset and Lot Listing
 *  previews take this Salvage layout). Below 1100px the list hides. */
export function PreviewLayout({ nav, children }: { nav: ReactNode; children: ReactNode }) {
  return <div className={styles.layout}>{nav}<div className={styles.cards}>{children}</div></div>;
}

export type PreviewTab = { key: string; label: string; count?: number; content: ReactNode };
/** A unit's parts on tabs; every panel stays on the page so nothing typed is lost when switching. */
/*
  Tabs that look like buttons (owner 2026-12-20: "make this tab more obvious so
  user knows to click at sections"): a "click each one" hint, numbered buttons,
  a tick on the ones already opened, and a Next button under each tab.
*/
export function PreviewTabs({ id, label, tabs }: { id: string; label: string; tabs: PreviewTab[] }) {
  const [active, setActive] = useState(tabs[0]?.key);
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set(tabs[0] ? [tabs[0].key] : []));
  const current = tabs.some((tab) => tab.key === active) ? active : tabs[0]?.key;
  const open = (key: string, focus = false) => {
    setActive(key);
    setOpened((seen) => (seen.has(key) ? seen : new Set([...seen, key])));
    if (focus) document.getElementById(`${id}-tab-${key}`)?.focus();
  };
  const keyboard = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const by = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!by) return;
    event.preventDefault();
    open(tabs[(index + by + tabs.length) % tabs.length].key, true);
  };
  return <>
    <div className={styles.tabBar}>
      <p id={`${id}-hint`} className={styles.tabHint}>
        <MousePointerClick className="size-4" aria-hidden="true" />This unit has {tabs.length} tabs. Click each one to check and edit it.
      </p>
      <div role="tablist" aria-label={label} aria-describedby={`${id}-hint`} className={styles.tabs}>
        {tabs.map((tab, index) => {
          const seen = tab.key !== current && opened.has(tab.key);
          return <button key={tab.key} id={`${id}-tab-${tab.key}`} type="button" role="tab" aria-selected={tab.key === current}
            aria-controls={`${id}-panel-${tab.key}`} tabIndex={tab.key === current ? 0 : -1} onClick={() => open(tab.key)} onKeyDown={(event) => keyboard(event, index)}
            className={seen ? styles.tabOpened : undefined} title={seen ? "Opened" : undefined}>
            <span className={styles.tabStep} aria-hidden="true">{seen ? <Check className="size-3.5" strokeWidth={3} /> : index + 1}</span>
            {tab.label}{tab.count !== undefined ? <span className={styles.tabCount}>{tab.count}</span> : null}
          </button>;
        })}
      </div>
    </div>
    {tabs.map((tab, index) => {
      const next = tabs[index + 1];
      return <div key={tab.key} id={`${id}-panel-${tab.key}`} role="tabpanel" aria-labelledby={`${id}-tab-${tab.key}`} hidden={tab.key !== current} className={styles.tabPanel}>
        {tab.content}
        {next ? <div className={styles.tabNext}>
          <button type="button" className="app-button" onClick={() => open(next.key, true)}>Next: {next.label} <ArrowRight className="size-4" aria-hidden="true" /></button>
        </div> : null}
      </div>;
    })}
  </>;
}

export type Figure = { label: string; value: string; note?: string; accent?: boolean };
/** The report's key figures, updating as the appraiser edits. */
export function FigureTiles({ figures }: { figures: Figure[] }) {
  return <section className={styles.figures} aria-label="Report figures">
    {figures.map((figure) => <div key={figure.label} className={`${styles.figure} ${figure.accent ? styles.figureAccent : ""}`}>
      <span className={styles.figureLabel}>{figure.label}</span><strong>{figure.value}</strong>{figure.note ? <small>{figure.note}</small> : null}
    </div>)}
  </section>;
}

/** need: required boxes left; suggest: recommended boxes to add (owner 2026-12-19), never a blocker. */
export type NavItem = { id: string; number: number | string; label: string; status?: string; tone?: "ok" | "need" | "suggest" };
/** The sections in report order; the one on screen is marked, and a card still missing a required box says so. */
export function SectionNav({ items, stickyTop }: { items: NavItem[]; /** Overrides the 76px offset, e.g. inside a drawer. */ stickyTop?: number }) {
  const navRef = useRef<HTMLElement>(null);
  const [active, setActive] = useState(items[0]?.id);
  const ids = items.map((item) => item.id).join(" ");
  useEffect(() => {
    const list = ids.split(" ");
    const root = stickyTop === undefined ? null : previewScrollContainer(navRef.current);
    const spy = () => {
      const last = list.at(-1);
      if (last && atPreviewScrollEnd(root)) {
        setActive(last);
        return;
      }
      let current = list[0];
      for (const id of list) {
        const element = document.getElementById(id);
        if (element && element.getBoundingClientRect().top < window.innerHeight * 0.35) current = id;
      }
      setActive(current);
    };
    spy();
    // Capture also hears a scrolling panel (the Asset and Lot Listing preview drawers).
    window.addEventListener("scroll", spy, { passive: true });
    document.addEventListener("scroll", spy, { passive: true, capture: true });
    return () => {
      window.removeEventListener("scroll", spy);
      document.removeEventListener("scroll", spy, { capture: true });
    };
  }, [ids, stickyTop]);
  return <nav ref={navRef} className={styles.toc} style={stickyTop === undefined ? undefined : { top: stickyTop }} aria-label="Report sections">
    <p className={styles.tocTitle}>Report sections</p>
    <ol>{items.map((item) => <li key={item.id}><a href={`#${item.id}`} aria-current={active === item.id ? "location" : undefined}
      onClick={(event) => {
        event.preventDefault();
        const section = document.getElementById(item.id);
        if (!section) return;
        const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        section.scrollIntoView?.({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
        section.focus({ preventScroll: true });
        setActive(item.id);
      }}>
      <span className={styles.tocNumber}>{item.number}</span><span className={styles.tocLabel}>{item.label}</span>
      {item.status ? <span className={item.tone === "need" ? styles.tocNeed : item.tone === "ok" ? styles.tocOk : item.tone === "suggest" ? styles.tocSuggest : styles.tocCount}>{item.status}</span> : null}
    </a></li>)}</ol>
    {/* Every box carries one of these marks (owner 2026-12-19). */}
    <p className={styles.tocHelp}><span className={styles.requiredMark} /> Needed to create the report.</p>
    <p className={styles.tocHelp}><span className={styles.recommendedTag}>Recommended</span> Makes the report stronger; you can save without it.</p>
    <p className={styles.tocHelp}><span className={styles.draftTag}>Software</span> Filled by the software; check it and edit as needed.</p>
    <p className={styles.tocHelp}><span className={styles.optionalTag}>Optional</span> May stay blank; the report prints N/A or leaves it out.</p>
  </nav>;
}

type Update = (key: string, value: unknown) => void;
const PART_MORE = [["vendor", "Vendor", "text"], ["lead_time_days", "Lead time (days)", "number"], ["notes", "Notes", "text"]] as const;
const LABOUR_MORE = [["notes", "Notes", "text"]] as const;

const REPAIR_SUMMARY_FIELDS: Readonly<Record<string, string>> = {
  shop_supplies: "shop_supplies",
  miscellaneous: "miscellaneous",
  taxes: "taxes",
  less_betterment: "betterment",
};

/** Unit 1's itemized estimate (a report without research): parts, labour, betterment and the totals the report prints. */
export function RepairEstimateEditor({ draft, update, disabled, currency }: { draft: Json; update: Update; disabled: boolean; currency: string }) {
  const [more, setMore] = useState<string | null>(null);
  const estimate = object(draft.repair_estimate);
  const summary = object(draft.repair_summary);
  const parts = rows(draft.repair_items);
  const labour = rows(draft.labour_breakdown);
  const totals = repairTotals(draft);
  const setRow = (key: "repair_items" | "labour_breakdown", list: Json[], index: number, name: string, value: unknown) =>
    update(key, list.map((row, rowIndex) => (rowIndex === index ? { ...row, [name]: value } : row)));
  const numberChange = (raw: string) => (raw === "" ? "" : Number(raw));
  const setEstimate = (key: string, value: number | "") => {
    update("repair_estimate", { ...estimate, [key]: value });
    const summaryKey = REPAIR_SUMMARY_FIELDS[key];
    if (summaryKey) update("repair_summary", { ...summary, [summaryKey]: value === "" ? null : value });
  };
  const estimateValue = (key: string) => {
    const entered = amount(summary[REPAIR_SUMMARY_FIELDS[key]]);
    const legacy = estimate[key];
    // The old estimator normalizes a blank tax or supplies amount to 0.
    if (entered === undefined && amount(legacy) === 0 && (key === "taxes" || key === "shop_supplies")) return "";
    return scalar(entered ?? legacy);
  };
  const partsItemized = !(estimate.parts_itemized === false && !parts.length);
  const labourItemized = !(estimate.labour_itemized === false && !labour.length);
  // A typed amount carries its tag; a calculated one is not a box the appraiser types.
  const total = (id: string, label: string, value: number, change?: (raw: string) => void, note?: string) => <div className={styles.totalRow}>
    {change ? <span className={styles.totalLabel}><label htmlFor={id}>{label}{note ? <small>{note}</small> : null}</label><BoxTag mark="optional" id={`${id}-mark`} /></span>
      : <label htmlFor={id}>{label}{note ? <small>{note}</small> : null}</label>}
    {change ? <input id={id} type="number" min={0} step="any" value={estimateValue(id.replace("salvage-estimate-", ""))} disabled={disabled} aria-describedby={`${id}-mark`} onChange={(event) => change(event.target.value)} />
      : <input id={id} type="text" readOnly tabIndex={-1} className={styles.computed} value={formatMoney(value, currency)} />}
  </div>;
  const moreRow = (key: string, fields: readonly (readonly [string, string, string])[], list: Json[], index: number, listKey: "repair_items" | "labour_breakdown", span: number) =>
    more === key ? <tr className={styles.moreRow}><td /><td colSpan={span}><div className={styles.moreFields}>{fields.map(([name, label, type]) => {
      const fieldId = `salvage-more-${key}-${name}`;
      return <div key={name}><span className={styles.labelLine}><label htmlFor={fieldId}>{label}</label><BoxTag mark="optional" id={`${fieldId}-mark`} /></span>
        <input id={fieldId} type={type} min={type === "number" ? 0 : undefined} value={scalar(list[index][name])} disabled={disabled} aria-describedby={`${fieldId}-mark`}
          onChange={(event) => setRow(listKey, list, index, name, type === "number" ? numberChange(event.target.value) : event.target.value)} /></div>;
    })}</div></td></tr> : null;
  const toggle = (key: string, label: string) => <button type="button" className={styles.iconButton} aria-expanded={more === key} aria-label={label} onClick={() => setMore(more === key ? null : key)}>
    {more === key ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}</button>;
  // Shop supplies and tax as percentages (owner, 2026-12-05): used when no amount is typed.
  const rateRow = (key: "shop_supplies_rate" | "tax_rate", label: string, hint: string, drafted = false) => {
    const id = `salvage-${key}`;
    return <div className={styles.totalRow}>
      <span className={styles.totalLabel}><label htmlFor={id}>{label}<small>{hint}</small></label><BoxTag mark={drafted ? "software" : "optional"} id={`${id}-mark`} /></span>
      <input id={id} type="number" min={0} max={100} step="any" value={draft[key] === null || draft[key] === undefined ? "" : scalar(draft[key])}
        disabled={disabled} aria-describedby={`${id}-mark`} onChange={(event) => update(key, numberOrNull(event.target.value))} />
    </div>;
  };
  const fromRate = (rate: number | null, computed: number, used: boolean) => rate === null ? undefined
    : `Leave blank to use the rate${used ? `: ${rate}% = ${formatMoney(computed, currency)}` : ""}`;

  return <div className={styles.estimate}>
    <div className={styles.estimateLines}>
      {/* The tag beside a heading covers every box in its lines. */}
      <div className={styles.groupHead}><span className={styles.labelLine}><h3>Parts</h3><BoxTag mark="optional" /></span>
        <span className={styles.labelLine}><label className={styles.inlineField} htmlFor="salvage-betterment_rate">Betterment on parts
          <input id="salvage-betterment_rate" type="number" min={0} max={100} step="any" value={draft.betterment_rate === null || draft.betterment_rate === undefined ? "" : scalar(draft.betterment_rate)}
            disabled={disabled} aria-describedby="salvage-betterment_rate-mark" onChange={(event) => update("betterment_rate", numberOrNull(event.target.value))} />%</label><BoxTag mark="optional" id="salvage-betterment_rate-mark" /></span>
      </div>
      {parts.length ? <div className={styles.tableScroll}><table className={styles.lines}>
        <thead><tr><th className={styles.colNumber}>#</th><th>Description</th><th className={styles.colCode}>Part #</th><th className={styles.colQty}>Qty</th>
          <th className={styles.colMoney}>Price</th><th className={styles.colMoney}>Total</th>{totals.rate !== null ? <th className={styles.colMoney}>Betterment</th> : null}<th className={styles.colActions} /></tr></thead>
        <tbody>{parts.map((item, index) => {
          const line = lineTotal(item, false, 0);
          return [<tr key={`p-${index}`}>
            <td className={styles.colNumber}>{index + 1}</td>
            <td><input aria-label="Description" value={scalar(item.name)} disabled={disabled} onChange={(event) => setRow("repair_items", parts, index, "name", event.target.value)} /></td>
            <td><input aria-label="Part #" value={scalar(item.sku)} disabled={disabled} onChange={(event) => setRow("repair_items", parts, index, "sku", event.target.value)} /></td>
            <td><input aria-label="Quantity" type="number" min={0} step="any" className={styles.number} value={scalar(item.quantity)} disabled={disabled} onChange={(event) => setRow("repair_items", parts, index, "quantity", numberChange(event.target.value))} /></td>
            <td><input aria-label="Unit price" type="number" min={0} step="any" className={styles.number} value={scalar(item.unit_price)} disabled={disabled} onChange={(event) => setRow("repair_items", parts, index, "unit_price", numberChange(event.target.value))} /></td>
            <td><input aria-label="Line total" type="text" readOnly tabIndex={-1} className={`${styles.number} ${styles.computed}`} value={formatMoney(line, currency)} /></td>
            {totals.rate !== null ? <td className={styles.minus}>−{formatMoney(round(line * totals.rate / 100), currency)}</td> : null}
            <td className={styles.colActions}>{toggle(`p-${index}`, `More about part ${index + 1}`)}
              <button type="button" className={styles.iconButton} disabled={disabled} aria-label={`Remove part ${index + 1}`} onClick={() => update("repair_items", parts.filter((_, i) => i !== index))}><Trash2 className="size-4" /></button></td>
          </tr>, moreRow(`p-${index}`, PART_MORE, parts, index, "repair_items", totals.rate !== null ? 7 : 6)];
        })}</tbody></table></div> : <p className={styles.muted}>No parts listed.</p>}
      <button type="button" className={styles.addLine} disabled={disabled} onClick={() => update("repair_items", [...parts, { name: "", quantity: 1, unit_price: 0, line_total: 0 }])}><Plus className="size-4" /> Add part</button>

      <div className={styles.groupHead}><span className={styles.labelLine}><h3>Labour</h3><BoxTag mark="optional" /></span>
        <span className={styles.labelLine}><label className={styles.inlineField} htmlFor="salvage-labour_rate_default">Default rate / h
          <input id="salvage-labour_rate_default" type="number" min={0} step="any" value={scalar(draft.labour_rate_default)} disabled={disabled} aria-describedby="salvage-labour_rate_default-mark"
            onChange={(event) => update("labour_rate_default", event.target.value === "" ? "" : Number(event.target.value))} /></label><BoxTag mark="optional" id="salvage-labour_rate_default-mark" /></span>
      </div>
      {labour.length ? <div className={styles.tableScroll}><table className={styles.lines}>
        <thead><tr><th className={styles.colNumber}>#</th><th>Task</th><th className={styles.colQty}>Hours</th><th className={styles.colMoney}>Rate / h</th><th className={styles.colMoney}>Total</th><th className={styles.colActions} /></tr></thead>
        <tbody>{labour.map((item, index) => [<tr key={`l-${index}`}>
          <td className={styles.colNumber}>{parts.length + index + 1}</td>
          <td><input aria-label="Task" value={scalar(item.task)} disabled={disabled} onChange={(event) => setRow("labour_breakdown", labour, index, "task", event.target.value)} /></td>
          <td><input aria-label="Hours" type="number" min={0} step="any" className={styles.number} value={scalar(item.hours)} disabled={disabled} onChange={(event) => setRow("labour_breakdown", labour, index, "hours", numberChange(event.target.value))} /></td>
          <td><input aria-label="Hourly rate" type="number" min={0} step="any" className={styles.number} value={scalar(item.rate_per_hour)} placeholder={scalar(draft.labour_rate_default)} disabled={disabled} onChange={(event) => setRow("labour_breakdown", labour, index, "rate_per_hour", numberChange(event.target.value))} /></td>
          <td><input aria-label="Line total" type="text" readOnly tabIndex={-1} className={`${styles.number} ${styles.computed}`} value={formatMoney(lineTotal(item, true, draft.labour_rate_default), currency)} /></td>
          <td className={styles.colActions}>{toggle(`l-${index}`, `More about labour ${index + 1}`)}
            <button type="button" className={styles.iconButton} disabled={disabled} aria-label={`Remove labour ${index + 1}`} onClick={() => update("labour_breakdown", labour.filter((_, i) => i !== index))}><Trash2 className="size-4" /></button></td>
        </tr>, moreRow(`l-${index}`, LABOUR_MORE, labour, index, "labour_breakdown", 5)])}</tbody></table></div> : <p className={styles.muted}>No labour listed.</p>}
      <button type="button" className={styles.addLine} disabled={disabled} onClick={() => update("labour_breakdown", [...labour, { task: "", hours: 0, rate_per_hour: 0, line_total: 0 }])}><Plus className="size-4" /> Add labour</button>
    </div>

    <aside className={styles.totals} aria-label="Repair estimate totals">
      <h3>Repair estimate</h3>
      {total("salvage-estimate-parts", "Parts subtotal", totals.partsTotal, partsItemized ? undefined : (raw) => setEstimate("parts", raw === "" ? "" : Number(raw)))}
      {totals.lineBetterment !== null && amount(object(draft.repair_summary).betterment) === undefined
        ? total("salvage-estimate-betterment", "Less betterment", totals.betterment, undefined, `${totals.rate}% of each part`)
        : total("salvage-estimate-less_betterment", "Less betterment", totals.betterment, (raw) => setEstimate("less_betterment", raw === "" ? "" : Number(raw)))}
      {total("salvage-estimate-labour", "Labour total", totals.labourTotal, labourItemized ? undefined : (raw) => setEstimate("labour", raw === "" ? "" : Number(raw)))}
      {rateRow("shop_supplies_rate", "Shop supplies (% of labour)", "Used when no shop supplies amount is typed.")}
      {total("salvage-estimate-shop_supplies", "Shop supplies", 0, (raw) => setEstimate("shop_supplies", raw === "" ? "" : Number(raw)), fromRate(totals.shopRate, totals.shop, totals.shopFromRate))}
      {total("salvage-estimate-miscellaneous", "Miscellaneous", 0, (raw) => setEstimate("miscellaneous", raw === "" ? "" : Number(raw)))}
      {rateRow("tax_rate", "Tax rate (%)", "Drafted from the province; used when no tax amount is typed.", isSoftwareDraft("tax_rate", draft.tax_rate, draft.software_drafts))}
      {total("salvage-estimate-taxes", "Taxes", 0, (raw) => setEstimate("taxes", raw === "" ? "" : Number(raw)), fromRate(totals.taxRate, totals.taxes, totals.taxesFromRate))}
      <div className={`${styles.totalRow} ${styles.grandTotal}`}><label htmlFor="salvage-estimate-total">Total repair estimate</label>
        <input id="salvage-estimate-total" type="text" readOnly tabIndex={-1} className={styles.computed} value={formatMoney(totals.total, currency)} /></div>
      <p className={styles.totalsNote}>Line totals are quantity × price and hours × rate. The server confirms every total on save.{scalar(draft.estimate_warning) ? ` ${scalar(draft.estimate_warning)}` : ""}</p>
    </aside>
  </div>;
}

/** The declining-balance Actual Cash Value worksheet (owner's sample reports, 2026-12-05). */
export function AcvWorksheetEditor({ id, value, onChange, disabled, currency, onUse, useLabel = "Use as Actual Cash Value", note }: {
  id: string; value: unknown; onChange: (value: SalvageAcvWorksheet | null) => void; disabled: boolean; currency: string;
  /** Put the rounded value into the unit's Actual Cash Value. */
  onUse?: (value: number) => void; useLabel?: string; note?: string;
}) {
  const sheet = object(value) as SalvageAcvWorksheet;
  const components: SalvageAcvComponent[] = Array.isArray(sheet.components) ? sheet.components : [];
  const [open, setOpen] = useState(components.length > 0);
  const totals = salvageAcvWorksheetTotals(sheet);
  const age = typeof sheet.age_years === "number" ? sheet.age_years : null;
  const set = (next: Partial<SalvageAcvWorksheet>) => {
    const merged: SalvageAcvWorksheet = { age_years: age, components, basis_notes: sheet.basis_notes || "", rate_support: sheet.rate_support || "", ...next };
    const empty = !(merged.components || []).length && merged.age_years === null && !merged.basis_notes && !merged.rate_support;
    onChange(empty ? null : merged);
  };
  const setComponent = (index: number, key: keyof SalvageAcvComponent, next: unknown) => set({ components: components.map((c, i) => (i === index ? { ...c, [key]: next } : c)) });
  const retained = (c: SalvageAcvComponent) => typeof c.replacement_cost === "number" && typeof c.annual_rate === "number" && age !== null
    ? round(c.replacement_cost * (1 - c.annual_rate / 100) ** age) : null;
  return <details className={styles.worksheet} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary><Calculator className="size-4" aria-hidden="true" /> ACV worksheet (declining balance)
      <span className={styles.worksheetTag}>{totals?.rounded !== null && totals?.rounded !== undefined ? `rounds to ${formatMoney(totals.rounded, currency)}` : "optional"}</span></summary>
    <div className={styles.worksheetBody}>
      <p className={styles.muted}>{note || "Each component's replacement cost × (1 − annual rate) for each year of age, rounded to the nearest $100. It prints as a worksheet; when no Actual Cash Value is entered, the report uses its rounded value."}</p>
      <span className={styles.labelLine}><label className={styles.inlineField} htmlFor={`${id}-age`}>Age (years)
        <input id={`${id}-age`} type="number" min={0} max={100} step="any" value={age === null ? "" : age} disabled={disabled} aria-describedby={`${id}-age-mark`} onChange={(event) => set({ age_years: numberOrNull(event.target.value) })} /></label>
        <BoxTag mark="optional" id={`${id}-age-mark`} /></span>
      {components.length ? <div className={styles.tableScroll}><table className={styles.lines}>
        <thead><tr><th><span className={styles.labelLine}>Component<BoxTag mark="optional" /></span></th><th className={styles.colMoney}>Replacement</th><th className={styles.colQty}>Rate %</th><th className={styles.colMoney}>Retained</th><th className={styles.colActions} /></tr></thead>
        <tbody>{components.map((c, index) => <tr key={index}>
          <td><input aria-label={`Component ${index + 1}`} value={c.name || ""} maxLength={120} disabled={disabled} onChange={(event) => setComponent(index, "name", event.target.value)} /></td>
          <td><input aria-label={`Component ${index + 1} replacement cost`} type="number" min={0} step="any" className={styles.number} value={c.replacement_cost ?? ""} disabled={disabled} onChange={(event) => setComponent(index, "replacement_cost", numberOrNull(event.target.value))} /></td>
          <td><input aria-label={`Component ${index + 1} annual rate`} type="number" min={0} max={100} step="any" className={styles.number} value={c.annual_rate ?? ""} disabled={disabled} onChange={(event) => setComponent(index, "annual_rate", numberOrNull(event.target.value))} /></td>
          <td className={styles.calc}>{formatMoney(retained(c), currency)}</td>
          <td className={styles.colActions}><button type="button" className={styles.iconButton} disabled={disabled} aria-label={`Remove component ${index + 1}`} onClick={() => set({ components: components.filter((_, i) => i !== index) })}><Trash2 className="size-4" /></button></td>
        </tr>)}</tbody>
        <tfoot><tr><td>Total before rounding</td><td className={styles.calc}>{formatMoney(totals?.replacement, currency)}</td><td /><td className={styles.calc}>{formatMoney(totals?.retained, currency)}</td><td /></tr></tfoot>
      </table></div> : null}
      <div className={styles.worksheetActions}>
        <button type="button" className={styles.addLine} disabled={disabled || components.length >= 20} onClick={() => { set({ components: [...components, { name: "", replacement_cost: null, annual_rate: null }] }); setOpen(true); }}><Plus className="size-4" /> Add component</button>
        {onUse && totals?.rounded !== null && totals?.rounded !== undefined ? <button type="button" className="app-button" disabled={disabled} onClick={() => onUse(totals.rounded as number)}>{useLabel} ({formatMoney(totals.rounded, currency)})</button> : null}
      </div>
      <div className={styles.fields}>
        <div className={`${styles.field} ${styles.wide}`}><span className={styles.labelLine}><label htmlFor={`${id}-basis`}>Valuation basis notes</label><BoxTag mark="optional" id={`${id}-basis-mark`} /></span>
          <textarea id={`${id}-basis`} maxLength={4000} value={sheet.basis_notes || ""} disabled={disabled} aria-describedby={`${id}-basis-mark`} onChange={(event) => set({ basis_notes: event.target.value })} /></div>
        <div className={`${styles.field} ${styles.wide}`}><span className={styles.labelLine}><label htmlFor={`${id}-rates`}>Support for the rates</label><BoxTag mark="optional" id={`${id}-rates-mark`} /></span>
          <textarea id={`${id}-rates`} maxLength={4000} value={sheet.rate_support || ""} disabled={disabled} aria-describedby={`${id}-rates-mark`} onChange={(event) => set({ rate_support: event.target.value })} /></div>
      </div>
    </div>
  </details>;
}

/** Photos with their report captions ("Photo 1. Identification plate."), in photo order. */
export function PhotoCaptionGrid({ id, photos, captions, onCaption, marks, disabled, markOff = disabled, openLabel, onOpen, altPrefix, drafts }: {
  id: string; photos: string[]; captions: unknown; onCaption: (captions: string[]) => void; marks: SalvageDamageMark[]; disabled: boolean;
  /** Hides the Mark damage tag where marking cannot open (defaults to disabled). */
  markOff?: boolean;
  openLabel: (index: number) => string; onOpen: (index: number) => void; altPrefix: string;
  /** The unit's software_drafts: a caption still as the software drafted it is tagged. */
  drafts?: unknown;
}) {
  const list = Array.isArray(captions) ? captions.map(scalar) : [];
  const set = (index: number, text: string) => {
    const next = Array.from({ length: Math.max(list.length, index + 1) }, (_, i) => list[i] || "");
    next[index] = text;
    onCaption(next);
  };
  if (!photos.length) return <p className={styles.muted}>No photos.</p>;
  return <div className={styles.photoGrid}>{photos.map((url, index) => {
    const loops = photoLoops(marks, index);
    const drafted = isSoftwareDraft("photo_captions", list, drafts, index);
    const tagId = `${id}-caption-${index}-draft`;
    return <figure key={`${url}-${index}`} className={styles.photoCard}>
      <button type="button" className={styles.photoButton} aria-label={openLabel(index)} onClick={() => onOpen(index)}>
        <img src={url} alt={`${altPrefix} ${index + 1}`} loading="lazy" />
        <span className={styles.photoNumber}>Photo {index + 1}</span>
        {loops.length ? <span className={styles.photoDamage}>{loops.length} damage {loops.length === 1 ? "area" : "areas"}</span> : null}
        {/* Owner 2026-12-19: show plainly that a photo is where damage is marked. */}
        {markOff ? null : <span className={styles.photoMark} aria-hidden="true"><Lasso className="size-3.5" /> {loops.length ? "Edit damage" : "Mark damage"}</span>}
      </button>
      <figcaption><label className="sr-only" htmlFor={`${id}-caption-${index}`}>Caption for photo {index + 1}</label>
        <BoxTag mark={drafted ? "software" : "optional"} id={tagId} className={styles.captionTag} />
        <input id={`${id}-caption-${index}`} value={list[index] || ""} maxLength={300} placeholder="Add a caption" disabled={disabled} aria-describedby={tagId}
          onChange={(event) => set(index, event.target.value)} /></figcaption>
    </figure>;
  })}</div>;
}
