import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  isMigrationFile,
  migrationName,
  NewerData,
  pendingMigrations,
  refuseNewerData,
} from "../../scripts/migration-plan.mjs";

const migrationsDir = join(dirname(dirname(dirname(fileURLToPath(import.meta.url)))), "migrations");

test("_migrations keys on basename, not path", () => {
  assert.equal(migrationName("/migrations/0002_todos.sql"), "0002_todos.sql");
  assert.equal(migrationName("migrations/sub/0001_auth.sql"), "0001_auth.sql");
  assert.equal(migrationName("0001_auth.sql"), "0001_auth.sql");
});

test("a file already applied from another directory does not re-apply", () => {
  assert.deepEqual(pendingMigrations(["/migrations/0001_auth.sql"], ["0001_auth.sql"]), []);
});

test("pending migrations are returned in name order", () => {
  assert.deepEqual(
    pendingMigrations(
      ["/migrations/0003_c.sql", "/migrations/0001_a.sql", "/migrations/0002_b.sql"],
      ["0001_a.sql"],
    ),
    [
      { name: "0002_b.sql", path: "/migrations/0002_b.sql" },
      { name: "0003_c.sql", path: "/migrations/0003_c.sql" },
    ],
  );
});

test("non-.sql entries are dropped", () => {
  assert.equal(isMigrationFile("auth"), false);
  assert.deepEqual(pendingMigrations(["auth", "README.md"], []), []);
});

test("every migration in migrations/ is pending on an empty database", () => {
  const files = readdirSync(migrationsDir).filter(isMigrationFile);
  assert.equal(pendingMigrations(files, []).length, files.length);
});

test("a database that a newer version changed is refused, and says which one", () => {
  const paths = ["/migrations/0001_a.sql", "/migrations/0002_b.sql", "/migrations/auth/README.md"];
  assert.doesNotThrow(() => refuseNewerData(paths, []));
  assert.doesNotThrow(() => refuseNewerData(paths, ["0001_a.sql"]));
  assert.doesNotThrow(() => refuseNewerData(paths, ["0002_b.sql", "0001_a.sql"]));
  // Those of Inventario and Salud, which left Grafito.
  assert.doesNotThrow(() =>
    refuseNewerData(paths, ["0001_a.sql", "0139_stock.sql", "0140_clinic.sql"]),
  );
  assert.throws(
    () => refuseNewerData(paths, ["0001_a.sql", "0002_b.sql", "0004_d.sql", "0003_c.sql"]),
    (error) =>
      error instanceof NewerData &&
      /tiene 0004_d\.sql y esta llega a 0002_b\.sql/.test(error.message),
  );
});

test("no migration was renamed or deleted: the data of whoever has it would be refused", () => {
  const here = new Set(readdirSync(migrationsDir));
  const given = readFileSync(join(migrationsDir, "..", "tests/scripts/migrations.txt"), "utf8");
  for (const name of given.split(/\r?\n/).filter(Boolean)) assert.ok(here.has(name), name);
});
