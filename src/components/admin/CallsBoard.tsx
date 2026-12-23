import { useEffect, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { DEFAULT_LIMITS, TOP_LIMITS, type CallLimits } from "@/domain/calls";
import { callLimits, saveCallLimits } from "@/server/calls.functions";

const FIELDS: { key: keyof CallLimits; label: string }[] = [
  { key: "calls", label: "Videollamadas a la vez" },
  { key: "people", label: "Personas en cada una" },
  { key: "total", label: "Personas en total" },
  { key: "recordings", label: "Grabaciones a la vez" },
  { key: "mbps", label: "Subida para videollamadas (Mbit/s)" },
];

const asText = (limits: CallLimits) =>
  Object.fromEntries(FIELDS.map(({ key }) => [key, String(limits[key])])) as Record<
    keyof CallLimits,
    string
  >;

/** How much the video calls may take of the server. */
export function CallsBoard() {
  const [values, setValues] = useState<Record<keyof CallLimits, string> | null>(null);
  const [warning, setWarning] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    void callLimits()
      .catch(() => null)
      .then((answer) => {
        if (!answer?.ok)
          return setMessage({ ok: false, text: "No se pudo leer la configuración." });
        setValues(asText(answer.limits));
        setWarning(answer.warning ?? "");
      });
  }, []);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!values) return;
    const wanted = Object.fromEntries(
      FIELDS.map(({ key }) => [key, Math.max(0, Math.round(Number(values[key]) || 0))]),
    ) as CallLimits;
    const answer = await saveCallLimits({ data: wanted }).catch(() => null);
    if (answer?.ok) setValues(asText(answer.limits));
    setMessage(
      answer?.ok
        ? { ok: true, text: "Guardado." }
        : { ok: false, text: answer?.error ?? "No se pudo guardar." },
    );
  };
  return (
    <form
      data-ui="calls-limits"
      onSubmit={(event) => void save(event)}
      className="space-y-4 rounded-lg border border-line bg-surface p-4"
    >
      <div>
        <h2 className="text-base font-semibold">{t("Límites de las videollamadas")}</h2>
        <p className="mt-1 text-sm text-muted">
          {t(
            "Cuando no cabe otra videollamada o más personas, se dice al intentarlo. Pon en la subida algo menos de lo que da tu conexión a Internet, para que el resto siga funcionando.",
          )}
        </p>
      </div>
      {warning ? (
        <p role="alert" className="text-sm text-danger">
          {t(warning)}
        </p>
      ) : null}
      {values ? (
        <>
          <div className="flex flex-wrap gap-4">
            {FIELDS.map(({ key, label }) => (
              <label key={key} className="flex w-56 flex-col gap-1 text-sm">
                {t(label)}
                <input
                  type="number"
                  name={key}
                  min={key === "recordings" ? 0 : 1}
                  max={TOP_LIMITS[key]}
                  step={1}
                  required
                  value={values[key]}
                  placeholder={String(DEFAULT_LIMITS[key])}
                  onChange={(event) => {
                    setValues({ ...values, [key]: event.target.value });
                    setMessage(null);
                  }}
                  className="h-11 rounded-md border border-line bg-inset px-3"
                />
              </label>
            ))}
          </div>
          <button
            type="submit"
            className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg"
          >
            {t("Guardar")}
          </button>
        </>
      ) : null}
      {message ? (
        <p role="status" className={`text-sm ${message.ok ? "text-muted" : "text-danger"}`}>
          {t(message.text)}
        </p>
      ) : null}
    </form>
  );
}
