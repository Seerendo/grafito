import { Plus, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { INPUT, TextInput } from "@/components/modules/fields";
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
  type Sex,
} from "@/domain/clinic";
import type { CatalogKind } from "@/domain/clinic-agenda";
import {
  CONTACTS,
  missingIn,
  PATIENT_FIELDS,
  PATIENT_PANES,
  saidOf,
  validSaid,
} from "@/domain/clinic-fields";
import { uuid } from "@/lib/uuid";
import { saveClinicPatient } from "@/server/clinic-admission.functions";
import { CHECK, PAIR, PatientContacts, PatientParts, type Writing } from "./PatientFields";
import { aboutOf, nameOf, today } from "./text";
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
  here: _here,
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
  if (!data.documents.some(({ number }) => number.trim()))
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

/** A new patient, in the place of what asked for them. */
export function NewPatient({
  orgId,
  onBack,
  onSaved,
  onTell,
}: {
  orgId: string;
  onBack: () => void;
  onSaved: (id: string) => void;
  onTell: (change: { dirty: boolean }) => void;
}) {
  const [pane, setPane] = useState(IDENTITY);
  return (
    <PatientEditor
      orgId={orgId}
      pane={pane}
      onPane={setPane}
      page={() => ({ title: t("Nuevo paciente"), onBack })}
      onSaved={onSaved}
      onTell={onTell}
    />
  );
}

/** Who a patient is, by tabs. A new one that looks like another is asked about before it is made. */
export function PatientEditor({
  orgId,
  patient,
  locked = false,
  pane: wanted,
  onPane,
  page,
  more = [],
  onSaved,
  onTell,
}: {
  orgId: string;
  patient?: Patient;
  /** To look at, and not to change. */
  locked?: boolean;
  /** The tab in sight; none is the first. */
  pane: string;
  onPane: (pane: string) => void;
  /** The top of it. */
  page: (dirty: boolean) => Page;
  /** The tabs that come after those of who they are. */
  more?: readonly Pane[];
  onSaved: (id: string) => void;
  onTell: (change: { dirty: boolean }) => void;
}) {
  const pane = wanted || IDENTITY;
  const box = useRef<HTMLDivElement>(null);
  const [id] = useState(() => patient?.id ?? uuid());
  const first = () => (patient ? dataOf(patient) : EMPTY);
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
  const { busy, error, setError, send } = useSending();
  const catalog = useCatalog(orgId, 0, seen.flatMap(catalogsOf));
  useUnsaved(dirty, onTell);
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
  const found = wrongIn(data, badDays, catalog.required);
  const wrong = tried ? found : {};
  const writing: Writing = {
    data,
    set,
    badDays,
    setBadDay: (key, bad) =>
      setBadDays((had) => [...had.filter((one) => one !== key), ...(bad ? [key] : [])]),
    wrong,
    catalog,
    locked,
  };
  const panes: Pane[] = [
    ...PATIENT_PANES.map(({ id, name, parts }) => ({
      id,
      name: t(name),
      wrong: Object.keys(wrong).some((key) => paneOf(key) === id),
      show: () => (
        <fieldset key={turn} disabled={locked} className="max-w-5xl min-w-0 space-y-4">
          {id === IDENTITY ? <Identity {...writing} patient={patient} /> : null}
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
  return (
    <FormPage
      name="clinic-patient-form"
      dirty={dirty}
      error={error || catalog.error}
      {...page(dirty)}
      panes={
        <PaneStrip label={t("Datos del paciente")} panes={panes} current={pane} onChange={onPane} />
      }
      cancel={
        patient ? (
          <button type="button" onClick={undo} className={PLAIN}>
            {t("Descartar")}
          </button>
        ) : undefined
      }
      foot={
        locked || (patient && !dirty) ? null : (
          <button type="submit" disabled={busy || taken} className={PRIMARY}>
            {similar.length && !taken ? t("Es otra persona: registrar") : t("Guardar")}
          </button>
        )
      }
      onSubmit={(event) => {
        if (locked || (patient && !dirty)) return;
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
            className="mb-4 max-w-5xl space-y-2"
          >
            <p className="text-sm text-danger">
              {taken
                ? t("Ese documento ya es de este paciente:")
                : t("Puede que ya esté registrado:")}
            </p>
            <ul className={LIST}>
              {similar.map((one) => (
                <li key={one.id}>
                  <button
                    type="button"
                    onClick={() => onSaved(one.id)}
                    className="w-full px-4 py-3 text-left text-sm hover:bg-elevated"
                  >
                    <span className="block font-medium [overflow-wrap:anywhere]">
                      {nameOf(one)}
                    </span>
                    <span className="text-xs text-muted">
                      {t("N.º {0}", { 0: one.number })} · {aboutOf(one)}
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
}

/** Who they are and with what they show it: what always has to be there. */
function Identity({ data, set, wrong, catalog, locked, patient }: Writing & { patient?: Patient }) {
  const papers: Choice[] | null = catalog.choices("document");
  const paper = (at: number, change: Partial<PatientData["documents"][number]>) =>
    set({
      documents: data.documents.map((one, index) => (index === at ? { ...one, ...change } : one)),
    });
  const required = !data.unidentified;
  const hint = required ? undefined : t("Opcional");
  const said = useId();
  return (
    <>
      <Part title={t("Identificación")}>
        <div className={PAIR}>
          <TextInput
            label={t("Nombres")}
            required={required}
            most={120}
            autoFocus={!patient}
            value={data.given}
            onChange={(given) => set({ given })}
            error={wrong.given}
            hint={hint}
          />
          <TextInput
            label={t("Apellidos")}
            required={required}
            most={120}
            value={data.family}
            onChange={(family) => set({ family })}
            error={wrong.family}
            hint={hint}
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
          {patient ? (
            <Field label={t("N.º historia")}>
              <input disabled value={patient.number} className={INPUT} />
            </Field>
          ) : null}
          <label className={`${CHECK} ${patient ? "" : "@2xl:mt-6"}`}>
            <input
              type="checkbox"
              checked={data.unidentified}
              aria-describedby={data.unidentified ? said : undefined}
              onChange={(event) => set({ unidentified: event.target.checked })}
            />
            {t("Paciente sin identificar")}
          </label>
        </div>
        {data.unidentified ? (
          <ul
            id={said}
            data-ui="clinic-unidentified"
            className="list-disc space-y-1 pl-5 text-sm text-muted"
          >
            <li>
              {t("Todo es opcional: el nombre, el documento y los datos que pide tu organización.")}
            </li>
            <li>
              {patient
                ? t("Se identifica de forma provisional con su N.º de historia, {0}.", {
                    0: patient.number,
                  })
                : t("Al guardar recibe un N.º de historia: es su identificación provisional.")}
            </li>
            <li>
              {t(
                "Cuando sepas quién es, abre esta misma ficha, escribe sus datos y quita la marca. No registres otro paciente.",
              )}
            </li>
          </ul>
        ) : null}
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
              className={PAIR}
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
                    required={required && !index}
                    value={one.number}
                    onChange={(number) => paper(index, { number })}
                    most={40}
                    error={index ? undefined : wrong.document}
                    hint={index ? undefined : hint}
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
