import assert from "node:assert/strict";
import { test } from "node:test";
import { closeEditorSession, type EditorWindow } from "../../src/app/office-close.ts";

const HOST = { origin: "https://grafito.example", window: { name: "host page" } };

/** A frame window that records what reaches it. */
function frame(options: { crossOrigin?: boolean; postThrows?: boolean } = {}) {
  const posted: { message: string; origin: string }[] = [];
  const dispatched: { type: string; data: unknown; origin: string; source: unknown }[] = [];
  class FakeMessageEvent {
    type: string;
    data: unknown;
    origin: string;
    source: unknown;
    constructor(type: string, init: { data: unknown; origin: string; source: unknown }) {
      this.type = type;
      this.data = init.data;
      this.origin = init.origin;
      this.source = init.source;
    }
  }
  const target = {
    postMessage(message: string, origin: string) {
      if (options.postThrows) throw new Error("detached");
      posted.push({ message, origin });
    },
    dispatchEvent(event: Event) {
      dispatched.push(event as unknown as (typeof dispatched)[number]);
      return true;
    },
    get MessageEvent() {
      if (options.crossOrigin) throw new Error("SecurityError: cross-origin frame");
      return FakeMessageEvent as unknown as typeof MessageEvent;
    },
  } satisfies EditorWindow;
  return { target, posted, dispatched };
}

test("an editor behind Grafito's gateway gets Action_Close at once, from the host page", () => {
  const editor = frame();
  assert.equal(closeEditorSession(editor.target, HOST.origin, HOST), "dispatched");
  assert.equal(editor.posted.length, 0, "not posted: the removed frame would never read it");
  assert.equal(editor.dispatched.length, 1);
  const [event] = editor.dispatched;
  assert.equal(event!.type, "message");
  assert.deepEqual(JSON.parse(String(event!.data)), { MessageId: "Action_Close" });
  // Collabora only takes messages from its parent's origin.
  assert.equal(event!.origin, HOST.origin);
  assert.equal(event!.source, HOST.window);
});

test("an editor on another origin is posted to, aimed at that origin", () => {
  const editor = frame({ crossOrigin: true });
  assert.equal(closeEditorSession(editor.target, "https://office.example", HOST), "posted");
  assert.deepEqual(editor.posted, [
    { message: JSON.stringify({ MessageId: "Action_Close" }), origin: "https://office.example" },
  ]);
  assert.equal(editor.dispatched.length, 0);
});

test("a same-origin frame that turns out unreachable falls back to posting", () => {
  const editor = frame({ crossOrigin: true });
  assert.equal(closeEditorSession(editor.target, HOST.origin, HOST), "posted");
  assert.equal(editor.posted[0]!.origin, HOST.origin);
});

test("no frame, or one already gone, is left alone without throwing", () => {
  assert.equal(closeEditorSession(null, HOST.origin, HOST), "none");
  assert.equal(closeEditorSession(undefined, HOST.origin, HOST), "none");
  const gone = frame({ crossOrigin: true, postThrows: true });
  assert.equal(closeEditorSession(gone.target, "https://office.example", HOST), "none");
});
