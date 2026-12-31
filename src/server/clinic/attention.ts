import type { Patient } from "@/domain/clinic";
import { DAY_MS, type CatalogItem, type CatalogKind } from "@/domain/clinic-agenda";
import { LATE_MS, type Named } from "@/domain/clinic-nursing";
import { centresOf, ClinicError, type ClinicContext, type Part } from "./door";
import { patientFor, patientOf, type PatientRow } from "./patients";

/** What the attentions of Salud have in common: of whom, when, and with what was chosen. */

/** In a list, who it is and how to call them. */
export const shortPatient = (row: PatientRow): Patient => ({
  ...patientOf(row),
  address: "",
  contacts: [],
  more: {},
});

/** A patient, and a centre of theirs where that part is on and whoever asks works. */
export async function patientIn(context: ClinicContext, patientId: string, part: Part) {
  const found = await patientFor(context, patientId);
  const centre = (await centresOf(context, part)).find((one) => one.institution === found.row.org);
  if (!centre) throw new ClinicError("No tienes acceso a los pacientes de esa organización.");
  return { ...found, orgId: centre.id };
}

/** When it was: the end, once both of them are right. */
export function endOf(
  { start, end, day }: { start: number; end?: number; day: string },
  now: number,
): number {
  const last = end ?? now;
  if (last < start) throw new ClinicError("El fin es anterior al inicio.");
  // The clock of who writes may be a little ahead.
  if (last > now + 5 * 60_000) throw new ClinicError("Esa hora todavía no llega.");
  if (Math.abs(Date.parse(`${day}T12:00:00Z`) - start) > 1.5 * DAY_MS)
    throw new ClinicError("Revisa la fecha.");
  return last;
}
export function notLate(start: number, had: number | undefined, now: number): void {
  if (had !== start && start < now - LATE_MS)
    throw new ClinicError("Solo se registra lo de los últimos tres días.");
}

/** Gives what was chosen its name of now; what was there before keeps what it was called. */
export const namer =
  (
    items: readonly CatalogItem[],
    old: Partial<Record<CatalogKind, readonly (Named | null | undefined)[]>>,
  ) =>
  (kind: CatalogKind, id: string): Named => {
    const had = old[kind]?.find((one) => one?.id === id);
    if (had) return { id, name: had.name };
    const item = items.find((one) => one.kind === kind && one.id === id && one.active);
    if (!item) throw new ClinicError("Elige algo que esté en el catálogo.");
    return { id, name: item.name };
  };
