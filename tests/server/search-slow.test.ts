import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, test } from "node:test";
import { closeDatabase, loadFunctions } from "./server-functions.ts";

/** What a search says when Grafeno has the index and does not answer the question. */

let answer: "fail" | "refuse" = "fail";
const server = createServer((request, response) => {
  const json = (status: number, body: unknown) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
  const path = request.url ?? "";
  if (path.endsWith("/about"))
    return json(200, { version: "0.10.1", api: { supported: [1] }, capabilities: [] });
  if (path.endsWith("/query")) return json(200, { columns: ["name"], rows: [["text"]] });
  if (answer === "fail") return void request.socket.destroy();
  return json(400, { error: { code: "invalid", message: "no" } });
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
process.env.GRAFENO_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => {
  server.close();
  server.closeAllConnections();
  await closeDatabase();
});
const { docSpace, findTexts, grafenoSearchUp } = (await loadFunctions(
  "index/grafeno-text.ts",
)) as unknown as typeof import("../../src/server/index/grafeno-text.ts");

test("a search that fails is unavailable; one Grafeno refuses finds nothing", async () => {
  assert.equal(await grafenoSearchUp(), true);
  assert.equal(await findTexts(docSpace("ana"), "+faro", 10), null);
  answer = "refuse";
  assert.deepEqual(await findTexts(docSpace("ana"), "+faro", 10), []);
});
