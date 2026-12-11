"use client";

/**
 * Layout pieces for the long report preview editors (owner, 2026-12-10:
 * "make this page a lot more user friendly"): below 1100px, where the Salvage
 * section list on the side hides, this bar stays at the top and jumps to each card.
 */
import React, { useEffect, useRef, useState } from "react";


export const PREVIEW_FIELD_LABEL = "mb-1.5 block text-xs font-medium text-[var(--app-text-muted)] sm:text-sm";
export const PREVIEW_FIELD_INPUT =
  "w-full rounded-lg border border-[var(--app-border)] bg-[var(--app-panel)] px-3 py-2 text-sm text-[var(--app-text)] transition-all focus:border-transparent focus:ring-2 focus:ring-[var(--app-accent)]";

export type PreviewNavItem = {
  id: string;
  label: string;
  /** Shown as a small number after the label, e.g. the lot count. */
  count?: number;
  /** Marks a section that still needs something before Save. */
  attention?: boolean;
};

export function previewScrollContainer(element: HTMLElement | null): HTMLElement | null {
  let node = element?.parentElement ?? null;
  while (node) {
    const { overflowY } = window.getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
    node = node.parentElement;
  }
  return null;
}

export function atPreviewScrollEnd(root: HTMLElement | null): boolean {
  return Boolean(root && root.scrollHeight > root.clientHeight &&
    root.scrollTop + root.clientHeight >= root.scrollHeight - 2);
}

export function PreviewSectionNav({
  items,
  label,
  className = "",
}: {
  items: PreviewNavItem[];
  label: string;
  className?: string;
}) {
  const navRef = useRef<HTMLElement>(null);
  const [active, setActive] = useState(items[0]?.id);
  const ids = items.map((item) => item.id).join("|");

  // Highlight the section being read: the first one inside the band just below this bar.
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const order = ids.split("|");
    const root = previewScrollContainer(navRef.current);
    const visible = new Map<string, boolean>();
    const highlight = () => {
      // The last, short section may be fully visible at the bottom without
      // ever reaching the top of the drawer.
      const current = atPreviewScrollEnd(root) ? order.at(-1) : order.find((id) => visible.get(id));
      if (current) setActive(current);
    };
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) visible.set(entry.target.id, entry.isIntersecting);
        highlight();
      },
      { root, rootMargin: "-80px 0px -60% 0px" }
    );
    for (const id of order) {
      const section = document.getElementById(id);
      if (section) observer.observe(section);
    }
    root?.addEventListener("scroll", highlight, { passive: true });
    return () => {
      observer.disconnect();
      root?.removeEventListener("scroll", highlight);
    };
  }, [ids]);

  const jump = (id: string) => {
    const section = document.getElementById(id);
    if (!section) return;
    setActive(id);
    const reduceMotion =
      typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    section.scrollIntoView?.({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
    section.focus({ preventScroll: true });
  };

  return (
    <nav
      ref={navRef}
      aria-label={label}
      // Negative top = the drawer's top padding (BottomDrawer.module.css: 14px on
      // phones, 18px from 768px), so nothing scrolls into view above the bar.
      className={`sticky -top-[14px] z-30 -mx-1 border-b border-[var(--app-border)] bg-[var(--app-bg)] px-1 py-2 md:-top-[18px] ${className}`}
    >
      <ul className="flex gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {items.map((item) => {
          const current = item.id === active;
          return (
            <li key={item.id} className="shrink-0">
              <button
                type="button"
                onClick={() => jump(item.id)}
                aria-current={current ? "location" : undefined}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors ${
                  current
                    ? "border-[var(--app-accent)] bg-[var(--app-accent)] text-[var(--app-on-accent)]"
                    : "border-[var(--app-border)] bg-[var(--app-panel)] text-[var(--app-text)] hover:border-[var(--app-accent)]"
                }`}
              >
                {item.label}
                {typeof item.count === "number" ? (
                  <span
                    className={`rounded-full px-1.5 text-xs tabular-nums ${
                      current ? "bg-[var(--app-panel)] text-[var(--app-accent)]" : "bg-[var(--app-panel-alt)] text-[var(--app-text-muted)]"
                    }`}
                  >
                    {item.count}
                  </span>
                ) : null}
                {item.attention ? (
                  <span
                    className="h-2 w-2 rounded-full bg-[var(--app-warning)]"
                    role="img"
                    aria-label="needs attention"
                  />
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
