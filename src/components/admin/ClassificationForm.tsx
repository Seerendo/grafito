import { useEffect, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { NotRead } from "@/components/ui/NotRead";
import {
  ACTION_LABEL,
  ACTIONS,
  alwaysClosed,
  type ClassAction,
  type ClassPolicy,
  LEVEL_LABEL,
  LEVELS,
} from "@/domain/classification";
import { classPolicyState, saveClassPolicy } from "@/server/classification.functions";

/** What each level of classification allows, for every folder in the system. */
export function ClassificationForm() {
  const [policy, setPolicy] = useState<ClassPolicy | null>(null);
  const [actions, setActions] = useState<readonly ClassAction[]>([]);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const [unread, setUnread] = useState(false);
  const load = () =>
    void classPolicyState()
      .then((answer) => {
        setUnread(!answer.ok);
        if (!answer.ok) return;
        setActions(ACTIONS.filter((action) => answer.federated || action !== "outside"));
        setPolicy(answer.policy);
      })
      .catch(() => setUnread(true));
  useEffect(load, []);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!policy) return;
    setBusy(true);
    setMessage(null);
    try {
      const result = await saveClassPolicy({ data: policy });
      setMessage(
        result.ok ? { ok: true, text: t("Guardado.") } : { ok: false, text: t(result.error) },
      );
    } catch {
      setMessage({ ok: false, text: t("No se pudo guardar.") });
    } finally {
      setBusy(false);
    }
  };

  if (!policy) return unread ? <NotRead onRetry={load} /> : null;
  return (
    <form
      data-ui="classification"
      onSubmit={(event) => void save(event)}
      className="space-y-4 rounded-lg border border-line bg-surface p-4"
    >
      <h2 className="text-base font-semibold">{t("Clasificación de carpetas")}</h2>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[36rem] text-sm">
          <thead className="text-left text-xs text-faint">
            <tr>
              <th className="py-2 pr-3 font-medium">{t("Nivel")}</th>
              {actions.map((action) => (
                <th key={action} className="px-3 py-2 font-medium">
                  {t(ACTION_LABEL[action])}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {LEVELS.map((level) => (
              <tr key={level} className="border-t border-line">
                <th className="py-2 pr-3 text-left font-normal">{t(LEVEL_LABEL[level])}</th>
                {actions.map((action) => (
                  <td key={action} className="px-3 py-2">
                    <input
                      type="checkbox"
                      aria-label={`${t(LEVEL_LABEL[level])}: ${t(ACTION_LABEL[action])}`}
                      checked={policy[level][action]}
                      disabled={alwaysClosed(level, action)}
                      title={
                        alwaysClosed(level, action)
                          ? t("Lo restringido nunca sale a otras instancias.")
                          : undefined
                      }
                      onChange={(event) =>
                        setPolicy({
                          ...policy,
                          [level]: { ...policy[level], [action]: event.target.checked },
                        })
                      }
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {message ? (
        <p role="status" className={`text-sm ${message.ok ? "text-accent" : "text-danger"}`}>
          {message.text}
        </p>
      ) : null}
      <div className="border-t border-line pt-4">
        <button
          type="submit"
          disabled={busy}
          className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50"
        >
          {t("Guardar")}
        </button>
      </div>
    </form>
  );
}
