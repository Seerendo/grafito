import { useState, type FormEvent } from "react";
import { t } from "@/app/i18n";

export type Answer = { ok: true } | { ok: false; error: string };

/** Sends a form once, says what went wrong, and closes it when it is saved. */
export function useSending(onSaved: () => void = () => {}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const send = async (event: FormEvent, run: () => Promise<Answer>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const answer = await run();
      if (answer.ok) onSaved();
      else setError(t(answer.error));
    } catch {
      setError(t("No se pudo guardar."));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, send };
}
