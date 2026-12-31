import { Plus, UserSearch, X } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { INPUT, ROW, TextInput } from "@/components/modules/fields";
import { FormPage } from "@/components/modules/FormPage";
import { PaneBody, PaneStrip, type Pane } from "@/components/modules/Panes";
import { Field, Part } from "@/components/modules/parts";
import { Pick, type Choice } from "@/components/modules/Pick";
import { toFirstWrong, useSending } from "@/components/modules/sending";
import { useUnsaved } from "@/components/modules/tabs";
import { LIST, PLAIN, PRIMARY } from "@/components/modules/text";
import { Select } from "@/components/ui/Select";
import {
  documentName,
  SEX_NAMES,
  SEXES,
  validBirth,
  type Patient,
  type PatientData,
  type Relative,
  type Sex,
} from "@/domain/clinic";
import type { CatalogKind } from "@/domain/clinic-agenda";
import {
  CONTACTS,
  missingIn,
  ofPerson,
  PATIENT_FIELDS,
  PATIENT_PANES,
  PERSON_PANES,
  saidOf,
  validSaid,
  type PatientField,
} from "@/domain/clinic-fields";
import { uuid } from "@/lib/uuid";
import { clinicPatient } from "@/server/clinic.functions";
import { saveClinicPatient } from "@/server/clinic-admission.functions";
import { ChoosePerson, type Found } from "./ChoosePerson";
import { CHECK, PatientContacts, PatientParts, type Writing } from "./PatientFields";
import { aboutOf, nameOf, numberText, today } from "./text";
import { useCatalog } from "./use-catalog";

const EMPTY: PatientData = {
  unidentified: false,
  given: "",
  family: "",
  sex: "unknown",
  born: null,
  bornAbout: false,
  documents: [{ type: "national", number: "" }],
  phone: "",
  email: "",
  address: "",
  contacts: [],
  more: {},
};

const dataOf = ({
  id: _id,
  number: _number,
  version: _version,
  createdAt: _createdAt,
  updatedAt: _updatedAt,
  ...rest
}: Patient): PatientData => ({
  ...rest,
  documents: rest.documents.length ? rest.documents : EMPTY.documents,
});

/** What is wrong with each field, by its name. */
function wrongIn(
  data: PatientData,
  badDays: readonly string[],
  required: readonly string[],
  /** They have to show who they are. */
  identified: boolean,
): Record<string, string> {
  const wrong: Record<string, string> = {};
  for (const key of missingIn(data, required))
    wrong[key] =
      key === CONTACTS ? t("Añade al menos un contacto.") : t("Este dato es obligatorio.");
  for (const field of PATIENT_FIELDS) {
    if (!(field.when?.(data) ?? true)) continue;
    if (badDays.includes(field.key)) wrong[field.key] = t("Escribe la fecha como día/mes/año.");
    else if (!validSaid(field, saidOf(data, field).trim()))
      wrong[field.key] =
        field.kind === "email" ? t("El correo no es válido.") : t("Escribe solo el número.");
  }
  if (!wrong.born && data.born && !validBirth(data.born, today()))
    wrong.born = t("La fecha de nacimiento no es válida.");
  if (data.unidentified) return wrong;
  if (!data.given.trim()) wrong.given = t("Escribe los nombres.");
  if (!data.family.trim()) wrong.family = t("Escribe los apellidos.");
  if (identified && !data.documents.some(({ number }) => number.trim()))
    wrong.document = t("Escribe el número, o marca «Paciente sin identificar».");
  return wrong;
}

const IDENTITY = PATIENT_PANES[0]!.id;
/** Where each field is. Who they are is in the first one. */
const paneOf = (key: string): string =>
  PATIENT_PANES.find(({ parts }) =>
    parts.some(({ fields }) => fields.some((one) => one.key === key)),
  )?.id ?? (key === CONTACTS ? CONTACTS : IDENTITY);
