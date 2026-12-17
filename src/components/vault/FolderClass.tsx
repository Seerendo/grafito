import { useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { isLevel, type Level, LEVEL_LABEL, LEVELS } from "@/domain/classification";
import { folderClassState, setFolderClass } from "@/server/classification.functions";

type State = { own: Level | null; level: Level; canManage: boolean };

/** A folder's classification. One above it may be stricter, and then that one applies. */
export function FolderClass({ scope }: { scope: { portfolioId: string; shareId?: string } }) {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const { portfolioId, shareId } = scope;

  useEffect(() => {
    void folderClassState({ data: { portfolioId, ...(shareId ? { shareId } : {}) } })
      .then((answer) => {
        if (answer.ok) setState(answer);
      })
      .catch(() => undefined);
  }, [portfolioId, shareId]);

  const change = async (value: string) => {
    setError("");
    const level = isLevel(value) ? value : null;
    const answer = await setFolderClass({ data: { ...scope, level } }).catch(() => null);
    if (answer?.ok) setState({ canManage: true, own: answer.own, level: answer.level });
    else setError(t(answer?.error ?? "No se pudo guardar."));
  };

  if (!state) return null;
  return (
    <section data-ui="folder-class">
      <label className="flex flex-wrap items-center gap-3 text-sm">
        <span className="text-xs font-medium tracking-wide text-muted uppercase">
          {t("Clasificación")}
        </span>
        {state.canManage ? (
          <select
            value={state.own ?? ""}
            onChange={(event) => void change(event.target.value)}
            className="h-9 rounded-md border border-line bg-inset px-2 text-sm text-fg"
          >
            <option value="">{t("Sin clasificar")}</option>
            {LEVELS.map((level) => (
              <option key={level} value={level}>
                {t(LEVEL_LABEL[level])}
              </option>
            ))}
          </select>
        ) : null}
        {!state.canManage || state.level !== (state.own ?? "internal") ? (
          <span className="text-muted">
            {t("Se aplica: {0}", { 0: t(LEVEL_LABEL[state.level]) })}
          </span>
        ) : null}
      </label>
      {error ? <p className="mt-1 text-sm text-danger">{error}</p> : null}
    </section>
  );
}
