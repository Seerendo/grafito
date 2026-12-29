import { useEffect, useMemo, useRef, useState } from "react";
import { nameKey, nameWords } from "@/domain/people";

/** `off`: why they cannot be chosen, when they are shown all the same. */
export type Person = { id: string; name: string; loginName: string; off?: string };

/** How many names a list of people or organizations shows at once; the rest come by searching. */
export const SHOWN_PEOPLE = 100;

const matches = (person: Person, needle: string) => {
  const key = nameKey(`${person.name} ${person.loginName}`);
  return nameWords(needle).every((word) => key.includes(word));
};

/**
 * People to choose from. The server gives the first ones and those already chosen (`keep`);
 * when there are more, what is typed is searched there too. `people` is null while loading.
 * `failed`: the last search was not answered, which is not the same as nobody being found.
 */
export function usePeopleSearch(
  load: (query: string, keep: string[]) => Promise<Person[]>,
  query: string,
  keep: ReadonlySet<string>,
): { people: Person[] | null; failed: boolean; again: () => void } {
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);
  const [found, setFound] = useState<Map<string, Person> | null>(null);
  const [searching, setSearching] = useState(false);
  const all = useRef(false);
  const latest = useRef({ load, keep });
  useEffect(() => {
    latest.current = { load, keep };
  });
  const needle = query.trim().toLowerCase();

  useEffect(() => {
    if (all.current) return;
    let live = true;
    setSearching(true);
    const timer = window.setTimeout(
      () => {
        latest.current
          .load(needle, needle ? [] : [...latest.current.keep])
          .catch(() => null)
          .then((answer) => {
            if (!live) return;
            setFailed(!answer);
            const people = answer ?? [];
            if (answer && !needle) all.current = people.length < SHOWN_PEOPLE;
            setFound(
              (before) => new Map([...(before ?? []), ...people.map((p) => [p.id, p] as const)]),
            );
            setSearching(false);
          });
      },
      needle ? 200 : 0,
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [needle, round]);

  const people = useMemo(() => {
    if (!found) return null;
    const list = [...found.values()]
      .filter((person) => !needle || matches(person, needle))
      .sort((a, b) => Number(!!a.off) - Number(!!b.off) || a.name.localeCompare(b.name));
    if (!list.length && searching) return null;
    return list.slice(0, SHOWN_PEOPLE + keep.size);
  }, [found, needle, searching, keep]);
  return { people, failed, again: () => setRound((value) => value + 1) };
}

/** The same, for a list that says nothing of a search that failed. */
export const usePeople = (...search: Parameters<typeof usePeopleSearch>): Person[] | null =>
  usePeopleSearch(...search).people;

/** The first of a long list, and whatever is chosen in it. */
export function shownOf<T extends { id: string }>(list: T[], chosen: ReadonlySet<string>): T[] {
  return list.filter((item, index) => index < SHOWN_PEOPLE || chosen.has(item.id));
}

/** Those picked from such a list. */
export function useChosen(first: Person[] = []) {
  const [people, setPeople] = useState(first);
  const ids = useMemo(() => new Set(people.map((person) => person.id)), [people]);
  return {
    people,
    ids,
    add: (person: Person) =>
      setPeople((all) => (all.some((item) => item.id === person.id) ? all : [...all, person])),
    drop: (id: string) => setPeople((all) => all.filter((item) => item.id !== id)),
  };
}
