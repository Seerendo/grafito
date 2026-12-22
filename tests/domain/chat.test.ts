import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyEvent,
  linkPieces,
  mergeMessages,
  takeEvents,
  totalUnread,
  type ChatMessage,
  type Mark,
} from "../../src/domain/chat.ts";

const message = (seq: number, authorId = "ana", conversationId = "c"): ChatMessage => ({
  conversationId,
  seq,
  id: `m${seq}`,
  authorId,
  author: authorId,
  kind: "text",
  text: `mensaje ${seq}`,
  at: seq,
  editedAt: null,
  deleted: false,
});
const arrives = (marks: Record<string, Mark>, seq: number, author = "ana") =>
  applyEvent(marks, { type: "message", message: message(seq, author), name: "" }, "yo");

test("lo no leído sube con lo de otros, y lo repetido no cuenta dos veces", () => {
  let marks = arrives({}, 7);
  assert.equal(totalUnread(marks), 1);
  marks = arrives(marks, 8);
  assert.equal(totalUnread(marks), 2);
  assert.equal(arrives(marks, 8), marks);
  assert.equal(arrives(marks, 7), marks);
});

test("escribir es haber leído, también desde otro aparato", () => {
  assert.equal(totalUnread(arrives(arrives({}, 7), 8, "yo")), 0);
});

test("leer no va hacia atrás y silenciar no cuenta", () => {
  let marks = arrives(arrives({}, 7), 8);
  marks = applyEvent(marks, { type: "read", conversationId: "c", seq: 7 }, "yo");
  assert.equal(totalUnread(marks), 1);
  assert.equal(applyEvent(marks, { type: "read", conversationId: "c", seq: 6 }, "yo"), marks);
  const mark = { ...marks.c!, muted: true };
  marks = applyEvent(marks, { type: "conversation", conversationId: "c", mark }, "yo");
  assert.equal(totalUnread(arrives(marks, 9)), 0);
  assert.deepEqual(applyEvent(marks, { type: "gone", conversationId: "c" }, "yo"), {});
});

test("los mensajes quedan en orden, sin repetir, con su última versión", () => {
  const edited = { ...message(2), text: "otro" };
  const all = mergeMessages([message(2), message(3)], [message(1), edited]);
  assert.deepEqual(
    all.map((item) => [item.seq, item.text]),
    [
      [1, "mensaje 1"],
      [2, "otro"],
      [3, "mensaje 3"],
    ],
  );
  assert.equal(mergeMessages(all, [message(4)]).length, 4);
});

test("solo http y https son enlaces, sin el punto final", () => {
  assert.deepEqual(linkPieces("Mira https://a.test/x?y=1. Y (http://b.test) ya"), [
    { text: "Mira " },
    { text: "https://a.test/x?y=1", href: "https://a.test/x?y=1" },
    { text: ". Y (" },
    { text: "http://b.test", href: "http://b.test" },
    { text: ") ya" },
  ]);
  assert.deepEqual(linkPieces("javascript:alert(1) data:text/html,x"), [
    { text: "javascript:alert(1) data:text/html,x" },
  ]);
});

test("los eventos se leen aunque lleguen partidos, y el latido no es uno", () => {
  const first = takeEvents(': \n\ndata: {"type":"resync"}\n\ndata: {"ty');
  assert.deepEqual(first.events, [{ type: "resync" }]);
  const second = takeEvents(`${first.rest}pe":"gone","conversationId":"c"}\n\n`);
  assert.deepEqual(second.events, [{ type: "gone", conversationId: "c" }]);
  assert.equal(second.rest, "");
});
