import { useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useAction } from "../lib/hooks";
import { ErrorNotice } from "./States";

interface DialogProps {
  title: string;
  submitLabel: string;
  danger?: boolean;
  /** Closes the dialog when it succeeds. An error is shown in the dialog. */
  onSubmit: () => Promise<unknown>;
  onClose: () => void;
  children: ReactNode;
}

/** A form in a modal. The browser's <dialog> keeps the focus inside and closes on Escape. */
export function Dialog({ title, submitLabel, danger, onSubmit, onClose, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const { run, busy, error } = useAction();
  const id = useId();
  // A layout effect, so that close() runs while the dialog is still in the page.
  // Only then does the browser give the focus back to the button that opened it.
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    // A confirmation can open on top of another dialog, whose form must not submit too.
    event.stopPropagation();
    if (await run(onSubmit)) onClose();
  };
  return createPortal(
    <dialog ref={ref} className="dialog" aria-labelledby={id} onCancel={(e) => { e.preventDefault(); e.stopPropagation(); onClose(); }}>
      <form onSubmit={submit}>
        <h2 id={id}>{title}</h2>
        <ErrorNotice error={error} />
        <div className="fields">{children}</div>
        <div className="actions">
          <button type="button" className="button" onClick={onClose}>Cancel</button>
          <button type="submit" className={danger ? "button is-danger" : "button is-primary"} disabled={busy}>
            {busy ? "Working…" : submitLabel}
          </button>
        </div>
      </form>
    </dialog>,
    document.body
  );
}

/** A button for something that cannot be undone. It asks first. */
export function ConfirmButton({ label, title, children, onConfirm }: { label: string; title: string; children: ReactNode; onConfirm: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="button" onClick={() => setOpen(true)}>{label}</button>
      {open && (
        <Dialog title={title} submitLabel={label} danger onSubmit={onConfirm} onClose={() => setOpen(false)}>
          <div>{children}</div>
        </Dialog>
      )}
    </>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

/** Parses a JSON object from a form field, with an error a person can act on. */
export function parseJsonObject(text: string, field: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text.trim() || "{}");
  } catch (err) {
    throw new Error(`${field} is not valid JSON: ${(err as Error).message}`);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(`${field} must be a JSON object`);
  return value as Record<string, unknown>;
}
