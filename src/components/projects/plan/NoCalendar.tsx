import { CalendarOff, ChevronDown } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { PLAIN } from "@/app/projects/look";

/** Where the working days are said: of all, for who configures the projects; or of this one. */
export type CalendarDoors = { all: (() => void) | null; own: (() => void) | null };

/** Below this width it is folded, until somebody chooses. */
const ROOM = 640;
/** What was last chosen, for the next tab: until the page is loaded again. */
let kept: boolean | null = null;

/** Nobody has said which days are worked: what that stops, and what it does not. */
export function NoCalendar({ doors }: { doors: CalendarDoors }) {
  const box = useRef<HTMLDivElement>(null);
  const body = useId();
  const [chosen, setChosen] = useState(kept);
  const [wide, setWide] = useState(true);
  useLayoutEffect(() => {
    const element = box.current!;
    const measure = () => setWide(element.clientWidth >= ROOM);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const open = chosen ?? wide;
  return (
    <div
      ref={box}
      role="status"
      data-ui="no-calendar"
      className="shrink-0 overflow-hidden rounded-xl border border-line text-sm"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={body}
        onClick={() => setChosen((kept = !open))}
        className="flex min-h-11 w-full items-center gap-2 px-3 text-left -outline-offset-2 hover:bg-elevated"
      >
        <CalendarOff aria-hidden="true" className="size-4 shrink-0 text-muted" />
        <span className="min-w-0 flex-1 font-medium">{t("Sin calendario laboral")}</span>
        <ChevronDown
          aria-hidden="true"
          className={`size-4 shrink-0 text-muted ${open ? "rotate-180" : ""}`}
        />
      </button>
      <div
        id={body}
        hidden={!open}
        className={open ? "flex flex-wrap items-center gap-x-4 gap-y-2 px-3 pt-1 pb-3" : undefined}
      >
        {open ? (
          <>
            <p className="min-w-0 flex-1 basis-72">
              {t(
                "Las fechas escritas a mano se ven y valen. Las automáticas (por dependencias, duración o ruta crítica) no se calculan hasta que alguien diga qué días se trabaja.",
              )}
            </p>
            {doors.all ? (
              <button type="button" onClick={doors.all} className={PLAIN}>
                {t("Calendario laboral")}
              </button>
            ) : null}
            {doors.own ? (
              <button type="button" onClick={doors.own} className={PLAIN}>
                {t("Ajustes del proyecto")}
              </button>
            ) : null}
            {doors.all || doors.own ? null : (
              <p className="text-muted">{t("Pídeselo a quien dirige el proyecto.")}</p>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}
