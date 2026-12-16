#!/usr/bin/env node
/**
 * dist-release/grafito-<version>.tar.gz and its .sha256: what an installation without containers
 * runs, taken from a finished `npm run build`. Inside, in grafito-<version>/:
 *
 *   .output/               node .output/server/index.mjs
 *   .output-mail/          node .output-mail/main.mjs (mail-sync)
 *   migrations/, scripts/  node scripts/migrate.mjs (DATABASE_URL), also before starting the app
 *   LICENSE, THIRD-PARTY-LICENSES, VERSION
 *
 * Needs GNU tar (Linux).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { rolldown } from "rolldown";

const root = join(import.meta.dirname, "..");
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const name = `grafito-${version}`;
const out = join(root, "dist-release");
const stage = join(out, name);

for (const needed of [".output/server/index.mjs", ".output-mail/main.mjs"])
  if (!existsSync(join(root, needed))) throw new Error(`${needed} is missing: npm run build`);

/** The license texts of the production dependencies, which the build carries inside. */
function thirdPartyLicenses() {
  const { packages } = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  const parts = [];
  const unknown = [];
  for (const [path, entry] of Object.entries(packages)) {
    const dir = join(root, path);
    // Development packages, and the builds for other platforms, which npm does not install.
    if (!path || entry.dev || !existsSync(dir)) continue;
    const meta = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const declared = entry.license ?? meta.licenses?.map((item) => item.type ?? item).join(" OR ");
    const texts = readdirSync(dir, { withFileTypes: true })
      .filter((file) => file.isFile() && /^(licen[cs]e|copying|notice|feel-free)/i.test(file.name))
      .map((file) => readFileSync(join(dir, file.name), "utf8").trim());
    if (!declared && texts.length === 0) unknown.push(path);
    const head = `${meta.name} ${meta.version}\nLicense: ${declared || "in the text below"}`;
    parts.push([head, ...texts].join("\n\n"));
  }
  if (unknown.length) throw new Error(`No license found for: ${unknown.join(", ")}`);
  return `${parts.join(`\n\n${"=".repeat(78)}\n\n`)}\n`;
}

rmSync(out, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
// verbatimSymlinks: the links inside .output/server/node_modules are relative.
for (const item of [".output", ".output-mail", "migrations", "LICENSE"])
  cpSync(join(root, item), join(stage, item), { recursive: true, verbatimSymlinks: true });
writeFileSync(join(stage, "VERSION"), `${version}\n`);
writeFileSync(join(stage, "THIRD-PARTY-LICENSES"), thirdPartyLicenses());

// The migrator in one file: the build has "pg" inside, not as a module a script could load.
const bundle = await rolldown({
  input: join(root, "scripts/migrate.mjs"),
  platform: "node",
  external: ["pg-native"],
});
await bundle.write({ file: join(stage, "scripts/migrate.mjs"), format: "esm" });

const archive = `${name}.tar.gz`;
const when = execFileSync("git", ["log", "-1", "--format=%ct"], { cwd: root, encoding: "utf8" });
execFileSync(
  "tar",
  [
    "--sort=name",
    "--owner=0",
    "--group=0",
    "--numeric-owner",
    `--mtime=@${when.trim()}`,
    "-czf",
    archive,
    name,
  ],
  { cwd: out, stdio: "inherit" },
);
rmSync(stage, { recursive: true });
const sum = createHash("sha256")
  .update(readFileSync(join(out, archive)))
  .digest("hex");
writeFileSync(join(out, `${archive}.sha256`), `${sum}  ${archive}\n`);
console.log(`${sum}  dist-release/${archive}`);
