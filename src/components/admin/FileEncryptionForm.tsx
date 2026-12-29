import { useCallback, useEffect, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { NotRead } from "@/components/ui/NotRead";
import {
  encryptExistingFiles,
  enterRecoveryCode,
  fileEncryptionAdminState,
  showRecoveryCode,
} from "@/server/file-encryption.functions";

type State = Extract<Awaited<ReturnType<typeof fileEncryptionAdminState>>, { ok: true }>;

const WATCH_MS = 3000;

/**
 * Turns on the encryption of new files, and then of the ones from before. The recovery code has to be typed back first: without it,
 * losing the server's secrets means losing the files. The same box puts a lost key back.
 */
export function FileEncryptionForm() {
  const [state, setState] = useState<State | null>(null);
  const [code, setCode] = useState("");
  const [typed, setTyped] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [unread, setUnread] = useState(false);

  const load = useCallback(
    () =>
      fileEncryptionAdminState()
        .then((next) => {
          if (next.ok) setState(next);
          setUnread(!next.ok);
        })
        .catch(() => setUnread(true)),
    [],
  );
  useEffect(() => void load(), [load]);

  const left = state?.state === "on" ? state.total - state.encrypted : 0;
  const working = Boolean(state?.existing) && left > (state?.failed ?? 0);
  useEffect(() => {
    if (!working) return;
    const timer = window.setInterval(() => void load(), WATCH_MS);
    return () => window.clearInterval(timer);
  }, [working, load]);

  const run = async (action: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusy(true);
    setError("");
    try {
      const result = await action();
      if (!result.ok) setError(t(result.error ?? "No se pudo guardar."));
    } catch {
      setError(t("No se pudo guardar."));
    } finally {
      setBusy(false);
    }
  };

  const start = () =>
    run(async () => {
      const result = await showRecoveryCode();
      if (result.ok) setCode(result.code);
      return result;
    });

  const confirm = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const result = await enterRecoveryCode({ data: { code: typed } });
      if (result.ok) {
        setCode("");
        setTyped("");
        await load();
      }
      return result;
    });
  };

  const encryptRest = () =>
    run(async () => {
      const result = await encryptExistingFiles();
      if (result.ok) await load();
      return result;
    });

  if (!state) return unread ? <NotRead onRetry={() => void load()} /> : null;
  const asking = state.state === "missing" || Boolean(code);
  return (
    <form
      data-ui="file-encryption"
      onSubmit={confirm}
      className="space-y-4 rounded-lg border border-line bg-surface p-4"
    >
      <div>
        <h2 className="text-base font-semibold">{t("Cifrado de archivos")}</h2>
        <p
          className={`mt-1 text-sm ${state.state === "on" ? "text-accent" : state.state === "missing" ? "text-danger" : "text-muted"}`}
        >
          {state.state === "on"
            ? t("Activado: {0} de {1} archivos cifrados.", {
                0: state.encrypted,
                1: state.total,
              })
            : state.state === "missing"
              ? t("Falta la clave maestra: no se pueden abrir ni guardar archivos.")
              : t("Desactivado.")}
        </p>
        {working ? (
          <p className="mt-1 text-sm text-muted">{t("Cifrando los anteriores…")}</p>
        ) : null}
        {state.failed ? (
          <p className="mt-1 text-sm text-danger">
            {t("No se pudieron cifrar: {0}.", { 0: state.failed })}
          </p>
        ) : null}
        {state.originals ? (
          <p className="mt-1 text-sm text-muted">
            {t("Originales sin cifrar por borrar: {0}.", { 0: state.originals })}
          </p>
        ) : null}
      </div>
      {code ? (
        <div className="space-y-2">
          <p className="text-sm">
            {t(
              "Guarda este código fuera del servidor. Sin él, si se pierde el servidor, los archivos no se pueden recuperar. Al activarlo ya no se puede desactivar ni volver a una versión anterior de Grafito.",
            )}
          </p>
          <code
            data-ui="recovery-code"
            className="block rounded-md border border-line bg-inset p-3 font-mono text-sm break-words select-all"
          >
            {code}
          </code>
        </div>
      ) : null}
      {asking ? (
        <label className="flex flex-col gap-1 text-sm">
          {t("Escribe el código de recuperación")}
          <textarea
            rows={3}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            className="rounded-md border border-line bg-inset px-3 py-2 font-mono text-sm"
          />
        </label>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {state.state === "on" ? (
        (left > 0 && !state.existing) || state.failed ? (
          <div className="border-t border-line pt-4">
            <button
              type="button"
              disabled={busy}
              onClick={() => void encryptRest()}
              className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50"
            >
              {state.existing ? t("Reintentar") : t("Cifrar los anteriores")}
            </button>
          </div>
        ) : null
      ) : (
        <div className="border-t border-line pt-4">
          <button
            type={asking ? "submit" : "button"}
            disabled={busy || (asking && !typed.trim())}
            onClick={asking ? undefined : () => void start()}
            className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50"
          >
            {state.state === "missing"
              ? t("Recuperar la clave")
              : asking
                ? t("Activar el cifrado")
                : t("Activar…")}
          </button>
        </div>
      )}
    </form>
  );
}
