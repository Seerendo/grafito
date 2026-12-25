/**
 * Parts of the interface are downloaded when they are opened. A tab from before an update asks
 * for files the server no longer has, and only a reload brings the new ones: a browser may
 * remember the failure, and React does.
 */

/** How Chrome, Firefox, Safari and Vite's own loader say it. */
const SAID = [
  "failed to fetch dynamically imported module",
  "error loading dynamically imported module",
  "importing a module script failed",
  "unable to preload css",
];

export function isMissingPart(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const text = message.toLowerCase();
  return SAID.some((words) => text.includes(words));
}

/**
 * Whether the page can be reloaded: without an answer from the server, a reload would swap what
 * is still open for the browser's own error page.
 */
export async function serverAnswers(ask: typeof fetch = fetch): Promise<boolean> {
  try {
    const answer = await ask("/api/health", {
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
    return answer.ok;
  } catch {
    return false;
  }
}
