import { useSyncExternalStore } from "react";
import { workCodes } from "@/server/links.functions";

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

/** The codes of the projects of this person. */
export const useWorkCodes = () =>
  useSyncExternalStore(
    subscribe,
    () => codes,
    () => NONE,
  );
