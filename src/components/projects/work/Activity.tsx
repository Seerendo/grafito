import { ArrowDownNarrowWide, ArrowUpNarrowWide } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { useChanges } from "@/app/projects/changes";
import { PLAIN } from "@/app/projects/look";
import type { Ticket } from "@/server/desk/tickets";
import type { ReadPackage } from "@/server/projects/package-parts";
import { Comments } from "./Comments";
import { ChangeEntry, EmptyChange } from "./PackageHistory";

const SHOWS = { all: "Todo", comments: "Comentarios", changes: "Cambios" };
type Shows = keyof typeof SHOWS;
let kept: Shows = "all";
/** Which end the latest is at, kept in this browser. */
const ORDER = "grafito:activity-order";

/** All that happened in a package, as a conversation: what was said, and each field that changed. */
export function Activity({
  pkg,
  me,
  people,
  ticket,
  pass,
  stamp,
  onChange,
}: {
  pkg: ReadPackage;
  me: string;
  people: { id: string; name: string }[];
  ticket: Ticket | null;
  /** Opens the files of the package. */
  pass: string;
  /** Changes when the package is read again. */
  stamp: number;
  onChange: () => void;
}) {
  const [shows, setShows] = useState(kept);
  const [newest, setNewest] = useState<"last" | "first">(() =>
    localStorage.getItem(ORDER) === "first" ? "first" : "last",
  );
  const section = useRef<HTMLElement>(null);
  const [emptying, setEmptying] = useState<number | null>(null);
  const { changes, more, error, load } = useChanges(pkg.id, stamp);
  // The latest is beside where one writes: it opens there, and goes there after commenting.
  const mine = pkg.comments.filter((one) => one.authorId === me && !one.replyTo).length;
  const ready = changes !== null;
  useEffect(() => {
    if (!ready || newest === "first") return;
    const body = section.current?.closest('[data-ui="work-body"]');
    body?.scrollTo({ top: body.scrollHeight });
  }, [ready, newest, shows, mine]);
  const older =
    more && shows !== "comments" ? (
      <button
        type="button"
        onClick={() => void load(changes?.at(-1)?.id)}
        className={`${PLAIN} justify-self-center`}
      >
        {t("Ver anteriores")}
      </button>
    ) : null;
  const other = newest === "last" ? "first" : "last";
  const order = newest === "last" ? t("Lo más nuevo, primero") : t("Lo más nuevo, al final");
  const Order = newest === "last" ? ArrowDownNarrowWide : ArrowUpNarrowWide;
  const entries = (changes ?? []).map((entry) => ({
    key: `change:${entry.id}`,
    at: entry.at,
    element: <ChangeEntry entry={entry} manages={pkg.may.manage} onEmpty={setEmptying} />,
  }));
  return (
    <section
      ref={section}
      data-ui="work-activity"
      aria-label={t("Actividad")}
      className="grid gap-4"
    >
      <div role="group" aria-label={t("Qué se ve")} className="flex flex-wrap gap-1.5">
        {(Object.keys(SHOWS) as Shows[]).map((one) => (
          <button
            key={one}
            type="button"
            aria-pressed={shows === one}
            onClick={() => {
              kept = one;
              setShows(one);
            }}
            className={`h-10 rounded-md px-3 text-sm ${
              shows === one
                ? "bg-elevated font-medium text-fg"
                : "text-muted hover:bg-elevated hover:text-fg"
            }`}
          >
            {t(SHOWS[one])}
          </button>
        ))}
        <button
          type="button"
          aria-label={order}
          title={order}
          onClick={() => {
            localStorage.setItem(ORDER, other);
            setNewest(other);
          }}
          className="ml-auto grid size-10 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
        >
          <Order className="size-4" />
        </button>
      </div>
      {newest === "last" ? older : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {t(error)}
        </p>
      ) : null}
      {!changes && !error ? <p className="text-sm text-muted">{t("Cargando…")}</p> : null}
      <Comments
        pkg={pkg}
        me={me}
        people={people}
        ticket={ticket}
        pass={pass}
        among={shows === "comments" ? [] : entries}
        more={shows === "all" && more ? (entries.at(-1)?.at ?? null) : null}
        says={shows !== "changes"}
        newest={newest}
        onChange={onChange}
      />
      {newest === "first" ? older : null}
      {emptying !== null ? (
        <EmptyChange
          id={pkg.id}
          changeId={emptying}
          onClose={() => setEmptying(null)}
          onDone={load}
        />
      ) : null}
    </section>
  );
}
