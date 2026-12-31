import { HeartPulse } from "lucide-react";
import type { ReactNode } from "react";
import { t } from "@/app/i18n";
import { STATUS_NAMES, type EncounterStatus } from "@/domain/clinic";

export function Empty({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div className="grid justify-items-center gap-3 p-10 text-center">
      <HeartPulse aria-hidden="true" className="size-9 text-faint" />
      <p className="max-w-md text-sm text-muted">{text}</p>
      {children}
    </div>
  );
}

const LOOKS: Record<EncounterStatus, string> = {
  arrived: "border-accent/60 text-fg",
  "in-progress": "border-accent bg-accent text-accent-fg",
  finished: "border-line text-muted",
  cancelled: "border-line text-faint line-through",
};
export const Status = ({ status }: { status: EncounterStatus }) => (
  <span
    className={`inline-block rounded-full border px-2.5 py-0.5 text-xs whitespace-nowrap ${LOOKS[status]}`}
  >
    {t(STATUS_NAMES[status])}
  </span>
);
