import { useState } from "react";
import { t } from "@/app/i18n";
import { FormPage } from "@/components/modules/FormPage";
import { PaneBody, PaneStrip, type Pane } from "@/components/modules/Panes";
import { Part } from "@/components/modules/parts";
import { useSending } from "@/components/modules/sending";
import { useUnsaved } from "@/components/modules/tabs";
import { PRIMARY } from "@/components/modules/text";
import { canRequire, CONTACTS, PATIENT_PANES } from "@/domain/clinic-fields";
import { saveClinicRequired } from "@/server/clinic-catalog.functions";
import { CHECK } from "./PatientFields";

/** Which fields of a patient an institution asks for. Their identification always is. */
export function RequiredForm({
  orgId,
  had,
  onBack,
  onSaved,
  onTell,
}: {
  orgId: string;
  had: readonly string[];
  onBack: () => void;
  onSaved: () => void;
  onTell: (change: { dirty: boolean }) => void;
}) {
  const [first] = useState(had);
  const [chosen, setChosen] = useState(had);
  const [pane, setPane] = useState(PATIENT_PANES[0]!.id);
  const { busy, error, send } = useSending();
  const dirty = [...chosen].sort().join() !== [...first].sort().join();
  useUnsaved(dirty, onTell);
  const box = (key: string, label: string) => (
    <label key={key} className={CHECK}>
      <input
        type="checkbox"
        checked={chosen.includes(key)}
        onChange={(event) =>
          setChosen(
            event.target.checked ? [...chosen, key] : chosen.filter((other) => other !== key),
          )
        }
      />
      {t(label)}
    </label>
  );
  const grid = "grid gap-x-4 @2xl:grid-cols-2";
  const panes: Pane[] = PATIENT_PANES.map(({ id, name, parts }) => ({
    id,
    name: t(name),
    show: () => (
      <div className="max-w-5xl space-y-4">
        {id === "personal" ? (
          <Part title={t("Identificación")}>
            <div className={grid}>
              {["Nombres", "Apellidos", "Documento"].map((label) => (
                <label key={label} className={`${CHECK} text-muted`}>
                  <input type="checkbox" checked disabled readOnly />
                  {t(label)}
                </label>
              ))}
            </div>
          </Part>
        ) : null}
        {parts.map((part) => (
          <Part key={part.name} title={t(part.name)}>
            <div className={grid}>
              {part.fields.filter(canRequire).map(({ key, label }) => box(key, label))}
            </div>
          </Part>
        ))}
        {id === CONTACTS ? (
          <Part title={t("Datos de contacto")}>{box(CONTACTS, "Al menos un contacto")}</Part>
        ) : null}
      </div>
    ),
  }));
  return (
    <FormPage
      name="clinic-required"
      title={t("Datos obligatorios del paciente")}
      dirty={dirty}
      onBack={onBack}
      error={error}
      panes={
        <PaneStrip
          label={t("Datos obligatorios del paciente")}
          panes={panes}
          current={pane}
          onChange={setPane}
        />
      }
      foot={
        <button type="submit" disabled={busy || !dirty} className={PRIMARY}>
          {t("Guardar")}
        </button>
      }
      onSubmit={(event) => {
        if (!dirty) return;
        void send(event, async () => {
          const answer = await saveClinicRequired({ data: { orgId, required: [...chosen] } });
          if (answer.ok) onSaved();
          return answer;
        });
      }}
    >
      <PaneBody panes={panes} current={pane} />
    </FormPage>
  );
}
