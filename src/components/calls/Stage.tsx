import { ChevronLeft, ChevronRight, MonitorUp } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { shareScreen, useSession, type Seat } from "@/app/calls/session";
import { t } from "@/app/i18n";
import { columnsFor, planFor } from "@/domain/calls";
import { Tile, Video } from "./Tile";

const GAP = 8;

function useSize() {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(() =>
      setSize({ width: element.clientWidth, height: element.clientHeight }),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}

/**
 * The people of the call: all alike, or one large (a shared screen, or whoever was pinned) with the
 * others beside it. Only as many as the plan says are drawn at once (domain/calls.ts); the rest are
 * on the next pages, and whoever speaks comes to the first.
 */
export function Stage({
  pinned,
  onPin,
}: {
  pinned: string | null;
  onPin: (id: string | null) => void;
}) {
  const seats = useSession((state) => state.seats);
  const sharing = useSession((state) => state.screen);
  const people = useSession((state) => state.call?.people);
  const hands = useMemo(
    () => new Set(people?.filter((person) => person.hand).map((person) => person.id)),
    [people],
  );
  const plan = planFor(Math.max(2, seats.length));
  const fixed = seats.find((seat) => seat.id === pinned) ?? null;
  // A screen just shared comes first; one's own is not shown to oneself: it would mirror for ever.
  const shown = fixed?.screen
    ? fixed
    : fixed
      ? null
      : (seats.find((seat) => seat.screen && !seat.me) ?? null);
  const large = shown ?? fixed;
  const [box, size] = useSize();
  const wide = size.width > size.height * 1.2;

  const others = large && !shown ? seats.filter((seat) => seat.id !== large.id) : seats;
  const perPage = large ? Math.min(plan.tiles, wide ? 4 : 3) : plan.tiles;
  const pages = Math.max(1, Math.ceil(others.length / perPage));
  const [wanted, setPage] = useState(0);
  const page = Math.min(wanted, pages - 1);
  const here = others.slice(page * perPage, (page + 1) * perPage);

  const tile = (seat: Seat, quality: "low" | "medium" | "high") => (
    <Tile
      seat={seat}
      quality={quality}
      hand={hands.has(seat.id)}
      pinned={seat.id === pinned}
      onPin={() => onPin(seat.id === pinned ? null : seat.id)}
    />
  );

  const columns = columnsFor(here.length, size.width, size.height);
  const rows = Math.max(1, Math.ceil(here.length / columns));
  const width = Math.floor(
    Math.min(
      (size.width - GAP * (columns - 1)) / columns,
      ((size.height - GAP * (rows - 1)) / rows) * (here.length > 1 ? 16 / 9 : 2.2),
    ),
  );
  const height = Math.floor(
    Math.min(
      (size.height - GAP * (rows - 1)) / rows,
      here.length > 2 ? (width * 9) / 16 : Infinity,
    ),
  );
  return (
    <div data-ui="call-stage" className="flex min-h-0 flex-1 flex-col gap-2 p-2">
      {sharing ? (
        <div className="flex shrink-0 items-center justify-center gap-3 rounded-md bg-accent/15 px-3 py-1.5 text-sm">
          <MonitorUp className="size-4 text-accent" />
          {t("Estás compartiendo tu pantalla.")}
          <button
            type="button"
            onClick={() => void shareScreen(false)}
            className="h-8 rounded-md border border-line px-2 hover:bg-elevated"
          >
            {t("Dejar de compartir")}
          </button>
        </div>
      ) : null}
      <div ref={box} className="relative min-h-0 flex-1 overflow-hidden">
        {!size.width ? null : large ? (
          <div className={`flex size-full gap-2 ${wide ? "" : "flex-col"}`}>
            <div className="relative min-h-0 min-w-0 flex-1">
              {shown?.screen ? (
                <div
                  data-ui="call-screen"
                  data-person={shown.id}
                  className="relative size-full overflow-hidden rounded-lg bg-black"
                >
                  <Video
                    picture={shown.screen}
                    quality="high"
                    whole
                    label={t("Pantalla de {0}", { 0: shown.name })}
                  />
                  <span className="absolute bottom-1.5 left-1.5 rounded-md bg-black/60 px-2 py-1 text-xs text-white">
                    {t("Pantalla de {0}", { 0: shown.name })}
                  </span>
                </div>
              ) : (
                tile(large, plan.focus)
              )}
            </div>
            {here.length ? (
              <div
                className={`flex shrink-0 gap-2 ${wide ? "w-1/5 min-w-36 flex-col" : "h-1/5 min-h-24"}`}
              >
                {here.map((seat) => (
                  <div key={seat.id} className="min-h-0 min-w-0 flex-1">
                    {tile(seat, "low")}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="flex size-full flex-wrap content-center items-center justify-center gap-2">
            {here.map((seat) => (
              <div key={seat.id} style={{ width, height }}>
                {tile(seat, here.length === 1 ? plan.focus : plan.grid)}
              </div>
            ))}
          </div>
        )}
      </div>
      {pages > 1 ? (
        <nav
          aria-label={t("Páginas de personas")}
          className="flex shrink-0 items-center justify-center gap-3 text-sm text-muted"
        >
          <button
            type="button"
            aria-label={t("Página anterior")}
            disabled={!page}
            onClick={() => setPage(page - 1)}
            className="grid size-9 place-items-center rounded-md hover:bg-elevated disabled:opacity-40"
          >
            <ChevronLeft className="size-4" />
          </button>
          <span data-ui="call-page">
            {page + 1} / {pages}
          </span>
          <button
            type="button"
            aria-label={t("Página siguiente")}
            disabled={page >= pages - 1}
            onClick={() => setPage(page + 1)}
            className="grid size-9 place-items-center rounded-md hover:bg-elevated disabled:opacity-40"
          >
            <ChevronRight className="size-4" />
          </button>
        </nav>
      ) : null}
    </div>
  );
}
