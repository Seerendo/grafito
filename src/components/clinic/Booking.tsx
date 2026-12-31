import { useRef, useState } from "react";
import { t } from "@/app/i18n";
import { DayInput, ROW, TextArea, TextInput } from "@/components/modules/fields";
import { FormPage } from "@/components/modules/FormPage";
import { Part, Problem } from "@/components/modules/parts";
import { Pick } from "@/components/modules/Pick";
import { toFirstWrong } from "@/components/modules/sending";
import { useUnsaved } from "@/components/modules/tabs";
import { PLAIN, PRIMARY } from "@/components/modules/text";
import type { Patient } from "@/domain/clinic";
import { CLASH_NAMES, type Appointment, type Clash, type Slot } from "@/domain/clinic-agenda";
import { uuid } from "@/lib/uuid";
import { saveClinicAppointment } from "@/server/clinic-appointments.functions";
import type { InTab } from "./ClinicScreen";
import { Chosen, Finder } from "./Finder";
import { Facts } from "./parts";
import { Slots } from "./Slots";
import { nameOf, today } from "./text";
import { useCatalog } from "./use-catalog";
import { useRegistering } from "./use-registering";
import { dayAt, longDay, shortDay, slotKey, spanOf } from "./when";

type Of<T, K extends keyof T> = { [Key in K]: T[Key] };
const STEPS = ["Paciente", "Servicio y hora", "Confirmar"] as const;

/**
 * Gives an appointment in three steps: who comes, to what and when, and the summary. The same one
 * gives another time to one that is there. What is written stays while going from step to step, or
 * registering whoever is not there.
 */
