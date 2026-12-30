import { Plus, X } from "lucide-react";
import { useState } from "react";
import { t } from "@/app/i18n";
import { Actions, Field, Problem } from "@/components/modules/parts";
import { useSending } from "@/components/modules/sending";
import { LIST, PLAIN } from "@/components/modules/text";
import { Modal } from "@/components/ui/Modal";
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

/** Who a patient is. A new one that looks like another is asked about before it is made. */
export function PatientForm({
  orgId,
  patient,
  onClose,
  onSaved,
}: {
  orgId: string;
  patient?: Patient;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const [id] = useState(() => patient?.id ?? uuid());
  const [data, setData] = useState<PatientData>(() => {
    if (!patient) return EMPTY;
    const { id: _id, number: _number, version: _version, ...rest } = patient;
    return { ...rest, documents: rest.documents.length ? rest.documents : EMPTY.documents };
  });
  const [similar, setSimilar] = useState<Patient[]>([]);
  /** The document is that one's: it is not another person. */
  const [taken, setTaken] = useState(false);
  const { busy, error, setError, send } = useSending();
  const set = (change: Partial<PatientData>) => {
    setSimilar([]);
    setTaken(false);
    setData((had) => ({ ...had, ...change }));
  };
  const paper = (at: number, change: Partial<PatientData["documents"][number]>) =>
    set({
      documents: data.documents.map((one, index) => (index === at ? { ...one, ...change } : one)),
    });
  return (
    <Modal
      title={patient ? t("Editar paciente") : t("Nuevo paciente")}
      onClose={onClose}
      keepOpen
      wide
    >
      <form
        data-ui="clinic-patient-form"
        className="space-y-5"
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
              } else onSaved(answer.id);
            }
            return answer;
          });
        }}
      >
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input
            type="checkbox"
            checked={data.unidentified}
            onChange={(event) => set({ unidentified: event.target.checked })}
          />
          {t("Paciente sin identificar")}
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label={t("Nombres")}
            value={data.given}
            onChange={(given) => set({ given })}
            autoComplete="off"
            optional={data.unidentified}
            autoFocus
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
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input
              type="checkbox"
              checked={data.bornAbout}
              onChange={(event) => set({ bornAbout: event.target.checked })}
            />
            {t("La fecha es aproximada")}
          </label>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t("Documentos")}</legend>
          {data.documents.map((one, index) => (
            <div key={index} className="flex flex-wrap gap-2 sm:flex-nowrap">
              <Select
                label={t("Tipo de documento")}
                value={one.type}
                onChange={(type) => paper(index, { type: type as DocumentType })}
                className="w-full text-sm sm:w-48 sm:shrink-0"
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
              {data.documents.length > 1 ? (
                <button
                  type="button"
                  aria-label={t("Quitar documento")}
                  onClick={() => set({ documents: data.documents.filter((_, at) => at !== index) })}
                  className="grid size-11 shrink-0 place-items-center text-muted hover:text-fg"
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          ))}
          {data.documents.length < 5 ? (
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
        </fieldset>
        <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-medium">{t("Contacto")}</legend>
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
          <div className="sm:col-span-2">
            <TextField
              label={t("Dirección")}
              value={data.address}
              onChange={(address) => set({ address })}
              autoComplete="off"
              optional
            />
          </div>
        </fieldset>
        <fieldset className="grid gap-3 sm:grid-cols-3">
          <legend className="mb-2 text-sm font-medium">{t("A quién avisar")}</legend>
          <TextField
            label={t("Nombre")}
            value={data.contactName}
            onChange={(contactName) => set({ contactName })}
            autoComplete="off"
            optional
          />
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
        </fieldset>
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
        <Actions
          busy={busy || taken}
          onCancel={onClose}
          save={similar.length && !taken ? t("Es otra persona: registrar") : t("Guardar")}
          cancel={t("Cancelar")}
        />
      </form>
    </Modal>
  );
}
