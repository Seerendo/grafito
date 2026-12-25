import assert from "node:assert/strict";
import { test } from "node:test";
import { isMissingPart, serverAnswers } from "../../src/lib/missing-part.ts";

test("una parte que no llega se reconoce como la dice cada navegador", () => {
  for (const message of [
    "Failed to fetch dynamically imported module: https://g.test/assets/CallsScreen-Y_6yS3X8.js",
    "error loading dynamically imported module: https://g.test/assets/a.js",
    "Importing a module script failed.",
    "Unable to preload CSS for /assets/a.css",
  ])
    assert.equal(isMissingPart(new TypeError(message)), true, message);
  assert.equal(isMissingPart(new TypeError("Failed to fetch")), false);
  assert.equal(isMissingPart(undefined), false);
});

test("solo se recarga si el servidor responde", async () => {
  const says = (status: number) => (async () => new Response("{}", { status })) as typeof fetch;
  assert.equal(await serverAnswers(says(200)), true);
  assert.equal(await serverAnswers(says(503)), false);
  assert.equal(
    await serverAnswers((async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch),
    false,
  );
});
