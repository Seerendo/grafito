import { Plus, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { Field, PageHead, Part, Problem } from "@/components/modules/parts";
import { useSending } from "@/components/modules/sending";
import { useUnsaved } from "@/components/modules/tabs";
import { LIST, PLAIN, PRIMARY } from "@/components/modules/text";
import { Select } from "@/components/ui/Select";
import { TextField } from "@/components/ui/TextField";
import {
  DOCUMENT_NAMES,
  DOCUMENT_TYPES,
  SEX_NAMES,
  SEXES,
  validBirth,
  type DocumentType,
  type Patient,
  type PatientData,
  type Sex,
} from "@/domain/clinic";
import { uuid } from "@/lib/uuid";
import { saveClinicPatient } from "@/server/clinic-admission.functions";
import { aboutOf, nameOf, today } from "./text";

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
  ...rest
}: Patient): PatientData => ({
  ...rest,
  documents: rest.documents.length ? rest.documents : EMPTY.documents,
});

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
      onSaved={onSaved}
      onTell={onTell}
      header={(actions, dirty) => (
        <PageHead title={t("Nuevo paciente")} dirty={dirty} onBack={onBack}>
          {actions}
        </PageHead>
      )}
    />
  );
}

/** Who a patient is. A new one that looks like another is asked about before it is made. */
export function PatientEditor({
  orgId,
  patient,
  start,
  locked = false,
  header,
  onSaved,
  onTell,
  children,
}: {
  orgId: string;
  patient?: Patient;
  start?: Partial<PatientData>;
  /** To look at, and not to change. */
  locked?: boolean;
  /** What goes on top, with the buttons there are now and whether something is not saved. */
  header: (actions: ReactNode, dirty: boolean) => ReactNode;
  onSaved: (id: string) => void;
  onTell: (change: { dirty: boolean }) => void;
  /** What a page shows under it. */
  children?: ReactNode;
}) {
  const [id] = useState(() => patient?.id ?? uuid());
  const first = () => (patient ? dataOf(patient) : { ...EMPTY, ...start });
  const [data, setData] = useState<PatientData>(first);
  const [dirty, setDirty] = useState(false);
  const [similar, setSimilar] = useState<Patient[]>([]);
  /** The document is that one's: it is not another person. */
  const [taken, setTaken] = useState(false);
  const { busy, error, setError, send } = useSending();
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
    setSimilar([]);
    setTaken(false);
    setError("");
    setDirty(false);
  };
  const actions =
    locked || (patient && !dirty) ? null : (
      <>
        {patient ? (
          <button type="button" onClick={undo} className={PLAIN}>
            {t("Descartar")}
          </button>
        ) : null}
        <button type="submit" disabled={busy || taken} className={PRIMARY}>
          {similar.length && !taken ? t("Es otra persona: registrar") : t("Guardar")}
        </button>
      </>
    );
  const check = "flex min-h-11 items-center gap-3 text-sm";
  const fields = (
    <>
      {similar.length ? (
        <div
          ref={(box) => box?.scrollIntoView({ block: "nearest" })}
          role="alert"
          data-ui="clinic-similar"
          className="space-y-2"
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
                  <span className="block font-medium">{nameOf(one)}</span>
                  <span className="text-xs text-muted">
                    {t("N.º {0}", { 0: one.number })} · {aboutOf(one)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <Problem>{error}</Problem>
      <fieldset disabled={locked} className="grid items-start gap-4 @4xl:grid-cols-2">
        <Part title={t("Identificación")}>
          <div className="grid gap-3 @lg:grid-cols-2">
            <TextField
              label={t("Nombres")}
              value={data.given}
              onChange={(given) => set({ given })}
              autoComplete="off"
              optional={data.unidentified}
              autoFocus={!patient}
            />
            <TextField
              label={t("Apellidos")}
              value={data.family}
              onChange={(family) => set({ family })}
              autoComplete="off"
              optional={data.unidentified}
            />
            <TextField
              label={t("Fecha de nacimiento")}
              type="date"
              value={data.born ?? ""}
              onChange={(born) => set({ born: born || null })}
              autoComplete="off"
              optional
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
          {data.documents.map((one, index) => (
            <div key={index} className="flex flex-wrap gap-2 @lg:flex-nowrap">
              <Select
                label={t("Tipo de documento")}
                value={one.type}
                onChange={(type) => paper(index, { type: type as DocumentType })}
                className="w-full text-sm @lg:w-48 @lg:shrink-0"
              >
                {DOCUMENT_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {t(DOCUMENT_NAMES[type])}
                  </option>
                ))}
              </Select>
              <input
                aria-label={t("Número de documento")}
                value={one.number}
                maxLength={40}
                onChange={(event) => paper(index, { number: event.target.value })}
                autoComplete="off"
                className="h-11 min-w-0 flex-1 rounded-md border border-line bg-inset px-3 text-sm"
              />
              {data.documents.length > 1 && !locked ? (
                <button
                  type="button"
                  aria-label={t("Quitar documento")}
                  title={t("Quitar documento")}
                  onClick={() => set({ documents: data.documents.filter((_, at) => at !== index) })}
                  className="grid size-11 shrink-0 place-items-center text-muted hover:text-fg"
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          ))}
          {data.documents.length < 5 && !locked ? (
            <button
              type="button"
              onClick={() =>
                set({ documents: [...data.documents, { type: "passport", number: "" }] })
              }
              className={PLAIN}
            >
              <Plus className="size-4" aria-hidden="true" />
              {t("Añadir documento")}
            </button>
          ) : null}
        </Part>
        <Part title={t("Contacto")}>
          <div className="grid gap-3 @lg:grid-cols-2">
            <TextField
              label={t("Teléfono")}
              value={data.phone}
              onChange={(phone) => set({ phone })}
              autoComplete="off"
              optional
            />
            <TextField
              label={t("Correo electrónico")}
              value={data.email}
              onChange={(email) => set({ email })}
              autoComplete="off"
              optional
            />
            <div className="@lg:col-span-2">
              <TextField
                label={t("Dirección")}
                value={data.address}
                onChange={(address) => set({ address })}
                autoComplete="off"
                optional
              />
            </div>
          </div>
        </Part>
        <Part title={t("A quién avisar")}>
          <div className="grid gap-3 @lg:grid-cols-2">
            <div className="@lg:col-span-2">
              <TextField
                label={t("Nombre")}
                value={data.contactName}
                onChange={(contactName) => set({ contactName })}
                autoComplete="off"
                optional
              />
            </div>
            <TextField
              label={t("Parentesco")}
              value={data.contactRelation}
              onChange={(contactRelation) => set({ contactRelation })}
              autoComplete="off"
              optional
            />
            <TextField
              label={t("Su teléfono")}
              value={data.contactPhone}
              onChange={(contactPhone) => set({ contactPhone })}
              autoComplete="off"
              optional
            />
          </div>
        </Part>
      </fieldset>
    </>
  );
  return (
    <form
      data-ui="clinic-patient-form"
      className="flex h-full flex-col"
      onSubmit={(event) => {
        if (data.born && !validBirth(data.born, today())) {
          event.preventDefault();
          setError(t("La fecha de nacimiento no es válida."));
          return;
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
      {header(actions, dirty)}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {fields}
        {children}
      </div>
    </form>
  );
}
