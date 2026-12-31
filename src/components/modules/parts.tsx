import { ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import { PLAIN, PRIMARY } from "./text";

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="text-muted">{label}</span>
      <span className="mt-1 block">{children}</span>
    </label>
  );
}

/** A part of a form, with its name on top. What may be left for later starts folded. */
export function Part({
  title,
  folds,
  children,
}: {
  title: string;
  /** Whether there is nothing in it yet; what it has not, does not fold. */
  folds?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(!folds);
  // Something came to be in it, or is wrong.
  if (!open && folds === false) setOpen(true);
  return (
    <section
      aria-label={title}
      className="min-w-0 space-y-3 rounded-xl border border-line bg-surface p-4"
    >
      <h3 className="text-sm font-medium">
        {folds === undefined ? (
          title
        ) : (
          <button
            type="button"
            aria-expanded={open}
            disabled={!folds}
            onClick={() => setOpen(!open)}
            className="-my-2 flex min-h-11 w-full items-center gap-2 text-left"
          >
            <ChevronRight
              aria-hidden="true"
              className={`size-4 text-faint ${open ? "rotate-90" : ""} ${folds ? "" : "invisible"}`}
            />
            {title}
          </button>
        )}
      </h3>
      {open ? children : null}
    </section>
  );
}

export const Problem = ({ children }: { children: string }) =>
  children ? (
    <p role="alert" className="text-sm text-danger">
      {children}
    </p>
  ) : null;

/** The buttons of a form in a dialog. */
export function Actions({
  busy,
  onCancel,
  save,
  cancel,
}: {
  busy: boolean;
  onCancel: () => void;
  save: string;
  cancel: string;
}) {
  return (
    <div className="flex justify-end gap-2 pt-2">
      <button type="button" onClick={onCancel} className={PLAIN}>
        {cancel}
      </button>
      <button type="submit" disabled={busy} className={PRIMARY}>
        {save}
      </button>
    </div>
  );
}
