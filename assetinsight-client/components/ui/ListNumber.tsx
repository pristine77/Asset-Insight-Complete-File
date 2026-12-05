import styles from "./ListNumber.module.css";

/*
   A running number on every item of a list of work (owner, 2026-12-05: "add
   numbering to all tasks in the App and Web"), as on the app's Incoming cards,
   so an item can be found and talked about by number.

   Numbers count the items as shown, after the tab, filter and search in force.
   A paginated list carries on across pages: page 2 of 20 starts at 21.
*/

/** The 1-based number of the item at `index` on `page` (1-based) of `pageSize` items. */
export function listNumber(index: number, page = 1, pageSize = 0): number {
  return Math.max(0, page - 1) * pageSize + index + 1;
}

function classes(...names: Array<string | false | null | undefined>) {
  return names.filter(Boolean).join(" ");
}

type NumberProps = {
  /** The item's number, from 1. */
  value: number;
  /** How many items the list has: its total if known, otherwise the number shown. */
  total: number;
  className?: string;
};

/**
 * A small round badge at the start of an item's header row. The visible text
 * is the number; assistive technology hears "3 of 15".
 */
export default function ListNumber({ value, total, className }: NumberProps) {
  return (
    <span
      role="img"
      aria-label={`${value} of ${total}`}
      className={classes(styles.badge, className)}
    >
      {value}
    </span>
  );
}

/** The narrow "#" column heading of a numbered table. */
export function ListNumberHeader({ className }: { className?: string }) {
  return (
    <th scope="col" className={classes(styles.headerCell, className)}>
      <span aria-hidden="true">#</span>
      <span className="sr-only">Number</span>
    </th>
  );
}

/**
 * The "#" cell of a numbered table row: the number as plain text. Where the
 * table is shown as cards on a narrow screen, it turns back into the badge at
 * the start of the card. `stackedBelow` is that width: 767px for the shared
 * `.app-table--responsive`, or the table's own breakpoint.
 */
export function ListNumberCell({
  value,
  total,
  className,
  stackedBelow = 767,
}: NumberProps & { stackedBelow?: 680 | 767 }) {
  return (
    <td
      className={classes(
        styles.cell,
        stackedBelow === 680 ? styles.stackedBelow680 : styles.stackedBelow767,
        className
      )}
      data-label="#"
    >
      <span role="img" aria-label={`${value} of ${total}`} className={styles.cellValue}>
        {value}
      </span>
    </td>
  );
}
