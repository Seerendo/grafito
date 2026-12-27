import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { pinnedImages } from "../../scripts/image-digests.mjs";

const compose = readFileSync("docker-compose.images.yml", "utf8");
const workflow = readFileSync(".github/workflows/images.yml", "utf8");
const built = [...workflow.matchAll(/- name: (grafito[a-z-]*)\r?\n\s+context:/g)].map(
  ([, name]) => name,
);
/** @param {number} index */
const digest = (index) => `sha256:${String(index).repeat(64)}`;
const all = () => new Map(built.map((name, index) => [name, digest(index)]));

test("each service of the ready-made images gets its image by digest", () => {
  const text = pinnedImages(compose, "1.2.3", all(), "ghcr.io/x");
  const services = [...compose.matchAll(/^ {2}([a-z-]+):/gm)].map(([, name]) => name);
  assert.ok(built.length >= 5 && services.length >= 7);
  for (const name of services)
    assert.match(
      text,
      new RegExp(`^  ${name}:\\n    image: ghcr\\.io/x/grafito\\S*:1\\.2\\.3@sha256:\\d{64}$`, "m"),
    );
});

test("without one of them, or with one that nobody uses, there is no file", () => {
  const missing = all();
  missing.delete("grafito-backup");
  assert.throws(() => pinnedImages(compose, "1.2.3", missing, "x"), /grafito-backup/);
  assert.throws(() => pinnedImages(compose, "1.2.3", all().set("grafito", "latest"), "x"));
  assert.throws(() => pinnedImages(compose, "1.2.3", all().set("other", digest(1)), "x"), /other/);
});