const catalogsOf = (pane: string): CatalogKind[] => [
  ...(pane === IDENTITY ? (["document"] as const) : []),
  ...(pane === CONTACTS ? (["relation"] as const) : []),
  ...(PATIENT_PANES.find(({ id }) => id === pane)?.parts ?? []).flatMap(({ fields }) =>
    fields.flatMap(({ catalog }) => (catalog ? [catalog] : [])),
  ),
];

type Page = Omit<
  Parameters<typeof FormPage>[0],
  "name" | "children" | "foot" | "panes" | "onSubmit"
>;

/** What is known of somebody, and what was written of them where nothing was. */
const joined = (known: PatientData, written: PatientData): PatientData => {
  const had = known.documents.filter((one) => one.number);
  const papers = written.documents.filter(
    (one) => one.number.trim() && !had.some((other) => other.type === one.type),
  );
  const documents = [...had, ...papers].slice(0, 5);
  return {
    ...known,
    given: known.given || written.given,
    family: known.family || written.family,
    sex: known.sex === "unknown" ? written.sex : known.sex,
    born: known.born ?? written.born,
    bornAbout: known.born ? known.bornAbout : written.bornAbout,
    documents: documents.length ? documents : EMPTY.documents,
    phone: known.phone || written.phone,
    email: known.email || written.email,
    address: known.address || written.address,
    contacts: known.contacts.length ? known.contacts : written.contacts,
    more: { ...written.more, ...known.more },
  };
};

/**
 * A new patient or a new person, in the place of what asked for them. A patient may be somebody of
 * Personas: their data are there already, and what is missing is written.
 */
