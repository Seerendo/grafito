import { Plus, X } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { DayInput, TextInput } from "@/components/modules/fields";
import { FormPage } from "@/components/modules/FormPage";
import { Field, Part } from "@/components/modules/parts";
import { Pick } from "@/components/modules/Pick";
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
import { uuid } from "@/lib/uuid";
import { saveClinicPatient } from "@/server/clinic-admission.functions";
import { aboutOf, ageText, nameOf, today } from "./text";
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
  contactName: "",
  contactRelation: "",
  contactPhone: "",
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
function wrongIn(data: PatientData, badDay: boolean): Record<string, string> {
  const wrong: Record<string, string> = {};
  if (!data.unidentified && !data.given.trim()) wrong.given = t("Escribe los nombres.");
  if (!data.unidentified && !data.family.trim()) wrong.family = t("Escribe los apellidos.");
  if (badDay) wrong.born = t("Escribe la fecha como día/mes/año.");
  else if (data.born && !validBirth(data.born, today()))
    wrong.born = t("La fecha de nacimiento no es válida.");
  if (data.email.trim() && !/^\S+@\S+$/.test(data.email.trim()))
    wrong.email = t("El correo no es válido.");
  return wrong;
}

type Page = Omit<Parameters<typeof FormPage>[0], "name" | "children" | "foot" | "onSubmit">;

/** A new patient, in the place of what asked for them. */
export function NewPatient({
  orgId,
  start,
  onBack,
  onSaved,
  onTell,
}: {
  orgId: string;
  /** What is known already, as what was looked for. */
  start?: Partial<PatientData>;
  onBack: () => void;
  onSaved: (id: string) => void;
  onTell: (change: { dirty: boolean }) => void;
}) {
  return (
    <PatientEditor
      orgId={orgId}
      start={start}
      page={() => ({ title: t("Nuevo paciente"), onBack })}
      onSaved={onSaved}
      onTell={onTell}
    />
  );
}

