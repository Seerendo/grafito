import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The tabs of the window of a module. One click in its menu looks at something in a tab that the
 * next one uses again; a double click, or changing something in it, keeps it.
 */
export type Tab = {
  /** What it shows, as the place of the window says it. */
  key: string;
  /** Once it is known: only in memory, for it may be the name of somebody. */
  title?: string;
  /** Something written in it is not saved. */
  dirty?: boolean;
};
type Tabs = { list: Tab[]; passing: string | null };

/** `store` is of one person: only what each tab shows is kept, until the browser's tab closes. */
export function useTabs(store: string, active: string, show: (key: string) => void) {
  const [{ list, passing }, setTabs] = useState<Tabs>(() => {
    try {
      const saved: unknown = JSON.parse(sessionStorage.getItem(store) ?? "[]");
      if (Array.isArray(saved))
        return {
          list: [...new Set(saved.filter((one) => typeof one === "string"))].map((key) => ({
            key,
          })),
          passing: null,
        };
    } catch {
      // It starts with what the window shows.
    }
    return { list: [], passing: null };
  });
  // The window may be asked for something from outside: it has its tab like the rest.
  const shown = list.some((one) => one.key === active) ? list : [...list, { key: active }];
  useEffect(() => {
    setTabs((had) =>
      had.list.some((one) => one.key === active)
        ? had
        : { ...had, list: [...had.list, { key: active }] },
    );
  }, [active]);
  /** In the order they were seen: closing one goes back to the one before. */
  const seen = useRef<string[]>([]);
  useEffect(() => {
    seen.current = [...seen.current.filter((key) => key !== active), active].slice(-50);
  }, [active]);
  const keys = JSON.stringify(shown.map((one) => one.key));
  useEffect(() => {
    try {
      sessionStorage.setItem(store, keys);
    } catch {
      // They stay for as long as the window.
    }
  }, [store, keys]);

  const open = (key: string, keep = true) => {
    setTabs((had) => {
      if (had.list.some((one) => one.key === key))
        return keep && had.passing === key ? { ...had, passing: null } : had;
      const at = keep ? -1 : had.list.findIndex((one) => one.key === had.passing && !one.dirty);
      const next = [...had.list];
      if (at < 0) next.push({ key });
      else next[at] = { key };
      return { list: next, passing: keep ? had.passing : key };
    });
    show(key);
  };
  /** One, or several at once; the last one stays. */
  const close = (...keys: string[]) => {
    const at = shown.findIndex((one) => one.key === active);
    const rest = shown.filter((one) => !keys.includes(one.key));
    if (!rest.length) return;
    setTabs((had) => ({ ...had, list: rest }));
    if (!keys.includes(active)) return;
    const last = seen.current.filter((one) => rest.some((tab) => tab.key === one)).at(-1);
    show(last ?? rest[Math.min(at, rest.length - 1)]!.key);
  };
  /** One takes the place of another: what was being made is now there. */
  const swap = (from: string, to: string) => {
    const there = shown.some((one) => one.key === to);
    setTabs((had) => ({
      passing: had.passing === from ? null : had.passing,
      list: shown.flatMap((one) => (one.key !== from ? one : there ? [] : { key: to })),
    }));
    show(to);
  };
  const tell = useCallback((key: string, change: Omit<Tab, "key">) => {
    setTabs((had) => {
      const one = had.list.find((tab) => tab.key === key);
      if (!one) return had;
      const next = { ...one, ...change };
      if (next.title === one.title && Boolean(next.dirty) === Boolean(one.dirty)) return had;
      return {
        passing: next.dirty && had.passing === key ? null : had.passing,
        list: had.list.map((tab) => (tab === one ? next : tab)),
      };
    });
  }, []);
  const move = (key: string, to: number) => {
    const one = shown.find((tab) => tab.key === key)!;
    const next = shown.filter((tab) => tab.key !== key);
    next.splice(to, 0, one);
    setTabs((had) => ({ ...had, list: next }));
  };
  return { list: shown, passing, open, close, swap, tell, move };
}

/** What changes while something is out of sight reaches it when it is seen again. */
export function useWhenSeen<T>(value: T, seen: boolean): T {
  const [held, setHeld] = useState(value);
  if (seen && held !== value) setHeld(value);
  return seen ? value : held;
}

/** Tells its tab whether something in it is not saved, until it goes. */
export function useUnsaved(dirty: boolean, tell: (change: { dirty: boolean }) => void) {
  useEffect(() => {
    tell({ dirty });
  }, [dirty, tell]);
  useEffect(() => () => tell({ dirty: false }), [tell]);
}
