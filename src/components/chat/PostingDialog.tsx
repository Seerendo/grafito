import { useCallback, useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { toast } from "@/app/toast";
import { Modal } from "@/components/ui/Modal";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import type { Posting } from "@/domain/chat";
import { chatPosting, chatSetPosting } from "@/server/chat.functions";
import type { PostingPlace, PostingState } from "@/server/chat-posting";

const LEVELS: { id: Posting; label: string }[] = [
  { id: "read", label: "Solo leer" },
  { id: "write", label: "Escribir" },
  { id: "all", label: "Escribir y adjuntar" },
];

/** Who may write in a workspace's channel: everybody, and each person apart. */
export function PostingDialog({ place, onClose }: { place: PostingPlace; onClose: () => void }) {
  const [state, setState] = useState<PostingState | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const key = "orgId" in place ? place.orgId : place.conversationId;
  const load = useCallback(async () => {
    const answer = await chatPosting({ data: { place, query } }).catch(() => null);
    if (answer?.ok) setState(answer.state);
    else setError(answer?.error ?? "No se pudo completar.");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, query]);
  useEffect(() => {
    const timer = setTimeout(() => void load(), query ? 250 : 0);
    return () => clearTimeout(timer);
  }, [load, query]);
  const set = async (person: string | null, posting: Posting | null) => {
    const answer = await chatSetPosting({ data: { place, person, posting } }).catch(() => null);
    if (!answer?.ok) toast(answer?.error ?? "No se pudo completar.", "danger");
    await load();
  };
  return (
    <Modal title={t("Quién puede escribir")} onClose={onClose}>
      {error ? (
        <p className="text-sm text-danger">{t(error)}</p>
      ) : !state ? (
        <p className="text-sm text-faint">{t("Cargando…")}</p>
      ) : (
        <div data-ui="chat-posting" className="space-y-3 text-sm">
          <p className="text-muted">
            {t(
              "En el canal de «{0}». Quien administra el espacio de trabajo siempre puede escribir.",
              { 0: state.name },
            )}
          </p>
          <div className="flex items-center gap-3">
            <span className="min-w-0 flex-1 font-medium text-fg">{t("Todos")}</span>
            <Select
              label={t("Lo que pueden todos")}
              value={state.everybody}
              onChange={(value) => void set(null, value as Posting)}
              height="h-9"
              className="w-48 shrink-0"
            >
              {LEVELS.map(({ id, label }) => (
                <option key={id} value={id}>
                  {t(label)}
                </option>
              ))}
            </Select>
          </div>
          {state.total > 8 || query ? (
            <div className="flex">
              <SearchField value={query} onChange={setQuery} placeholder={t("Buscar usuario")} />
            </div>
          ) : null}
          <ul className="max-h-80 space-y-1 overflow-y-auto border-t border-line pt-2">
            {state.people.map((person) => (
              <li key={person.id} className="flex min-h-10 items-center gap-3">
                <span className="min-w-0 flex-1 truncate text-fg" title={person.loginName}>
                  {person.name}
                </span>
                {person.admin ? (
                  <span className="shrink-0 text-xs text-faint">{t("Administra")}</span>
                ) : (
                  <Select
                    label={t("Lo que puede {0}", { 0: person.name })}
                    value={person.own ?? ""}
                    onChange={(value) => void set(person.id, (value || null) as Posting | null)}
                    height="h-9"
                    className="w-48 shrink-0"
                  >
                    <option value="">{t("Como todos")}</option>
                    {LEVELS.map(({ id, label }) => (
                      <option key={id} value={id}>
                        {t(label)}
                      </option>
                    ))}
                  </Select>
                )}
              </li>
            ))}
            {state.people.length ? null : (
              <li className="py-2 text-muted">{t("Ningún usuario coincide.")}</li>
            )}
          </ul>
          {!query && state.total > state.people.length ? (
            <p className="text-xs text-faint">
              {t("y {0} más", { 0: state.total - state.people.length })}
            </p>
          ) : null}
        </div>
      )}
    </Modal>
  );
}
