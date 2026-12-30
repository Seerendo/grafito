import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import type { LiveEvent } from "../../src/domain/live.ts";
import { closeDatabase, loadFunctions, person, sql } from "./server-functions.ts";

/** The connection of the browser and the tidying are of the core: the chat may be away. */

let hub: typeof import("../../src/server/live-hub.ts");
before(async () => {
  hub = (await loadFunctions("live-hub.ts")) as never;
  await person("ana", "admin");
});
after(() => closeDatabase());

test("without the chat: the bell, the calls and the projects arrive, and nothing of it", async () => {
  const heard: LiveEvent[] = [];
  const stream = hub.openStream("ana", async () => ({ type: "hello", marks: {}, notices: 2 }), {
    chat: false,
  });
  const reader = stream.pipeThrough(new TextDecoderStream() as never).getReader();
  const events: LiveEvent[] = [
    { type: "typing", conversationId: "c", userId: "u", name: "Luis" },
    { type: "message", message: { conversationId: "c", seq: 1 } as never, name: "" },
    { type: "changed", message: { conversationId: "c", seq: 1 } as never },
    { type: "read", conversationId: "c", seq: 1 },
    { type: "conversation", conversationId: "c" },
    { type: "gone", conversationId: "c" },
    { type: "keys", conversationId: "c" },
    { type: "reactions", conversationId: "c", seq: 1, reactions: [], who: "u", emojis: [] },
    { type: "notices", unread: 3 },
    { type: "work", projectId: "p", packageId: null, version: null },
    { type: "call", call: { do: "quiet", callId: "x" } as never },
  ];
  for (const event of events) hub.tell({ people: ["ana"] }, event);
  while (heard.length < 4) {
    const { value } = await reader.read();
    for (const [, line] of String(value).matchAll(/data: (.*)\n\n/g))
      heard.push(JSON.parse(line!) as LiveEvent);
  }
  await reader.cancel();
  assert.deepEqual(
    heard.map((event) => event.type),
    ["hello", "notices", "work", "call"],
  );
});

test("the old notices go although the chat's pass cannot be made", async () => {
  const { tidy } = (await loadFunctions("notify.ts")) as any;
  await sql`insert into notice (id, user_id, kind, created_at)
    values ('viejo', 'ana', 'comment', 1), ('nuevo', 'ana', 'comment', ${Date.now()})`;
  await sql`alter table chat_file rename to chat_file_away`;
  const said = console.error;
  const failed: unknown[] = [];
  console.error = (part: unknown) => void failed.push(part);
  try {
    await tidy(sql);
  } finally {
    console.error = said;
    await sql`alter table chat_file_away rename to chat_file`;
  }
  assert.deepEqual(failed, ["[chat]"]);
  const left = await sql<{ id: string }>`select id from notice`;
  assert.deepEqual(
    left.map((row) => row.id),
    ["nuevo"],
  );
  const claimed = await sql<{ key: string }>`
    select key from app_setting where key in ('job:notices-tidy', 'job:work-tidy') order by key`;
  assert.equal(claimed.length, 2);
});

/** What the rest shows of the chat: its window, how to open it, and what goes to it. */
const DOORS = new Set([
  "@/app/chat/open",
  "@/components/chat/ChatPresence",
  "@/components/chat/ChatScreen",
  "@/components/chat/PostingDialog",
  "@/components/chat/ToChat",
]);

test("the rest of the interface takes from the chat only what opens it", () => {
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "src"], {
    encoding: "utf8",
  })
    .split("\n")
    .filter((name) => /\.tsx?$/.test(name) && !/^src\/(app|components)\/chat\//.test(name));
  const wrong = files.flatMap((name) => {
    let text = "";
    try {
      text = readFileSync(name, "utf8");
    } catch {
      return []; // Deleted and not said to Git yet.
    }
    return [...text.matchAll(/["'](@\/(?:app|components)\/chat\/[\w-]+)["']/g)]
      .filter(([, from]) => !DOORS.has(from!))
      .map(([, from]) => `${name}: ${from}`);
  });
  assert.deepEqual(wrong, []);
});
