import { HeartPulse } from "lucide-react";
import type { ReactNode } from "react";
import { t } from "@/app/i18n";
import { moment, PLAIN } from "@/components/modules/text";
import { STATUS_NAMES, type EncounterStatus, type Patient } from "@/domain/clinic";

export function Empty({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div role="status" className="grid justify-items-center gap-3 px-4 py-10 text-center">
      <HeartPulse aria-hidden="true" className="size-9 text-faint" />
      <p className="max-w-md text-sm text-muted">{text}</p>
      {children}
    </div>
  );
}

/** There are some, but none is as it was looked for: said, with the way back to all of them. */
export function NoMatch({
  text,
  onClear,
  children,
}: {
  text: string;
  onClear: () => void;
  children?: ReactNode;
}) {
  return (
    <Empty text={text}>
      <div data-ui="no-match" className="flex flex-wrap justify-center gap-2">
        <button
          type="button"
          onClick={(event) => {
            // This button goes away: on to where the next one is looked for.
            event.currentTarget
              .closest("[data-finds]")
              ?.querySelector<HTMLElement>('input[type="search"]')
              ?.focus();
            onClear();
          }}
          className={PLAIN}
        >
          {t("Limpiar filtros")}
        </button>
        {children}
      </div>
    </Empty>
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

/** What is known of something, each with its name. */
export const Facts = ({ of }: { of: readonly (readonly [name: string, value: string])[] }) => (
  <dl className="grid grid-cols-1 gap-3 text-sm @md:grid-cols-2 @3xl:grid-cols-3">
    {of.map(([name, value]) => (
      <div key={name} className="min-w-0">
        <dt className="text-xs text-muted">{name}</dt>
        <dd className="[overflow-wrap:anywhere] whitespace-pre-line">{value || "—"}</dd>
      </div>
    ))}
  </dl>
);

/** What was done, when and by whom. */
export const History = ({
  name,
  of,
}: {
  name: string;
  of: readonly { seq: number; at: number; what: string; actor: string }[];
}) => (
  <ol data-ui={name} className="space-y-2 text-sm">
    {of.map((one) => (
      <li key={one.seq} className="flex flex-wrap gap-x-4">
        <span className="w-40 shrink-0 text-muted">{moment(one.at)}</span>
        <span className="min-w-28 flex-1">{one.what}</span>
        <span className="[overflow-wrap:anywhere] text-muted">{one.actor}</span>
      </li>
    ))}
  </ol>
);

/** Where a patient is, or whether anybody knows who they are. */
export function State({ patient }: { patient: Patient }) {
  if (patient.here) return <Status status={patient.here} />;
  return (
    <span className={patient.unidentified ? "text-danger" : "text-muted"}>
      {patient.unidentified ? t("Sin identificar") : t("Registrado")}
    </span>
  );
}
