import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyChange,
  applyEvent,
  applyQuote,
  applyReactions,
  linkPieces,
  isEmoji,
  mergeMessages,
  onlyEmojis,
  shortOf,
  totalUnread,
  type ChatMessage,
  type Mark,
} from "../../src/domain/chat.ts";
import { takeEvents } from "../../src/domain/live.ts";
import { EMOJI_GROUPS, findEmojis } from "../../src/domain/emojis.ts";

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

test("lo que dicen las reacciones no depende de cuántas veces llegue", () => {
  const event = {
    type: "reactions" as const,
    conversationId: "c",
    seq: 1,
    reactions: [{ emoji: "👍", count: 2, names: ["Ana", "Yo"] }],
    who: "yo",
    emojis: ["👍"],
  };
  const once = applyReactions(undefined, event, "yo");
  assert.equal(once?.[0]?.mine, true);
  assert.deepEqual(applyReactions(once, event, "yo"), once);
  // Somebody else's change keeps mine.
  assert.deepEqual(applyReactions(once, { ...event, who: "ana" }, "yo"), once);
  assert.equal(applyReactions(once, { ...event, reactions: [] }, "yo"), undefined);
});

test("al cambiar un mensaje siguen sus reacciones, y sus respuestas lo citan como está", () => {
  const reactions = [{ emoji: "👍", count: 1, mine: true, names: ["Yo"] }];
  const old = { ...message(3), reactions };
  const edited = { ...message(3), text: "otra cosa" };
  assert.deepEqual(applyChange(old, edited), { ...edited, reactions });
  const gone = { ...message(3), text: "", deleted: true };
  assert.equal(applyChange(old, gone).reactions, undefined);
  const answer = {
    ...message(4),
    reply: { seq: 3, author: "ana", text: "mensaje 3", deleted: false },
  };
  assert.equal(applyQuote(answer, edited).reply?.text, "otra cosa");
  assert.deepEqual(applyQuote(answer, gone).reply, {
    seq: 3,
    author: "ana",
    text: "",
    deleted: true,
  });
  assert.equal(applyQuote(message(5), edited).reply, undefined);
});

test("un mensaje sin texto se resume con su archivo", () => {
  const file = { id: "f", name: "plano.pdf", mime: "", size: 1, width: null, height: null };
  assert.equal(shortOf({ text: "", files: [file] }), "plano.pdf");
  assert.equal(shortOf({ text: "", files: [file, file] }), "plano.pdf (+1)");
  assert.equal(shortOf({ text: "hola", files: [file] }), "hola");
});

test("los emojis para elegir valen como reacción, no se repiten y se encuentran sin acentos", () => {
  const all = EMOJI_GROUPS.flatMap((group) => group.emojis);
  assert.equal(new Set(all.map((item) => item.emoji)).size, all.length);
  assert.deepEqual(
    all.filter((item) => !isEmoji(item.emoji) || !item.words),
    [],
  );
  assert.deepEqual(findEmojis("corazon rojo"), ["❤️"]);
  assert.deepEqual(findEmojis("DONE"), ["✅"]);
  for (const no of ["", "a", "1", "👍👍", "<b>"]) assert.equal(isEmoji(no), false);
});

test("un mensaje de pocos emojis se ve grande, y uno con letras o cifras no", () => {
  for (const yes of ["👍", "🎉 🎉", "🧑‍💻👨‍👩‍👧", "❤️"]) assert.equal(onlyEmojis(yes), true, yes);
  for (const no of ["", "12", "#", "ok 👍", "👍".repeat(7)])
    assert.equal(onlyEmojis(no), false, no);
});
