import { useCallback, useEffect, useRef, useState } from "react";

export type PageAsk = { query: string; page: number };

/**
 * A list the server searches and gives a page at a time. What is on the screen stays there while
 * the next answer comes; `data` is null until the first one. `reload` asks for the same page
 * again, after a change in it.
 */
export function usePaged<Answer extends { ok: true; more: boolean } | { ok: false }>(
  load: (ask: PageAsk) => Promise<Answer>,
) {
  type Page = Extract<Answer, { ok: true }>;
  const [query, setText] = useState("");
  const [page, setPage] = useState(0);
  const [data, setData] = useState<Page | null>(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef({ load, query, page });
  useEffect(() => {
    latest.current = { load, query, page };
  });
  // Only the answer to the last question is shown, and whoever asked before waits for it too:
  // after a reload, what is on the screen is never older than it.
  const asked = useRef(0);
  const last = useRef<Promise<void>>(Promise.resolve());
  const reload = useCallback((): Promise<void> => {
    const turn = ++asked.current;
    const run = async () => {
      const ask = latest.current;
      const answer = await ask
        .load({ query: ask.query.trim(), page: ask.page })
        .catch(() => ({ ok: false as const }));
      if (turn !== asked.current) return last.current;
      setFailed(!answer.ok);
      if (answer.ok) setData(answer as Page);
    };
    last.current = run();
    return last.current;
  }, []);

  const typed = useRef("");
  useEffect(() => {
    const wait = typed.current === query ? 0 : 200;
    typed.current = query;
    const timer = window.setTimeout(() => void reload(), wait);
    return () => window.clearTimeout(timer);
  }, [query, page, reload]);
  useEffect(
    () => () => {
      // Closed: nobody waits for what was still on its way.
      asked.current += 1;
      last.current = Promise.resolve();
    },
    [],
  );

  const setQuery = useCallback((text: string) => {
    setText(text);
    setPage(0);
  }, []);
  /** Whether there is more than what is seen: a short list needs neither pages nor search. */
  const long = page > 0 || query !== "" || Boolean(data?.more);
  return { data, failed, query, setQuery, page, setPage, reload, long };
}
