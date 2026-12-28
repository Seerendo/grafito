import { useEffect, useRef, type RefObject } from "react";
import { t } from "@/app/i18n";
import type { ProjectsPlace } from "@/domain/vault/windows";

type Place = { kind: "projects" } & ProjectsPlace;
/** Where a package was opened from: the place, how far it was scrolled, and what was pressed. */
type Origin = {
  place: Place;
  /** The package that is seen now, to not go back from one that was opened another way. */
  work: string;
  ref: string;
  /** Of each element from the package outwards. */
  scrolls: [number, number][];
  /** Which of the buttons of its row. */
  button: number;
};

const LISTS = '[data-ui="work-views"], [data-ui="work-list"]';
const BUTTONS = "button, a[href]";
/** The package they have just come back from, for what opens over the page. */
let returned: { ref: string; at: number } | null = null;
export const cameBackFrom = () =>
  returned && performance.now() - returned.at < 15_000 ? returned.ref : null;
/** How long is waited for what was there to be read again. */
const WAIT_MS = 4000;

const rowOf = (screen: HTMLElement, ref: string) =>
  screen.querySelector<HTMLElement>(`[data-work="${CSS.escape(ref)}"]`);
function* outwards(from: HTMLElement, screen: HTMLElement) {
  for (let one: HTMLElement | null = from; one && one !== screen; one = one.parentElement)
    yield one;
}

/** Opening a package and coming back leaves everything as it was: place, scroll and focus. */
export function useOrigin(screen: RefObject<HTMLDivElement | null>, place: Place | null) {
  const origin = useRef<Origin | null>(null);
  const coming = useRef<Origin | null>(null);
  useEffect(() => {
    const from = coming.current;
    if (!from || place?.work) return;
    coming.current = null;
    const until = performance.now() + WAIT_MS;
    const timer = setInterval(() => {
      const root = screen.current;
      const late = performance.now() > until;
      if (!root || document.hidden) return void (late && clearInterval(timer));
      const row = rowOf(root, from.ref);
      // It may no longer be there: the list, at least, goes back to where it was.
      const start = row ?? (late ? root.querySelector<HTMLElement>(LISTS) : null);
      if (!start) return void (late && clearInterval(timer));
      clearInterval(timer);
      // The outer ones are the same; the inner ones may not be all there.
      const chain = [...outwards(start, root)];
      for (let at = 1; at <= Math.min(chain.length, from.scrolls.length); at += 1)
        [chain.at(-at)!.scrollTop, chain.at(-at)!.scrollLeft] = from.scrolls.at(-at)!;
      const target = row?.matches(BUTTONS)
        ? row
        : (row?.querySelectorAll<HTMLElement>(BUTTONS)[from.button] ?? null);
      target?.focus({ preventScroll: true });
    }, 50);
    return () => clearInterval(timer);
  }, [place, screen]);

  return {
    /** A package is opened from a place, or from another package (`from` null, and which one). */
    leave(from: Place | null, work: string, before?: string) {
      if (!from) {
        if (origin.current && origin.current.work === before) origin.current.work = work;
        else origin.current = null;
        return;
      }
      returned = null;
      const root = screen.current;
      const row = root && rowOf(root, work);
      const active = document.activeElement;
      const start =
        row ?? (active instanceof HTMLElement && root?.contains(active) ? active : null);
      origin.current = {
        place: from,
        work,
        ref: work,
        scrolls:
          root && start
            ? [...outwards(start, root)].map((one) => [one.scrollTop, one.scrollLeft])
            : [],
        button: row
          ? Math.max(0, [...row.querySelectorAll(BUTTONS)].indexOf(active as Element))
          : 0,
      };
    },
    /** What the page of a package needs for its way back; nothing if it was opened by its link. */
    back(work: string, go: (place: Place) => void): { onBack?: () => void; backTo?: string } {
      const from = origin.current;
      if (from?.work !== work) return {};
      return {
        onBack: () => {
          coming.current = from;
          returned = { ref: from.ref, at: performance.now() };
          origin.current = null;
          go(from.place);
        },
        backTo: from.place.project
          ? t("Volver al proyecto")
          : from.place.tab === "tareas"
            ? t("Volver a Mis tareas")
            : t("Volver"),
      };
    },
  };
}