/** Who a patient is. A new one that looks like another is asked about before it is made. */
export function PatientEditor({
  orgId,
  patient,
  start,
  locked = false,
  page,
  onSaved,
  onTell,
  children,
}: {
  orgId: string;
  patient?: Patient;
  start?: Partial<PatientData>;
  /** To look at, and not to change. */
  locked?: boolean;
  /** The top of it. */
  page: (dirty: boolean) => Page;
  onSaved: (id: string) => void;
  onTell: (change: { dirty: boolean }) => void;
  /** What a page shows under it. */
  children?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [id] = useState(() => patient?.id ?? uuid());
  const first = () => (patient ? dataOf(patient) : { ...EMPTY, ...start });
  const [data, setData] = useState<PatientData>(first);
  /** What is written as a date is not one. */
  const [badDay, setBadDay] = useState(false);
  const [dirty, setDirty] = useState(false);
  /** It was sent once: from then on, what is wrong is said while it is written. */
  const [tried, setTried] = useState(false);
  /** Another time from the start. */
  const [turn, setTurn] = useState(0);
  const [similar, setSimilar] = useState<Patient[]>([]);
  /** The document is that one's: it is not another person. */
  const [taken, setTaken] = useState(false);
  const { busy, error, setError, send } = useSending();
  const catalog = useCatalog(orgId);
  useUnsaved(dirty, onTell);
  const set = (change: Partial<PatientData>) => {
    setSimilar([]);
    setTaken(false);
    setDirty(true);
    setData((had) => ({ ...had, ...change }));
  };
  const paper = (at: number, change: Partial<PatientData["documents"][number]>) =>
    set({
      documents: data.documents.map((one, index) => (index === at ? { ...one, ...change } : one)),
    });
  const undo = () => {
    setData(first());
    setBadDay(false);
    setTried(false);
    setSimilar([]);
    setTaken(false);
    setError("");
    setDirty(false);
    setTurn(turn + 1);
  };
  const found = wrongIn(data, badDay);
  const wrong = tried ? found : {};
  const papers = catalog.choices("document");
  const relations = catalog.choices("relation");
  const text = (key: "given" | "family" | "phone" | "email" | "address" | "contactPhone") => ({
    value: data[key],
    onChange: (value: string) => set({ [key]: value }),
    error: wrong[key],
  });
  const check = "flex min-h-11 items-center gap-3 text-sm";
  const pair = "grid items-start gap-x-4 gap-y-3 @2xl:grid-cols-2";
  const fields = (
    <div ref={box}>
      {similar.length ? (
        <div
          ref={(box) => box?.scrollIntoView({ block: "nearest" })}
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
                  <span className="block font-medium [overflow-wrap:anywhere]">{nameOf(one)}</span>
                  <span className="text-xs text-muted">
                    {t("N.º {0}", { 0: one.number })} · {aboutOf(one)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <fieldset key={turn} disabled={locked} className="max-w-5xl min-w-0 space-y-4">
        <Part title={t("Identificación")}>
          <div className={pair}>
            <TextInput
              label={t("Nombres")}
              required={!data.unidentified}
              most={120}
              autoFocus={!patient}
              {...text("given")}
            />
            <TextInput
              label={t("Apellidos")}
              required={!data.unidentified}
              most={120}
              {...text("family")}
            />
            <DayInput
              label={t("Fecha de nacimiento")}
              value={badDay ? null : (data.born ?? "")}
              onChange={(born) => {
                setBadDay(born === null);
                set({ born: born || null });
              }}
              about={data.born && validBirth(data.born, today()) ? ageText(data) : undefined}
              error={wrong.born}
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
            <label className={check}>
              <input
                type="checkbox"
                checked={data.bornAbout}
                onChange={(event) => set({ bornAbout: event.target.checked })}
              />
              {t("La fecha es aproximada")}
            </label>
            <label className={check}>
              <input
                type="checkbox"
                checked={data.unidentified}
                onChange={(event) => set({ unidentified: event.target.checked })}
              />
              {t("Paciente sin identificar")}
            </label>
          </div>
        </Part>
        <Part title={t("Documentos")}>
          {data.documents.map((one, index) => {
            const known = papers?.some((paper) => paper.id === one.type);
            return (
              <div key={index} className={pair}>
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
                <div className="flex items-end gap-2">
                  <div className="min-w-0 flex-1">
                    <TextInput
                      label={t("Número")}
                      value={one.number}
                      onChange={(number) => paper(index, { number })}
                      most={40}
                    />
                  </div>
                  {data.documents.length > 1 && !locked ? (
                    <button
                      type="button"
                      aria-label={t("Quitar documento")}
                      title={t("Quitar documento")}
                      onClick={() =>
                        set({ documents: data.documents.filter((_, at) => at !== index) })
                      }
                      className="grid size-11 shrink-0 place-items-center text-muted hover:text-fg"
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
              onClick={() =>
                set({
                  documents: [
                    ...data.documents,
                    {
                      type:
                        papers?.find(
                          (paper) => !data.documents.some((one) => one.type === paper.id),
                        )?.id ?? "other",
                      number: "",
                    },
                  ],
                })
              }
              className={PLAIN}
            >
              <Plus className="size-4" aria-hidden="true" />
              {t("Añadir documento")}
            </button>
          ) : null}
        </Part>
        <Part
          title={t("Contacto")}
          folds={!data.phone && !data.email && !data.address && !wrong.email}
        >
          <div className={pair}>
            <TextInput label={t("Teléfono")} inputMode="tel" most={60} {...text("phone")} />
            <TextInput
              label={t("Correo electrónico")}
              inputMode="email"
              most={160}
              {...text("email")}
            />
            <div className="@2xl:col-span-2">
              <TextInput label={t("Dirección")} most={300} {...text("address")} />
            </div>
          </div>
        </Part>
        <Part
          title={t("A quién avisar")}
          folds={!data.contactName && !data.contactRelation && !data.contactPhone}
        >
          <div className={pair}>
            <div className="@2xl:col-span-2">
              <TextInput
                label={t("Nombre")}
                value={data.contactName}
                onChange={(contactName) => set({ contactName })}
                most={160}
              />
            </div>
            <Pick
              label={t("Parentesco")}
              // It is kept by its name: what was written before is one more.
              choices={[
                ...(relations ?? []).map(({ name }) => ({ id: name, name })),
                ...(data.contactRelation &&
                !relations?.some((one) => one.name === data.contactRelation)
                  ? [{ id: data.contactRelation, name: data.contactRelation }]
                  : []),
              ]}
              value={data.contactRelation}
              onChange={(contactRelation) => set({ contactRelation })}
              none={t("Sin indicar")}
              onMake={named(catalog.make("relation"))}
              disabled={locked}
            />
            <TextInput
              label={t("Su teléfono")}
              inputMode="tel"
              most={60}
              {...text("contactPhone")}
            />
          </div>
        </Part>
      </fieldset>
    </div>
  );
  return (
    <FormPage
      name="clinic-patient-form"
      dirty={dirty}
      error={error || catalog.error}
      {...page(dirty)}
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
        if (Object.keys(found).length) {
          setTried(true);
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
          return answer;
        });
      }}
    >
      {fields}
      {children}
    </FormPage>
  );
}

type Make = ReturnType<ReturnType<typeof useCatalog>["make"]>;
/** Chosen by its name, and not by its id. */
const named = (make: Make) =>
  make &&
  (async (name: string) => {
    const made = await make(name);
    return "error" in made ? made : { id: made.name };
  });
