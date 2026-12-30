import { globSync, readFileSync } from "node:fs";
import { PARTS, type Part } from "../../src/domain/modules/module.ts";
import { MODULE_WINDOWS } from "../../src/domain/modules/windows.ts";
import { NOTICE_KINDS } from "../../src/domain/notices.ts";
import { PERMISSION } from "../../src/domain/permissions.ts";
import { loadFunctions, sql } from "./server-functions.ts";

/**
 * What Grafito does, read from Grafito: the files of functions and routes, the tools assistants
 * are given, and a database with every migration. When the code is written in a way this does not
 * understand it throws, so that nothing is left out without saying it.
 */

export type ToolFacts = { permission: string; extension: string; kind: string };
export type Inventory = Record<Part, string[]> & {
  toolFacts: Record<string, ToolFacts>;
  /** What each role may do in a new installation. */
  roles: Record<string, string[]>;
  /** The extensions of a new installation, and whether they start on. */
  extensions: Record<string, boolean>;
};

const read = (file: string) => readFileSync(file, "utf8");
const files = (pattern: string) =>
  globSync(pattern)
    .map((file) => file.replaceAll("\\", "/"))
    .sort();
const sorted = (names: Iterable<string>) => [...new Set(names)].sort();

export function serverFunctions(): string[] {
  return files("src/**/*.{ts,tsx}").flatMap((file) => {
    const text = read(file);
    const made = text.match(/\bcreateServerFn\(/g)?.length ?? 0;
    if (!made) return [];
    const names = [...text.matchAll(/^export const (\w+) = createServerFn\(/gm)].map((m) => m[1]);
    const part = /^src\/server\/([\w-]+)\.functions\.ts$/.exec(file)?.[1];
    if (!part) throw new Error(`${file}: server functions go in src/server/*.functions.ts`);
    if (names.length !== made)
      throw new Error(`${file}: ${made} server functions, but ${names.length} exported by name`);
    return names.map((name) => `${part}/${name}`);
  });
}

/** The address of each file of src/routes, as the router makes it. */
export function routes(): string[] {
  return files("src/routes/**/*.{ts,tsx}")
    .map((file) => file.slice("src/routes/".length).replace(/\.tsx?$/, ""))
    .filter((name) => name !== "__root")
    .map((name) => `/${name.replaceAll(".", "/").replace(/(^|\/)index$/, "")}`);
}

function jobs(): string[] {
  const claimed = files("src/{server,mail-worker}/**/*.ts").flatMap((file) => {
    if (file === "src/server/jobs.ts") return [];
    const text = read(file);
    return [...text.matchAll(/\b(?:claimJob|withJob)\(\s*[\w.]+,\s*([^,]+),/g)].map(([, said]) => {
      const name = /^\w+$/.test(said)
        ? new RegExp(`const ${said} = (.+);`).exec(text)?.[1]
        : said.trim();
      const known = name && /^(["`])(.+)\1$/.exec(name)?.[2];
      if (!known) throw new Error(`${file}: the name of the job ${said} is not understood`);
      return known.replace(/\$\{.*/, "*");
    });
  });
  const started = [...read("src/server/background.ts").matchAll(/\b(start\w+)\(/g)]
    .map((m) => m[1])
    .filter((name) => name !== "startBackgroundJobs");
  const looks = [...read("src/server/projects/rules-loop.ts").matchAll(/alone\("(\w+)"/g)];
  return [...claimed, ...started, ...looks.map((m) => `look:${m[1]}`)];
}

function windows(): string[] {
  const view = /export type WindowView =([\s\S]*?);\n\n/.exec(
    read("src/domain/vault/windows.ts").replaceAll("\r", ""),
  )?.[1];
  if (!view) throw new Error("The windows of the desktop are not where they were");
  const places = read("src/components/vault/DesktopWindows.tsx").matchAll(/"(place:\w+)"/g);
  return [
    ...[...view.matchAll(/kind: "([\w-]+)"/g)].map((m) => m[1]),
    ...[...places].map((m) => m[1]),
    ...MODULE_WINDOWS.flatMap((id) => [id, `place:${id}`]),
  ];
}

export async function readInventory(): Promise<Inventory> {
  const { ALL_TOOLS } = (await loadFunctions("mcp/tools.ts")) as unknown as {
    ALL_TOOLS: {
      spec: { name: string };
      permission: string;
      extension?: string;
      writes?: boolean;
      destructive?: boolean;
    }[];
  };
  const tables = await sql<{ name: string }>`
    select table_name as name from information_schema.tables where table_schema = 'public'`;
  const permissions = await sql<{ key: string }>`select key from app_permission`;
  const granted = await sql<{ role: string; key: string }>`
    select r.id as role, p.permission_key as key from app_role r
    left join app_role_permission p on p.role_id = r.id order by r.id, p.permission_key`;
  const extensions = await sql<{ id: string; enabled: boolean }>`
    select id, enabled from app_plugin order by id`;
  const roles: Record<string, string[]> = {};
  for (const { role, key } of granted) (roles[role] ??= []).push(...(key ? [key] : []));
  const tools = ALL_TOOLS.map((tool) => tool.spec.name);
  if (new Set(tools).size !== tools.length) throw new Error("Two tools have the same name");
  return {
    functions: sorted(serverFunctions()),
    routes: sorted(routes()),
    tools: sorted(tools),
    jobs: sorted(jobs()),
    windows: sorted(windows()),
    notices: sorted(NOTICE_KINDS),
    // Those of the federation are only in the database while it is on.
    permissions: sorted([...permissions.map((row) => row.key), ...Object.values(PERMISSION)]),
    tables: sorted(tables.map((row) => row.name)),
    toolFacts: Object.fromEntries(
      ALL_TOOLS.map((tool): [string, ToolFacts] => [
        tool.spec.name,
        {
          permission: tool.permission,
          extension: tool.extension ?? "",
          kind: tool.destructive ? "destructive" : tool.writes ? "writes" : "reads",
        },
      ]).sort(([a], [b]) => (a < b ? -1 : 1)),
    ),
    roles,
    extensions: Object.fromEntries(extensions.map((row) => [row.id, row.enabled])),
  };
}
