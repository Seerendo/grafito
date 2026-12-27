import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pinnedRequest } from "../../src/server/pinned-request.ts";

/** The certificate is checked against what was asked for, a name or an address. Needs openssl. */

const folder = mkdtempSync(join(tmpdir(), "grafito-tls-"));
const at = (name: string) => join(folder, name);
const openssl = (...args: string[]) =>
  execFileSync("openssl", args, {
    stdio: "ignore",
    env: { ...process.env, MSYS_NO_PATHCONV: "1" },
  });
const servers: Server[] = [];
let ca = "";

/** The port of a server whose certificate is of that name or address. */
async function serve(of: string): Promise<number> {
  const name = of.replace(/\W/g, "-");
  openssl(
    ..."req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj /CN=x".split(" "),
    "-keyout",
    at(`${name}.key`),
    "-out",
    at(`${name}.csr`),
  );
  writeFileSync(at(`${name}.ext`), `subjectAltName=${of}\n`);
  openssl(
    ..."x509 -req -days 2 -CAcreateserial".split(" "),
    ...["-in", at(`${name}.csr`), "-CA", at("ca.pem"), "-CAkey", at("ca.key")],
    ...["-extfile", at(`${name}.ext`), "-out", at(`${name}.pem`)],
  );
  const server = createServer(
    { key: readFileSync(at(`${name}.key`)), cert: readFileSync(at(`${name}.pem`)) },
    (request, response) => response.end(request.headers.host),
  );
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}
const ask = (host: string, port: number) =>
  pinnedRequest({
    address: "127.0.0.1",
    host,
    port,
    path: "/",
    method: "GET",
    maxBytes: 1000,
    timeoutMs: 5000,
    ca,
  });

before(() => {
  openssl(
    ..."req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 2 -subj /CN=Pruebas".split(
      " ",
    ),
    ...["-keyout", at("ca.key"), "-out", at("ca.pem")],
  );
  ca = readFileSync(at("ca.pem"), "utf8");
});
after(() => {
  for (const server of servers) server.close();
  rmSync(folder, { recursive: true, force: true });
});

test("an address is reached when the certificate is of that address", async () => {
  const port = await serve("IP:127.0.0.1");
  const answer = await ask("127.0.0.1", port);
  assert.deepEqual([answer.status, answer.body], [200, `127.0.0.1:${port}`]);
});

test("a certificate of something else is refused, for an address and for a name", async () => {
  const other = await serve("IP:10.0.0.1");
  await assert.rejects(ask("127.0.0.1", other), /altnames/);
  const named = await serve("DNS:hub.test");
  assert.equal((await ask("hub.test", named)).status, 200);
  await assert.rejects(ask("otro.test", named), /altnames/);
  await assert.rejects(ask("127.0.0.1", named), /altnames/);
});
