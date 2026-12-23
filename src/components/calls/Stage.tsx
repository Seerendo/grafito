import { ChevronLeft, ChevronRight, MonitorUp } from "lucide-react";
import { useMemo, useState } from "react";
import { useChoices } from "@/app/calls/choices";
import { shareScreen, useSession, type Seat } from "@/app/calls/session";
import { t } from "@/app/i18n";
import { gridFor, planFor } from "@/domain/calls";
import { Tile, Video } from "./Tile";
import { useSize } from "./use-size";

const GAP = 8;
/** The small pictures beside a large one. */
const SIDE = { width: 208, height: 117 };

/**
 * The people of the call: all alike, or one large (a shared screen, whoever was pinned or whoever
 * speaks) with the others beside it. Of two, the other one fills it and one's own picture floats in a
 * corner. Only as many as the plan says are drawn at once (domain/calls.ts); the rest are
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
  const speaker = useSession((state) => state.speaker);
  const view = useChoices((state) => state.view);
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
  // Somebody large: whoever speaks, when asked for, and always the other one of two.
  const talks =
    view === "speaker" || (view === "auto" && seats.length === 2)
      ? (seats.find((seat) => seat.id === speaker) ?? seats.find((seat) => !seat.me) ?? null)
      : null;
  const large = shown ?? fixed ?? talks;
  const [box, size] = useSize<HTMLDivElement>();
  const wide = size.width > size.height * 1.2;

  const others = large && !shown ? seats.filter((seat) => seat.id !== large.id) : seats;
  const floats = !shown && large !== null && others.length === 1;
  const fit = wide
    ? Math.floor((size.height + GAP) / (SIDE.height + GAP))
    : Math.floor((size.width + GAP) / (104 + GAP));
  const perPage = large ? Math.max(1, Math.min(plan.tiles, fit, 6)) : plan.tiles;
  const pages = Math.max(1, Math.ceil(others.length / perPage));
  const [wanted, setPage] = useState(0);
  const page = Math.min(wanted, pages - 1);
  const here = others.slice(page * perPage, (page + 1) * perPage);

  const tile = (seat: Seat, quality: "low" | "medium" | "high", small = false) => (
    <Tile
      seat={seat}
      quality={quality}
      hand={hands.has(seat.id)}
      pinned={seat.id === pinned}
      small={small}
      onPin={() => onPin(seat.id === pinned ? null : seat.id)}
    />
  );

  const grid = gridFor(here.length, size.width, size.height, GAP);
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
                  className="relative size-full overflow-hidden rounded-xl bg-black"
                >
                  <Video
                    picture={shown.screen}
                    quality="high"
                    whole
                    label={t("Pantalla de {0}", { 0: shown.name })}
                  />
                  <span className="absolute bottom-2 left-2 rounded-md bg-black/60 px-2.5 py-1 text-sm text-white">
                    {t("Pantalla de {0}", { 0: shown.name })}
                  </span>
                </div>
              ) : (
                tile(large, plan.focus)
              )}
            </div>
            {floats ? (
              <div
                data-ui="call-float"
                className={`absolute right-3 bottom-3 rounded-xl shadow-2xl ${wide ? "aspect-video w-1/5 max-w-72 min-w-40" : "aspect-3/4 w-28"}`}
              >
                {tile(here[0]!, "low", true)}
              </div>
            ) : here.length ? (
              <div className={`flex shrink-0 justify-center gap-2 ${wide ? "flex-col" : ""}`}>
                {here.map((seat) => (
                  <div
                    key={seat.id}
                    className={wide ? "" : "h-24 max-w-44 min-w-0 flex-1"}
                    style={wide ? SIDE : undefined}
                  >
                    {tile(seat, "low", true)}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="flex size-full flex-wrap content-center items-center justify-center gap-2">
            {here.map((seat) => (
              <div key={seat.id} style={{ width: grid.width, height: grid.height }}>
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
            className="grid size-8 place-items-center rounded-md hover:bg-elevated disabled:opacity-40"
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
            className="grid size-8 place-items-center rounded-md hover:bg-elevated disabled:opacity-40"
          >
            <ChevronRight className="size-4" />
          </button>
        </nav>
      ) : null}
    </div>
  );
}
