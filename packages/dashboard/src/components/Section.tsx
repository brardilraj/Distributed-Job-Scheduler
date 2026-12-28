import { useId, type ReactNode } from "react";
import { usePageTitle } from "../lib/hooks";

/** A ruled section of the sheet: a heavy rule, a title and what goes with it. */
export function Section({ title, aside, children, className = "" }: { title: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  const id = useId();
  return (
    <section className={`section ${className}`} aria-labelledby={id}>
      <div className="section-head">
        <h2 id={id}>{title}</h2>
        {aside && <div className="section-aside">{aside}</div>}
      </div>
      {children}
    </section>
  );
}

export function PageHead({ title, documentTitle, meta, children }: { title: ReactNode; documentTitle: string; meta?: ReactNode; children?: ReactNode }) {
  usePageTitle(documentTitle);
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {meta && <div className="page-meta">{meta}</div>}
      </div>
      {children && <div className="actions">{children}</div>}
    </header>
  );
}

/** Label and value pairs. */
export function Facts({ items }: { items: [label: string, value: ReactNode][] }) {
  return (
    <dl className="facts">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
