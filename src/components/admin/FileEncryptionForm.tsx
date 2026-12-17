import { useCallback, useEffect, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import {
  enterRecoveryCode,
  fileEncryptionAdminState,
  showRecoveryCode,
} from "@/server/file-encryption.functions";

type State = Extract<Awaited<ReturnType<typeof fileEncryptionAdminState>>, { ok: true }>;

/**
 * Turns on the encryption of new files. The recovery code has to be typed back first: without it,
 * losing the server's secrets means losing the files. The same box puts a lost key back.
 */
export function FileEncryptionForm() {
  const [state, setState] = useState<State | null>(null);
  const [code, setCode] = useState("");
  const [typed, setTyped] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () =>
      fileEncryptionAdminState()
        .then((next) => {
          if (next.ok) setState(next);
        })
        .catch(() => undefined),
    [],
  );
  useEffect(() => void load(), [load]);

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

  if (!state) return null;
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
      {state.state === "on" ? null : (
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
