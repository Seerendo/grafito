import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { Sql } from "../../src/lib/db.ts";

/** A body read some time after asking for it must not turn out cancelled or empty. */

setFlagsFromString("--expose_gc");
const gc = runInNewContext("gc") as () => void;
const server = createServer((_, response) => response.end("contenido"));
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
after(() => server.close());
Object.assign(process.env, {
  S3_ENDPOINT: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  S3_BUCKET: "grafito",
  S3_ACCESS_KEY: "prueba",
  S3_SECRET_KEY: "prueba",
});
const { getRaw } = await import("../../src/server/blob-store.ts");

test("lo leído más tarde llega entero aunque pase el recolector de memoria", async () => {
  for (let round = 0; round < 5; round += 1) {
    const blob = (await getRaw(undefined as unknown as Sql, "vault/ana/uno"))!;
    for (let pass = 0; pass < 4; pass += 1) {
      gc();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(await new Response(blob.body as BodyInit).text(), "contenido");
  }
});
