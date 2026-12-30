import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  changePassword,
  signInDetailed,
  signInWithPassword as passwordSignIn,
} from "@/lib/auth/password";
import { completeSignIn } from "@/lib/auth/two-factor";
import {
  ldapSignIn,
  providerErrorMessage,
  signInFromHome,
  signInWithProvider,
} from "@/lib/auth/external";
import { guestHomes } from "@/server/visits.functions";
import { AuthShell } from "./AuthShell";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { authMethods } from "@/server/auth.functions";
import { TextField } from "@/components/ui/TextField";
import { clearHeldAdmin, heldAdminId, rememberAdmin } from "@/app/vault-hold";
import { clearAccountProfile, setAccountProfile } from "@/app/account-profile";
import { clearPermissions, setPermissions } from "@/app/permissions";
import { STRONG_PASSWORD, emailForUsername } from "@/server/platform";
import {
  accessState,
  createInitialAdmin,
  markPasswordChanged,
  sessionProfile,
} from "@/server/admin.functions";
import { getLocale, setLocale, t } from "@/app/i18n";
import { followAppearance } from "@/app/theme";
import { FIRST_START, type StartId } from "@/domain/modules/starts";
import type { StartOffer } from "@/server/first-modules";

type Install = {
  installed: boolean;
  loginName: string;
  mustChangePassword: boolean;
  starts?: StartOffer[];
};
type Account = {
  userId: string;
  isAdmin: boolean;
  canAdmin: boolean;
  mustChangePassword: boolean;
  loginName: string;
};

async function signInWithPassword(email: string, password: string): Promise<void> {
  if (!(await passwordSignIn(email, password))) throw new Error("rejected");
}

/** Reason temporary-email-password sign-in failed; see server/temp-access.ts. */
const TEMP_ACCESS_ERRORS: Record<string, string> = {
  TEMP_ACCESS_EXPIRED:
    "Tu contraseña temporal venció. Pide al administrador que te envíe un acceso nuevo.",
  TEMP_ACCESS_USED:
    "Esa contraseña temporal ya se usó. Pide al administrador que te envíe un acceso nuevo.",
};

