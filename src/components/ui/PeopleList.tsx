import { X } from "lucide-react";
import { useState } from "react";
import { t } from "@/app/i18n";
import { usePeopleSearch, type Person } from "@/app/people";
import { SearchField } from "@/components/ui/SearchField";

const NOBODY: ReadonlySet<string> = new Set();

/** People found by name; `without` are left out. */
export function PeopleList({
  without = NOBODY,
  load,
  nobody,
  onPick,
  height = "max-h-72",
}: {
  /** It throws when it is not answered: nobody found is something else. */
  load: (query: string) => Promise<Person[]>;
  /** Said when there are none. */
  nobody: string;
  without?: ReadonlySet<string>;
  onPick: (person: Person) => void;
  height?: string;
}) {
  const [query, setQuery] = useState("");
  const { people, failed, again } = usePeopleSearch(load, query, NOBODY);
  const shown = people?.filter((person) => !without.has(person.id));
  return (
    <>
      <div className="flex">
        <SearchField value={query} onChange={setQuery} placeholder={t("Buscar personas")} />
      </div>
      <ul data-ui="chat-people" className={`mt-2 space-y-[3px] overflow-y-auto ${height}`}>
        {failed ? (
          <li role="alert" className="flex flex-wrap items-center gap-2 p-2 text-sm text-danger">
            {t("No se pudo buscar a las personas.")}
            <button
              type="button"
              onClick={again}
              className="h-9 rounded-md border border-line px-3 text-fg hover:bg-elevated"
            >
              {t("Reintentar")}
            </button>
          </li>
        ) : null}
        {!shown ? (
          <li className="p-2 text-sm text-faint">{t("Cargando…")}</li>
        ) : shown.length === 0 ? (
          failed ? null : (
            <li className="p-2 text-sm text-faint">{nobody}</li>
          )
        ) : (
          shown.map((person) => (
            <li key={person.id}>
              {person.off ? (
                <p data-off className="px-3 py-2 text-sm text-muted">
                  {person.name} <span className="text-xs text-faint">{person.loginName}</span>
                  <span className="block text-xs">{person.off}</span>
                </p>
              ) : (
                <button
                  type="button"
                  onClick={() => onPick(person)}
                  className="flex w-full items-baseline gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-elevated"
                >
                  <span className="truncate text-fg">{person.name}</span>
                  <span className="truncate text-xs text-faint">{person.loginName}</span>
                </button>
              )}
            </li>
          ))
        )}
      </ul>
    </>
  );
}

/** Those already chosen; a click takes one away. */
export function Chosen({ people, onDrop }: { people: Person[]; onDrop: (id: string) => void }) {
  if (!people.length) return null;
  return (
    <ul className="mb-2 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
      {people.map((person) => (
        <li key={person.id}>
          <button
            type="button"
            title={t("Quitar")}
            onClick={() => onDrop(person.id)}
            className="flex items-center gap-1 rounded-full bg-elevated py-1 pr-2 pl-3 text-xs text-fg"
          >
            {person.name}
            <X className="size-3 text-faint" />
          </button>
        </li>
      ))}
    </ul>
  );
}
