import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { useCan } from "@/app/permissions";
import { FormPage } from "@/components/modules/FormPage";
import { PaneBody, PaneStrip, type Pane } from "@/components/modules/Panes";
import { Part, Problem } from "@/components/modules/parts";
import { PLAIN } from "@/components/modules/text";
import { EVENT_NAMES, type Appointment, type AppointmentEvent } from "@/domain/clinic-agenda";
import { PERMISSION } from "@/domain/permissions";
import { clinicAppointment } from "@/server/clinic-appointments.functions";
import { AppointmentMoves, AppointmentState } from "./appointment-parts";
import { Booking } from "./Booking";
import type { InTab } from "./ClinicScreen";
import { Chosen } from "./Finder";
import { Empty, Facts, History } from "./parts";
import { visitPlace } from "./sections";
import { nameOf } from "./text";
import { dayAt, longDay, spanOf } from "./when";

type Read = { appointment: Appointment; events: AppointmentEvent[] };

/** One appointment: what it says, what was done with it, and what may be done now. */
export function AppointmentPage({ id, ...tab }: InTab & { id: string }) {
  const { seen, onTell, onChanged, onOpen } = tab;
  const appoints = useCan(PERMISSION.clinicAppoint);
  const registers = useCan(PERMISSION.clinicRegister);
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState("");
  const [failed, setFailed] = useState("");
  const [changing, setChanging] = useState(false);
  const [pane, setPane] = useState("appointment");
  const writing = useRef(false);
  writing.current = changing;
  const load = useCallback(async () => {
    const answer = await clinicAppointment({ data: { id } }).catch(() => null);
    setError(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
    if (!answer?.ok) return;
    setRead(answer);
    onTell({ title: t("Cita: {0}", { 0: nameOf(answer.appointment.patient) }) });
  }, [id, onTell]);
  useEffect(() => {
    // What is being written is not taken away.
    if (appoints && !writing.current) void load();
  }, [load, appoints, seen]);
  if (!appoints) return <Empty text={t("No tienes permiso para verlo.")} />;
  if (!read)
    return (
      <div className="p-4 text-sm text-muted">
        {error ? <Problem>{error}</Problem> : t("Cargando…")}
      </div>
    );
  const { appointment, events } = read;
  const again = async () => {
    await load();
    onChanged();
  };
  if (changing)
    return (
      <Booking
        {...tab}
        orgId={appointment.orgId}
        appointment={appointment}
        onBack={() => setChanging(false)}
        onMade={() => {
          setChanging(false);
          void again();
        }}
      />
    );
  const panes: Pane[] = [
    {
      id: "appointment",
      name: t("Cita médica"),
      show: () => (
        <div className="max-w-5xl">
          <Part title={t("Cita médica")}>
            <Facts
              of={[
                [t("Fecha y hora"), `${longDay(dayAt(appointment.start))}\n${spanOf(appointment)}`],
                [t("Profesional"), appointment.professional],
                [t("Servicio"), appointment.service],
                [t("Tipo de cita"), t(appointment.visit)],
                [t("Organización"), appointment.centre],
                [t("Consultorio"), appointment.room],
                [t("Duración"), t("{0} min", { 0: appointment.minutes })],
                [t("Motivo"), appointment.reason],
                [t("Notas"), appointment.notes],
              ]}
            />
          </Part>
        </div>
      ),
    },
    {
      id: "patient",
      name: t("Paciente"),
      show: () => (
        <div className="max-w-5xl">
          <Part title={t("Paciente")}>
            <Chosen patient={appointment.patient} onOpen={() => onOpen(appointment.patient.id)} />
          </Part>
        </div>
      ),
    },
    {
      id: "history",
      name: t("Historial"),
      show: () => (
        <div className="max-w-5xl">
          <Part title={t("Historial")}>
            <History
              name="clinic-appointment-events"
              of={events.map((one) => ({
                ...one,
                what: t(EVENT_NAMES[one.action] ?? one.action),
              }))}
            />
          </Part>
        </div>
      ),
    },
  ];
  return (
    <FormPage
      name="clinic-appointment"
      title={nameOf(appointment.patient)}
      panes={<PaneStrip label={t("Cita médica")} panes={panes} current={pane} onChange={setPane} />}
      error={failed || error}
      aside={
        <>
          <span className="self-center">
            <AppointmentState status={appointment.status} />
          </span>
          {registers && appointment.encounterId ? (
            <button
              type="button"
              onClick={() => onOpen(visitPlace(appointment.encounterId!))}
              className={PLAIN}
            >
              {t("Ver admisión")}
            </button>
          ) : null}
          <AppointmentMoves
            appointment={appointment}
            onChange={() => setChanging(true)}
            onDone={again}
            onError={setFailed}
          />
        </>
      }
    >
      <PaneBody panes={panes} current={pane} />
    </FormPage>
  );
}
