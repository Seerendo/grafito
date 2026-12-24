import { Eye, PenLine } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { initials } from "@/app/account-profile";
import { t } from "@/app/i18n";
import { useViewers } from "@/app/viewers";
import { usePlacement } from "@/components/ui/use-placement";
import { personColor } from "@/domain/vault/live";

/** Faces shown before the rest become a number. */
const FACES = 3;

function Face({ id, name, className = "" }: { id: string; name: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={`grid size-7 shrink-0 place-items-center rounded-full text-[11px] font-semibold text-white select-none ${className}`}
      style={{ backgroundColor: personColor(id) }}
    >
      {initials(name)}
    </span>
  );
}

/**
 * Who has the document open, in the heading of every kind of document: their faces, how many
 * they are, and on a click who views and who edits. Nothing while one is alone.
 */
export function ViewersNow({
  editors = [],
  ...where
}: {
  docId: string | null;
  shareId?: string;
  /** This person is editing it, not only viewing it. */
  editing: boolean;
  shared: boolean;
  /** The editors of a note, known sooner than the rest; see app/presence.ts. */
  editors?: readonly { id: string; name: string }[];
}) {
  const { me, people } = useViewers(where);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const others = [
    ...editors.map(({ id, name }) => ({ id, name, editing: true })),
    ...people.filter((person) => !editors.some(({ id }) => id === person.id)),
  ];
  const alone = others.length === 0;
  const shown = open && !alone;
  const place = usePlacement(() => button.current, panel, shown);
  useEffect(() => {
    if (!shown) return;
    const press = (event: PointerEvent) => {
      const at = event.target as Node;
      if (!panel.current?.contains(at) && !button.current?.contains(at)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("keydown", key);
    };
  }, [shown]);
  if (alone) return null;

  const all = [
    ...(me ? [{ ...me, editing: where.editing, own: true }] : []),
    ...others.map((person) => ({ ...person, own: false })),
  ];
  const editing = all.filter((person) => person.editing).length;
  const viewing = all.length - editing;
  const said = [
    editing ? (editing === 1 ? t("1 editando") : t("{n} editando", { n: editing })) : "",
    viewing ? (viewing === 1 ? t("1 viendo") : t("{n} viendo", { n: viewing })) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <button
        ref={button}
        type="button"
        data-ui="viewers"
        aria-label={t("Personas con el documento abierto: {0}", { 0: said })}
        aria-expanded={shown}
        title={said}
        onClick={() => setOpen((now) => !now)}
        className="mx-1 flex h-9 shrink-0 items-center gap-2 rounded-full px-1 text-xs text-muted hover:bg-elevated hover:text-fg"
      >
        <span className="flex -space-x-1.5">
          {others.slice(0, FACES).map((person, index) => (
            <Face
              key={person.id}
              {...person}
              className={`ring-2 ring-surface ${index ? "compact:hidden" : ""}`}
            />
          ))}
          {others.length > FACES ? (
            <span className="grid size-7 place-items-center rounded-full bg-elevated text-[11px] font-semibold text-fg ring-2 ring-surface compact:hidden">
              +{others.length - FACES}
            </span>
          ) : null}
        </span>
        <span className="pr-1 whitespace-nowrap tabular-nums">
          <span className="hidden @2xl:inline">{said}</span>
          <span className="@2xl:hidden">{all.length}</span>
        </span>
      </button>
      {shown
        ? createPortal(
            <div
              ref={panel}
              role="dialog"
              aria-label={t("Personas con el documento abierto")}
              data-ui="viewers-list"
              className="fixed z-[60] w-64 overflow-y-auto rounded-lg border border-line bg-surface p-1.5 text-sm shadow-2xl"
              style={place}
            >
              <ul>
                {all.map((person) => (
                  <li key={person.id} className="flex min-h-10 items-center gap-2.5 px-2">
                    <Face id={person.id} name={person.name} />
                    <span className="min-w-0 flex-1 truncate text-fg">
                      {person.name}
                      {person.own ? ` (${t("tú")})` : ""}
                    </span>
                    <span className="flex shrink-0 items-center gap-1 text-xs text-muted">
                      {person.editing ? (
                        <PenLine className="size-3.5" />
                      ) : (
                        <Eye className="size-3.5" />
                      )}
                      {person.editing ? t("Editando") : t("Viendo")}
                    </span>
                  </li>
                ))}
              </ul>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
