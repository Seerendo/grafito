import { useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { comeIn } from "@/lib/auth/external";
import { travel, travelTo } from "@/server/visits.functions";
import { AuthShell } from "./AuthShell";

/** Going to another instance with the account of here, and coming in with that of another one. */

type There = Extract<Awaited<ReturnType<typeof travelTo>>, { ok: true }>;

const PRIMARY =
  "h-11 w-full rounded-md bg-accent text-sm font-medium text-accent-fg disabled:opacity-60";
const PLAIN = "grid h-11 w-full place-items-center rounded-md text-sm text-muted hover:bg-elevated";

function Page({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <AuthShell>
      <p className="text-xs font-medium tracking-widest text-faint uppercase">{t("Grafito")}</p>
      <h1 className="mt-2 font-serif text-3xl break-words">{title}</h1>
      <div className="mt-5 space-y-3">{children}</div>
    </AuthShell>
  );
}

/** Asks the first time; after that it goes on. */
export function Departure({ to, state, nonce }: { to: string; state: string; nonce: string }) {
  const [there, setThere] = useState<There | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const asked = useRef(false);

  const go = async () => {
    setBusy(true);
    setError("");
    const result = await travel({ data: { to, state, nonce } }).catch(() => null);
    if (result?.ok) window.location.replace(result.url);
    else {
      setError(result?.error ?? "No se pudo entrar.");
      setBusy(false);
    }
  };
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void travelTo({ data: { to } })
      .then((found) => {
        if (!found.ok) return setError(found.error);
        setThere(found);
        if (found.agreed) void go();
      })
      .catch(() => setError("No se pudo entrar."));
    // Once: `go` only reads what the address said.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [to]);

  if (!there || (there.agreed && !error))
    return (
      <Page title={t("Otra instancia")}>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {t(error)}
          </p>
        ) : (
          <p className="text-sm text-muted">{t("Cargando…")}</p>
        )}
        {error ? (
          <a href="/" className={PLAIN}>
            {t("Ir a Grafito")}
          </a>
        ) : null}
      </Page>
    );
  return (
    <Page title={t("Entrar en {0}", { 0: there.name })}>
      <p className="text-sm break-all text-muted">{there.url}</p>
      <p className="text-sm">
        {t(
          "Sabrá tu nombre, «{0}», de qué instancia vienes y si usas el segundo factor. Ni tu correo ni tu contraseña.",
          { 0: there.as },
        )}
      </p>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {t(error)}
        </p>
      ) : null}
      <button type="button" disabled={busy} onClick={() => void go()} className={PRIMARY}>
        {busy ? t("Entrando…") : t("Continuar")}
      </button>
      <a href="/" className={PLAIN}>
        {t("Cancelar")}
      </a>
    </Page>
  );
}

export function Arrival() {
  const [state, setState] = useState<{ error?: string; waiting?: string }>({});
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    const brought = new URLSearchParams(window.location.hash.slice(1));
    // Out of the address and of the history before anything else.
    window.history.replaceState(null, "", window.location.pathname);
    void comeIn(brought.get("id_token") ?? "", brought.get("state") ?? "")
      .catch(() => ({ ok: false as const, error: "No se pudo entrar." }))
      .then((result) => {
        if (!result.ok) setState({ error: result.error });
        else if (result.waiting !== null) setState({ waiting: result.waiting });
        else window.location.replace("/");
      });
  }, []);
  return (
    <Page title={state.waiting === undefined ? t("Entrar") : t("Falta la aprobación")}>
      {state.waiting !== undefined ? (
        <p className="text-sm">
          {t(
            "Quien administra esta instancia tiene que aprobar tu entrada. Cuando lo haga, vuelve a entrar desde aquí.",
          )}
        </p>
      ) : state.error ? (
        <p role="alert" className="text-sm text-danger">
          {t(state.error)}
        </p>
      ) : (
        <p className="text-sm text-muted">{t("Entrando…")}</p>
      )}
      {state.waiting !== undefined || state.error ? (
        <a href="/login" className={PLAIN}>
          {t("Volver")}
        </a>
      ) : null}
    </Page>
  );
}
