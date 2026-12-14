/**
 * Ending an Office editor session when its frame goes away.
 *
 * Removing the editor's iframe drops its socket without a close handshake, and Collabora keeps
 * that view in the document for about five seconds more. Reopening the file in that time joins
 * the same live document instead of loading the saved one, and there the first click on a
 * spreadsheet form control (a checkbox) is often lost: the box cannot be unticked. Telling the
 * editor to close first (Action_Close, which closes only this view and never drops unsaved work)
 * lets Collabora save and unload at once, so the next open loads the file afresh.
 */

const CLOSE = JSON.stringify({ MessageId: "Action_Close" });

/** The parts of a window this needs, so tests can pass a stand-in. */
export type EditorWindow = {
  postMessage: (message: string, targetOrigin: string) => void;
  dispatchEvent: (event: Event) => boolean;
  MessageEvent: typeof MessageEvent;
};

/**
 * Close the editor in `target` (the iframe's contentWindow). An editor on the page's own origin
 * (behind Grafito's gateway) gets the message at once, as a message event from the host page,
 * because a posted message would wait for a task the removed frame never runs. One on another
 * origin can only be posted to; that is the best this page can do there.
 */
export function closeEditorSession(
  target: EditorWindow | null | undefined,
  editorOrigin: string,
  host: { origin: string; window: unknown },
): "dispatched" | "posted" | "none" {
  if (!target) return "none";
  if (editorOrigin === host.origin) {
    try {
      // Reading the frame's own MessageEvent throws for a cross-origin frame.
      const Event = target.MessageEvent;
      target.dispatchEvent(
        new Event("message", {
          data: CLOSE,
          origin: host.origin,
          source: host.window as MessageEventSource,
        }),
      );
      return "dispatched";
    } catch {
      // Not reachable after all (sandboxing, another origin): post instead.
    }
  }
  try {
    target.postMessage(CLOSE, editorOrigin);
    return "posted";
  } catch {
    return "none";
  }
}
