import {
  cleanCode,
  CODE_NAMES,
  validCode,
  type ClinicCode,
  type CodeSource,
  type CodeSystem,
} from "@/domain/clinic-codes";
import { foldText } from "@/domain/search-text";
import { logActivity } from "@/server/audit";
import { ClinicError, type ClinicContext } from "./door";

/** The international lists: of the whole installation, and only read from here on. */
const PAGE = 100;

export async function readCodes(
  { sql, actor }: ClinicContext,
  { system, query, page }: { system: CodeSystem; query: string; page: number },
) {
  // Every word that is written, in any order. A code may be written with its point.
  const words = foldText(query)
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => (system === "icd10" && /^[a-z]\d/.test(word) ? word.replace(".", "") : word))
    .slice(0, 8);
  const rows = await sql.query<ClinicCode>(
    `select code, name from clinic_code
     where system = $1 and active ${words.map((_, at) => `and strpos(words, $${at + 4}) > 0`).join(" ")}
     order by ${words.length ? "starts_with(words, $4) desc, " : ""}code
     limit $2::int offset $3::int`,
    [system, PAGE + 1, page * PAGE, ...words],
  );
  const [source] = await sql<CodeSource>`
    select file, codes, actor_name as actor, at from clinic_code_source where system = ${system}`;
  return {
    codes: rows.slice(0, PAGE),
    more: rows.length > PAGE,
    /** Whether they may bring another. */
    loads: actor.passes,
    source: source ? { ...source, codes: Number(source.codes), at: Number(source.at) } : null,
  };
}

export type CodesInput = {
  system: CodeSystem;
  /** The same for every slice of a file. */
  loadId: string;
  codes: ClinicCode[];
  /** With the last slice: what the file is called. */
  file?: string;
};

/** A slice of an official file. What the whole file does not have stops being in use at its end. */
export async function loadCodes(
  { sql, actor }: ClinicContext,
  { system, loadId, codes, file }: CodesInput,
) {
  if (!actor.passes) throw new ClinicError("Solo un administrador puede cargar estas listas.");
  const rows = codes.map(({ code, name }) => {
    const clean = cleanCode(system, code);
    if (!validCode(system, clean)) throw new ClinicError("Ese archivo no es de esa lista.");
    return { code: clean, name, words: foldText(`${clean} ${name}`) };
  });
  return sql.transaction(async (tx) => {
    if (rows.length)
      await tx`
        insert into clinic_code (system, code, name, words, active, load_id)
        select ${system}, code, max(name), max(words), true, ${loadId}
        from json_to_recordset(${JSON.stringify(rows)}::json) as line (code text, name text, words text)
        group by code
        on conflict (system, code) do update set name = excluded.name, words = excluded.words,
          active = true, load_id = excluded.load_id`;
    if (!file) return { count: 0 };
    const [there] = await tx<{ n: number }>`
      select count(*)::int as n from clinic_code where system = ${system} and load_id = ${loadId}`;
    const count = Number(there!.n);
    if (!count) throw new ClinicError("Ese archivo no es de esa lista.");
    await tx`update clinic_code set active = false where system = ${system} and load_id <> ${loadId}`;
    await tx`
      insert into clinic_code_source (system, file, codes, actor_name, at)
      values (${system}, ${file}, ${count}, ${actor.name}, ${Date.now()}::bigint)
      on conflict (system) do update set file = excluded.file, codes = excluded.codes,
        actor_name = excluded.actor_name, at = excluded.at`;
    await logActivity(tx, {
      actorId: actor.id,
      actorName: actor.name,
      area: "Salud",
      message: `Cargó ${count} códigos de ${CODE_NAMES[system]} desde ${file}`,
    });
    return { count };
  });
}
