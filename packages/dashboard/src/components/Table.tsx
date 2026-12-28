import type { ReactNode } from "react";
import { Link } from "react-router-dom";

export interface Column<T> {
  label: string;
  render: (row: T) => ReactNode;
  align?: "end";
  /** Buttons. They stay clickable on top of the row link. */
  actions?: boolean;
  /** Left out on phones, for columns that repeat or explain others. */
  wideOnly?: boolean;
}

interface TableProps<T> {
  /** What the table shows, for screen readers. */
  caption: string;
  rows: T[];
  rowKey: (row: T) => string;
  /** The first column names the row. */
  columns: Column<T>[];
  /** Makes the whole row a link, through the first cell. */
  href?: (row: T) => string;
  stale?: boolean;
}

/**
 * Dense table. On a phone each row becomes a small block with labels. The roles
 * are written out because changing `display` removes the built-in ones.
 */
export function Table<T>({ caption, rows, rowKey, columns, href, stale }: TableProps<T>) {
  const className = (c: Column<T>) =>
    [c.align === "end" && "num", c.actions && "cell-actions", c.wideOnly && "wide-only"].filter(Boolean).join(" ") || undefined;
  return (
    <table role="table" className={stale ? "table is-stale" : "table"} aria-busy={stale}>
      <caption className="visually-hidden">{caption}</caption>
      <thead role="rowgroup">
        <tr role="row">
          {columns.map((c) => (
            <th key={c.label} role="columnheader" scope="col" className={className(c)}>
              {c.actions ? <span className="visually-hidden">{c.label}</span> : c.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup">
        {rows.map((row) => (
          <tr key={rowKey(row)} role="row" className={href ? "is-link" : undefined}>
            {columns.map((c, i) => (
              <td key={c.label} role="cell" className={className(c)} data-label={c.label}>
                {i === 0 && href ? <Link className="row-link" to={href(row)}>{c.render(row)}</Link> : c.render(row)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Pager({ page, pages, total, onPage }: { page: number; pages: number; total: number; onPage: (page: number) => void }) {
  if (pages <= 1) return null;
  return (
    <nav className="pager" aria-label="Pages">
      <button className="button" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
      <span className="num">Page {page} of {pages}, {total.toLocaleString("en-US")} in total</span>
      <button className="button" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
    </nav>
  );
}