export function Booking({
  orgId,
  seen,
  patient: known,
  appointment,
  wanted,
  onBack,
  onMade,
  onOpen,
  onChanged,
  onTell,
}: Of<InTab, "orgId" | "seen" | "onOpen" | "onChanged" | "onTell"> & {
  patient?: Patient;
  /** The one that is changed. */
  appointment?: Appointment;
  /** Where the agenda was pressed. Without a professional it is only a day. */
  wanted?: Slot;
  onBack: () => void;
  onMade: (id: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [id] = useState(() => appointment?.id ?? uuid());
  const first = today();
  const given = appointment?.patient ?? known ?? null;
  const [step, setStep] = useState(given ? 1 : 0);
  const [patient, setPatient] = useState<Patient | null>(given);
  const [query, setQuery] = useState("");
  const [had] = useState(() => {
    const day = appointment ? dayAt(appointment.start) : wanted ? dayAt(wanted.start) : first;
    return {
      serviceId: appointment?.serviceId ?? "",
      professionalId: appointment?.professionalId ?? wanted?.professionalId ?? "",
      visitId: appointment?.visitId ?? "",
      roomId: appointment?.roomId ?? "",
      minutes: String(appointment?.minutes ?? 30),
      day: day < first ? first : day,
      reason: appointment?.reason ?? "",
      notes: appointment?.notes ?? "",
    };
  });
  const [data, setData] = useState(had);
  const [badDay, setBadDay] = useState(false);
  const own: Slot | undefined =
    appointment && appointment.start > Date.now()
      ? { start: appointment.start, professionalId: appointment.professionalId }
      : undefined;
  const pressed = wanted?.professionalId ? wanted : undefined;
  const [slot, setSlot] = useState<Slot | null>(own ?? pressed ?? null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [clash, setClash] = useState<{ why: Clash; slots: Slot[] } | null>(null);
  const catalog = useCatalog(orgId, seen);
  const registering = useRegistering(orgId, {
    onChosen: (made) => {
      setPatient(made);
      setStep(1);
    },
    onError: setError,
    onChanged,
  });
  const dirty =
    JSON.stringify({ ...data, day: "" }) !== JSON.stringify({ ...had, day: "" }) ||
    patient?.id !== given?.id ||
    (slot && slotKey(slot)) !== ((own ?? pressed) ? slotKey((own ?? pressed)!) : null);
  useUnsaved(dirty || registering.dirty, onTell);

  const services = catalog.choices("service", appointment?.serviceId);
  const serviceId = data.serviceId || (services?.length === 1 ? services[0]!.id : "");
  const minutes = Number(data.minutes);
  const long = Number.isInteger(minutes) && minutes >= 5 && minutes <= 720;
  const set = (change: Partial<typeof had>) => {
    setClash(null);
    setData((now) => ({ ...now, ...change }));
  };
  const professionals = (() => {
    const attends = new Set(
      catalog.items
        ?.filter(
          ({ kind, details }) =>
            kind === "professional" &&
            (!serviceId || !details.serviceIds?.length || details.serviceIds.includes(serviceId)),
        )
        .map((one) => one.id),
    );
    return (
      catalog
        .choices("professional", appointment?.professionalId)
        ?.filter((one) => attends.has(one.id) || one.id === data.professionalId) ?? null
    );
  })();
  const nameFor = (one: string | null | undefined) => {
    const item = catalog.find(one);
    return item ? t(item.name) : "";
  };
  const found = {
    service: serviceId ? "" : t("Elige un servicio."),
    minutes: long ? "" : t("Entre 5 y 720 minutos."),
    day: badDay
      ? t("Escribe la fecha como día/mes/año.")
      : data.day < first
        ? t("Ese día ya pasó.")
        : "",
    slot: slot ? "" : t("Elige una hora."),
  };
  const wrong = tried ? found : { service: "", minutes: "", day: found.day, slot: "" };
  const to = (next: number) => {
    setTried(false);
    setError("");
    setStep(next);
    // The new step is read from its top, and whoever uses the keyboard goes on in it.
    requestAnimationFrame(() => {
      box.current?.parentElement?.scrollTo({ top: 0 });
      box.current?.focus({ preventScroll: true });
    });
  };
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    const answer = await saveClinicAppointment({
      data: {
        id,
        orgId,
        ...(appointment ? { version: appointment.version } : {}),
        patientId: patient!.id,
        serviceId,
        professionalId: slot!.professionalId,
        ...(data.roomId ? { roomId: data.roomId } : {}),
        ...(data.visitId ? { visitId: data.visitId } : {}),
        start: slot!.start,
        minutes,
        reason: data.reason,
        notes: data.notes,
      },
    }).catch(() => null);
    setBusy(false);
    if (!answer?.ok) return setError(t(answer?.error ?? "No se pudo guardar."));
    if (answer.clash) return setClash({ why: answer.clash, slots: answer.slots });
    onMade(answer.id);
  };
  const next = () => {
    if (step === 0) {
      if (patient) return to(1);
      setTried(true);
    } else if (step === 1) {
      if (!Object.values(found).some(Boolean)) return to(2);
      setTried(true);
      toFirstWrong(box.current);
    } else if (slot) void save();
  };
  const slotName = (one: Slot) =>
    `${shortDay(dayAt(one.start))} · ${spanOf({ start: one.start, minutes })} · ${nameFor(one.professionalId)}`;

  return (
    <>
      {registering.page}
      <div className={registering.page ? "hidden" : "h-full"}>
        <FormPage
          name="clinic-booking"
          title={appointment ? t("Reprogramar cita") : t("Nueva cita")}
          about={patient && step > 0 ? nameOf(patient) : undefined}
          dirty={dirty}
          onBack={onBack}
          error={error || catalog.error}
          foot={
            <>
              {step > (appointment ? 1 : 0) ? (
                <button type="button" onClick={() => to(step - 1)} className={PLAIN}>
                  {t("Anterior")}
                </button>
              ) : null}
              <button type="submit" disabled={busy || (step === 2 && !slot)} className={PRIMARY}>
                {step < 2
                  ? t("Siguiente")
                  : appointment
                    ? t("Guardar cambios")
                    : t("Confirmar cita")}
              </button>
            </>
          }
          onSubmit={next}
        >
          <div ref={box} tabIndex={-1} className="space-y-4 outline-none">
            <ol aria-label={t("Pasos")} className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
              {STEPS.map((name, at) => (
                <li
                  key={name}
                  aria-current={at === step ? "step" : undefined}
                  className={`flex items-center gap-2 ${at === step ? "font-medium" : "text-muted"}`}
                >
                  <span
                    aria-hidden="true"
                    className={`grid size-6 place-items-center rounded-full border text-xs ${at === step ? "border-accent bg-accent text-accent-fg" : "border-line"}`}
                  >
                    {at + 1}
                  </span>
                  {t(name)}
                </li>
              ))}
            </ol>
            {step === 0 ? (
              <Part title={t("Paciente")}>
                {patient ? (
                  <Chosen
                    patient={patient}
                    onOpen={() => onOpen(patient.id)}
                    onChange={() => setPatient(null)}
                  />
                ) : (
                  <>
                    <Problem>{tried ? t("Elige un paciente.") : ""}</Problem>
                    <Finder
                      orgId={orgId}
                      seen={seen}
                      query={query}
                      onQuery={setQuery}
                      onChoose={(one) => {
                        setPatient(one);
                        to(1);
                      }}
                      onNew={() => registering.begin()}
                    />
                  </>
                )}
              </Part>
            ) : step === 1 ? (
              <>
                <Part title={t("Servicio y profesional")}>
                  <div className={ROW}>
                    <Pick
                      label={t("Servicio")}
                      required
                      choices={services}
                      value={serviceId}
                      onChange={(serviceId) => set({ serviceId })}
                      onMake={catalog.make("service")}
                      error={wrong.service}
                    />
                    <Pick
                      label={t("Profesional")}
                      choices={professionals}
                      value={data.professionalId}
                      onChange={(professionalId) => set({ professionalId })}
                      none={t("Cualquiera")}
                      onMake={catalog.make("professional")}
                    />
                    <Pick
                      label={t("Tipo de cita")}
                      choices={catalog.choices("visit", appointment?.visitId)}
                      value={data.visitId}
                      onChange={(visitId) => {
                        const usual = catalog.find(visitId)?.details.minutes;
                        set({ visitId, ...(usual ? { minutes: String(usual) } : {}) });
                      }}
                      none={t("Sin indicar")}
                      onMake={catalog.make("visit")}
                    />
                    <TextInput
                      label={t("Duración en minutos")}
                      required
                      inputMode="numeric"
                      most={3}
                      value={data.minutes}
                      onChange={(minutes) => set({ minutes })}
                      error={wrong.minutes}
                    />
                    <Pick
                      label={t("Consultorio")}
                      choices={catalog.choices("room", appointment?.roomId)}
                      value={data.roomId}
                      onChange={(roomId) => set({ roomId })}
                      none={t("Sin indicar")}
                      onMake={catalog.make("room")}
                    />
                    <DayInput
                      label={t("Fecha")}
                      required
                      value={badDay ? null : data.day}
                      onChange={(day) => {
                        setBadDay(!day);
                        if (day) set({ day });
                      }}
                      error={wrong.day}
                    />
                  </div>
                </Part>
                <Part title={t("Horas libres")}>
                  <Slots
                    of={
                      serviceId && long
                        ? {
                            orgId,
                            serviceId,
                            minutes,
                            patientId: patient!.id,
                            ...(data.professionalId ? { professionalId: data.professionalId } : {}),
                            ...(data.roomId ? { roomId: data.roomId } : {}),
                            ...(appointment ? { except: appointment.id } : {}),
                          }
                        : null
                    }
                    first={first}
                    day={data.day < first ? first : data.day}
                    onDay={(day) => {
                      setBadDay(false);
                      set({ day });
                    }}
                    slot={slot}
                    onSlot={(one) => {
                      setClash(null);
                      setSlot(one);
                    }}
                    own={
                      own &&
                      minutes <= appointment!.minutes &&
                      (!data.professionalId || data.professionalId === own.professionalId) &&
                      serviceId === appointment!.serviceId &&
                      data.roomId === (appointment!.roomId ?? "")
                        ? own
                        : undefined
                    }
                    nameOf={nameFor}
                    error={wrong.slot}
                  />
                </Part>
              </>
            ) : (
              <>
                {clash ? (
                  <div role="alert" data-ui="clinic-clash" className="space-y-3">
                    <p className="text-sm text-danger">{t(CLASH_NAMES[clash.why])}</p>
                    {clash.slots.length ? (
                      <div className="flex flex-wrap gap-2">
                        {clash.slots.map((one) => (
                          <button
                            key={slotKey(one)}
                            type="button"
                            onClick={() => {
                              setSlot(one);
                              setClash(null);
                              set({ day: dayAt(one.start) });
                            }}
                            className={PLAIN}
                          >
                            {slotName(one)}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
                <Part title={t("Resumen")}>
                  <Facts
                    of={[
                      [t("Paciente"), nameOf(patient!)],
                      [
                        t("Fecha y hora"),
                        slot
                          ? `${longDay(dayAt(slot.start))}\n${spanOf({ start: slot.start, minutes })}`
                          : "",
                      ],
                      [t("Profesional"), nameFor(slot?.professionalId)],
                      [t("Servicio"), nameFor(serviceId)],
                      [t("Tipo de cita"), nameFor(data.visitId)],
                      [t("Consultorio"), nameFor(data.roomId)],
                    ]}
                  />
                </Part>
                <Part title={t("Motivo y notas")}>
                  <TextArea
                    label={t("Motivo")}
                    value={data.reason}
                    onChange={(reason) => setData((now) => ({ ...now, reason }))}
                    most={500}
                    rows={2}
                  />
                  <TextArea
                    label={t("Notas")}
                    value={data.notes}
                    onChange={(notes) => setData((now) => ({ ...now, notes }))}
                    most={2000}
                  />
                </Part>
              </>
            )}
          </div>
        </FormPage>
      </div>
    </>
  );
}
