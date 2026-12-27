import { useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { comeIn, signInFromHome } from "@/lib/auth/external";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { openFromOutside, openOffered, travel, travelTo } from "@/server/visits.functions";
import type { Going, Opens } from "@/server/federation/visits";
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

const GONE =
  "Eso ya no está compartido contigo. También puede ser que aquí no tengas permiso para usarlo.";
const pathOf = (going: Opens) =>
  "conversation" in going
    ? `/chat?${new URLSearchParams(going)}`
    : "call" in going
      ? `/calls?${new URLSearchParams(going)}`
      : "calendar" in going
        ? `/calendar${going.day ? `?${new URLSearchParams({ view: "week", date: going.day })}` : ""}`
        : `/shared/${encodeURIComponent(going.share)}${going.doc ? `?${new URLSearchParams({ doc: going.doc })}` : ""}`;

/** What is going on, or why it stopped. */
function Progress({ title, error, back = "/" }: { title: string; error: string; back?: string }) {
  return (
    <Page title={title}>
      {error ? (
        <>
          <p role="alert" className="text-sm text-danger">
            {t(error)}
          </p>
          <a href={back} className={PLAIN}>
            {t("Ir a Grafito")}
          </a>
        </>
      ) : (
        <p className="text-sm text-muted">{t("Abriendo…")}</p>
      )}
    </Page>
  );
}

/** From here to something shared at another instance. */
export function Leaving({ instance, offer }: { instance: string; offer: string }) {
  const [error, setError] = useState("");
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void openFromOutside({ data: { instance, offer } })
      .then((result) => {
        if (result.ok) window.location.replace(result.url);
        else setError(result.error);
      })
      .catch(() => setError("No se pudo abrir."));
  }, [instance, offer]);
  return <Progress title={t("Abrir en otra instancia")} error={error} />;
}

/**
 * Somebody comes from their instance to what was shared with them. Whoever is in already and has
 * it goes straight to it; the rest sign in with their instance and come back to it.
 */
export function Opening({ home, going }: { home: string; going: Going }) {
  const { user, isPending } = useCurrentUserState();
  const [error, setError] = useState("");
  /** Who is in, with an account of here that would be left. */
  const [as, setAs] = useState<string | null>(null);
  const asked = useRef(false);
  const go = async () => {
    setAs(null);
    const failed = await signInFromHome(home, going).catch(() => "No se pudo abrir.");
    if (failed) setError(failed);
  };
  const userId = user?.id;
  useEffect(() => {
    if (isPending || asked.current) return;
    asked.current = true;
    if (!userId) return void go();
    void openOffered({ data: going })
      .then((found) => {
        if (found.open) window.location.replace(pathOf(found.open));
        else if (found.guest) void go();
        else setAs(found.as);
      })
      // The session was over.
      .catch(() => go());
    // It runs once: `go` is of the same render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPending, userId]);
  if (as === null) return <Progress title={t("Abrir lo compartido")} error={error} back="/login" />;
  return (
    <Page title={t("Abrir lo compartido")}>
      <p className="text-sm">
        {t(
          "Ahora estás aquí como «{0}». Se compartió con tu cuenta de la otra instancia: para abrirlo, sales de esta y entras con aquella.",
          { 0: as },
        )}
      </p>
      <button type="button" onClick={() => void go()} className={PRIMARY}>
        {t("Continuar")}
      </button>
      <a href="/" className={PLAIN}>
        {t("Cancelar")}
      </a>
    </Page>
  );
}

export function Arrival() {
  const [state, setState] = useState<{ error?: string; waiting?: string; inside?: boolean }>({});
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
        else if (result.open === null) setState({ error: GONE, inside: true });
        else window.location.replace(result.open ? pathOf(result.open) : "/");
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
        <a href={state.inside ? "/" : "/login"} className={PLAIN}>
          {state.inside ? t("Ir a Grafito") : t("Volver")}
        </a>
      ) : null}
    </Page>
  );
}
