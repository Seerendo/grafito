import { UserPlus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { useCan } from "@/app/permissions";
import { ColumnsButton, DataTable } from "@/components/modules/DataTable";
import { FormPage } from "@/components/modules/FormPage";
import { Bar, ListPage, Said } from "@/components/modules/ListPage";
import { Part, Problem } from "@/components/modules/parts";
import { BAR, moment, PLAIN, PRIMARY } from "@/components/modules/text";
import { useColumns, type Column } from "@/components/modules/use-columns";
import { NotRead } from "@/components/ui/NotRead";
import { Pager } from "@/components/ui/Pager";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import type { Patient } from "@/domain/clinic";
import type { Appointment } from "@/domain/clinic-agenda";
import type { CareRecord } from "@/domain/clinic-care";
import { PERMISSION } from "@/domain/permissions";
import {
  careRecord,
  careRecords,
  careWaiting,
  clinicalRecord,
} from "@/server/clinic-care.functions";
import type { CareDone, ClinicalRecord } from "@/server/clinic/care";
import { APPOINTMENT_COLUMNS } from "./appointment-columns";
import { CareForm } from "./CareForm";
import { AllergyStrip, BackgroundList } from "./CareParts";
import { CareTable, measuredIn } from "./CareTable";
import type { InTab } from "./ClinicScreen";
import { Finder } from "./Finder";
import { Empty, NoMatch } from "./parts";
import { carePlace, recordPlace } from "./sections";
import { aboutOf, nameOf, numberText, shortPaper } from "./text";
import { VitalsTable } from "./Vitals";

const EVERY_MS = 30_000;
type Waiting = Appointment & { draft: { id: string; actor: string } | null };
type View = "waiting" | "draft" | "done";
/** Whom it is for; with an id, one that is there already. */
type Attending = { patient: Patient; appointment?: Appointment; id?: string };

const WAITING: Column<Waiting>[] = [
  ...APPOINTMENT_COLUMNS.filter(({ id }) => id !== "status").map(
    ({ sorts: _, ...column }) => column as Column<Waiting>,
  ),
  { id: "draft", name: "Lo atiende", cell: (one) => one.draft?.actor ?? "" },
];
const LISTED: Column<CareDone>[] = [
  { id: "start", name: "Fecha y hora", cell: (one) => moment(one.start) },
  { id: "patient", name: "Paciente", cell: (one) => nameOf(one.patient), long: true },
  { id: "reason", name: "Motivo de consulta", cell: (one) => one.reason, long: true },
  { id: "diagnosis", name: "Diagnóstico", cell: (one) => one.diagnosis, long: true },
  { id: "actor", name: "Registrado por", cell: (one) => one.actor, long: true },
  { id: "number", name: "N.º historia", cell: (one) => String(one.patient.number ?? "") },
  {
    id: "document",
    name: "Documento",
    cell: (one) => one.patient.documents.slice(0, 1).map(shortPaper).join(""),
    extra: true,
  },
];

/** Whose appointments somebody looks at, in this browser. */
const storeOf = (orgId: string) => `grafito-clinic-care-of:${orgId}`;
const readWhose = (orgId: string): string => {
  try {
    return localStorage.getItem(storeOf(orgId)) ?? "";
  } catch {
    return "";
  }
};

/** Who is to be seen in a centre, what was left half done, and whom was seen. */
export function Care(tab: InTab) {
  const { orgId, active, seen, onOpen, onChanged } = tab;
  const [view, setView] = useState<View>("waiting");
  const [attending, setAttending] = useState<Attending | "choose" | null>(null);
  const [picked, setPicked] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [whose, setWhose] = useState(() => readWhose(orgId));
  const [waiting, setWaiting] = useState<Waiting[] | null>(null);
  const [list, setList] = useState<{ of: View; records: CareDone[]; more: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const waitingColumns = useColumns("clinic-care-waiting", WAITING);
  const listColumns = useColumns("clinic-care-list", LISTED);
  const turn = useRef(0);
  const load = useCallback(async () => {
    const mine = ++turn.current;
    if (view === "waiting") {
      const answer = await careWaiting({ data: { orgId } }).catch(() => null);
      if (mine !== turn.current) return;
      setFailed(!answer?.ok);
      if (answer?.ok) setWaiting(answer.appointments);
      return;
    }
    const answer = await careRecords({ data: { orgId, query, status: view, page } }).catch(
      () => null,
    );
    if (mine !== turn.current) return;
    setFailed(!answer?.ok);
    if (answer?.ok) setList({ of: view, records: answer.records, more: answer.more });
  }, [view, orgId, query, page]);
  useEffect(() => {
    const wait = setTimeout(() => void load(), query ? 300 : 0);
    return () => clearTimeout(wait);
  }, [load, query, seen]);
  // Whoever is through nursing is here at once, or almost.
  const watched = active && !attending && view === "waiting";
  useEffect(() => {
    if (!watched) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, EVERY_MS);
    return () => window.clearInterval(timer);
  }, [watched, load]);

  const people = [
    ...new Map((waiting ?? []).map((one) => [one.professionalId, one.professional])).entries(),
  ];
  const rows = waiting?.filter((one) => !whose || one.professionalId === whose);
  const shown = list?.of === view ? list : null;
  const one = rows?.find(({ id }) => id === picked);
  const record = shown?.records.find(({ id }) => id === picked);
  const attend = (appointment: Waiting) =>
    setAttending({
      patient: appointment.patient,
      appointment,
      ...(appointment.draft ? { id: appointment.draft.id } : {}),
    });
  const open = ({ id, patient }: CareDone) =>
    view === "draft" ? setAttending({ id, patient }) : onOpen(carePlace(id));
  const back = () => setAttending(null);
  const saved = () => {
    back();
    setPicked("");
    onChanged();
  };
  const history = ({ id }: Patient) => (
    <button type="button" onClick={() => onOpen(recordPlace(id))} className={BAR}>
      {t("Historia clínica")}
    </button>
  );
  const choose = (look: string) => (
    <button type="button" onClick={() => setAttending("choose")} className={look}>
      <UserPlus className="size-4" aria-hidden="true" />
      {t("Atender sin cita")}
    </button>
  );
  return (
    <>
      {attending === "choose" ? (
        <Choose
          orgId={orgId}
          seen={seen}
          onBack={back}
          onChoose={(patient) => setAttending({ patient })}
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
                  setView(next as View);
                  setPicked("");
                  setPage(0);
                }}
                className="min-w-40 text-sm"
              >
                <option value="waiting">{t("En espera")}</option>
                <option value="draft">{t("Sin terminar")}</option>
                <option value="done">{t("Atendidos")}</option>
              </Select>
              {view === "waiting" ? (
                <>
                  <Select
                    label={t("Profesional")}
                    value={people.some(([id]) => id === whose) ? whose : ""}
                    onChange={(id) => {
                      setWhose(id);
                      setPicked("");
                      try {
                        localStorage.setItem(storeOf(orgId), id);
                      } catch {
                        // It stays for as long as the window.
                      }
                    }}
                    className="min-w-52 text-sm"
                  >
                    <option value="">{t("Todos los profesionales")}</option>
                    {people.map(([id, name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </Select>
                  <span className="flex-1" />
                </>
              ) : (
                <SearchField
                  value={query}
                  onChange={(text) => {
                    setQuery(text);
                    setPage(0);
                  }}
                  placeholder={t("Buscar paciente")}
                  className="h-11 min-w-52 flex-1"
                />
              )}
              {view === "waiting" ? (
                <ColumnsButton columns={WAITING} chosen={waitingColumns} />
              ) : (
                <ColumnsButton columns={LISTED} chosen={listColumns} />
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
                      {one.draft ? t("Seguir la atención") : t("Atender")}
                    </button>
                    <button type="button" onClick={() => onOpen(one.patient.id)} className={BAR}>
                      {t("Ver ficha")}
                    </button>
                    {history(one.patient)}
                  </>
                ) : null}
              </Bar>
            ) : (
              <Bar
                chosen={record && `${nameOf(record.patient)} · ${moment(record.start)}`}
                onOpen={() => record && open(record)}
              >
                {record ? (
                  <>
                    <button type="button" onClick={() => onOpen(record.patient.id)} className={BAR}>
                      {t("Ver ficha")}
                    </button>
                    {history(record.patient)}
                  </>
                ) : null}
              </Bar>
            )
          }
          foot={
            view !== "waiting" && shown && (page > 0 || shown.more) ? (
              <div className="shrink-0 border-t border-line px-3 py-1">
                <Pager page={page} more={shown.more} onPage={setPage} />
              </div>
            ) : null
          }
        >
          {failed ? (
            <NotRead onRetry={() => void load()} />
          ) : view === "waiting" ? (
            !waiting || !rows ? (
              <Loading />
            ) : rows.length ? (
              <DataTable
                name="clinic-care-waiting"
                label={t("En espera")}
                columns={waitingColumns.shown}
                rows={rows}
                keyOf={({ id }) => id}
                chosen={picked}
                onChoose={setPicked}
                onOpen={attend}
              />
            ) : waiting.length ? (
              <NoMatch text={t("Nadie espera a ese profesional.")} onClear={() => setWhose("")} />
            ) : (
              <Empty text={t("Nadie espera a que lo atiendan.")}>{choose(PLAIN)}</Empty>
            )
          ) : !shown ? (
            <Loading />
          ) : shown.records.length ? (
            <DataTable
              name="clinic-care-list"
              label={view === "draft" ? t("Sin terminar") : t("Atendidos")}
              columns={listColumns.shown}
              rows={shown.records}
              keyOf={({ id }) => id}
              chosen={picked}
              onChoose={setPicked}
              onOpen={open}
            />
          ) : query.trim() ? (
            <NoMatch
              text={t("Ninguna atención coincide con la búsqueda.")}
              onClear={() => setQuery("")}
            />
          ) : (
            <Empty
              text={
                view === "draft"
                  ? t("No hay atenciones sin terminar.")
                  : t("Todavía no hay atenciones médicas.")
              }
            />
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
const NotYet = ({ error }: { error: string }) => (
  <div className="p-4 text-sm text-muted">
    {error ? <Problem>{error}</Problem> : t("Cargando…")}
  </div>
);

/** Somebody who came without an appointment. */
function Choose({
  orgId,
  seen,
  onBack,
  onChoose,
}: {
  orgId: string;
  seen: number;
  onBack: () => void;
  onChoose: (patient: Patient) => void;
}) {
  const [query, setQuery] = useState("");
  return (
    <FormPage name="clinic-care-choose" title={t("Atender sin cita")} onBack={onBack}>
      <Part title={t("Paciente")}>
        <Finder orgId={orgId} seen={seen} query={query} onQuery={setQuery} onChoose={onChoose} />
      </Part>
    </FormPage>
  );
}

type Read = ClinicalRecord & { record?: CareRecord };
function Attention({
  tab,
  of: { patient, appointment, id },
  onBack,
  onSaved,
}: {
  tab: InTab;
  of: Attending;
  onBack: () => void;
  onSaved: () => void;
}) {
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let on = true;
    void (id ? careRecord({ data: { id } }) : clinicalRecord({ data: { id: patient.id } }))
      .catch(() => null)
      .then((answer) => {
        if (!on) return;
        if (answer?.ok) setRead(answer);
        else setError(t(answer?.error ?? "No se pudo completar."));
      });
    return () => {
      on = false;
    };
  }, [id, patient.id]);
  if (!read)
    return (
      <FormPage name="clinic-care-loading" title={nameOf(patient)} onBack={onBack}>
        <NotYet error={error} />
      </FormPage>
    );
  return (
    <CareForm
      {...tab}
      read={read}
      {...(read.record ? { record: read.record } : {})}
      {...(appointment ? { appointment } : {})}
      onBack={onBack}
      onSaved={onSaved}
      onDraft={tab.onChanged}
    />
  );
}

/** One attention, in a tab of its own: what it says, and what who did it corrects of it. */
export function CarePage({ id, ...tab }: InTab & { id: string }) {
  const { asked, onTell, onChanged } = tab;
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState("");
  const dirty = useRef(false);
  const load = useCallback(async () => {
    const answer = await careRecord({ data: { id } }).catch(() => null);
    setError(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
    if (!answer?.ok) return;
    setRead(answer);
    onTell({ title: t("Atención: {0}", { 0: nameOf(answer.patient) }) });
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
  if (!read?.record) return <NotYet error={error} />;
  return (
    <CareForm
      key={read.record.version}
      {...tab}
      onTell={onUnsaved}
      read={read}
      record={read.record}
      onDraft={onChanged}
      onSaved={() => {
        dirty.current = false;
        void load();
        onChanged();
      }}
    />
  );
}

/** All that physicians know of a patient, in a tab of its own. */
export function RecordPage({ id, seen, asked, onOpen, onTell }: InTab & { id: string }) {
  const nurses = useCan(PERMISSION.clinicNurse);
  const [read, setRead] = useState<ClinicalRecord | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let on = true;
    void clinicalRecord({ data: { id } })
      .catch(() => null)
      .then((answer) => {
        if (!on) return;
        setError(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
        if (!answer?.ok) return;
        setRead(answer);
        onTell({ title: t("Historia: {0}", { 0: nameOf(answer.patient) }) });
      });
    return () => {
      on = false;
    };
  }, [id, seen, asked, onTell]);
  if (!read) return <NotYet error={error} />;
  const { patient, background, records } = read;
  return (
    <FormPage
      name="clinic-record"
      title={nameOf(patient)}
      about={`${numberText(patient)} · ${aboutOf(patient)}`}
      aside={
        <button type="button" onClick={() => onOpen(patient.id)} className={PLAIN}>
          {t("Ver ficha")}
        </button>
      }
      panes={<AllergyStrip of={background} />}
    >
      <Part title={t("Antecedentes")}>
        {background.items.length ? (
          <BackgroundList items={background.items} />
        ) : (
          <p className="text-sm text-muted">{t("Todavía no tiene antecedentes.")}</p>
        )}
      </Part>
      <Part title={t("Atenciones médicas")}>
        <CareTable records={records} onOpen={onOpen} />
      </Part>
      <Part title={t("Signos vitales")}>
        <VitalsTable
          records={measuredIn({ ...read, nurses })}
          born={patient.born}
          onOpen={(place) => place && onOpen(place)}
        />
      </Part>
    </FormPage>
  );
}
