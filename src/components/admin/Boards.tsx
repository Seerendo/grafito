import { copyText } from "@/lib/clipboard";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { usePaged, type PageAsk } from "@/app/paged";
import { Pager } from "@/components/ui/Pager";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import { TextAction } from "@/components/ui/TextAction";
import { Modal } from "@/components/ui/Modal";
import { UsageMeter } from "@/components/ui/UsageMeter";
import { DirectoryDialog } from "./DirectoryDialog";
import type { adminState, adminUsers, systemLogs, systemSnapshot } from "@/server/admin.functions";
import {
  adminUsers as loadUsers,
  createRole,
  createVaultUser,
  deleteRole,
  deleteVaultUser,
  removeSecondFactor,
  resendVaultAccess,
  renameRole,
  setRolePermission,
  systemLogs as loadLogs,
  systemSnapshot as loadSnapshot,
  updateVaultUser,
} from "@/server/admin.functions";
import { indexStatus, reindexContent } from "@/server/index.functions";
import { graphCheckProjects, graphStatus, rebuildGraph } from "@/server/graph.functions";
import { intl, t } from "@/app/i18n";
import {
  GUEST_LIMIT,
  GUEST_PERMISSIONS,
  GUEST_SOURCE,
  isGuestRole,
} from "@/domain/federation/guests";

export type AdminView = Extract<Awaited<ReturnType<typeof adminState>>, { isAdmin: true }>;

type Account = Extract<Awaited<ReturnType<typeof adminUsers>>, { ok: true }>["people"][number];

const loadPage = (ask: PageAsk) => loadUsers({ data: ask });

function can(view: AdminView, key: string) {
  return view.owner || view.actorPermissions.includes(key);
}

