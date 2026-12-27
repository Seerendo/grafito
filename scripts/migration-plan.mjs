// @ts-check
/**
 * Migration bookkeeping shared by the two appliers — `scripts/migrate.mjs`
 * (deploy, `readdir`) and `src/lib/db.ts` (PGLite preview, `import.meta.glob`).
 *
 * Applied files are keyed by BASENAME, so the same file applies once no matter
 * which directory it is globbed from. That is what makes the auth schema safe to
 * copy from `migrations/auth/` into `migrations/` when an app turns sign-in on:
 * a database that already has `0001_auth.sql` will not re-run it.
 *
 * Neither applier descends into subdirectories, so `migrations/auth/*.sql` is
 * out of scope for both until it is copied up.
 */

/**
 * The `_migrations` key for a migration path (or bare filename).
 * @param {string} path
 * @returns {string}
 */
export function migrationName(path) {
  return path.split("/").pop() ?? path;
}

/**
 * @param {string} path
 * @returns {boolean}
 */
export function isMigrationFile(path) {
  return path.endsWith(".sql");
}

/**
 * Migrations in `paths` that are not yet in `applied`, in apply order.
 * Non-`.sql` entries (a `readdir` also yields `migrations/auth/`) are dropped.
 * @param {Iterable<string>} paths
 * @param {Iterable<string>} applied
 * @returns {Array<{ name: string, path: string }>}
 */
export function pendingMigrations(paths, applied) {
  const done = new Set(applied);
  return [...paths]
    .filter(isMigrationFile)
    .map((path) => ({ name: migrationName(path), path }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .filter(({ name }) => !done.has(name));
}

/**
 * Refuses a database that a newer Grafito already changed: this one does not know what is in it,
 * and writing there could damage it. No migration is ever renamed or deleted, so a name that is
 * not here belongs to a later version.
 * @param {Iterable<string>} paths
 * @param {Iterable<string>} applied
 * @returns {void}
 */
export function refuseNewerData(paths, applied) {
  const known = [...paths].filter(isMigrationFile).map(migrationName).sort();
  const newer = [...applied].filter((name) => !known.includes(name)).sort();
  if (!newer.length) return;
  throw new NewerData(newer.at(-1) ?? "", known.at(-1) ?? "");
}

export class NewerData extends Error {
  /**
   * @param {string} theirs
   * @param {string} ours
   */
  constructor(theirs, ours) {
    super(
      `La base de datos es de una versión más nueva de Grafito: tiene ${theirs} y esta llega a ` +
        `${ours}. Para no dañarla, esta versión no arranca y no ha cambiado nada. Vuelve a poner ` +
        "la versión más nueva, o restaura la copia hecha antes de actualizar: " +
        "https://github.com/Seerendo/grafito#updating-and-migrating",
    );
    this.name = "NewerData";
  }
}
