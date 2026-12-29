import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";

const shutdown = new URL("../../src/server/shutdown.ts", import.meta.url).href;

/** A server that stops listening on SIGTERM, as srvx does, with a loop that keeps it alive. */
const program = `
  import { createServer } from "node:http";
  import { exitWhenStopped, onExit } from ${JSON.stringify(shutdown)};
  onExit(async () => { await new Promise((done) => setTimeout(done, 50)); console.log("released"); });
  onExit(() => Promise.reject(new Error("the database is away")));
  setInterval(() => undefined, 1000);
  exitWhenStopped();
  const server = createServer((req, res) => setTimeout(() => res.end("done"), 400));
  process.on("SIGTERM", () => server.close());
  server.listen(0, "127.0.0.1", () => console.log(server.address().port));
`;

// Windows ends a process on SIGTERM without telling it.
test(
  "al parar, termina lo que está en curso y el proceso acaba",
  { skip: process.platform === "win32" },
  async () => {
    const child = spawn(
      process.execPath,
      ["--experimental-strip-types", "--input-type=module", "-e", program],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    const port = await new Promise<string>((resolve) =>
      child.stdout.once("data", (data) => resolve(String(data).trim())),
    );
    let said = "";
    child.stdout.on("data", (data) => (said += String(data)));
    const answer = fetch(`http://127.0.0.1:${port}/`).then((response) => response.text());
    await new Promise((resolve) => setTimeout(resolve, 100));
    const started = Date.now();
    const code = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    assert.equal(await answer, "done");
    assert.equal(await code, 0);
    assert.match(said, /released/, "what was held is let go before ending");
    assert.ok(Date.now() - started < 3000);
  },
);