export function NewPatient({
  orgId,
  person = false,
  start,
  onBack,
  onSaved,
  onTell,
}: {
  orgId: string;
  person?: boolean;
  /** What is known of them. */
  start?: Partial<PatientData>;
  onBack: () => void;
  onSaved: (id: string) => void;
  onTell: (change: { dirty: boolean }) => void;
}) {
  const [pane, setPane] = useState(IDENTITY);
  const [taken, setTaken] = useState<(Found & { data: PatientData }) | null>(null);
  /** While somebody is looked for, what was written. */
  const [finding, setFinding] = useState<PatientData | null>(null);
  const [error, setError] = useState("");
  const take = ({ patient, kin }: Found, written: PatientData) => {
    setFinding(null);
    // They have a record: it is that one.
    if (patient.number !== null) return onSaved(patient.id);
    setPane(IDENTITY);
    setTaken({ patient, kin, data: joined(dataOf(patient), written) });
  };
  return (
    <>
      {finding ? (
        <ChoosePerson
          orgId={orgId}
          title={t("Elegir una persona")}
          makes={false}
          onBack={() => setFinding(null)}
          onChosen={(found) => take(found, finding)}
          onTell={onTell}
        />
      ) : null}
      <div className={finding ? "hidden" : "h-full"}>
        <PatientEditor
          key={taken?.patient.id ?? ""}
          orgId={orgId}
          person={person}
          patient={taken?.patient}
          kin={taken?.kin}
          start={taken?.data ?? (start && { ...EMPTY, ...start })}
          pane={pane}
          onPane={setPane}
          page={(_, data) => ({
            title: person ? t("Nueva persona") : t("Nuevo paciente"),
            onBack,
            error,
            aside: person ? null : (
              <button type="button" onClick={() => setFinding(data)} className={PLAIN}>
                <UserSearch className="size-4" aria-hidden="true" />
                {t("Elegir una persona")}
              </button>
            ),
          })}
          onTake={
            person
              ? undefined
              : (id, written) =>
                  void clinicPatient({ data: { id } })
                    .catch(() => null)
                    .then((answer) => {
                      setError(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
                      if (answer?.ok) take(answer, written);
                    })
          }
          onSaved={onSaved}
          onTell={onTell}
        />
      </div>
    </>
  );
}

/** Who a person or a patient is, by tabs. A new one that looks like another is asked about before it is made. */
export function PatientEditor({
  orgId,
  person = false,
  patient,
  kin = [],
  start,
  locked = false,
  pane: wanted,
  onPane,
  page,
  more = [],
  onTake,
  onSaved,
  onTell,
}: {
  orgId: string;
  /** Only what is asked of a person. Nobody is made a patient with it. */
  person?: boolean;
  /** Who is there already. One without a number is made a patient, if it is not `person`. */
  patient?: Patient;
  /** Who of their family is somebody here. */
  kin?: readonly Relative[];
  /** What it begins with, if it is not what is kept of them. */
  start?: PatientData;
  /** To look at, and not to change. */
  locked?: boolean;
  /** The tab in sight; none is the first. */
  pane: string;
  onPane: (pane: string) => void;
  /** The top of it. */
  page: (dirty: boolean, data: PatientData) => Page;
  /** The tabs that come after those of who they are. */
  more?: readonly Pane[];
  /** Somebody who is only a person looks like the new one, and is them. */
  onTake?: (id: string, written: PatientData) => void;
  onSaved: (id: string) => void;
  onTell: (change: { dirty: boolean }) => void;
}) {
  const pane = wanted || IDENTITY;
  const box = useRef<HTMLDivElement>(null);
  const [id] = useState(() => patient?.id ?? uuid());
  const enrols = !person && patient?.number === null;
  const first = () => start ?? (patient ? dataOf(patient) : EMPTY);
  const [data, setData] = useState<PatientData>(first);
  /** What is written as a date is not one. */
  const [badDays, setBadDays] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  /** It was sent once: from then on, what is wrong is said while it is written. */
  const [tried, setTried] = useState(false);
  /** Another time from the start. */
  const [turn, setTurn] = useState(0);
  const [similar, setSimilar] = useState<Patient[]>([]);
  /** The document is that one's: it is not another person. */
  const [taken, setTaken] = useState(false);
  /** The catalogues of the tabs that were seen: the others do not come. */
  const [seen, setSeen] = useState([IDENTITY]);
  if (!seen.includes(pane)) setSeen([...seen, pane]);
  /** Who of the family is being looked for, in the place of the form. */
  const [looking, setLooking] = useState<PatientField | null>(null);
  const [lookingDirty, setLookingDirty] = useState(false);
  const tellLooking = useCallback(({ dirty }: { dirty: boolean }) => setLookingDirty(dirty), []);
  const [relatives, setRelatives] = useState(kin);
  const { busy, error, setError, send } = useSending();
  const catalog = useCatalog(
    orgId,
    0,
    seen.flatMap(catalogsOf),
    PATIENT_FIELDS.flatMap((field) =>
      field.catalog === "canton" ? [data.more[field.key] ?? ""] : [],
    ),
  );
  useUnsaved(dirty || lookingDirty, onTell);
  const identified = !person || typeof patient?.number === "number";
  const required = !identified ? [] : person ? ofPerson(catalog.required) : catalog.required;
  const set = (change: Partial<PatientData>) => {
    setSimilar([]);
    setTaken(false);
    setDirty(true);
    setData((had) => ({ ...had, ...change }));
  };
  const undo = () => {
    setData(first());
    setBadDays([]);
    setTried(false);
    setSimilar([]);
    setTaken(false);
    setError("");
    setDirty(false);
    setTurn(turn + 1);
  };
  const found = wrongIn(data, badDays, required, identified);
  const wrong = tried ? found : {};
  const writing: Writing = {
    data,
    set,
    badDays,
    setBadDay: (key, bad) =>
      setBadDays((had) => [...had.filter((one) => one !== key), ...(bad ? [key] : [])]),
    wrong,
    catalog,
    required,
    relatives,
    onRelative: setLooking,
    locked,
  };
  const panes: Pane[] = [
    ...(person ? PERSON_PANES : PATIENT_PANES).map(({ id, name, parts }) => ({
      id,
      name: t(name),
      wrong: Object.keys(wrong).some((key) => paneOf(key) === id),
      show: () => (
        <fieldset key={turn} disabled={locked} className="min-w-0 space-y-4">
          {id === IDENTITY ? (
            <Identity {...writing} patient={patient} person={person} identified={identified} />
          ) : null}
          {id === CONTACTS ? (
            <PatientContacts {...writing} />
          ) : (
            <PatientParts {...writing} parts={parts} />
          )}
        </fieldset>
      ),
    })),
    ...more,
  ];
  const top = page(dirty, data);
  const form = (
    <FormPage
      name="clinic-patient-form"
      dirty={dirty}
      {...top}
      error={error || catalog.error || top.error}
      panes={
        <PaneStrip
          label={person ? t("Datos de la persona") : t("Datos del paciente")}
          panes={panes}
          current={pane}
          onChange={onPane}
        />
      }
      cancel={
        patient && dirty && !top.onBack ? (
          <button type="button" onClick={undo} className={PLAIN}>
            {t("Descartar")}
          </button>
        ) : undefined
      }
      foot={
        locked || (patient && !dirty && !enrols) ? null : (
          <button type="submit" disabled={busy || taken} className={PRIMARY}>
            {similar.length && !taken
              ? t("Es otra persona: registrar")
              : enrols
                ? t("Registrar como paciente")
                : t("Guardar")}
          </button>
        )
      }
      onSubmit={(event) => {
        if (locked || (patient && !dirty && !enrols)) return;
        const at = panes.find(({ id }) => Object.keys(found).some((key) => paneOf(key) === id));
        if (at) {
          setTried(true);
          onPane(at.id);
          return toFirstWrong(box.current);
        }
        void send(event, async () => {
          const answer = await saveClinicPatient({
            data: {
              ...data,
              id,
              orgId,
              person,
              ...(patient ? { version: patient.version } : {}),
              documents: data.documents.filter((one) => one.number.trim()),
              sure: similar.length > 0 && !taken,
            },
          });
          if (answer.ok) {
            if (answer.similar.length) {
              setSimilar(answer.similar);
              setTaken(answer.taken);
            } else {
              setDirty(false);
              onSaved(answer.id);
            }
          }
          // What it asks for may have come, or changed, since this was opened.
          else setTried(true);
          return answer;
        });
      }}
    >
      <div ref={box}>
        {similar.length ? (
          <div
            ref={(one) => one?.scrollIntoView({ block: "nearest" })}
            role="alert"
            data-ui="clinic-similar"
            className="mb-4 space-y-2"
          >
            <p className="text-sm text-danger">
              {taken ? t("Ese documento ya está registrado:") : t("Puede que ya esté registrado:")}
            </p>
            <ul className={LIST}>
              {similar.map((one) => (
                <li key={one.id}>
                  <button
                    type="button"
                    onClick={() =>
                      onTake && !patient && one.number === null
                        ? onTake(one.id, data)
                        : onSaved(one.id)
                    }
                    className="w-full px-4 py-3 text-left text-sm hover:bg-elevated"
                  >
                    <span className="block font-medium [overflow-wrap:anywhere]">
                      {nameOf(one)}
                    </span>
                    <span className="text-xs text-muted">
                      {numberText(one)} · {aboutOf(one)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <PaneBody panes={panes} current={pane} />
      </div>
    </FormPage>
  );
  return (
    <>
      {looking ? (
        <ChoosePerson
          orgId={orgId}
          title={t(looking.label)}
          except={id}
          start={
            looking.key === "father"
              ? { sex: "male" }
              : looking.key === "mother"
                ? { sex: "female" }
                : undefined
          }
          onBack={() => setLooking(null)}
          onTell={tellLooking}
          onChosen={({ patient: one }) => {
            setRelatives((had) => [
              ...had.filter((other) => other.id !== one.id),
              { id: one.id, number: one.number, name: nameOf(one) },
            ]);
            set({ more: { ...data.more, [looking.key]: one.id } });
            setLooking(null);
          }}
        />
      ) : null}
      <div className={looking ? "hidden" : "h-full"}>{form}</div>
    </>
  );
}

/** Who they are and with what they show it: what always has to be there. */
function Identity({
  data,
  set,
  wrong,
  catalog,
  locked,
  patient,
  person,
  identified,
}: Writing & { patient?: Patient; person: boolean; identified: boolean }) {
  const papers: Choice[] | null = catalog.choices("document");
  const paper = (at: number, change: Partial<PatientData["documents"][number]>) =>
    set({
      documents: data.documents.map((one, index) => (index === at ? { ...one, ...change } : one)),
    });
  const required = !data.unidentified;
  return (
    <>
      <Part title={t("Identificación")}>
        <div className={ROW}>
          <TextInput
            label={t("Nombres")}
            required={required}
            most={120}
            autoFocus={!patient}
            value={data.given}
            onChange={(given) => set({ given })}
            error={wrong.given}
          />
          <TextInput
            label={t("Apellidos")}
            required={required}
            most={120}
            value={data.family}
            onChange={(family) => set({ family })}
            error={wrong.family}
          />
          <Field label={t("Sexo")}>
            <Select value={data.sex} onChange={(sex) => set({ sex: sex as Sex })}>
              {SEXES.map((sex) => (
                <option key={sex} value={sex}>
                  {t(SEX_NAMES[sex])}
                </option>
              ))}
            </Select>
          </Field>
          {typeof patient?.number === "number" ? (
            <Field label={t("N.º historia")}>
              <input disabled value={patient.number} className={INPUT} />
            </Field>
          ) : null}
          {person ? null : (
            <label className={`${CHECK} grow-0! basis-52! self-end`}>
              <input
                type="checkbox"
                checked={data.unidentified}
                onChange={(event) => set({ unidentified: event.target.checked })}
              />
              {t("Paciente sin identificar")}
            </label>
          )}
        </div>
      </Part>
      <Part title={t("Documentos")}>
        {data.documents.map((one, index) => {
          const known = papers?.some(({ id }) => id === one.type);
          const name = papers?.find(({ id }) => id === one.type)?.name ?? documentName(one);
          const removal = t("Quitar documento {0}: {1}", { 0: index + 1, 1: name });
          return (
            <div
              key={index}
              role="group"
              aria-label={t("Documento {0}", { 0: index + 1 })}
              className={ROW}
            >
              <Pick
                label={t("Tipo")}
                choices={
                  known ? papers : [...(papers ?? []), { id: one.type, name: documentName(one) }]
                }
                value={one.type}
                onChange={(type) => paper(index, { type, name: undefined, code: undefined })}
                onMake={catalog.make("document")}
                disabled={locked}
              />
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <TextInput
                    label={t("Número")}
                    required={required && identified && !index}
                    value={one.number}
                    onChange={(number) => paper(index, { number })}
                    most={40}
                    error={index ? undefined : wrong.document}
                  />
                </div>
                {data.documents.length > 1 && !locked ? (
                  <button
                    type="button"
                    aria-label={removal}
                    title={removal}
                    onClick={() =>
                      set({ documents: data.documents.filter((_, at) => at !== index) })
                    }
                    className="mt-6 grid size-11 shrink-0 place-items-center text-muted hover:text-fg"
                  >
                    <X className="size-4" aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
        {data.documents.length < 5 && !locked ? (
          <button
            type="button"
            onClick={() => {
              const free = papers?.find(({ id }) => !data.documents.some((one) => one.type === id));
              set({ documents: [...data.documents, { type: free?.id ?? "other", number: "" }] });
            }}
            className={PLAIN}
          >
            <Plus className="size-4" aria-hidden="true" />
            {t("Añadir documento")}
          </button>
        ) : null}
      </Part>
    </>
  );
}
