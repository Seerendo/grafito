import { CalendarPlus, UserPlus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { useCan } from "@/app/permissions";
import { Problem } from "@/components/modules/parts";
import { PLAIN, PRIMARY } from "@/components/modules/text";
import type { Patient, Relative } from "@/domain/clinic";
import { PERMISSION } from "@/domain/permissions";
import { clinicPatient } from "@/server/clinic.functions";
import { Booking } from "./Booking";
import type { InTab } from "./ClinicScreen";
import { PatientEditor } from "./PatientForm";
import { appointmentPlace, personPlace } from "./sections";
import { nameOf } from "./text";

type Read = { patient: Patient; kin: Relative[]; institution: string; orgId: string };

/**
 * One patient, or one person, with less to say of them, in the form they are changed with. Whoever
 * is not a patient yet is made one here. Its tabs are of who they are and nothing else: what the
 * other modules of Salud know of them is in each of those, which add none here.
 */
export function PatientPage({
  id,
  person = false,
  orgId: chosen,
  centres,
  seen,
  asked,
  onOpen,
  onSwap,
  onChanged,
  onTell,
}: InTab & { id: string; person?: boolean }) {
  const registers = useCan(PERMISSION.clinicRegister);
  const appoints = useCan(PERMISSION.clinicAppoint);
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState("");
  /** Being given a time, in the place of their form. */
  const [making, setMaking] = useState(false);
  const [pane, setPane] = useState("");
  const dirty = useRef(false);
  const load = useCallback(async () => {
    const answer = await clinicPatient({ data: { id } }).catch(() => null);
    setError(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
    if (!answer?.ok) return;
    setRead(answer);
    onTell({ title: nameOf(answer.patient) });
  }, [id, onTell]);
  useEffect(() => {
    // What is being written is not taken away.
    if (!dirty.current) void load();
  }, [load, asked]);
  const waits = read?.patient.number === null;
  const last = useRef(seen);
  useEffect(() => {
    if (last.current === seen) return;
    last.current = seen;
    // They may have been made a patient in another tab.
    if (waits && !dirty.current) void load();
  }, [seen, waits, load]);
  const onUnsaved = useCallback(
    (change: { dirty: boolean }) => {
      dirty.current = change.dirty;
      onTell(change);
    },
    [onTell],
  );
  if (!read)
    return (
      <div className="p-4 text-sm text-muted">
        {error ? <Problem>{error}</Problem> : t("Cargando…")}
      </div>
    );
  const { patient, kin, institution } = read;
  const enrolled = patient.number !== null;
  // One of another institution is of its own centre.
  const orgId =
    centres.find((one) => one.id === chosen)?.institution === institution ? chosen : read.orgId;
  const made = (place: string) => {
    setMaking(false);
    onChanged();
    onOpen(place);
  };
  const inside = {
    orgId,
    seen,
    onOpen,
    onChanged,
    onTell,
    patient,
    onBack: () => setMaking(false),
  };
  if (making) return <Booking {...inside} onMade={(id) => made(appointmentPlace(id))} />;
  return (
    <div data-ui={person ? "clinic-person" : "clinic-patient"} className="h-full">
      <PatientEditor
        key={patient.version}
        orgId={orgId}
        person={person}
        patient={patient}
        kin={kin}
        locked={!registers}
        pane={pane}
        onPane={setPane}
        onTell={onUnsaved}
        onSaved={(now) => {
          dirty.current = false;
          onChanged();
          // Their document was of somebody else.
          if (now === id) void load();
          else onSwap(person ? personPlace(now) : now);
        }}
        page={(changed) => ({
          title: nameOf(patient),
          aside: changed ? null : (
            <>
              {person && (enrolled || registers) ? (
                <button
                  type="button"
                  onClick={() => onOpen(id)}
                  className={enrolled ? PLAIN : PRIMARY}
                >
                  <UserPlus className="size-4" aria-hidden="true" />
                  {enrolled ? t("Ver paciente") : t("Registrar como paciente")}
                </button>
              ) : null}
              {!person && appoints && enrolled ? (
                <button type="button" onClick={() => setMaking(true)} className={PRIMARY}>
                  <CalendarPlus className="size-4" aria-hidden="true" />
                  {t("Nueva cita")}
                </button>
              ) : null}
            </>
          ),
        })}
      />
    </div>
  );
}
