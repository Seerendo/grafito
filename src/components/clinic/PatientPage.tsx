import { CalendarPlus, UserPlus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { useCan } from "@/app/permissions";
import { DataTable } from "@/components/modules/DataTable";
import { Bar } from "@/components/modules/ListPage";
import { Problem } from "@/components/modules/parts";
import { moment, PLAIN, PRIMARY } from "@/components/modules/text";
import type { Patient, Relative } from "@/domain/clinic";
import type { Appointment } from "@/domain/clinic-agenda";
import { PERMISSION } from "@/domain/permissions";
import { clinicPatient } from "@/server/clinic.functions";
import { patientAppointments } from "@/server/clinic-appointments.functions";
import { APPOINTMENT_COLUMNS } from "./appointment-columns";
import { AppointmentMoves } from "./appointment-parts";
import { Booking } from "./Booking";
import type { InTab } from "./ClinicScreen";
import { PatientNursing } from "./Nursing";
import { PatientEditor } from "./PatientForm";
import { appointmentPlace, personPlace } from "./sections";
import { nameOf } from "./text";

type Read = { patient: Patient; kin: Relative[]; institution: string; orgId: string };

/**
 * One patient, in the form it is changed with, and their appointments in a tab of their own; or one
 * person, with less to say of them. Whoever is not a patient yet is made one here.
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
  const nurses = useCan(PERMISSION.clinicNurse);
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState("");
  /** Being given a time, in the place of their form. */
  const [making, setMaking] = useState<"appointment" | Appointment | null>(null);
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
    setMaking(null);
    onChanged();
    onOpen(place);
  };
  const inside = { orgId, seen, onOpen, onChanged, onTell, patient, onBack: () => setMaking(null) };
  if (making)
    return (
      <Booking
        {...inside}
        {...(making === "appointment" ? {} : { appointment: making, orgId: making.orgId })}
        onMade={(id) => made(appointmentPlace(id))}
      />
    );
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
        more={[
          ...(appoints && enrolled && !person
            ? [
                {
                  id: "appointments",
                  name: t("Citas"),
                  show: () => (
                    <Appointments
                      patientId={id}
                      seen={seen}
                      onOpen={onOpen}
                      onChange={setMaking}
                      onChanged={onChanged}
                    />
                  ),
                },
              ]
            : []),
          ...(nurses && enrolled && !person
            ? [
                {
                  id: "nursing",
                  name: t("Enfermería"),
                  show: () => <PatientNursing patient={patient} seen={seen} onOpen={onOpen} />,
                },
              ]
            : []),
        ]}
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
                <button type="button" onClick={() => setMaking("appointment")} className={PRIMARY}>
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

const COLUMNS = APPOINTMENT_COLUMNS.filter(
  ({ id, extra }) => id !== "patient" && (!extra || id === "reason"),
);

function Appointments({
  patientId,
  seen,
  onOpen,
  onChange,
  onChanged,
}: {
  patientId: string;
  seen: number;
  onOpen: (place: string) => void;
  onChange: (appointment: Appointment) => void;
  onChanged: () => void;
}) {
  const [list, setList] = useState<Appointment[] | null>(null);
  const [error, setError] = useState("");
  const [failed, setFailed] = useState("");
  const [picked, setPicked] = useState("");
  useEffect(() => {
    let on = true;
    void patientAppointments({ data: { id: patientId } })
      .catch(() => null)
      .then((answer) => {
        if (!on) return;
        setError(answer?.ok ? "" : (answer?.error ?? "No se pudo completar."));
        if (answer?.ok) setList(answer.appointments);
      });
    return () => {
      on = false;
    };
  }, [patientId, seen]);
  const one = list?.find((appointment) => appointment.id === picked);
  return (
    <section className="space-y-2">
      <Problem>{failed}</Problem>
      {error ? (
        <p className="text-sm text-danger">{t(error)}</p>
      ) : !list ? (
        <p className="text-sm text-muted">{t("Cargando…")}</p>
      ) : list.length ? (
        <div className="overflow-hidden rounded-xl border border-line bg-surface">
          <Bar
            chosen={one && `${one.service} · ${moment(one.start)}`}
            onOpen={() => onOpen(appointmentPlace(picked))}
          >
            {one ? (
              <AppointmentMoves
                key={one.id}
                appointment={one}
                small
                onChange={() => onChange(one)}
                onDone={onChanged}
                onError={setFailed}
              />
            ) : null}
          </Bar>
          <DataTable
            name="clinic-patient-appointments"
            label={t("Citas")}
            columns={COLUMNS}
            rows={list}
            keyOf={(row) => row.id}
            chosen={picked}
            onChoose={setPicked}
            onOpen={(row) => onOpen(appointmentPlace(row.id))}
          />
        </div>
      ) : (
        <p className="text-sm text-muted">{t("Todavía no tiene citas.")}</p>
      )}
    </section>
  );
}
