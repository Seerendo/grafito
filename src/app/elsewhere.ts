import { WORKER_PATH } from "@/domain/federation/search";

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
