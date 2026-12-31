import { UserPlus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { ColumnsButton, DataTable } from "@/components/modules/DataTable";
import { FormPage } from "@/components/modules/FormPage";
import { Bar, ListPage, Said } from "@/components/modules/ListPage";
import { Part, Problem } from "@/components/modules/parts";
import { Pick } from "@/components/modules/Pick";
import { BAR, moment, PLAIN, PRIMARY } from "@/components/modules/text";
import { useColumns, type Column } from "@/components/modules/use-columns";
import { NotRead } from "@/components/ui/NotRead";
import { Pager } from "@/components/ui/Pager";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import type { Patient } from "@/domain/clinic";
import type { Appointment } from "@/domain/clinic-agenda";
import { REASON_NAMES, type NursingReason, type NursingRecord } from "@/domain/clinic-nursing";
import {
  nursingHistory,
  nursingRecord,
  nursingRecords,
  nursingWaiting,
  stageClinicAppointment,
} from "@/server/clinic-nursing.functions";
import { APPOINTMENT_COLUMNS } from "./appointment-columns";
import type { InTab } from "./ClinicScreen";
import { Finder } from "./Finder";
import { NursingForm } from "./NursingForm";
import { Empty, NoMatch } from "./parts";
import { nursingPlace } from "./sections";
import { nameOf, shortPaper } from "./text";
import { VitalsTable } from "./Vitals";

const EVERY_MS = 30_000;
type Done = Omit<NursingRecord, "data"> & { patient: Patient };
/** Whom it is for, and why. */
type Attending = { patient: Patient; reason: NursingReason; appointment?: Appointment };

const WAITING = APPOINTMENT_COLUMNS.filter(({ id }) => id !== "status").map(
  ({ sorts: _, ...column }) => column,
);
const DONE: Column<Done>[] = [
  { id: "start", name: "Fecha y hora", cell: (one) => moment(one.start) },
  { id: "patient", name: "Paciente", cell: (one) => nameOf(one.patient), long: true },
  { id: "reason", name: "Motivo de la atención", cell: (one) => t(REASON_NAMES[one.reason]) },
  { id: "actor", name: "Registrado por", cell: (one) => one.actor, long: true },
  { id: "number", name: "N.º historia", cell: (one) => String(one.patient.number ?? "") },
  {
    id: "document",
    name: "Documento",
    cell: (one) => one.patient.documents.slice(0, 1).map(shortPaper).join(""),
    extra: true,
  },
];

/** Who waits for nursing in a centre, and whom it has attended. */
export function Nursing(tab: InTab) {
  const { orgId, active, seen, onOpen, onChanged } = tab;
  const [view, setView] = useState<"waiting" | "done">("waiting");
  const [attending, setAttending] = useState<Attending | "choose" | null>(null);
  const [picked, setPicked] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [waiting, setWaiting] = useState<Appointment[] | null>(null);
  const [done, setDone] = useState<{ records: Done[]; more: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const waitingColumns = useColumns("clinic-nursing-waiting", WAITING);
  const doneColumns = useColumns("clinic-nursing-done", DONE);
  const turn = useRef(0);
  const load = useCallback(async () => {
    const mine = ++turn.current;
    if (view === "waiting") {
      const answer = await nursingWaiting({ data: { orgId } }).catch(() => null);
      if (mine !== turn.current) return;
      setFailed(!answer?.ok);
      if (answer?.ok) setWaiting(answer.appointments);
      return;
    }
    const answer = await nursingRecords({ data: { orgId, query, page } }).catch(() => null);
    if (mine !== turn.current) return;
    setFailed(!answer?.ok);
    if (answer?.ok) setDone(answer);
  }, [view, orgId, query, page]);
  useEffect(() => {
    const wait = setTimeout(() => void load(), query ? 300 : 0);
    return () => clearTimeout(wait);
  }, [load, query, seen]);
  // Reception says who came: they are here at once, or almost.
  const watched = active && !attending && view === "waiting";
  useEffect(() => {
    if (!watched) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, EVERY_MS);
    return () => window.clearInterval(timer);
  }, [watched, load]);

  const one = waiting?.find(({ id }) => id === picked);
  const record = done?.records.find(({ id }) => id === picked);
  const attend = (appointment: Appointment) =>
    setAttending({ patient: appointment.patient, reason: "visit", appointment });
  const skip = async ({ id, version }: Appointment) => {
    setBusy(true);
    const answer = await stageClinicAppointment({ data: { id, version, to: "care" } }).catch(
      () => null,
    );
    setError(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
    await load();
    onChanged();
    setBusy(false);
  };
  const back = () => setAttending(null);
  const saved = () => {
    back();
    setPicked("");
    onChanged();
  };
  const choose = (look: string) => (
    <button type="button" onClick={() => setAttending("choose")} className={look}>
      <UserPlus className="size-4" aria-hidden="true" />
      {t("Atender sin cita")}
    </button>
  );
  return (
    <>
      {attending === "choose" ? (
        <WithoutAppointment
          orgId={orgId}
          seen={seen}
          onBack={back}
          onChoose={(patient, reason) => setAttending({ patient, reason })}
        />
      ) : attending ? (
        <Attention tab={tab} of={attending} onBack={back} onSaved={saved} />
      ) : null}
      <div className={attending ? "hidden" : "h-full"}>
        <ListPage
          tools={
            <>
              <Select
                label={t("Ver")}
                value={view}
                onChange={(next) => {
                  setView(next as typeof view);
                  setPicked("");
                  setPage(0);
                  setError("");
                }}
                className="min-w-40 text-sm"
              >
                <option value="waiting">{t("En espera")}</option>
                <option value="done">{t("Atendidos")}</option>
              </Select>
              {view === "done" ? (
                <SearchField
                  value={query}
                  onChange={(text) => {
                    setQuery(text);
                    setPage(0);
                  }}
                  placeholder={t("Buscar paciente")}
                  className="h-11 min-w-52 flex-1"
                />
              ) : (
                <span className="flex-1" />
              )}
              {view === "done" ? (
                <ColumnsButton columns={DONE} chosen={doneColumns} />
              ) : (
                <ColumnsButton columns={WAITING} chosen={waitingColumns} />
              )}
              {choose(PRIMARY)}
            </>
          }
          bar={
            view === "waiting" ? (
              <Bar chosen={one && `${nameOf(one.patient)} · ${one.service}`}>
                {one ? (
                  <>
                    <button type="button" onClick={() => attend(one)} className={BAR}>
                      {t("Atender")}
                    </button>
                    <button type="button" onClick={() => onOpen(one.patient.id)} className={BAR}>
                      {t("Ver ficha")}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void skip(one)}
                      className={BAR}
                    >
                      {t("Pasar sin enfermería")}
                    </button>
                  </>
                ) : null}
              </Bar>
            ) : (
              <Bar
                chosen={record && `${nameOf(record.patient)} · ${moment(record.start)}`}
                onOpen={() => onOpen(nursingPlace(picked))}
              >
                {record ? (
                  <button type="button" onClick={() => onOpen(record.patient.id)} className={BAR}>
                    {t("Ver ficha")}
                  </button>
                ) : null}
              </Bar>
            )
          }
          foot={
            view === "done" && done && (page > 0 || done.more) ? (
              <div className="shrink-0 border-t border-line px-3 py-1">
                <Pager page={page} more={done.more} onPage={setPage} />
              </div>
            ) : null
          }
        >
          {error ? (
            <div className="px-3 py-2">
              <Problem>{error}</Problem>
            </div>
          ) : null}
          {failed ? (
            <NotRead onRetry={() => void load()} />
          ) : view === "waiting" ? (
            !waiting ? (
              <Loading />
            ) : waiting.length ? (
              <DataTable
                name="clinic-nursing-waiting"
                label={t("En espera")}
                columns={waitingColumns.shown}
                rows={waiting}
                keyOf={({ id }) => id}
                chosen={picked}
                onChoose={setPicked}
                onOpen={attend}
              />
            ) : (
              <Empty text={t("Nadie espera a enfermería.")}>{choose(PLAIN)}</Empty>
            )
          ) : !done ? (
            <Loading />
          ) : done.records.length ? (
            <DataTable
              name="clinic-nursing-done"
              label={t("Atendidos")}
              columns={doneColumns.shown}
              rows={done.records}
              keyOf={({ id }) => id}
              chosen={picked}
              onChoose={setPicked}
              onOpen={({ id }) => onOpen(nursingPlace(id))}
            />
          ) : query.trim() ? (
            <NoMatch
              text={t("Ninguna atención coincide con la búsqueda.")}
              onClear={() => setQuery("")}
            />
          ) : (
            <Empty text={t("Todavía no hay atenciones de enfermería.")} />
          )}
        </ListPage>
      </div>
    </>
  );
}

const Loading = () => (
  <Said>
    <p className="text-sm text-muted">{t("Cargando…")}</p>
  </Said>
);

/** Somebody who came without an appointment, for one of what nursing does by itself. */
function WithoutAppointment({
  orgId,
  seen,
  onBack,
  onChoose,
}: {
  orgId: string;
  seen: number;
  onBack: () => void;
  onChoose: (patient: Patient, reason: NursingReason) => void;
}) {
  const [query, setQuery] = useState("");
  const [reason, setReason] = useState<NursingReason>("procedure");
  return (
    <FormPage name="clinic-nursing-choose" title={t("Atender sin cita")} onBack={onBack}>
      <Part title={t("Motivo de la atención")}>
        <Pick
          label={t("Motivo de la atención")}
          required
          choices={(["procedure", "contraceptive"] as const).map((id) => ({
            id,
            name: t(REASON_NAMES[id]),
          }))}
          value={reason}
          onChange={(id) => id && setReason(id as NursingReason)}
        />
      </Part>
      <Part title={t("Paciente")}>
        <Finder
          orgId={orgId}
          seen={seen}
          query={query}
          onQuery={setQuery}
          onChoose={(patient) => onChoose(patient, reason)}
        />
      </Part>
    </FormPage>
  );
}

type Read = { patient: Patient; records: NursingRecord[] };
/** What was done with a patient, before anything else is. */
function useHistory(patientId: string, seen: number) {
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let on = true;
    void nursingHistory({ data: { id: patientId } })
      .catch(() => null)
      .then((answer) => {
        if (!on) return;
        setError(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
        if (answer?.ok) setRead(answer);
      });
    return () => {
      on = false;
    };
  }, [patientId, seen]);
  return { read, error };
}
const NotYet = ({ error }: { error: string }) => (
  <div className="p-4 text-sm text-muted">
    {error ? <Problem>{error}</Problem> : t("Cargando…")}
  </div>
);

