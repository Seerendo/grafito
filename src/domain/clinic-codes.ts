/** The international lists of Salud: of diagnoses and of what a laboratory measures. */
export const CODE_SYSTEMS = ["icd10", "loinc"] as const;
export type CodeSystem = (typeof CODE_SYSTEMS)[number];
export const CODE_NAMES: Record<CodeSystem, string> = {
  icd10: "Diagnósticos (CIE-10)",
  loinc: "Pruebas de laboratorio (LOINC)",
};
export type ClinicCode = { code: string; name: string };
export type CodeSource = { file: string; codes: number; actor: string; at: number };

const SHAPES: Record<CodeSystem, RegExp> = {
  icd10: /^[A-Z]\d[0-9A-Z]{1,5}$/,
  loinc: /^\d{1,7}-\d$/,
};
/** A diagnosis is written with a point in some files and without it in others. */
export const cleanCode = (system: CodeSystem, text: string): string => {
  const code = text.trim().toUpperCase();
  return system === "icd10" ? code.replace(".", "") : code;
};
export const validCode = (system: CodeSystem, code: string): boolean => SHAPES[system].test(code);
/** As it is read: E11.9. */
export const shownCode = (system: CodeSystem, code: string): string =>
  system === "icd10" && code.length > 3 ? `${code.slice(0, 3)}.${code.slice(3)}` : code;

type Rows = readonly (readonly string[])[];
const LONGEST = 500;
const named = (system: CodeSystem, code: string, name: string): ClinicCode[] =>
  validCode(system, code) && name ? [{ code, name: name.slice(0, LONGEST) }] : [];

/** Letters with an accent that some program wrote twice in UTF-8: «Ã¶» for «ö». */
const mended = (text: string): string =>
  text.replace(/Ã([\u0080-\u00bf])/g, (_, mark: string) =>
    String.fromCharCode(mark.charCodeAt(0) + 0x40),
  );
/** Of two names of a code, the last one, unless it is all in capitals and the other is not. */
function readable(codes: ClinicCode[]): ClinicCode[] {
  const shouts = (name: string) => name === name.toUpperCase();
  const once = new Map<string, ClinicCode>();
  for (const one of codes) {
    const had = once.get(one.code);
    if (!had || shouts(had.name) || !shouts(one.name)) once.set(one.code, one);
  }
  return [...once.values()];
}

/** Of a sheet, the lines with a code and what it is called, whatever goes before them. */
export function diagnosesIn(rows: Rows): ClinicCode[] {
  // Taken out of a database, it may say which lines are no longer in use.
  const state = (rows[0] ?? []).findIndex((cell) => cell.trim().toUpperCase() === "ESTADO");
  const found = rows.flatMap((row) => {
    if (state >= 0 && row[state]?.trim() === "0") return [];
    const cells = row.map((cell) => cell.trim()).filter(Boolean);
    const at = cells.findIndex((cell) => validCode("icd10", cleanCode("icd10", cell)));
    if (at < 0) return [];
    const code = cleanCode("icd10", cells[at]!);
    const said = cells[at + 1] ?? "";
    // INEC writes the code again before the name.
    return named(
      "icd10",
      code,
      mended(said.startsWith(`${cells[at]} `) ? said.slice(cells[at]!.length).trim() : said),
    );
  });
  return readable(found);
}

/** The columns of a table of LOINC, by their names; null if it is another file. */
function columnsIn(header: readonly string[] | undefined): Map<string, number> | null {
  const at = new Map(
    (header ?? []).map((name, index) => [name.replace(/^\uFEFF/, "").trim(), index]),
  );
  return at.has("LOINC_NUM") && at.has("COMPONENT") ? at : null;
}
const PARTS = ["COMPONENT", "PROPERTY", "TIME_ASPCT", "SYSTEM", "SCALE_TYP", "METHOD_TYP"];

/** What is in use of the table of LOINC, by its translation where it has one. */
export function testsIn(rows: Rows, translation?: Rows): ClinicCode[] {
  const nameIn = (at: Map<string, number>, row: readonly string[]) => {
    const said = (name: string) => row[at.get(name) ?? -1]?.trim() ?? "";
    return said("LONG_COMMON_NAME") || PARTS.map(said).filter(Boolean).join(" · ");
  };
  const translated = new Map<string, string>();
  const other = columnsIn(translation?.[0]);
  if (other)
    for (const row of translation!.slice(1)) {
      const name = nameIn(other, row);
      if (name) translated.set(row[other.get("LOINC_NUM")!]!.trim(), name);
    }
  const at = columnsIn(rows[0]);
  if (!at) return [];
  return rows.slice(1).flatMap((row) => {
    const code = row[at.get("LOINC_NUM")!]?.trim() ?? "";
    if (row[at.get("STATUS") ?? -1]?.trim() === "DEPRECATED") return [];
    return named("loinc", code, translated.get(code) ?? nameIn(at, row));
  });
}
