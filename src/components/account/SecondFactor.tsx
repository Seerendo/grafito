import { useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { TextField } from "@/components/ui/TextField";
import { authClient } from "@/lib/auth/client";
import {
  confirmSecondFactor,
  newRecoveryCodes,
  startSecondFactor,
  stopSecondFactor,
} from "@/lib/auth/two-factor";

type Setup = { qr: string; secret: string };

const ERRORS: Record<string, string> = {
  INVALID_PASSWORD: "La contraseña no es correcta.",
  INVALID_CODE: "El código no es correcto.",
  TOO_MANY_REQUESTS: "Demasiados intentos. Espera un momento.",
};

const primary =
  "h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-60";
const secondary =
  "h-11 rounded-md border border-line px-4 text-sm font-medium hover:bg-elevated disabled:opacity-60";

/** An authenticator app asked for after the password. */
export function SecondFactor() {
  const { data } = authClient.useSession();
  const on = Boolean(
    (data?.user as { twoFactorEnabled?: boolean | null } | undefined)?.twoFactorEnabled,
  );
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [setup, setSetup] = useState<Setup | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<string>) => {
    setBusy(true);
    setError("");
    try {
      const refused = await action();
      if (refused) setError(t(ERRORS[refused] ?? "No se pudo cambiar el segundo factor."));
    } catch {
      setError(t("No se pudo cambiar el segundo factor."));
    } finally {
      setBusy(false);
    }
  };

  const start = () =>
    run(async () => {
      const result = await startSecondFactor(password);
      if (!result.ok) return result.code || "ERROR";
      const { default: QRCode } = await import("qrcode");
      setSetup({
        qr: await QRCode.toDataURL(result.totpURI, { margin: 2, width: 200 }),
        secret: new URL(result.totpURI).searchParams.get("secret") ?? "",
      });
      setCodes(result.backupCodes);
      setPassword("");
      return "";
    });

  const confirm = () =>
    run(async () => {
      const result = await confirmSecondFactor(code);
      if (!result.ok) return result.code || "ERROR";
      setSetup(null);
      setCode("");
      return "";
    });

  const renew = () =>
    run(async () => {
      const result = await newRecoveryCodes(password);
      if (!result.ok) return result.code || "ERROR";
      setCodes(result.backupCodes);
      setPassword("");
      return "";
    });

  const stop = () =>
    run(async () => {
      const result = await stopSecondFactor(password);
      if (!result.ok) return result.code || "ERROR";
      setCodes([]);
      setPassword("");
      return "";
    });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (setup) void confirm();
    else if (!on) void start();
  };

  return (
    <section data-ui="second-factor" className="mt-8 max-w-lg border-t border-line pt-6">
      <h2 className="font-medium">
        {t("Segundo factor")}
        {on ? <span className="ml-2 text-sm text-muted">{t("Activado")}</span> : null}
      </h2>
      <form onSubmit={submit} className="mt-3 space-y-3">
        {setup ? (
          <>
            <img
              src={setup.qr}
              alt={t("Código QR para la app de autenticación")}
              width={200}
              height={200}
              className="rounded-md bg-white"
            />
            <p className="font-mono text-sm break-all text-muted">{setup.secret}</p>
          </>
        ) : null}
        {codes.length > 0 ? (
          <div>
            <p className="text-sm text-muted">{t("Códigos de recuperación")}</p>
            <ul
              data-ui="recovery-codes"
              className="mt-1 grid grid-cols-2 gap-x-4 rounded-md border border-line bg-inset p-3 font-mono text-sm"
            >
              {codes.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            <button
              type="button"
              className={`mt-2 ${secondary}`}
              onClick={() => {
                const link = window.document.createElement("a");
                link.href = URL.createObjectURL(
                  new Blob([`${codes.join("\n")}\n`], { type: "text/plain" }),
                );
                link.download = "grafito-recovery-codes.txt";
                link.click();
                URL.revokeObjectURL(link.href);
              }}
            >
              {t("Descargar")}
            </button>
          </div>
        ) : null}
        {setup ? (
          <TextField
            label={t("Código de la app")}
            value={code}
            onChange={setCode}
            autoComplete="one-time-code"
          />
        ) : (
          <TextField
            label={t("Contraseña")}
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
            secret
          />
        )}
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-3">
          {setup ? (
            <button type="submit" disabled={busy || !code.trim()} className={primary}>
              {t("Confirmar")}
            </button>
          ) : on ? (
            <>
              <button
                type="button"
                disabled={busy || !password}
                onClick={() => void renew()}
                className={secondary}
              >
                {t("Generar códigos nuevos")}
              </button>
              <button
                type="button"
                disabled={busy || !password}
                onClick={() => void stop()}
                className={secondary}
              >
                {t("Desactivar")}
              </button>
            </>
          ) : (
            <button type="submit" disabled={busy || !password} className={primary}>
              {t("Activar")}
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