function Attention({
  tab,
  of: { patient, reason, appointment },
  onBack,
  onSaved,
}: {
  tab: InTab;
  of: Attending;
  onBack: () => void;
  onSaved: () => void;
}) {
  const { read, error } = useHistory(patient.id, 0);
  if (!read)
    return (
      <FormPage name="clinic-nursing-loading" title={nameOf(patient)} onBack={onBack}>
        <NotYet error={error} />
      </FormPage>
    );
  return (
    <NursingForm
      {...tab}
      patient={read.patient}
      history={read.records}
      reason={reason}
      {...(appointment ? { appointment } : {})}
      onBack={onBack}
      onSaved={onSaved}
    />
  );
}

/** One attention, in a tab of its own: what it says, and what is corrected of it. */
export function NursingPage({ id, ...tab }: InTab & { id: string }) {
  const { asked, onTell, onChanged } = tab;
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState("");
  const dirty = useRef(false);
  const load = useCallback(async () => {
    const answer = await nursingRecord({ data: { id } }).catch(() => null);
    setError(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
    if (!answer?.ok) return;
    setRead(answer);
    onTell({ title: t("Enfermería: {0}", { 0: nameOf(answer.patient) }) });
  }, [id, onTell]);
  useEffect(() => {
    // What is being written is not taken away.
    if (!dirty.current) void load();
  }, [load, asked]);
  const onUnsaved = useCallback(
    (change: { dirty?: boolean }) => {
      if (change.dirty !== undefined) dirty.current = change.dirty;
      onTell(change);
    },
    [onTell],
  );
  const record = read?.records.find((one) => one.id === id);
  if (!read || !record) return <NotYet error={error} />;
  return (
    <NursingForm
      key={record.version}
      {...tab}
      onTell={onUnsaved}
      patient={read.patient}
      history={read.records}
      reason={record.reason}
      record={record}
      onSaved={() => {
        dirty.current = false;
        void load();
        onChanged();
      }}
    />
  );
}

const OF_PATIENT = DONE.filter(({ id }) => id === "start" || id === "reason" || id === "actor");

/** What nursing did with a patient, in the page of theirs. */
export function PatientNursing({
  patient,
  seen,
  onOpen,
}: {
  patient: Patient;
  seen: number;
  onOpen: (place: string) => void;
}) {
  const { read, error } = useHistory(patient.id, seen);
  const [picked, setPicked] = useState("");
  if (!read) return <NotYet error={error} />;
  return (
    <>
      <Part title={t("Signos vitales")}>
        <VitalsTable
          records={read.records}
          born={read.patient.born}
          onOpen={(id) => onOpen(nursingPlace(id))}
        />
      </Part>
      <Part title={t("Atenciones de enfermería")}>
        {read.records.length ? (
          <div className="overflow-hidden rounded-xl border border-line">
            <DataTable
              name="clinic-patient-nursing"
              label={t("Atenciones de enfermería")}
              columns={OF_PATIENT}
              rows={read.records.map((one) => ({ ...one, patient }))}
              keyOf={({ id }) => id}
              chosen={picked}
              onChoose={setPicked}
              onOpen={({ id }) => onOpen(nursingPlace(id))}
            />
          </div>
        ) : (
          <p className="text-sm text-muted">{t("Todavía no hay atenciones de enfermería.")}</p>
        )}
      </Part>
    </>
  );
}
