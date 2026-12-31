import { ChevronRight, Search, Star } from "lucide-react";
import { useState } from "react";
import { t } from "@/app/i18n";
import type { PermissionKey } from "@/domain/permissions";
import { foldText } from "@/domain/search-text";
import { keep, leaves, MENU, type Entry, type SectionId } from "./sections";

const STORE = "grafito-clinic-starred";
const readStarred = (): string[] => {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORE) ?? "[]");
    return Array.isArray(saved) ? saved.filter((one) => typeof one === "string") : [];
  } catch {
    return [];
  }
};

/**
 * The tree on the left: what is written on top finds a line, and the starred ones go first. A
 * click looks at one, and a double click keeps it in its tab.
 */
export function Menu({
  section,
  can,
  onPick,
}: {
  section: SectionId | null;
  can: (key: PermissionKey) => boolean;
  onPick: (id: SectionId, keep: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  const [closed, setClosed] = useState<string[]>([]);
  const [starred, setStarred] = useState(readStarred);
  const wanted = foldText(query.trim());
  const flip = (list: string[], id: string) =>
    list.includes(id) ? list.filter((one) => one !== id) : [...list, id];
  const star = (id: string) => {
    const next = flip(starred, id);
    setStarred(next);
    try {
      localStorage.setItem(STORE, JSON.stringify(next));
    } catch {
      // It stays for as long as the window.
    }
  };
  const row = "flex h-11 w-full items-center text-sm @3xl:h-8";
  const draw = (entries: readonly Entry[], depth: number) => (
    <ul>
      {entries.map((entry) => {
        const { id, name, icon: Icon, opens, inside } = entry;
        const open = wanted !== "" || !closed.includes(id);
        const current = opens === section;
        const pad = { paddingLeft: `${0.5 + depth * 1.125}rem` };
        const label = (
          <>
            <ChevronRight
              aria-hidden="true"
              className={`size-3.5 shrink-0 text-faint ${opens ? "invisible" : ""} ${open ? "rotate-90" : ""}`}
            />
            <Icon
              aria-hidden="true"
              className={`size-4 shrink-0 ${current ? "text-accent" : "text-muted"}`}
            />
            <span className="truncate">{t(name)}</span>
          </>
        );
        return (
          <li key={id}>
            {opens ? (
              <div
                className={`flex ${current ? "bg-accent/15 shadow-[inset_2px_0_0_var(--color-accent)]" : "hover:bg-elevated"}`}
              >
                <button
                  type="button"
                  aria-current={current ? "page" : undefined}
                  onClick={() => onPick(opens, false)}
                  onDoubleClick={() => onPick(opens, true)}
                  style={pad}
                  className={`${row} min-w-0 flex-1 gap-1.5 text-left`}
                >
                  {label}
                </button>
                <button
                  type="button"
                  aria-pressed={starred.includes(id)}
                  aria-label={t("Favorito: {0}", { 0: t(name) })}
                  title={t("Favorito")}
                  onClick={() => star(id)}
                  className="grid w-11 shrink-0 place-items-center @3xl:w-8"
                >
                  <Star
                    aria-hidden="true"
                    className={`size-4 ${starred.includes(id) ? "fill-accent text-accent" : "text-faint"}`}
                  />
                </button>
              </div>
            ) : (
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setClosed((had) => flip(had, id))}
                style={pad}
                className={`${row} gap-1.5 text-left hover:bg-elevated`}
              >
                {label}
              </button>
            )}
            {inside && open ? draw(inside, depth + 1) : null}
          </li>
        );
      })}
    </ul>
  );
  const shown = keep(MENU, can, wanted);
  const first = leaves(shown).filter((entry) => starred.includes(entry.id));
  return (
    <nav aria-label={t("Salud")} className="flex h-full min-h-0 flex-col">
      <label className="flex h-11 shrink-0 items-center gap-1 border-b border-line bg-inset px-3 @3xl:h-9">
        <Search aria-hidden="true" className="size-4 shrink-0 text-faint" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("Buscar en el menú")}
          aria-label={t("Buscar en el menú")}
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent pl-2 text-sm caret-accent outline-none placeholder:indent-1 placeholder:text-faint"
        />
      </label>
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {first.length ? (
          <div data-ui="clinic-starred" className="mb-1 border-b border-line pb-1">
            {draw(first, 0)}
          </div>
        ) : null}
        <div data-ui="clinic-tree">{draw(shown, 0)}</div>
        {shown.length ? null : (
          <p className="px-3 py-2 text-sm text-muted">{t("No hay ninguno.")}</p>
        )}
      </div>
    </nav>
  );
}
