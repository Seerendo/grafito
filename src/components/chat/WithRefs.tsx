import { useSyncExternalStore, type ReactNode } from "react";
import { useDesktopWindows } from "@/app/desktop-windows";
import { findRefs, formatRef } from "@/domain/projects/refs";
import { workCodes } from "@/server/links.functions";

/**
 * A text with the packages it names as links. It is worked out here, in the browser: the server
 * never learns what a message says. Only the codes of the projects of this person are links, so
 * «CVE-2026» is not one, and nobody learns that a project exists.
 */

const AGAIN_MS = 5 * 60_000;
let codes: ReadonlySet<string> = new Set();
let asked = 0;
const waiting = new Set<() => void>();

function ask() {
  if (Date.now() - asked < AGAIN_MS) return;
  asked = Date.now();
  void workCodes()
    .catch(() => null)
    .then((answer) => {
      if (!answer) return;
      codes = new Set(answer.ok ? answer.codes : []);
      for (const tell of waiting) tell();
    });
}
const subscribe = (tell: () => void) => {
  waiting.add(tell);
  ask();
  return () => void waiting.delete(tell);
};
const NONE: ReadonlySet<string> = new Set();

export function WithRefs({ text }: { text: string }) {
  const known = useSyncExternalStore(
    subscribe,
    () => codes,
    () => NONE,
  );
  if (!known.size) return text;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const found of findRefs(text, known)) {
    const ref = formatRef(found.code, found.number);
    parts.push(
      text.slice(at, found.index),
      <a
        key={found.index}
        data-ui="work-ref"
        href={`/projects?work=${ref}`}
        onClick={(event) => {
          if (event.ctrlKey || event.metaKey || event.shiftKey) return;
          event.preventDefault();
          useDesktopWindows.getState().open({ kind: "projects", work: ref });
        }}
        className="text-accent hover:underline"
      >
        {found.text}
      </a>,
    );
    at = found.index + found.text.length;
  }
  if (!parts.length) return text;
  parts.push(text.slice(at));
  return parts;
}
