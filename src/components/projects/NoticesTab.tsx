import { useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { failed } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Select } from "@/components/ui/Select";
import {
  WORK_NOTICES,
  type MailWay,
  type NoticeChoice,
  type NoticeChoices,
  type WorkNotice,
} from "@/domain/projects/told";
import { noticeChoices, noticeChoicesSave } from "@/server/work-notices.functions";
import { Check } from "./setup/Bits";

const SAYS: Record<WorkNotice, string> = {
  assigned: "Te asignan un paquete",
  mentions: "Te mencionan",
  comments: "Comentan en uno de los tuyos",
  state: "Uno de los tuyos cambia de estado",
  approvals: "Piden tu aprobación o responden a la que pediste",
  dates: "Cambian las fechas de tu trabajo",
  due: "Mañana vence algo tuyo, o se ha pasado su fecha",
  blocked: "Algo tuyo tiene que esperar a otro paquete, o ya no",
  rules: "Avisa una regla de un proyecto",
};
const MAIL: Record<MailWay, string> = {
  none: "Sin correo",
  now: "Correo enseguida",
  daily: "En el resumen del día",
};

/** What one wants to be told of, and where. Each change is saved at once. */
export function NoticesTab() {
  const [found, setFound] = useState<{
    choices: NoticeChoices;
    mail: "ready" | "off" | "missing";
  } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    void noticeChoices({ data: {} })
      .catch(() => null)
      .then((answer) => (answer?.ok ? setFound(answer) : setError(failed(answer).error)));
  }, []);
  if (!found)
    return (
      <p role={error ? "alert" : "status"} className="text-sm text-muted">
        {error ? t(error) : t("Cargando…")}
      </p>
    );
  const put = async (kind: WorkNotice, next: NoticeChoice) => {
    const before = found;
    const choices = { ...found.choices, [kind]: next };
    setFound({ ...found, choices });
    const answer = await noticeChoicesSave({ data: { choices: { [kind]: next } } }).catch(
      () => null,
    );
    if (answer?.ok) return;
    setFound(before);
    toast(t(failed(answer).error));
  };
  return (
    <div data-ui="work-notices" className="grid grid-cols-1 gap-4">
      <h2 className="text-base font-semibold">{t("De qué quieres enterarte")}</h2>
      <p className="max-w-prose text-sm text-muted">
        {t(
          "Lo tuyo es lo que tienes asignado, lo que llevas, lo que creaste y lo que sigues. El resumen sale por la mañana, si hay algo que contar. Por correo, un paquete reservado o confidencial va solo con su referencia.",
        )}
      </p>
      {found.mail === "ready" ? null : (
        <p role="status" className="rounded-lg border border-line p-3 text-sm">
          {found.mail === "off"
            ? t("Esta instalación no envía correo todavía: por ahora solo suena la campana.")
            : t("No tienes un correo de contacto. Escríbelo en Cuenta → Correo para recibirlos.")}
        </p>
      )}
      <ul className="divide-y divide-line rounded-xl border border-line bg-surface text-sm">
        {WORK_NOTICES.map((kind) => {
          const choice = found.choices[kind];
          return (
            <li
              key={kind}
              data-notice={kind}
              className="grid items-center gap-x-4 gap-y-1 px-4 py-2 @xl:grid-cols-[1fr_8rem_14rem]"
            >
              <span id={`notice-${kind}`} className="font-medium @xl:font-normal">
                {t(SAYS[kind])}
              </span>
              <div role="group" aria-labelledby={`notice-${kind}`}>
                <Check
                  label={t("Campana")}
                  checked={choice.bell}
                  onChange={(bell) => void put(kind, { ...choice, bell })}
                />
              </div>
              <Select
                label={`${t("Correo")}: ${t(SAYS[kind])}`}
                value={choice.mail}
                onChange={(mail) => void put(kind, { ...choice, mail: mail as MailWay })}
                className="text-sm"
              >
                {Object.entries(MAIL).map(([way, label]) => (
                  <option key={way} value={way}>
                    {t(label)}
                  </option>
                ))}
              </Select>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
