import { useVault } from "@/app/vault/store";
import { WORKER_PATH } from "@/domain/federation/search";
import { searchPass } from "@/server/visits.functions";

/**
 * Talking to another instance from this browser: only from a worker that may reach that one
 * address (routes/api/federation/search-worker.ts). Status 0: it was not reached.
 */

export type Asked = { status: number; text: string };

export function openWorker(place: string) {
  const worker = new Worker(`${WORKER_PATH}?${new URLSearchParams({ to: place })}`);
  return {
    /** One at a time. After "late" it has to be closed: an answer may still come. */
    ask: (url: string, pass: string, body: object, waitMs: number, signal: AbortSignal) =>
      new Promise<Asked | "late">((resolve) => {
        const end = (answer: Asked | "late") => {
          clearTimeout(timer);
          signal.removeEventListener("abort", stop);
          resolve(answer);
        };
        const stop = () => end({ status: 0, text: "" });
        const timer = setTimeout(() => end("late"), waitMs);
        signal.addEventListener("abort", stop);
        worker.onerror = stop;
        worker.onmessage = ({ data }: MessageEvent<Asked>) => end(data);
        worker.postMessage({ url, pass, body });
      }),
    close: () => worker.terminate(),
  };
}

/** Where to ask, as the server of here says it (server/visits.functions.ts). */
export type Elsewhere = { id: string; name: string; url: string; home: string };
export type Failed = "unreached" | "late" | "refused" | "unavailable" | "busy" | "strange";

const FAILED: Record<number, Failed> = {
  0: "unreached",
  403: "refused",
  429: "busy",
  503: "unavailable",
};

type PassKind = "search" | "calendar" | "news" | "work";

/** Only in memory, and for whoever is in. */
const passes = new Map<string, { pass: string; until: number }>();

async function passFor(kind: PassKind, to: string, fresh: boolean) {
  const key = `${useVault.getState().owner}:${kind}:${to}`;
  const held = passes.get(key);
  if (!fresh && held && held.until - 30_000 > Date.now()) return held.pass;
  const given = await searchPass({ data: { to, kind } });
  if (!given.ok) return null;
  passes.set(key, given);
  return given.pass;
}

/** One question to one of them, and what it answered, checked by `read`. */
export async function askPlace<Answer>(
  place: Elsewhere,
  question: {
    kind: PassKind;
    path: string;
    body: object;
    waitMs: number;
    read(answer: unknown): Answer;
  },
  signal: AbortSignal,
): Promise<{ ok: true; answer: Answer } | { ok: false; why: Failed }> {
  const { kind, path, body, waitMs, read } = question;
  // A pass from before may be no longer good: somebody was let in again, or a key changed.
  for (const fresh of [false, true]) {
    const pass = await passFor(kind, place.id, fresh).catch(() => null);
    if (!pass) return { ok: false, why: "refused" };
    const worker = openWorker(place.id);
    const said = await worker
      .ask(place.url + path, pass, body, waitMs, signal)
      .finally(() => worker.close());
    if (said === "late") return { ok: false, why: "late" };
    if (said.status === 403 && !fresh) continue;
    if (said.status !== 200) return { ok: false, why: FAILED[said.status] ?? "strange" };
    try {
      return { ok: true, answer: read(JSON.parse(said.text)) };
    } catch {
      return { ok: false, why: "strange" };
    }
  }
  return { ok: false, why: "refused" };
}
