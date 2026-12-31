import { CalendarPlus, ClipboardPlus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { useCan } from "@/app/permissions";
import { DataTable } from "@/components/modules/DataTable";
import { Bar } from "@/components/modules/ListPage";
import { Problem } from "@/components/modules/parts";
import { moment, PLAIN, PRIMARY } from "@/components/modules/text";
import { KIND_NAMES, type Encounter, type Patient } from "@/domain/clinic";
import type { Appointment } from "@/domain/clinic-agenda";
import { PERMISSION } from "@/domain/permissions";
import { clinicPatient } from "@/server/clinic.functions";
import { patientAppointments } from "@/server/clinic-appointments.functions";
import { patientEncounters } from "@/server/clinic-admission.functions";
import { appointmentColumns } from "./appointment-columns";
import { AppointmentMoves } from "./appointment-parts";
import { Arrival } from "./Arrival";
import { Booking } from "./Booking";
import type { InTab } from "./ClinicScreen";
import { Status } from "./parts";
import { PatientEditor } from "./PatientForm";
import { appointmentPlace, visitPlace } from "./sections";
import { nameOf } from "./text";

type Read = { patient: Patient; institution: string; orgId: string };

/** One patient, in the form it is changed with, and when they came in tabs of their own. */
export function PatientPage({
  id,
  orgId: chosen,
  centres,
  seen,
  asked,
  onOpen,
  onSwap,
  onChanged,
  onTell,
}: InTab & { id: string }) {
  const registers = useCan(PERMISSION.clinicRegister);
  const appoints = useCan(PERMISSION.clinicAppoint);
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState("");
  /** Being admitted or given a time, in the place of their form. */
  const [making, setMaking] = useState<"visit" | "appointment" | Appointment | null>(null);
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
  const { patient, institution } = read;
  // One of another institution is of its own centre.
  const orgId =
    centres.find((one) => one.id === chosen)?.institution === institution ? chosen : read.orgId;
  const made = (place: string) => {
    setMaking(null);
    onChanged();
    onOpen(place);
  };
  const inside = { orgId, seen, onOpen, onChanged, onTell, patient, onBack: () => setMaking(null) };
  if (making === "visit") return <Arrival {...inside} onMade={(id) => made(visitPlace(id))} />;
  if (making)
    return (
      <Booking
        {...inside}
        {...(making === "appointment" ? {} : { appointment: making, orgId: making.orgId })}
        onMade={(id) => made(appointmentPlace(id))}
      />
    );
  return (
    <div data-ui="clinic-patient" className="h-full">
      <PatientEditor
        key={patient.version}
        orgId={orgId}
        patient={patient}
        locked={!registers}
        pane={pane}
        onPane={setPane}
        more={[
          ...(appoints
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
          ...(registers
            ? [
                {
                  id: "visits",
                  name: t("Admisiones"),
                  show: () => <Visits patientId={id} seen={seen} onOpen={onOpen} />,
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
          else onSwap(now);
        }}
        page={(changed) => ({
          title: nameOf(patient),
          aside: changed ? null : (
            <>
              {appoints ? (
                <button type="button" onClick={() => setMaking("appointment")} className={PLAIN}>
                  <CalendarPlus className="size-4" aria-hidden="true" />
                  {t("Nueva cita")}
                </button>
              ) : null}
              {registers ? (
                <button type="button" onClick={() => setMaking("visit")} className={PRIMARY}>
                  <ClipboardPlus className="size-4" aria-hidden="true" />
                  {t("Nueva admisión")}
                </button>
              ) : null}
            </>
          ),
        })}
      />
    </div>
  );
}

const COLUMNS = appointmentColumns(false).filter(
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

function Visits({
  patientId,
  seen,
  onOpen,
}: {
  patientId: string;
  seen: number;
  onOpen: (place: string) => void;
}) {
  const [list, setList] = useState<Encounter[] | null>(null);
  const [picked, setPicked] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let on = true;
    void patientEncounters({ data: { id: patientId } })
      .catch(() => null)
      .then((answer) => {
        if (!on) return;
        setError(answer?.ok ? "" : (answer?.error ?? "No se pudo completar."));
        if (answer?.ok) setList(answer.encounters);
      });
    return () => {
      on = false;
    };
  }, [patientId, seen]);
  const one = list?.find((visit) => visit.id === picked);
  return (
    <section className="space-y-2">
      {error ? (
        <p className="text-sm text-danger">{t(error)}</p>
      ) : !list ? (
        <p className="text-sm text-muted">{t("Cargando…")}</p>
      ) : list.length ? (
        <div className="overflow-hidden rounded-xl border border-line bg-surface">
          <Bar
            chosen={one && `${one.service} · ${moment(one.arrivedAt)}`}
            onOpen={() => onOpen(visitPlace(picked))}
          />
          <DataTable
            name="clinic-visits"
            label={t("Admisiones")}
            columns={[
              { id: "arrived", name: "Llegada", cell: (one) => moment(one.arrivedAt) },
              { id: "kind", name: "Tipo de atención", cell: (one) => t(KIND_NAMES[one.kind]) },
              { id: "service", name: "Servicio", cell: (one) => one.service },
              { id: "centre", name: "Organización", cell: (one) => one.centre },
              { id: "reason", name: "Motivo", cell: (one) => one.reason, long: true },
              { id: "status", name: "Estado", cell: (one) => <Status status={one.status} /> },
            ]}
            rows={list}
            keyOf={(one) => one.id}
            chosen={picked}
            onChoose={setPicked}
            onOpen={(one) => onOpen(visitPlace(one.id))}
          />
        </div>
      ) : (
        <p className="text-sm text-muted">{t("Todavía no ha venido.")}</p>
      )}
    </section>
  );
}
