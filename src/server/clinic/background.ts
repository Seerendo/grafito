import { NO_BACKGROUND, type Background } from "@/domain/clinic-care";
import type { Sql } from "@/lib/db";
import type { ClinicContext } from "./door";
import { seal, unseal, type PatientKey } from "./seal";

/** What is true of a patient beyond one attention: nursing and physicians write it. */
const PART = "background";

export async function readBackground(sql: Sql, key: PatientKey) {
  const [row] = await sql<{ data: string; version: unknown }>`
    select data, version from clinic_background where patient_id = ${key.id}`;
  return {
    version: Number(row?.version ?? 0),
    background: row ? (JSON.parse(unseal(key, PART, row.data)) as Background) : NO_BACKGROUND,
  };
}

/** With the patient held, so nobody else writes over what was read. */
export async function keepBackground(
  tx: Sql,
  { actor }: ClinicContext,
  key: PatientKey,
  known: { version: number; background: Background },
  background: Background,
  now: number,
): Promise<void> {
  const text = JSON.stringify(background);
  if (text === JSON.stringify(known.background)) return;
  const next = known.version + 1;
  await tx`insert into clinic_background (patient_id, data, version, updated_at)
    values (${key.id}, ${seal(key, PART, text)}, ${next}, ${now}::bigint)
    on conflict (patient_id) do update set data = excluded.data, version = excluded.version,
      updated_at = excluded.updated_at`;
  await tx`insert into clinic_background_version
      (patient_id, version, data, actor_id, actor_name, at)
    values (${key.id}, ${next}, ${seal(key, `background-version:${next}`, text)},
      ${actor.id}, ${actor.name}, ${now}::bigint)`;
}
