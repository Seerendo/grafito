import type { ReactNode } from "react";
import { t } from "@/app/i18n";
import { DOT } from "@/app/projects/look";

/** A state or a priority: its name says it, and the colour helps. */
export function Dot({ tag }: { tag: { name: string; color: string } }) {
  return (
    <span title={t(tag.name)} className="inline-flex max-w-56 min-w-0 items-center gap-2">
      <span
        aria-hidden="true"
        className={`size-2.5 shrink-0 rounded-full ${DOT[tag.color] ?? DOT.slate}`}
      />
      <span className="truncate">{t(tag.name)}</span>
    </span>
  );
}

export function Labeled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid content-start gap-1.5 text-sm">
      <span className="text-muted">{label}</span>
      {children}
    </label>
  );
}
