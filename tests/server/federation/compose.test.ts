import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/** The light Hub has a Compose file of its own: what both files say must not drift apart. */

const service = (file: string, name: string) => {
  const text = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  const block = new RegExp(`^  ${name}:\\n((?:    .*\\n|\\n|  +#.*\\n)+)`, "m").exec(text);
  assert.ok(block, `${name} in ${file}`);
  return block[1]!;
};
const full = (name: string) => service("docker-compose.yml", name);
const light = (name: string) => service("docker-compose.hub.yml", name);
const line = (block: string, key: string) =>
  new RegExp(`^    ${key}: (.*)$`, "m").exec(block)?.[1] ?? null;

test("the light Hub uses the same images and drops the same privileges", () => {
  for (const name of ["postgres", "gateway", "backup"])
    assert.equal(line(light(name), "image"), line(full(name), "image"), name);
  for (const name of ["postgres", "app"]) {
    for (const key of ["cap_drop", "cap_add"])
      assert.equal(line(light(name), key), line(full(name), key), `${name} ${key}`);
    assert.match(light(name), /no-new-privileges:true/);
  }
});

test("the gateway of the light Hub gives its template every variable it asks for", () => {
  const filter = (block: string) => /NGINX_ENVSUBST_FILTER: (.*)/.exec(block)?.[1];
  assert.ok(filter(full("gateway")));
  assert.equal(filter(light("gateway")), filter(full("gateway")));
});

test("backup checks restore with the same PostgreSQL major as the server", () => {
  const image = line(full("postgres"), "image");
  const dockerfile = readFileSync("docker/backup/Dockerfile", "utf8");
  const base = /^FROM\s+(\S+)/im.exec(dockerfile)?.[1];
  const major = (ref: string) => /(?:^|\/)postgres:(\d+)\b/.exec(ref)?.[1];
  assert.ok(image && major(image), "expected a versioned PostgreSQL image in docker-compose.yml");
  assert.ok(base && major(base), "expected a versioned PostgreSQL base in docker/backup");
  assert.equal(major(base), major(image), "update the backup and the server together");
});