export function AccessGate({ children }: { children: ReactNode }) {
  const { user, isPending } = useCurrentUserState();
  const [install, setInstall] = useState<Install | null>(null);
  const [installError, setInstallError] = useState("");
  const [account, setAccount] = useState<Account | null>(null);
  const [usedPassword, setUsedPassword] = useState("");
  const userId = user?.id;

  const refreshInstall = () =>
    accessState()
      .then((next) => {
        setInstall(next);
        setInstallError("");
      })
      .catch(() => setInstallError(t("No se pudo leer si el sistema ya está configurado.")));

  useEffect(() => {
    void refreshInstall();
  }, []);

  useEffect(() => {
    if (isPending || userId) return;
    clearHeldAdmin();
    clearAccountProfile();
    clearPermissions();
    setAccount(null);
  }, [isPending, userId]);

  useEffect(() => {
    if (!userId) return;
    const held = heldAdminId();
    if (
      held &&
      held !== userId &&
      account?.isAdmin &&
      !account.mustChangePassword &&
      account.userId === held
    ) {
      return;
    }
    let cancelled = false;
    void sessionProfile()
      .then((next) => {
        if (cancelled) return;
        setPermissions(next);
        // Language selected in another session follows the user.
        if (next.locale && next.locale !== getLocale()) setLocale(next.locale);
        followAppearance(userId, next);
        if (!next.isAdmin) {
          if (held && held !== userId && account?.userId === held) return;
          clearHeldAdmin();
          setAccountProfile({
            userId,
            displayName: next.displayName || t("Cuenta"),
            contactEmail: next.contactEmail,
            loginName: next.loginName,
            isAdmin: false,
            canAdmin: next.canAdmin,
          });
          setAccount({
            userId,
            isAdmin: false,
            canAdmin: next.canAdmin,
            // Temporary-password sign-in requires choosing a new password first.
            mustChangePassword: next.mustChangePassword,
            loginName: next.loginName,
          });
          return;
        }
        if (next.mustChangePassword) clearHeldAdmin();
        else rememberAdmin(userId);
        setAccountProfile({
          userId,
          displayName: next.displayName,
          contactEmail: next.contactEmail,
          loginName: next.loginName || "admin",
          isAdmin: true,
          canAdmin: true,
        });
        setAccount({
          userId,
          isAdmin: true,
          canAdmin: true,
          mustChangePassword: next.mustChangePassword,
          loginName: next.loginName || "admin",
        });
      })
      .catch(() => {
        if (cancelled || heldAdminId()) return;
        setAccount({
          userId,
          isAdmin: false,
          canAdmin: false,
          mustChangePassword: false,
          loginName: "",
        });
      });
    return () => {
      cancelled = true;
    };
    // account is read only to ignore a gate-identity flicker; re-running on it would refetch forever.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  if (installError) {
    return (
      <AuthShell>
        <p className="text-sm text-danger">{t(installError)}</p>
      </AuthShell>
    );
  }

  const live = user && account && account.userId === user.id ? account : null;
  const heldVault =
    account?.isAdmin &&
    !account.mustChangePassword &&
    heldAdminId() === account.userId &&
    user != null &&
    user.id !== account.userId;

  if (live && !live.mustChangePassword) {
    return <>{children}</>;
  }

  if (heldVault) {
    return <>{children}</>;
  }

  if (live?.mustChangePassword) {
    return (
      <ChangePassword
        loginName={live.loginName}
        userId={live.userId}
        isAdmin={live.isAdmin}
        currentDefault={usedPassword}
        onChanged={() => {
          if (live.isAdmin) rememberAdmin(live.userId);
          setAccount({ ...live, mustChangePassword: false });
        }}
      />
    );
  }

  if (!install || isPending || (user && !account)) {
    return (
      <AuthShell>
        <p className="text-sm text-muted">{t("Cargando…")}</p>
      </AuthShell>
    );
  }

  if (!install.installed) {
    return (
      <SetupForm
        starts={install.starts ?? []}
        onSignedIn={setUsedPassword}
        onInstalled={() => void refreshInstall()}
      />
    );
  }

  return <LoginForm onSignedIn={setUsedPassword} />;
}

function SetupForm({
  starts,
  onSignedIn,
  onInstalled,
}: {
  /** What it may start with; none when it already had accounts. */
  starts: StartOffer[];
  onSignedIn: (password: string) => void;
  onInstalled: () => void;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [setupCode, setSetupCode] = useState("");
  const [start, setStart] = useState<StartId>(FIRST_START);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const created = await createInitialAdmin({ data: { username, password, setupCode, start } });
      if (!created.ok) {
        setError(created.error);
        onInstalled();
        return;
      }
      await signInWithPassword(created.email, password);
      onSignedIn(password);
      onInstalled();
    } catch {
      setError(t("La cuenta quedó creada, pero no se pudo entrar. Vuelve a intentarlo."));
      onInstalled();
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell>
      <p className="text-xs font-medium tracking-widest text-faint uppercase">{t("Grafito")}</p>
      <h1 className="mt-2 font-serif text-3xl">{t("Primera vez")}</h1>
      <form onSubmit={submit} className="mt-5 space-y-3">
        <TextField
          label={t("Código de instalación")}
          value={setupCode}
          onChange={setSetupCode}
          autoComplete="off"
          autoFocus
        />
        <TextField
          label={t("Usuario")}
          value={username}
          onChange={setUsername}
          autoComplete="off"
        />
        <TextField
          label={t("Contraseña")}
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
          secret
        />
        {starts.length ? (
          <fieldset data-ui="setup-start">
            <legend className="mb-1 text-sm text-muted">{t("Empezar con")}</legend>
            {starts.map(({ id, name, modules }) => (
              <label
                key={id}
                className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md px-2 py-2.5 text-sm hover:bg-elevated"
              >
                <input
                  type="radio"
                  name="start"
                  className="mt-1"
                  checked={start === id}
                  onChange={() => setStart(id)}
                />
                <span>
                  {t(name)}
                  <span className="block text-xs text-muted">
                    {id === "nucleo"
                      ? t("Carpetas, notas y organizaciones")
                      : id === "completo"
                        ? t("Todas las extensiones")
                        : modules.map((module) => t(module)).join(", ")}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
        ) : null}
        {error ? <p className="text-sm text-danger">{t(error)}</p> : null}
        <button
          type="submit"
          disabled={busy}
          className="h-11 w-full rounded-md bg-accent text-sm font-medium text-accent-fg disabled:opacity-60"
        >
          {busy ? t("Creando…") : t("Crear administrador")}
        </button>
      </form>
    </AuthShell>
  );
}

type Methods = Awaited<ReturnType<typeof authMethods>>;
type Home = Awaited<ReturnType<typeof guestHomes>>[number];

/** The link of a call takes whoever comes from another instance to that call. */
function goingTo() {
  const asked = new URLSearchParams(window.location.search);
  const call = asked.get("open") === "calls" ? asked.get("call") : null;
  return call ? { call } : {};
}

/** More than these are looked for by name. */
const HOMES_SHOWN = 8;

function Homes({
  homes,
  busy,
  onPick,
}: {
  homes: Home[];
  busy: boolean;
  onPick: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const wanted = query.trim().toLowerCase();
  const found = homes.filter((home) => home.name.toLowerCase().includes(wanted));
  return (
    <div data-ui="guest-homes" className="mt-5">
      <p className="flex items-center gap-3 text-xs text-faint before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">
        {t("si tu cuenta es de otra instancia")}
      </p>
      <div className="mt-3 grid gap-2">
        {homes.length > HOMES_SHOWN ? (
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label={t("Buscar tu instancia")}
            placeholder={t("Buscar tu instancia")}
            className="h-11 w-full rounded-md border border-line bg-inset px-3 text-sm"
          />
        ) : null}
        {found.slice(0, HOMES_SHOWN).map((home) => (
          <button
            key={home.id}
            type="button"
            disabled={busy}
            onClick={() => onPick(home.id)}
            className="min-h-11 w-full rounded-md border border-line px-3 text-sm break-words text-fg hover:bg-elevated disabled:opacity-60"
          >
            {home.name}
          </button>
        ))}
      </div>
    </div>
  );
}

function LoginForm({ onSignedIn }: { onSignedIn: (password: string) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [methods, setMethods] = useState<Methods | null>(null);
  const [homes, setHomes] = useState<Home[]>([]);
  const [mode, setMode] = useState<"local" | "ldap">("local");
  /** The password was right and the second factor is missing. */
  const [pending, setPending] = useState<string | null>(null);
  const [code, setCode] = useState("");

  useEffect(() => {
    void authMethods()
      .then(setMethods)
      .catch(() => setMethods(null));
    // Whoever came here to go somewhere else is of here.
    if (window.location.pathname !== "/federation/go")
      void guestHomes()
        .then(setHomes)
        .catch(() => setHomes([]));
    // Better Auth redirects here with ?error= when an external provider fails.
    const code = new URLSearchParams(window.location.search).get("error");
    if (code) setError(providerErrorMessage(code));
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (mode === "ldap") {
        const result = await ldapSignIn(username.trim(), password);
        if (!result.ok) setError(result.error);
        return;
      }
      const email = emailForUsername(username);
      if (!email) {
        setError(t("Ese usuario no es válido."));
        return;
      }
      const result = await signInDetailed(email, password);
      if (!result.ok) {
        // The server rejected the sign-in origin, not the password.
        if (result.code === "Invalid origin") {
          setError(
            t(
              "Grafito no acepta ingresos desde {0}. En el servidor, pon BETTER_AUTH_URL={0} (o añádela a BETTER_AUTH_TRUSTED_ORIGINS) en el .env y reinicia.",
              { 0: window.location.origin },
            ),
          );
          return;
        }
        setError(TEMP_ACCESS_ERRORS[result.code] ?? "Usuario o contraseña incorrectos.");
        return;
      }
      onSignedIn(password);
      if (result.pending !== undefined) setPending(result.pending);
    } catch {
      setError(t("Usuario o contraseña incorrectos."));
    } finally {
      setBusy(false);
    }
  };

  const submitCode = async (event: FormEvent) => {
    event.preventDefault();
    if (pending === null) return;
    setBusy(true);
    setError("");
    try {
      const result = await completeSignIn(pending, code);
      if (result.ok) return;
      setCode("");
      if (["INVALID_CODE", "INVALID_BACKUP_CODE"].includes(result.code))
        return setError(t("El código no es correcto."));
      if (["TOO_MANY_REQUESTS", "ACCOUNT_TEMPORARILY_LOCKED"].includes(result.code))
        return setError(t("Demasiados intentos. Espera un momento."));
      // Ten minutes went by, or too many wrong codes: the password again.
      setPending(null);
      setError(t("El ingreso venció. Entra otra vez."));
    } catch {
      setError(t("No se pudo entrar."));
    } finally {
      setBusy(false);
    }
  };

  if (pending !== null)
    return (
      <AuthShell>
        <p className="text-xs font-medium tracking-widest text-faint uppercase">{t("Grafito")}</p>
        <h1 className="mt-2 font-serif text-3xl">{t("Segundo factor")}</h1>
        <form onSubmit={submitCode} className="mt-5 space-y-3">
          <TextField
            label={t("Código de la app o de recuperación")}
            value={code}
            onChange={setCode}
            autoComplete="one-time-code"
            autoFocus
          />
          {error ? <p className="text-sm text-danger">{t(error)}</p> : null}
          <button
            type="submit"
            disabled={busy}
            className="h-11 w-full rounded-md bg-accent text-sm font-medium text-accent-fg disabled:opacity-60"
          >
            {busy ? t("Entrando…") : t("Entrar")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setPending(null);
              setError("");
            }}
            className="h-11 w-full rounded-md text-sm text-muted hover:bg-elevated"
          >
            {t("Volver")}
          </button>
        </form>
      </AuthShell>
    );

  const external = [
    ...(methods?.oauth ?? []),
    ...(methods?.sso ? [{ id: "sso" as const, label: methods.sso.label }] : []),
  ];

  return (
    <AuthShell>
      <p className="text-xs font-medium tracking-widest text-faint uppercase">{t("Grafito")}</p>
      <h1 className="mt-2 font-serif text-3xl">{t("Entrar")}</h1>
      {methods?.ldap ? (
        <div
          role="tablist"
          aria-label={t("Tipo de cuenta")}
          className="mt-5 grid grid-cols-2 rounded-md border border-line p-0.5 text-sm"
        >
          {(
            [
              ["local", t("Cuenta de Grafito")],
              ["ldap", t("Directorio (LDAP)")],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={mode === id}
              onClick={() => {
                setMode(id);
                setError("");
              }}
              className={`h-9 rounded ${mode === id ? "bg-elevated text-fg" : "text-muted hover:text-fg"}`}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      <form onSubmit={submit} className="mt-5 space-y-3">
        <TextField
          label={mode === "ldap" ? t("Usuario del directorio") : t("Usuario")}
          value={username}
          onChange={setUsername}
          autoComplete="username"
          autoFocus
        />
        <TextField
          label={t("Contraseña")}
          value={password}
          onChange={setPassword}
          autoComplete="current-password"
          secret
        />
        {error ? <p className="text-sm text-danger">{t(error)}</p> : null}
        <button
          type="submit"
          disabled={busy}
          className="h-11 w-full rounded-md bg-accent text-sm font-medium text-accent-fg disabled:opacity-60"
        >
          {busy ? t("Entrando…") : t("Entrar")}
        </button>
      </form>
      {external.length > 0 ? (
        <div className="mt-5">
          <p className="flex items-center gap-3 text-xs text-faint before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">
            {t("o continúa con")}
          </p>
          <div className="mt-3 grid gap-2">
            {external.map((provider) => (
              <button
                key={provider.id}
                type="button"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  setError("");
                  void signInWithProvider(provider.id)
                    .catch(() => t("No se pudo iniciar sesión con ese proveedor."))
                    .then((message) => {
                      if (message) {
                        setError(message);
                        setBusy(false);
                      }
                    });
                }}
                className="h-11 w-full rounded-md border border-line text-sm text-fg hover:bg-elevated disabled:opacity-60"
              >
                {provider.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {homes.length > 0 ? (
        <Homes
          homes={homes}
          busy={busy}
          onPick={(id) => {
            setBusy(true);
            setError("");
            void signInFromHome(id, goingTo())
              .catch(() => t("No se pudo iniciar sesión con esa instancia."))
              .then((message) => {
                if (!message) return;
                setError(message);
                setBusy(false);
              });
          }}
        />
      ) : null}
    </AuthShell>
  );
}

function ChangePassword({
  loginName,
  userId,
  isAdmin,
  currentDefault,
  onChanged,
}: {
  loginName: string;
  userId: string;
  isAdmin: boolean;
  currentDefault: string;
  onChanged: () => void;
}) {
  const [currentPassword, setCurrentPassword] = useState(currentDefault);
  const [nextPassword, setNextPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (nextPassword.length < STRONG_PASSWORD) {
      setError(t("La nueva contraseña necesita al menos {0} caracteres.", { 0: STRONG_PASSWORD }));
      return;
    }
    if (nextPassword === currentPassword) {
      setError(t("Tiene que ser distinta de la contraseña inicial."));
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (!(await changePassword(currentPassword, nextPassword))) {
        setError(t("No se cambió. Revisa la contraseña actual."));
        return;
      }
      const marked = await markPasswordChanged();
      if (!marked.ok) {
        setError(t("La clave cambió, pero no se pudo cerrar el primer ingreso."));
        return;
      }
      if (isAdmin) rememberAdmin(userId);
      onChanged();
    } catch {
      setError(t("No se pudo cambiar la contraseña."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell>
      <p className="text-xs font-medium tracking-widest text-faint uppercase">{loginName}</p>
      <h1 className="mt-2 font-serif text-3xl">{t("Cambia la contraseña")}</h1>
      <form onSubmit={submit} className="mt-5 space-y-3">
        <TextField
          label={t("Contraseña actual")}
          value={currentPassword}
          onChange={setCurrentPassword}
          autoComplete="current-password"
          secret
        />
        <TextField
          label={t("Nueva contraseña")}
          value={nextPassword}
          onChange={setNextPassword}
          autoComplete="new-password"
          secret
          autoFocus
          title={t("Al menos 8 caracteres, distinta de la actual")}
        />
        {error ? <p className="text-sm text-danger">{t(error)}</p> : null}
        <button
          type="submit"
          disabled={busy}
          className="h-11 w-full rounded-md bg-accent text-sm font-medium text-accent-fg disabled:opacity-60"
        >
          {busy ? t("Guardando…") : t("Guardar y entrar")}
        </button>
      </form>
    </AuthShell>
  );
}