export function UsersBoard({ view, reload: reloadView }: { view: AdminView; reload: () => void }) {
  const [open, setOpen] = useState<"new" | "directory" | Account | null>(null);
  const [error, setError] = useState("");
  const list = usePaged(loadPage);
  const [confirming, setConfirming] = useState<string | null>(null);
  // Outcome of the latest access invitation, via email or a manually delivered link.
  const [sent, setSent] = useState<{ name: string; access: AccessOutcome } | null>(null);
  // One's own name or role may be what changed.
  const reload = () => {
    void list.reload();
    reloadView();
  };
  if (!can(view, "users.create") && !can(view, "users.update") && !can(view, "users.delete")) {
    return <p className="text-sm text-muted">{t("Este rol no administra usuarios.")}</p>;
  }
  // Only the roles the server would let one give (src/server/admin-ceiling.ts).
  // The people of another instance have the role of it, and nobody else (guests.ts).
  const roles = view.roles.filter((role) => role.within && !isGuestRole(role.id));
  // For somebody new: Miembro or, out of one's reach, the role that allows the least.
  const newRole =
    roles.find((role) => role.id === "miembro") ??
    [...roles].sort((a, b) => a.permissions.length - b.permissions.length)[0];
  const canCreate = can(view, "users.create") && roles.length > 0;
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <SearchField
          value={list.query}
          onChange={list.setQuery}
          placeholder={t("Buscar usuario")}
        />
        {canCreate ? (
          <button
            type="button"
            onClick={() => {
              setError("");
              setOpen("new");
            }}
            className="h-11 shrink-0 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg"
          >
            {t("Nuevo usuario")}
          </button>
        ) : null}
        {canCreate && view.directory ? (
          <button
            type="button"
            onClick={() => {
              setError("");
              setOpen("directory");
            }}
            className="h-11 shrink-0 rounded-md border border-line px-4 text-sm text-fg hover:bg-elevated"
          >
            {t("Desde el directorio")}
          </button>
        ) : null}
      </div>
      {error ? <p className="text-sm text-danger">{t(error)}</p> : null}
      {sent ? (
        <AccessNotice name={sent.name} access={sent.access} onClose={() => setSent(null)} />
      ) : null}
      {list.failed ? (
        <p className="text-sm text-danger">{t("No se pudo leer la administración.")}</p>
      ) : !list.data ? (
        <p className="text-sm text-muted">{t("Cargando…")}</p>
      ) : list.data.people.length === 0 ? (
        <p className="text-sm text-muted">{t("Ningún usuario coincide.")}</p>
      ) : null}
      <ul className="overflow-hidden rounded-lg border border-line bg-surface empty:hidden">
        {list.data?.people.map((person) => (
          <li
            key={person.id}
            className="flex items-center gap-2 border-b border-line last:border-b-0"
          >
            {can(view, "users.update") && person.within && person.source !== GUEST_SOURCE ? (
              <button
                type="button"
                onClick={() => {
                  setError("");
                  setOpen(person);
                }}
                className="flex min-w-0 flex-1 flex-col gap-0.5 px-4 py-3 text-left text-sm hover:bg-elevated"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate">{person.name}</span>
                  <SourceTag source={person.source} />
                </span>
                <SignIns first={person.firstLoginAt} last={person.lastSeenAt} />
                <AccessState access={person.access} />
              </button>
            ) : (
              <div className="flex min-w-0 flex-1 flex-col gap-0.5 px-4 py-3 text-sm">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate">{person.name}</span>
                  <SourceTag source={person.source} />
                </span>
                <SignIns first={person.firstLoginAt} last={person.lastSeenAt} />
                <AccessState access={person.access} />
              </div>
            )}
            {can(view, "users.delete") && person.within && !person.owner ? (
              confirming === person.id ? (
                <span className="mr-4 flex shrink-0 items-center gap-3 text-sm">
                  <span className="text-muted">{t("¿Eliminar?")}</span>
                  <TextAction
                    tone="danger"
                    onClick={() => {
                      setError("");
                      setConfirming(null);
                      void deleteVaultUser({ data: { userId: person.id } }).then((result) => {
                        if (!result.ok) setError(result.error);
                        else reload();
                      });
                    }}
                  >
                    {t("Sí")}
                  </TextAction>
                  <TextAction onClick={() => setConfirming(null)}>{t("No")}</TextAction>
                </span>
              ) : (
                <TextAction tone="danger" className="mr-4" onClick={() => setConfirming(person.id)}>
                  {t("Eliminar")}
                </TextAction>
              )
            ) : null}
          </li>
        ))}
      </ul>
      <Pager page={list.page} more={Boolean(list.data?.more)} onPage={list.setPage} />
      {open === "new" ? (
        <UserForm
          roles={roles}
          newRole={newRole?.id ?? ""}
          title={t("Nuevo usuario")}
          onClose={() => setOpen(null)}
          onSubmit={async (values) => {
            const result = await createVaultUser({
              data: {
                name: values.name,
                username: values.username,
                email: values.email,
                roleId: values.roleId,
              },
            });
            if (!result.ok) return result.error;
            setOpen(null);
            setSent({ name: values.name, access: result.access });
            reload();
            return "";
          }}
        />
      ) : null}
      {open === "directory" ? (
        <DirectoryDialog
          roles={roles}
          newRole={newRole?.id ?? ""}
          onClose={() => setOpen(null)}
          onAdded={reload}
        />
      ) : null}
      {open && open !== "new" && open !== "directory" ? (
        <UserForm
          roles={roles}
          newRole={newRole?.id ?? ""}
          title={t("Actualizar usuario")}
          person={open}
          onClose={() => setOpen(null)}
          onSubmit={async (values) => {
            const result = await updateVaultUser({
              data: {
                userId: open.id,
                name: values.name,
                roleId: values.roleId,
                email: values.email,
              },
            });
            if (!result.ok) return result.error;
            // Opened again at once, it shows what was saved and not what there was.
            await list.reload();
            setOpen(null);
            reload();
            return "";
          }}
          onResend={async () => {
            const result = await resendVaultAccess({ data: { userId: open.id } });
            if (!result.ok) return result.error;
            setOpen(null);
            setSent({ name: open.name, access: result.access });
            reload();
            return "";
          }}
          onRemoveSecondFactor={async () => {
            const result = await removeSecondFactor({ data: { userId: open.id } });
            if (!result.ok) return result.error;
            setOpen(null);
            reload();
            return "";
          }}
        />
      ) : null}
    </div>
  );
}

const SOURCE_LABEL: Record<string, string> = {
  ldap: "LDAP",
  google: "Google",
  github: "GitHub",
  microsoft: "Microsoft",
  sso: "SSO",
  federation: "Otra instancia",
};

/** External provider that provisioned an account. */
type AccessOutcome =
  | { mailed: true; expiresAt: number }
  | { mailed: false; link: string; expiresAt: number; reason: string };

