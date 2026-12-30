import { readFile } from "node:fs/promises";

/** The switches of the modules, for the tests that make by hand the tables they need. */
export async function moduleTables(): Promise<string> {
  const migration = new URL("../../migrations/0138_modules_by_org.sql", import.meta.url);
  return `
    create table if not exists app_plugin (id text primary key, name text, description text,
      enabled boolean, built_in boolean);
    create table if not exists project_org_enabled (org_id text);
    create or replace function project_access(person text, passing boolean default true)
      returns table (project_id text, level integer) as
      $$ select null::text, null::integer where false $$ language sql stable;
    ${await readFile(migration, "utf8")}`;
}
