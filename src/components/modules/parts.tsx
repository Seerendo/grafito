import type { ReactNode } from "react";
import { PLAIN, PRIMARY } from "./text";

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="text-muted">{label}</span>
      <span className="mt-1 block">{children}</span>
    </label>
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
