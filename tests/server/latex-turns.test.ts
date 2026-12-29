import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { closeDatabase, loadFunctions } from "./server-functions.ts";

/** Two windows of one person that compile at once: the second waits, and is not refused. */

after(closeDatabase);

test("one's own compilations go one after another, up to a few", async () => {
  let now = 0;
  let most = 0;
  const service = createServer((request, response) => {
    now += 1;
    most = Math.max(most, now);
    request.resume();
    setTimeout(() => {
      now -= 1;
      response.end("%PDF");
    }, 30);
  });
  await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
  const old = process.env.LATEX_URL;
  process.env.LATEX_URL = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
  try {
    const { compileLatex } = (await loadFunctions("latex.ts")) as any;
    const all = await Promise.all(Array.from({ length: 5 }, () => compileLatex("ana", "x")));
    assert.deepEqual(
      all.map((one) => one.ok),
      [true, true, true, true, false],
    );
    assert.equal(most, 1);
    most = 0;
    await Promise.all([compileLatex("ana", "x"), compileLatex("blas", "x")]);
    assert.equal(most, 2);
    assert.equal((await compileLatex("ana", "x")).ok, true);
  } finally {
    if (old === undefined) delete process.env.LATEX_URL;
    else process.env.LATEX_URL = old;
    service.close();
  }
});