function formatWhen(ms: number) {
  return new Intl.DateTimeFormat(intl(), { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(ms),
  );
}

/** User's temporary email-access status. */
function AccessState({ access }: { access: Account["access"] }) {
  if (!access) return null;
  const text =
    access.state === "pending"
      ? t("Acceso enviado: vence {0}", { 0: formatWhen(access.expiresAt) })
      : access.state === "used"
        ? t("Entró con la contraseña temporal; aún no la cambió")
        : t("El acceso venció: reenvíalo");
  return (
    <span className={`text-xs ${access.state === "expired" ? "text-danger" : "text-accent"}`}>
      {text}
    </span>
  );
}

/**
 * After account creation or resending access, show email delivery status or the one-time link
 * for manual delivery.
 */
function AccessNotice({
  name,
  access,
  onClose,
}: {
  name: string;
  access: AccessOutcome;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-2 rounded-lg border border-line bg-surface p-4 text-sm">
      {access.mailed ? (
        <p>
          {t("Se envió el acceso a {0}. Vence {1}.", { 0: name, 1: formatWhen(access.expiresAt) })}
        </p>
      ) : (
        <>
          <p className="text-danger">{t("No se envió el correo: {0}", { 0: t(access.reason) })}</p>
          <p className="text-muted">
            {t("Entrega este enlace a {0} por otro medio. Se abre una sola vez y vence {1}.", {
              0: name,
              1: formatWhen(access.expiresAt),
            })}
          </p>
          <div className="flex items-center gap-2">
            <input
              readOnly
              value={access.link}
              onFocus={(event) => event.currentTarget.select()}
              className="h-10 min-w-0 flex-1 rounded-md border border-line bg-inset px-3 text-xs"
            />
            <button
              type="button"
              onClick={() => {
                void copyText(access.link).then(() => setCopied(true));
              }}
              className="h-10 shrink-0 rounded-md border border-line px-3 text-sm hover:bg-elevated"
            >
              {copied ? t("Copiado") : t("Copiar")}
            </button>
          </div>
        </>
      )}
      <TextAction onClick={onClose}>{t("Cerrar")}</TextAction>
    </div>
  );
}

/** First sign-in and latest connection timestamps. */
function SignIns({ first, last }: { first: number | null; last: number | null }) {
  const when = (ms: number) =>
    new Intl.DateTimeFormat(intl(), { dateStyle: "medium", timeStyle: "short" }).format(
      new Date(ms),
    );
  if (!first && !last)
    return <span className="text-xs text-faint">{t("Todavía no ha ingresado")}</span>;
  return (
    <span className="flex flex-wrap gap-x-4 text-xs text-faint">
      {first ? <span>{t("Primer ingreso: {0}", { 0: when(first) })}</span> : null}
      {last ? <span>{t("Última conexión: {0}", { 0: when(last) })}</span> : null}
    </span>
  );
}

function SourceTag({ source }: { source: string }) {
  const label = SOURCE_LABEL[source];
  if (!label) return null;
  return (
    <span className="shrink-0 rounded border border-line px-1.5 text-[11px] leading-5 text-faint">
      {t(label)}
    </span>
  );
}

function UserForm({
  roles,
  newRole,
  title,
  person,
  onClose,
  onSubmit,
  onResend,
  onRemoveSecondFactor,
}: {
  roles: AdminView["roles"];
  /** The role proposed for somebody without one. */
  newRole: string;
  title: string;
  person?: Account;
  onClose: () => void;
  onSubmit: (values: {
    name: string;
    username: string;
    email: string;
    roleId: string;
  }) => Promise<string>;
  /** Resend access email when editing a local account. */
  onResend?: () => Promise<string>;
  /** For whoever lost the app and the recovery codes. */
  onRemoveSecondFactor?: () => Promise<string>;
}) {
  const [name, setName] = useState(person?.name ?? "");
  const [username, setUsername] = useState(person?.loginName ?? "");
  const [email, setEmail] = useState(person?.email ?? "");
  const [roleId, setRoleId] = useState(person?.owner ? "admin" : person?.roleId || newRole);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // The directory owns the name and email of LDAP accounts.
  const fromLdap = person?.source === "ldap";
  return (
    <Modal title={title} onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          setError("");
          void onSubmit({ name, username, email, roleId })
            .catch(() => "No se pudo completar.")
            .then((message) => {
              setBusy(false);
              if (message) setError(message);
            });
        }}
      >
        {person ? (
          <div className="space-y-1">
            <span className="flex items-center gap-2 text-sm">
              <span className="text-muted">{t("Origen")}</span>
              {SOURCE_LABEL[person.source] ? (
                <SourceTag source={person.source} />
              ) : (
                <span>{t("Local")}</span>
              )}
            </span>
            <SignIns first={person.firstLoginAt} last={person.lastSeenAt} />
            <AccessState access={person.access} />
          </div>
        ) : null}
        <label className="block text-sm">
          <span className="text-muted">{t("Nombre")}</span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            readOnly={fromLdap}
            className="mt-1 h-11 w-full rounded-md border border-line bg-inset px-3 read-only:text-muted"
          />
        </label>
        <label className="block text-sm">
          <span className="text-muted">{t("Usuario")}</span>
          <input
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            required
            disabled={Boolean(person)}
            autoComplete="off"
            className="mt-1 h-11 w-full rounded-md border border-line bg-inset px-3 disabled:opacity-60"
          />
        </label>
        <label className="block text-sm">
          <span className="text-muted">{t("Correo")}</span>
          <input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required={!person}
            // LDAP, OAuth and SSO supply the email address.
            readOnly={Boolean(person && person.source !== "local")}
            autoComplete="off"
            className="mt-1 h-11 w-full rounded-md border border-line bg-inset px-3 read-only:text-muted"
          />
        </label>
        <label className="block text-sm">
          <span className="text-muted">{t("Rol")}</span>
          {person?.owner ? (
            <p
              className="mt-1 flex h-11 items-center rounded-md border border-line bg-inset px-3 text-muted"
              title={t("El administrador inicial siempre es Administrador")}
            >
              {t("Administrador")}
            </p>
          ) : (
            <Select value={roleId} onChange={setRoleId} className="mt-1">
              {roles.map((role) => (
                <option key={role.id} value={role.id}>
                  {t(role.name)}
                </option>
              ))}
            </Select>
          )}
        </label>
        {error ? <p className="text-sm text-danger">{t(error)}</p> : null}
        <div className="flex gap-2">
          <button
            type="submit"
            disabled={busy}
            className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50"
          >
            {busy ? t("Guardando…") : t("Guardar")}
          </button>
          {onResend && person && !person.owner && person.source === "local" ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                setError("");
                void onResend()
                  .catch(() => "No se pudo completar.")
                  .then((message) => {
                    setBusy(false);
                    if (message) setError(message);
                  });
              }}
              className="h-11 rounded-md border border-line px-4 text-sm text-fg hover:bg-elevated disabled:opacity-50"
            >
              {t("Reenviar acceso")}
            </button>
          ) : null}
          {onRemoveSecondFactor && person?.secondFactor && !person.owner ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                setError("");
                void onRemoveSecondFactor()
                  .catch(() => "No se pudo completar.")
                  .then((message) => {
                    setBusy(false);
                    if (message) setError(message);
                  });
              }}
              className="h-11 rounded-md border border-line px-4 text-sm text-fg hover:bg-elevated disabled:opacity-50"
            >
              {t("Quitar segundo factor")}
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            className="h-11 rounded-md px-4 text-sm text-muted hover:bg-elevated"
          >
            {t("Cancelar")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function RolesBoard({
  view,
  reload,
  roleId,
  onOpen,
  beside,
}: {
  view: AdminView;
  reload: () => void;
  roleId: string | null;
  onOpen: (id: string | null) => void;
  /** Beside the title, where its button goes. */
  beside: HTMLElement | null;
}) {
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const role = view.roles.find((item) => item.id === roleId) ?? null;
  if (!can(view, "roles.manage"))
    return <p className="text-sm text-muted">{t("Este rol no administra permisos.")}</p>;
  if (role) {
    return (
      <RoleGrid
        role={role}
        permissions={view.permissions}
        canGive={(key) => can(view, key)}
        onBack={() => onOpen(null)}
        reload={reload}
      />
    );
  }
  return (
    <div className="space-y-4">
      {creating ? (
        <form
          className="flex flex-wrap gap-2 rounded-lg border border-line bg-surface p-3"
          onSubmit={(event) => {
            event.preventDefault();
            setError("");
            void createRole({ data: { name } }).then((result) => {
              if (!result.ok) setError(result.error);
              else {
                setName("");
                setCreating(false);
                reload();
              }
            });
          }}
        >
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-label={t("Nombre del rol")}
            placeholder={t("Nombre del rol")}
            autoFocus
            required
            className="h-11 min-w-0 flex-1 rounded-md border border-line bg-inset px-3 text-sm"
          />
          <button
            type="submit"
            className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg"
          >
            {t("Crear")}
          </button>
          <button
            type="button"
            onClick={() => {
              setName("");
              setCreating(false);
            }}
            className="h-11 rounded-md px-4 text-sm text-muted hover:bg-elevated"
          >
            {t("Cancelar")}
          </button>
        </form>
      ) : beside ? (
        createPortal(
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg"
          >
            {t("Nuevo rol")}
          </button>,
          beside,
        )
      ) : null}
      {error ? <p className="text-sm text-danger">{t(error)}</p> : null}
      <ul className="overflow-hidden rounded-lg border border-line bg-surface">
        {view.roles.map((item) => (
          <li
            key={item.id}
            className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3 last:border-b-0"
          >
            <button
              type="button"
              onClick={() => onOpen(item.id)}
              className="min-w-0 flex-1 text-left"
            >
              <span className="block text-sm">{t(item.name)}</span>
              <span className="block text-xs text-muted">
                {item.fixed ? t("Predeterminado") : t("Creado aquí")} · {item.permissions.length}{" "}
                {t("permisos")}
              </span>
            </button>
            {item.fixed || !item.within ? null : renaming === item.id ? (
              <form
                className="flex gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const next = draft.trim();
                  if (!next || next === item.name) {
                    setRenaming(null);
                    return;
                  }
                  setError("");
                  void renameRole({ data: { id: item.id, name: next } }).then((result) => {
                    if (!result.ok) setError(result.error);
                    else {
                      setRenaming(null);
                      reload();
                    }
                  });
                }}
              >
                <input
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  className="h-11 w-36 rounded-md border border-line bg-inset px-2 text-sm"
                />
                <button type="submit" className="h-11 rounded-md px-3 text-sm text-accent">
                  {t("Guardar")}
                </button>
              </form>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setDraft(item.name);
                    setRenaming(item.id);
                  }}
                  className="h-11 rounded-md px-3 text-sm text-muted hover:bg-elevated hover:text-fg"
                >
                  {t("Renombrar")}
                </button>
                <TextAction
                  tone="danger"
                  className="px-3"
                  onClick={() => {
                    setError("");
                    void deleteRole({ data: { id: item.id } }).then((result) => {
                      if (!result.ok) setError(result.error);
                      else reload();
                    });
                  }}
                >
                  {t("Eliminar")}
                </TextAction>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function RoleGrid({
  role,
  permissions,
  canGive,
  onBack,
  reload,
}: {
  role: AdminView["roles"][number];
  permissions: AdminView["permissions"];
  /** One gives only the permissions one has. */
  canGive: (key: string) => boolean;
  onBack: () => void;
  reload: () => void;
}) {
  const [error, setError] = useState("");
  const areas = useMemo(() => {
    const order: string[] = [];
    const groups = new Map<string, AdminView["permissions"]>();
    for (const permission of permissions) {
      const list = groups.get(permission.area) ?? [];
      if (list.length === 0) order.push(permission.area);
      list.push(permission);
      groups.set(permission.area, list);
    }
    return order.map((area) => ({ area, items: groups.get(area) ?? [] }));
  }, [permissions]);
  return (
    <div>
      <button type="button" onClick={onBack} className="mb-4 text-sm text-accent">
        {t("Roles")}
      </button>
      {role.within ? null : (
        <p className="mb-4 text-sm text-muted">{t("Ese rol tiene permisos que tú no tienes.")}</p>
      )}
      {error ? <p className="mb-4 text-sm text-danger">{t(error)}</p> : null}
      <div className="space-y-5">
        {areas.map((group) => (
          <section key={group.area}>
            <h3 className="text-xs font-medium tracking-widest text-faint uppercase">
              {t(group.area)}
            </h3>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {group.items.map((permission) => {
                const on = role.locked || role.permissions.includes(permission.key);
                const guests = isGuestRole(role.id) && !GUEST_PERMISSIONS.includes(permission.key);
                const lacking = !canGive(permission.key);
                return (
                  <button
                    key={permission.key}
                    type="button"
                    aria-pressed={on}
                    disabled={role.locked || !role.within || lacking || guests}
                    title={
                      guests
                        ? t(GUEST_LIMIT)
                        : role.within && lacking
                          ? t("No puedes dar un permiso que tú no tienes.")
                          : undefined
                    }
                    onClick={() => {
                      setError("");
                      void setRolePermission({
                        data: { roleId: role.id, key: permission.key, granted: !on },
                      }).then((result) => {
                        if (!result.ok) setError(result.error);
                        else reload();
                      });
                    }}
                    className={`flex min-h-16 items-start gap-3 rounded-md border px-3 py-3 text-left disabled:opacity-80 ${
                      on ? "border-accent bg-surface" : "border-line bg-inset"
                    }`}
                  >
                    <span
                      className={`grid size-4 shrink-0 place-items-center self-start border ${
                        on ? "border-accent bg-accent text-accent-fg" : "border-line"
                      }`}
                    >
                      {on ? (
                        <svg
                          viewBox="0 0 12 12"
                          width="10"
                          height="10"
                          aria-hidden="true"
                          className="block"
                        >
                          <path
                            d="M2.2 6.1 4.7 8.6 9.8 3.4"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.6"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      ) : null}
                    </span>
                    <span className="text-sm">{t(permission.label)}</span>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

export function MonitorBoard() {
  const [snap, setSnap] = useState<Extract<
    Awaited<ReturnType<typeof systemSnapshot>>,
    { ok: true }
  > | null>(null);
  const [error, setError] = useState("");
  const load = () => {
    setError("");
    void loadSnapshot()
      .then((result) => {
        if (!result.ok) setError(t("Sin permiso."));
        else setSnap(result);
      })
      .catch(() => setError(t("No se pudo leer el sistema.")));
  };
  useEffect(() => {
    load();
  }, []);
  if (error) return <p className="text-sm text-danger">{t(error)}</p>;
  if (!snap) return <p className="text-sm text-muted">{t("Leyendo…")}</p>;
  const mem =
    snap.memTotal > 0 ? Math.round(((snap.memTotal - snap.memFree) / snap.memTotal) * 100) : 0;
  const meters = [
    ["CPU", `${snap.cpu}%`, snap.cpu],
    [t("Memoria"), `${mem}%`, mem],
  ] as const;
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <p className="text-sm text-muted">
          {snap.hostname} · {snap.cores} {t("núcleos")}
        </p>
        <button
          type="button"
          onClick={load}
          className="ml-auto h-11 rounded-md border border-line px-4 text-sm hover:bg-elevated"
        >
          {t("Actualizar")}
        </button>
      </div>
      <div className="grid gap-3 @2xl:grid-cols-2">
        {meters.map(([label, value, percent]) => (
          <div key={label} className="border border-line bg-surface p-4">
            <p className="text-xs tracking-widest text-faint uppercase">{label}</p>
            <p className="mt-1 font-serif text-3xl">{value}</p>
            <UsageMeter percent={percent} label={label} />
          </div>
        ))}
        <div className="border border-line bg-surface p-4">
          <p className="text-xs tracking-widest text-faint uppercase">{t("Carga")}</p>
          <p className="mt-1 font-serif text-3xl">{snap.load[0] ?? 0}</p>
          <p className="mt-2 text-xs text-muted">
            {t("1, 5 y 15 min:")} {snap.load.join(" · ")}
          </p>
        </div>
        <div className="border border-line bg-surface p-4">
          <p className="text-xs tracking-widest text-faint uppercase">{t("En marcha")}</p>
          <p className="mt-1 font-serif text-3xl">{formatUptime(snap.uptime)}</p>
          <p className="mt-2 text-xs text-muted">
            {t("Proceso")} {formatBytes(snap.rss)}
          </p>
        </div>
      </div>
    </div>
  );
}

type LogFilter = { actor: string; text: string; from: string; to: string };
const NO_LOG_FILTER: LogFilter = { actor: "", text: "", from: "", to: "" };

export function LogsBoard() {
  const [rows, setRows] = useState<
    Extract<Awaited<ReturnType<typeof systemLogs>>, { ok: true }>["rows"]
  >([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState(NO_LOG_FILTER);
  const [filtered, setFiltered] = useState(false);
  const load = useCallback((next: LogFilter) => {
    setBusy(true);
    setError("");
    // datetime-local carries no zone: send the instant the viewer means.
    const instant = (value: string) => (value ? new Date(value).toISOString() : "");
    void loadLogs({
      data: { actor: next.actor, text: next.text, from: instant(next.from), to: instant(next.to) },
    })
      .then((result) => {
        if (!result.ok) setError(t("Sin permiso."));
        else setRows(result.rows);
      })
      .catch(() => setError(t("No se pudieron leer los registros.")))
      .finally(() => setBusy(false));
  }, []);
  useEffect(() => {
    load(NO_LOG_FILTER);
  }, [load]);
  const patch = (part: Partial<LogFilter>) => setFilter((current) => ({ ...current, ...part }));
  const field = "mt-1 h-11 w-full min-w-0 rounded-md border border-line bg-inset px-3 text-sm";
  return (
    <div className="space-y-4">
      <form
        className="grid gap-3 @2xl:grid-cols-2 @6xl:grid-cols-5"
        onSubmit={(event) => {
          event.preventDefault();
          setFiltered(Object.values(filter).some((value) => value.trim() !== ""));
          load(filter);
        }}
      >
        <label className="block text-xs text-muted">
          {t("Usuario")}
          <input
            className={field}
            value={filter.actor}
            onChange={(event) => patch({ actor: event.target.value })}
          />
        </label>
        <label className="block text-xs text-muted">
          {t("Descripción")}
          <input
            className={field}
            value={filter.text}
            onChange={(event) => patch({ text: event.target.value })}
          />
        </label>
        <label className="block text-xs text-muted">
          {t("Desde")}
          <input
            className={field}
            type="datetime-local"
            value={filter.from}
            onChange={(event) => patch({ from: event.target.value })}
          />
        </label>
        <label className="block text-xs text-muted">
          {t("Hasta")}
          <input
            className={field}
            type="datetime-local"
            value={filter.to}
            onChange={(event) => patch({ to: event.target.value })}
          />
        </label>
        <div className="flex items-end">
          <button
            type="submit"
            disabled={busy}
            className="h-11 rounded-md border border-line px-4 text-sm hover:bg-elevated disabled:opacity-60"
          >
            {t("Filtrar")}
          </button>
        </div>
      </form>
      {error ? <p className="text-sm text-danger">{t(error)}</p> : null}
      {!error && rows.length === 0 ? (
        <p className="text-sm text-muted">
          {filtered ? t("Ningún registro coincide.") : t("Todavía no hay registros.")}
        </p>
      ) : null}
      {rows.length > 0 ? (
        <ul className="overflow-hidden rounded-lg border border-line bg-surface">
          {rows.map((row) => (
            <li key={row.id} className="border-b border-line px-4 py-3 last:border-b-0">
              <p className="text-sm">{t(row.message)}</p>
              <p className="mt-1 text-xs text-muted">
                {t(row.area)} · {row.actor || t("sistema")} · {logWhen(row.at)}
              </p>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Log time in the viewer's zone; Postgres text timestamps parse once the space becomes T. */
function logWhen(at: string) {
  const ms = Date.parse(at.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00"));
  if (Number.isNaN(ms)) return at.replace("T", " ").slice(0, 19);
  return new Intl.DateTimeFormat(intl(), { dateStyle: "medium", timeStyle: "medium" }).format(
    new Date(ms),
  );
}

export function IndexBoard() {
  const [status, setStatus] = useState<Extract<
    Awaited<ReturnType<typeof indexStatus>>,
    { ok: true }
  > | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () => {
      void indexStatus()
        .then((result) => {
          if (!alive) return;
          if (!result.ok) setError(t("Sin permiso."));
          else {
            setError("");
            setStatus(result);
          }
        })
        .catch(() => {
          if (alive) setError(t("No se pudo leer la indexación."));
        });
    };
    load();
    const timer = setInterval(load, 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  const reindex = () => {
    setBusy(true);
    setError("");
    void reindexContent()
      .then(async (result) => {
        if (!result.ok) {
          setError(t("Sin permiso."));
          return;
        }
        const next = await indexStatus();
        if (!next.ok) setError(t("Sin permiso."));
        else setStatus(next);
      })
      .catch(() => setError(t("No se pudo reindexar.")))
      .finally(() => setBusy(false));
  };

  if (!status && error) return <p className="text-sm text-danger">{error}</p>;
  if (!status) return <p className="text-sm text-muted">{t("Leyendo…")}</p>;
  const phase = !status.engineUp
    ? t("En pausa")
    : status.pending > 0
      ? t("Indexando…")
      : status.failed > 0
        ? t("Con errores")
        : t("Al día");
  const engine = status.engineUp ? "Grafeno" : `Grafeno · ${t("no responde")}`;
  const cards = [
    [t("Indexados"), `${status.done - status.skipped} / ${status.total}`],
    [t("Pendientes"), String(status.pending)],
    [t("Con errores"), String(status.failed)],
    [t("Omitidos"), String(status.skipped)],
    [t("Motor"), engine],
  ] as const;
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <p className="text-sm text-muted">
          {phase}
          {status.pending > 0 && status.current ? ` · ${status.current}` : ""}
        </p>
        <button
          type="button"
          onClick={reindex}
          disabled={busy}
          className="ml-auto h-11 rounded-md border border-line px-4 text-sm hover:bg-elevated disabled:opacity-60"
        >
          {t("Reindexar")}
        </button>
      </div>
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      {!status.engineUp ? (
        <p className="text-sm text-danger">
          {t("Grafeno no responde: el indexado espera y la búsqueda no está disponible.")}
        </p>
      ) : status.lastError ? (
        <p className="text-sm text-danger">{status.lastError}</p>
      ) : null}
      <div className="grid gap-3 @2xl:grid-cols-2">
        {cards.map(([label, value]) => (
          <div key={label} className="border border-line bg-surface p-4">
            <p className="text-xs tracking-widest text-faint uppercase">{label}</p>
            <p className="mt-1 font-serif text-3xl">{value}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Grafeno, the graph engine, and how far the vaults are copied into it. */
export function GraphBoard() {
  const [status, setStatus] = useState<Extract<
    Awaited<ReturnType<typeof graphStatus>>,
    { ok: true }
  > | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () => {
      void graphStatus()
        .then((result) => {
          if (!alive) return;
          if (!result.ok) setError(t("Sin permiso."));
          else {
            setError("");
            setStatus(result);
          }
        })
        .catch(() => {
          if (alive) setError(t("No se pudo leer el estado del grafo."));
        });
    };
    load();
    const timer = setInterval(load, 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  const rebuild = () => {
    setBusy(true);
    setError("");
    void rebuildGraph()
      .then(async (result) => {
        if (!result.ok) {
          setError(t("Sin permiso."));
          return;
        }
        const next = await graphStatus();
        if (next.ok) setStatus(next);
      })
      .catch(() => setError(t("No se pudo reconstruir el grafo.")))
      .finally(() => setBusy(false));
  };

  if (!status && error) return <p className="text-sm text-danger">{error}</p>;
  if (!status) return <p className="text-sm text-muted">{t("Leyendo…")}</p>;
  const phase = !status.configured
    ? t("Grafeno no está configurado")
    : !status.plugin
      ? t("Grafo pausado en Extensiones")
      : !status.reachable
        ? t("Grafeno no responde")
        : status.pending > 0
          ? t("Copiando bóvedas…")
          : t("Al día");
  const cards = [
    [t("Bóvedas al día"), `${status.synced} / ${status.vaults}`],
    [t("Pendientes"), String(status.pending)],
    [t("Con comunidades"), `${status.analyzed} / ${status.vaults}`],
    [t("Motor"), "Grafeno"],
    ["SDK", status.sdk],
  ] as const;
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <p className="text-sm text-muted">{phase}</p>
        <button
          type="button"
          onClick={rebuild}
          disabled={busy || !status.configured}
          className="ml-auto h-11 rounded-md border border-line px-4 text-sm hover:bg-elevated disabled:opacity-60"
        >
          {t("Reconstruir")}
        </button>
      </div>
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      {status.problem ? <p className="text-sm text-danger">{status.problem}</p> : null}
      {status.lastError ? <p className="text-sm text-danger">{status.lastError}</p> : null}
      <div className="grid gap-3 @2xl:grid-cols-2">
        {cards.map(([label, value]) => (
          <div key={label} className="border border-line bg-surface p-4">
            <p className="text-xs tracking-widest text-faint uppercase">{label}</p>
            <p className="mt-1 font-serif text-3xl">{value}</p>
          </div>
        ))}
      </div>
      {status.projects ? <ProjectsCopy projects={status.projects} /> : null}
    </div>
  );
}

/** The projects in the graph: how far their copy is, and whether it holds what the database says. */
function ProjectsCopy({
  projects,
}: {
  projects: NonNullable<Extract<Awaited<ReturnType<typeof graphStatus>>, { ok: true }>["projects"]>;
}) {
  const [checked, setChecked] = useState<Awaited<ReturnType<typeof graphCheckProjects>> | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    setChecked(await graphCheckProjects().catch(() => ({ ok: false as const })));
    setBusy(false);
  };
  return (
    <section data-ui="graph-projects" className="space-y-2 border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-sm font-semibold">{t("Proyectos en el grafo")}</h3>
        <button
          type="button"
          onClick={() => void check()}
          disabled={busy}
          className="ml-auto h-11 rounded-md border border-line px-4 text-sm hover:bg-elevated disabled:opacity-60"
        >
          {t("Comprobar")}
        </button>
      </div>
      <p className="text-sm text-muted">
        {!projects.copied
          ? t("Copiando los proyectos…")
          : projects.waiting
            ? t("{0} cambios por copiar", { 0: projects.waiting })
            : t("Al día")}
      </p>
      {projects.lastError ? <p className="text-sm text-danger">{projects.lastError}</p> : null}
      {checked ? (
        <p role="status" className={`text-sm ${checked.ok && checked.right ? "" : "text-danger"}`}>
          {!checked.ok
            ? t("No se pudo comprobar.")
            : checked.right
              ? t("El grafo dice lo mismo que la base de datos: {0} relaciones.", {
                  0: checked.kinds.reduce((sum, one) => sum + one.is, 0),
                })
              : t("No coincide: {0}. Si no hay nada por copiar, reconstruye el grafo.", {
                  0: checked.kinds
                    .filter((one) => one.should !== one.is)
                    .map((one) => `${one.label} ${one.is}/${one.should}`)
                    .join(", "),
                })}
        </p>
      ) : null}
    </section>
  );
}

function formatUptime(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
