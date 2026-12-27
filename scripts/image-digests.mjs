#!/usr/bin/env node
// @ts-check
/**
 * The images of a release, by digest, as a Compose file: with it on top of the others, Docker takes
 * exactly those images and no other that was given the same name later. .github/workflows/images.yml
 * adds it to the release.
 *
 *   node scripts/image-digests.mjs <version> <folder with one file for each image, its digest inside>
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * @param {string} compose docker-compose.images.yml: which service uses which image
 * @param {string} version
 * @param {Map<string, string>} digests by the name of the image
 * @param {string} registry
 * @returns {string}
 */
export function pinnedImages(compose, version, digests, registry) {
  const lines = [
    `# The images of Grafito ${version}, by digest. After the other files:`,
    "#",
    `#   docker compose -f docker-compose.yml -f docker-compose.images.yml -f grafito-${version}.images.yml up -d --no-build`,
    "",
    "services:",
  ];
  const services = compose.matchAll(/^ {2}([a-z-]+):\r?\n {4}image: \S+\/([a-z-]+):\$\{/gm);
  const used = new Set();
  for (const [, service, image] of services) {
    const digest = digests.get(image ?? "") ?? "";
    if (!/^sha256:[0-9a-f]{64}$/.test(digest)) throw new Error(`no digest for ${image}`);
    used.add(image);
    lines.push(`  ${service}:`, `    image: ${registry}/${image}:${version}@${digest}`);
  }
  for (const image of digests.keys())
    if (!used.has(image)) throw new Error(`no service uses ${image}`);
  return `${lines.join("\n")}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [version = "", folder = ""] = process.argv.slice(2);
  const digests = new Map(
    readdirSync(folder).map((name) => [name, readFileSync(join(folder, name), "utf8").trim()]),
  );
  const compose = readFileSync(new URL("../docker-compose.images.yml", import.meta.url), "utf8");
  const registry = process.env.REGISTRY || "ghcr.io/seerendo";
  process.stdout.write(pinnedImages(compose, version, digests, registry));
}
