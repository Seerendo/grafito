import { MODULES } from "@/domain/modules/catalog";
import {
  Activity,
  Building2,
  CalendarDays,
  ChevronRight,
  FileClock,
  FileSearch,
  Waypoints,
  FolderKanban,
  FolderOpen,
  Handshake,
  PieChart,
  Clock,
  Mail,
  Network,
  Shield,
  ShieldCheck,
  Database,
  HardDrive,
  KeyRound,
  ListOrdered,
  Lock,
  Puzzle,
  RefreshCw,
  ScrollText,
  Shapes,
  Tags,
  TextCursorInput,
  Timer,
  Upload,
  Users,
  Video,
  Webhook,
  Workflow,
} from "lucide-react";
import { useEffect, useState } from "react";
import { setAccountProfile } from "@/app/account-profile";
import { readReloadState, useSaveOnReload } from "@/app/reload-state";
import { leaveApp } from "@/app/leave";
import { SESSION_PRESETS } from "@/domain/session";
import { refreshPluginFlags } from "@/app/plugins";
import { canSwitch, extensionPhase } from "@/domain/extensions";
import { useVault } from "@/app/vault/store";
import { WindowScreen } from "@/components/chrome/WindowScreen";
import { useWindowInfo, useWindowRefresh } from "@/app/window-context";
import { Switch } from "@/components/ui/Switch";
import { UsageMeter } from "@/components/ui/UsageMeter";
import { OptionGrid } from "@/components/ui/OptionGrid";
import { SettingsNav } from "@/components/chrome/SettingsNav";
import { useAutoContextMenu } from "@/components/ui/use-auto-context-menu";
import { RedirectToSignIn } from "@/lib/auth/gates";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import {
  adminState,
  probeSources,
  setPluginEnabled,
  checkExtensions,
  setSourceEnabled,
} from "@/server/admin.functions";
import { federationSection } from "@/server/federation.functions";
import { setSessionTtl, storageReport } from "@/server/session.functions";
import { CONFIG_PARTS, isConfigPart, type ConfigPart } from "@/app/projects/config-parts";
import { useWindowView } from "@/app/window-context";
import { ConfigBoard } from "@/components/projects/ConfigBoard";
import { AuditBoard } from "./AuditBoard";
import {
  GraphBoard,
  IndexBoard,
  LogsBoard,
  MonitorBoard,
  RolesBoard,
  UsersBoard,
  type AdminView,
} from "./Boards";
import { OrgsBoard } from "./OrgsBoard";
import { QuotaBoard } from "./QuotaBoard";
import { WorkspaceBoard } from "./WorkspaceBoard";
import { AssignedSpaceBoard } from "./AssignedSpaceBoard";
import { CallsBoard } from "./CallsBoard";
import { MailBoard } from "./MailBoard";
import { ClassificationForm } from "./ClassificationForm";
import { FileEncryptionForm } from "./FileEncryptionForm";
import { AntivirusBoard, CleanupBoard } from "./SecurityBoard";
import { LdapPanel, OAuthPanel, SsoPanel } from "./AuthBoards";
import { ExtensionsBoard } from "./ExtensionsBoard";
import { HubBoard } from "./federation/HubBoard";
import { NodeBoard } from "./federation/NodeBoard";
import { t } from "@/app/i18n";
import { PluginReach } from "./PluginReach";

type Section =
  | "usuarios"
  | "autenticacion"
  | "correo"
  | "seguridad"
  | "plugins"
  | "sesion"
  | "monitor"
  | "proyectos"
  | "federacion";
type Leaf =
  | ConfigPart
  | "usuarios"
  | "roles"
  | "organizaciones"
  | "cuotas"
  | "cuotas-portafolio"
  | "espacios-trabajo"
  | "asignado"
  | "ldap"
  | "oauth"
  | "sso"
  | "monitor"
  | "logs"
  | "auditoria"
  | "indexacion"
  | "grafo"
  | "espacio"
  | "fuentes"
  | "antivirus"
  | "videollamadas"
  | "subidas"
  | "cifrado"
  | "clasificacion"
  | "limpieza";
type State = Awaited<ReturnType<typeof adminState>>;
type StoreSpace = {
  id: string;
  label: string;
  total: number | null;
  available: number | null;
  used: number | null;
};

const NAV: { id: Section; label: string; icon: typeof Users; need?: string[] }[] = [
  {
    id: "usuarios",
    label: "Usuarios y permisos",
    icon: Users,
    need: [
      "admin.access",
      "users.create",
      "users.update",
      "users.delete",
      "roles.manage",
      "orgs.manage",
      "space.manage",
    ],
  },
  {
    id: "autenticacion",
    label: "Autenticación",
    icon: ShieldCheck,
    need: ["auth.manage"],
  },
  { id: "correo", label: "Correo electrónico", icon: Mail, need: ["mail.manage"] },
  { id: "seguridad", label: "Seguridad", icon: Shield, need: ["security.manage"] },
  { id: "plugins", label: "Extensiones", icon: Puzzle, need: ["plugins.manage"] },
  // What the projects have in common; the extension itself is switched in Extensiones.
  { id: "proyectos", label: "Proyectos", icon: FolderKanban, need: ["projects.admin"] },
  { id: "sesion", label: "Sesión", icon: Clock, need: ["session.manage"] },
  {
    id: "monitor",
    label: "Monitorización y logs",
    icon: Activity,
    need: ["monitor.view", "admin.access", "sources.manage", "space.manage"],
  },
  // Only with FEDERATION_MODE, and for the system's administrators.
  { id: "federacion", label: "Federación", icon: Handshake },
];

const PART_ICONS: Record<ConfigPart, typeof Users> = {
  papeles: KeyRound,
  tipos: Shapes,
  campos: TextCursorInput,
  flujos: Workflow,
  listas: ListOrdered,
  calendario: CalendarDays,
  organizaciones: Building2,
  webhooks: Webhook,
};

const NAV_KEY = "grafito.admin.nav";

function readNav(): { section: Section | null; leaf: Leaf | null; roleId: string | null } {
  try {
    const data =
      readReloadState<{ section?: unknown; leaf?: unknown; roleId?: unknown }>(NAV_KEY) ?? {};
    const section = NAV.some((item) => item.id === data.section) ? (data.section as Section) : null;
    return {
      section,
      leaf: section && typeof data.leaf === "string" ? (data.leaf as Leaf) : null,
      roleId: section && typeof data.roleId === "string" ? data.roleId : null,
    };
  } catch {
    return { section: null, leaf: null, roleId: null };
  }
}

/** What a light Hub does not have (domain/federation/light.ts). */
const WITHOUT_DOCUMENTS = new Set<Section | Leaf>([
  "seguridad",
  "plugins",
  "proyectos",
  "cuotas",
  "cuotas-portafolio",
  "espacios-trabajo",
  "indexacion",
  "grafo",
  "espacio",
  "asignado",
  "fuentes",
]);

/** Role-filtered subsections shared by cards and sidebar navigation. */
function leavesOf(view: AdminView, section: Section) {
  const leaves = allLeaves(view, section);
  return view.light ? leaves.filter((item) => !WITHOUT_DOCUMENTS.has(item.id)) : leaves;
}

function allLeaves(
  view: AdminView,
  section: Section,
): { id: Leaf; label: string; icon: typeof Users }[] {
  if (section === "usuarios") {
    return [
      ...(allowed(view, "users.create") ||
      allowed(view, "users.update") ||
      allowed(view, "users.delete")
        ? [{ id: "usuarios" as const, label: "Usuarios", icon: Users }]
        : []),
      ...(allowed(view, "roles.manage")
        ? [{ id: "roles" as const, label: "Roles", icon: KeyRound }]
        : []),
      ...(allowed(view, "orgs.manage")
        ? [{ id: "organizaciones" as const, label: "Organizaciones", icon: Building2 }]
        : []),
      ...(allowed(view, "space.manage")
        ? [
            { id: "cuotas" as const, label: "Espacio personal", icon: HardDrive },
            { id: "cuotas-portafolio" as const, label: "Espacio por portafolio", icon: FolderOpen },
            { id: "espacios-trabajo" as const, label: "Espacios de trabajo", icon: Building2 },
          ]
        : []),
    ];
  }
  if (section === "autenticacion") {
    return [
      { id: "ldap", label: "LDAP", icon: Network },
      { id: "oauth", label: "OAuth", icon: KeyRound },
      { id: "sso", label: "SSO", icon: ShieldCheck },
    ];
  }
  if (section === "seguridad") {
    return [
      { id: "antivirus", label: "Antivirus", icon: ShieldCheck },
      { id: "videollamadas", label: "Videollamadas", icon: Video },
      { id: "subidas", label: "Subida de archivos", icon: Upload },
      { id: "cifrado", label: "Cifrado", icon: Lock },
      { id: "clasificacion", label: "Clasificación", icon: Tags },
      { id: "limpieza", label: "Limpieza automática", icon: Timer },
    ];
  }
  if (section === "proyectos")
    return CONFIG_PARTS.map(({ id, label }) => ({ id, label, icon: PART_ICONS[id] }));
  if (section === "monitor") {
    return [
      ...(allowed(view, "monitor.view")
        ? [
            { id: "monitor" as const, label: "Monitor de sistema", icon: Activity },
            { id: "logs" as const, label: "Logs de sistema", icon: ScrollText },
            { id: "auditoria" as const, label: "Auditoría", icon: FileClock },
            { id: "indexacion" as const, label: "Indexación", icon: FileSearch },
            { id: "grafo" as const, label: "Grafo", icon: Waypoints },
          ]
        : []),
      ...(allowed(view, "admin.access")
        ? [{ id: "espacio" as const, label: "Espacio", icon: HardDrive }]
        : []),
      ...(allowed(view, "space.manage")
        ? [{ id: "asignado" as const, label: "Espacio asignado", icon: PieChart }]
        : []),
      ...(allowed(view, "sources.manage")
        ? [{ id: "fuentes" as const, label: "Fuentes", icon: Database }]
        : []),
    ];
  }
  return [];
}

function allowed(view: AdminView, key: string) {
  return view.owner || view.actorPermissions.includes(key);
}

type Federation = Awaited<ReturnType<typeof federationSection>>;

function visibleNav(view: Extract<State, { isAdmin: true }>, federation: Federation) {
  const projects = view.plugins.some((plugin) => plugin.id === "proyectos" && plugin.active);
  return NAV.filter((item) => !view.light || !WITHOUT_DOCUMENTS.has(item.id)).filter((item) =>
    item.id === "federacion"
      ? federation
      : item.id === "proyectos" && !projects
        ? false
        : !item.need || item.need.some((key) => allowed(view, key)),
  );
}

/** The administration, in its window. `start`: the section to open with. */
export function AdminScreen({ start = null }: { start?: Section | null } = {}) {
  const { focused } = useWindowInfo();
  const { user, isPending } = useCurrentUserState();
  const [view, setState] = useState<State | null>(null);
  // Restore position only after reload; normal navigation starts fresh.
  const [section, setSection] = useState<Section | null>(() => readNav().section ?? start);
  const [leaf, setLeaf] = useState<Leaf | null>(() => readNav().leaf);
  const [roleId, setRoleId] = useState<string | null>(() => readNav().roleId);
  // From the projects, straight to a part of their settings; from there one goes where one wants.
  const [place, setPlace] = useWindowView("admin");
  const asked = place?.projects;
  useEffect(() => {
    if (asked === undefined) return;
    setSection("proyectos");
    setLeaf(isConfigPart(asked) ? asked : null);
    setRoleId(null);
    setPlace({ kind: "admin" });
    // Only when something is asked for; the setter is another on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);
  const autoMenu = useAutoContextMenu();
  // Each board reads its own data when it opens: drawing it again reads it again.
  const [round, setRound] = useState(0);
  const [beside, setBeside] = useState<HTMLElement | null>(null);
  useSaveOnReload(NAV_KEY, { section, leaf, roleId });
  const [federation, setFederation] = useState<Federation>(null);
  const [error, setError] = useState("");
  const [probe, setProbe] = useState<{ bucket: string; antivirus: string } | null>(null);

  const load = () => {
    void federationSection().then(setFederation, () => undefined);
    void adminState()
      .then((next) => {
        setState(next);
        if (next.isAdmin && user?.id) {
          setAccountProfile({
            userId: user.id,
            displayName: next.displayName,
            contactEmail: next.contactEmail,
            loginName: next.loginName,
            isAdmin: next.owner,
            canAdmin: true,
          });
          void refreshPluginFlags(true);
        }
      })
      .catch(() => setError(t("No se pudo leer la administración.")));
  };

  useWindowRefresh(() => {
    load();
    setRound((value) => value + 1);
  });

  useEffect(() => {
    if (user?.id) useVault.getState().openVaultFor(user.id);
  }, [user?.id]);

  useEffect(() => {
    if (!user?.id) return;
    load();
    // Reload only when the signed-in user changes; load is rebuilt on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  // What is done in the federation adds and changes roles, so the rest is read again after it.
  useEffect(() => {
    if (section === "federacion") return load;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);

  // Esc goes back one step, only with this window in front.
  useEffect(() => {
    if (!focused) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("[role=menu], [cmdk-root], [data-ui=overlay]")) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.closest("[role=menu]") ||
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        if (
          target instanceof HTMLElement &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.tagName === "SELECT")
        ) {
          target.blur();
        }
        return;
      }
      if (roleId || leaf || section) {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        setRoleId(null);
        setLeaf(null);
        setSection(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [roleId, leaf, section, focused]);

  if (isPending || (user && !view && !error)) {
    return (
      <WindowScreen>
        <p className="grid flex-1 place-items-center text-sm text-muted">{t("Cargando…")}</p>
      </WindowScreen>
    );
  }
  if (!user) return <RedirectToSignIn />;
  if (error) {
    return (
      <WindowScreen>
        <p className="grid flex-1 place-items-center text-sm text-danger">{t(error)}</p>
      </WindowScreen>
    );
  }
  if (!view?.isAdmin) {
    return (
      <WindowScreen>
        <p className="grid flex-1 place-items-center text-sm text-muted">{t("Sin permiso")}</p>
      </WindowScreen>
    );
  }

  const items = visibleNav(view, federation);
  const current = items.find((item) => item.id === section) ?? null;
  const openSection = (id: Section) => {
    setSection(id);
    setLeaf(null);
    setRoleId(null);
  };
  const title = heading(view, current?.id ?? null, leaf, roleId);
  // Administration breadcrumbs return to each section, subsection or role.
  const leafLabel =
    current && leaf ? leavesOf(view, current.id).find((item) => item.id === leaf)?.label : null;
  const crumbs: { label: string; go?: () => void }[] = current
    ? [
        {
          label: t("Administración"),
          go: () => {
            setSection(null);
            setLeaf(null);
            setRoleId(null);
          },
        },
        {
          label: t(current.label),
          go: leaf
            ? () => {
                setLeaf(null);
                setRoleId(null);
              }
            : undefined,
        },
        ...(leaf
          ? [
              {
                label: leafLabel ? t(leafLabel) : title,
                go: roleId ? () => setRoleId(null) : undefined,
              },
            ]
          : []),
        ...(roleId ? [{ label: title }] : []),
      ]
    : [];

  return (
    <WindowScreen>
      <div data-ui="panes" className="flex min-h-0 flex-1">
        <SettingsNav
          title={t("Ajustes")}
          allLabel={t("Todas")}
          items={items}
          active={current?.id ?? null}
          subItems={current ? leavesOf(view, current.id) : []}
          activeSub={leaf}
          onSelectSub={(id) => {
            setLeaf(id);
            setRoleId(null);
          }}
          onSelect={(id) => {
            if (id) openSection(id);
            else {
              setSection(null);
              setLeaf(null);
              setRoleId(null);
            }
          }}
          footer={view.loginName}
        />
        <div data-ui="workspace" className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div
            data-ui="admin-content"
            className="min-h-0 flex-1 overflow-y-auto"
            // Within a subsection, the context menu exposes the same actions as its buttons.
            onContextMenu={leaf ? autoMenu.onContextMenu : undefined}
          >
            <div className="grafito-in w-full px-4 py-6 @2xl:px-8">
              {current ? (
                <nav
                  data-ui="breadcrumb"
                  data-menu-skip
                  aria-label={t("Ruta")}
                  className="mb-2 flex flex-wrap items-center gap-1 text-xs text-faint"
                >
                  {crumbs.map((crumb, index) => (
                    <span key={crumb.label} className="flex items-center gap-1">
                      {index > 0 ? <ChevronRight className="size-3 shrink-0" /> : null}
                      {crumb.go ? (
                        <button type="button" onClick={crumb.go} className="hover:text-fg">
                          {crumb.label}
                        </button>
                      ) : (
                        <span aria-current="page" className="text-muted">
                          {crumb.label}
                        </span>
                      )}
                    </span>
                  ))}
                </nav>
              ) : null}
              <div className="flex items-center gap-3">
                <h1 className="min-w-0 flex-1 font-serif text-3xl tracking-tight">{title}</h1>
                {/* What a board makes new goes beside its name. */}
                <div ref={setBeside} className="shrink-0 empty:hidden" />
              </div>
              {autoMenu.element}
              <div key={round} className="mt-6">
                {!current ? <OptionGrid items={items} onPick={openSection} /> : null}
                {current?.id === "federacion" ? (
                  federation === "hub" ? (
                    <HubBoard />
                  ) : (
                    <NodeBoard />
                  )
                ) : null}
                {current?.id === "usuarios" && !leaf ? (
                  allowed(view, "users.create") ||
                  allowed(view, "users.update") ||
                  allowed(view, "users.delete") ||
                  allowed(view, "roles.manage") ||
                  allowed(view, "orgs.manage") ||
                  allowed(view, "space.manage") ? (
                    <OptionGrid items={leavesOf(view, "usuarios")} onPick={(id) => setLeaf(id)} />
                  ) : (
                    <p className="text-sm text-muted">{t("Este rol no administra cuentas.")}</p>
                  )
                ) : null}
                {current?.id === "usuarios" && leaf === "usuarios" ? (
                  <UsersBoard view={view} reload={load} />
                ) : null}
                {current?.id === "usuarios" && leaf === "organizaciones" ? <OrgsBoard /> : null}
                {current?.id === "usuarios" && leaf === "cuotas" ? (
                  <QuotaBoard view="users" />
                ) : null}
                {current?.id === "usuarios" && leaf === "cuotas-portafolio" ? (
                  <QuotaBoard view="portfolios" />
                ) : null}
                {current?.id === "usuarios" && leaf === "espacios-trabajo" ? (
                  <WorkspaceBoard />
                ) : null}
                {current?.id === "usuarios" && leaf === "roles" ? (
                  <RolesBoard
                    view={view}
                    reload={load}
                    roleId={roleId}
                    onOpen={setRoleId}
                    beside={beside}
                  />
                ) : null}
                {current?.id === "autenticacion" && !leaf ? (
                  <OptionGrid
                    items={leavesOf(view, "autenticacion")}
                    onPick={(id) => setLeaf(id)}
                  />
                ) : null}
                {current?.id === "autenticacion" && leaf === "ldap" ? <LdapPanel /> : null}
                {current?.id === "autenticacion" && leaf === "oauth" ? <OAuthPanel /> : null}
                {current?.id === "autenticacion" && leaf === "sso" ? <SsoPanel /> : null}
                {current?.id === "monitor" && !leaf ? (
                  <OptionGrid items={leavesOf(view, "monitor")} onPick={(id) => setLeaf(id)} />
                ) : null}
                {current?.id === "monitor" && leaf === "monitor" ? <MonitorBoard /> : null}
                {current?.id === "monitor" && leaf === "logs" ? <LogsBoard /> : null}
                {current?.id === "monitor" && leaf === "auditoria" ? <AuditBoard /> : null}
                {current?.id === "monitor" && leaf === "indexacion" ? <IndexBoard /> : null}
                {current?.id === "monitor" && leaf === "grafo" ? <GraphBoard /> : null}
                {current?.id === "monitor" && leaf === "espacio" ? <SpacePanel /> : null}
                {current?.id === "monitor" && leaf === "asignado" ? <AssignedSpaceBoard /> : null}
                {current?.id === "monitor" && leaf === "fuentes" ? (
                  <Sources
                    view={view}
                    probe={probe}
                    reload={load}
                    onProbe={() => {
                      void probeSources().then((result) =>
                        setProbe({
                          bucket: result.bucket?.detail ?? "",
                          antivirus:
                            result.antivirus === "up"
                              ? t("ClamAV responde.")
                              : result.antivirus === "down"
                                ? t("ClamAV no responde.")
                                : t("Antivirus apagado."),
                        }),
                      );
                    }}
                  />
                ) : null}
                {current?.id === "proyectos" && !leaf ? (
                  <OptionGrid items={leavesOf(view, "proyectos")} onPick={(id) => setLeaf(id)} />
                ) : null}
                {current?.id === "proyectos" && leaf ? <ConfigBoard part={leaf} /> : null}
                {current?.id === "correo" ? <MailBoard /> : null}
                {current?.id === "seguridad" && !leaf ? (
                  <OptionGrid items={leavesOf(view, "seguridad")} onPick={(id) => setLeaf(id)} />
                ) : null}
                {current?.id === "seguridad" && leaf === "antivirus" ? <AntivirusBoard /> : null}
                {current?.id === "seguridad" && leaf === "videollamadas" ? <CallsBoard /> : null}
                {current?.id === "seguridad" && leaf === "subidas" ? <ExtensionsBoard /> : null}
                {current?.id === "seguridad" && leaf === "cifrado" ? <FileEncryptionForm /> : null}
                {current?.id === "seguridad" && leaf === "clasificacion" ? (
                  <ClassificationForm />
                ) : null}
                {current?.id === "seguridad" && leaf === "limpieza" ? <CleanupBoard /> : null}
                {current?.id === "plugins" ? <Plugins view={view} reload={load} /> : null}
                {current?.id === "sesion" ? <SessionPanel seconds={view.sessionTtl} /> : null}
              </div>
            </div>
          </div>
        </div>
      </div>
    </WindowScreen>
  );
}

function heading(
  view: AdminView,
  section: Section | null,
  leaf: Leaf | null,
  roleId: string | null,
) {
  if (!section) return t("Administración");
  if (section === "usuarios" && leaf === "roles" && roleId) {
    const role = view.roles.find((item) => item.id === roleId);
    if (role) return role.name;
  }
  const inside = leavesOf(view, section).find((item) => item.id === leaf);
  if (inside) return t(inside.label);
  return t(NAV.find((item) => item.id === section)?.label ?? "Administración");
}

function Sources({
  view,
  probe,
  reload,
  onProbe,
}: {
  view: Extract<State, { isAdmin: true }>;
  probe: { bucket: string; antivirus: string } | null;
  reload: () => void;
  onProbe: () => void;
}) {
  return (
    <section className="overflow-hidden rounded-lg border border-line bg-surface">
      <ul>
        {view.sources.map((source) => (
          <li key={source.id} className="flex items-center gap-4 border-b border-line px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm">{t(source.label)}</p>
              <p className="mt-0.5 text-xs text-muted">
                {engineLabel(source.id, view.engines)}
                {source.id === "documents" ? ` · ${view.indexed}` : ""}
              </p>
            </div>
            <Switch
              checked={source.enabled}
              ariaLabel={t(source.label)}
              onChange={(enabled) =>
                void setSourceEnabled({ data: { id: source.id, enabled } }).then(reload)
              }
            />
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <button
          type="button"
          onClick={onProbe}
          className="h-11 rounded-md border border-line px-4 text-sm hover:bg-elevated"
        >
          {t("Comprobar")}
        </button>
        {probe ? (
          <div className="min-w-0 text-xs text-muted">
            <p className="truncate">{probe.bucket}</p>
            <p className="truncate">{probe.antivirus}</p>
          </div>
        ) : null}
      </div>
    </section>
  );
}

const familyOf = (id: string) => MODULES.find((module) => module.id === id)?.within;
/** Each one with its parts after it. */
const families = <T extends { id: string }>(items: readonly T[]): T[] =>
  items
    .filter((item) => !familyOf(item.id))
    .flatMap((item) => [item, ...items.filter((part) => familyOf(part.id) === item.id)]);

function Plugins({
  view,
  reload,
}: {
  view: Extract<State, { isAdmin: true }>;
  reload: () => void;
}) {
  const [items, setItems] = useState(view.plugins);
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState<{ id: string; error: string } | null>(null);
  useEffect(() => setItems(view.plugins), [view.plugins]);

  const recheck = async () => {
    setBusy("*");
    try {
      const next = await checkExtensions();
      if (next.length > 0) {
        setItems(next);
        void refreshPluginFlags(true);
      }
    } finally {
      setBusy("");
    }
  };

  const toggle = async (id: string, enabled: boolean) => {
    setBusy(id);
    setProblem(null);
    try {
      const result = await setPluginEnabled({ data: { id, enabled } });
      if (!result.ok) setProblem({ id, error: result.error });
    } finally {
      setBusy("");
      reload();
    }
  };

  return (
    <section className="overflow-hidden rounded-lg border border-line bg-surface">
      <div className="flex items-center justify-end border-b border-line px-4 py-2">
        <button
          type="button"
          onClick={() => void recheck()}
          disabled={busy !== ""}
          className="inline-flex h-9 items-center gap-2 rounded-md border border-line px-3 text-sm hover:bg-elevated disabled:opacity-50"
        >
          <RefreshCw className={`size-4 ${busy === "*" ? "animate-spin" : ""}`} />
          {t("Comprobar conexión")}
        </button>
      </div>
      <ul>
        {families(items).map((plugin) => {
          const phase = extensionPhase(plugin.enabled, plugin.check);
          const status = {
            local: "",
            connected: t("Conectada"),
            paused: t("En pausa: sin conexión"),
            offline: t("Sin conexión"),
          }[phase];
          const waits = MODULES.find((module) => module.id === plugin.id)?.needs?.find((id) =>
            items.some((one) => one.id === id && !one.active),
          );
          const missing = waits && MODULES.find((module) => module.id === waits)?.name;
          return (
            <li
              key={plugin.id}
              data-extension={plugin.id}
              className={`flex items-center gap-4 border-b border-line py-3 pr-4 last:border-b-0 ${familyOf(plugin.id) ? "pl-10" : "pl-4"}`}
            >
              <div className="min-w-0 flex-1">
                <p className="text-sm">{t(plugin.name)}</p>
                {status ? (
                  <p
                    data-ui="extension-status"
                    className={`text-xs ${plugin.check.ok ? "text-faint" : "text-danger"}`}
                  >
                    {status}
                    {plugin.check.ok ? "" : ` · ${t(plugin.check.detail)}`}
                  </p>
                ) : null}
                {plugin.enabled && missing ? (
                  <p data-ui="extension-needs" className="text-xs text-danger">
                    {t("Necesita {0}, que está desactivada.", { 0: t(missing) })}
                  </p>
                ) : null}
                {MODULES.some((module) => module.id === plugin.id && !module.fixed) ? (
                  <PluginReach
                    id={plugin.id}
                    name={t(plugin.name)}
                    reach={plugin.reach}
                    onSaved={() => {
                      void refreshPluginFlags(true);
                      reload();
                    }}
                  />
                ) : null}
                {problem?.id === plugin.id ? (
                  <p role="alert" className="text-xs text-danger">
                    {t("No se pudo activar")}: {t(problem.error)}
                  </p>
                ) : null}
              </div>
              <Switch
                checked={plugin.enabled}
                ariaLabel={t(plugin.name)}
                disabled={busy !== "" || !canSwitch(plugin.enabled, plugin.check)}
                onChange={(enabled) => void toggle(plugin.id, enabled)}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function SessionPanel({ seconds }: { seconds: number }) {
  const [picked, setPicked] = useState(seconds);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => setPicked(seconds), [seconds]);
  const dirty = picked !== seconds;

  return (
    <section className="overflow-hidden rounded-lg border border-line bg-surface">
      <ul>
        {SESSION_PRESETS.map((item) => (
          <li key={item.seconds} className="border-b border-line last:border-b-0">
            <button
              type="button"
              aria-pressed={picked === item.seconds}
              onClick={() => setPicked(item.seconds)}
              className={`flex h-14 w-full items-center gap-3 px-4 text-left text-sm transition-colors ${
                picked === item.seconds
                  ? "bg-elevated text-fg"
                  : "text-muted hover:bg-elevated hover:text-fg"
              }`}
            >
              <span
                className={`size-2 rounded-full ${picked === item.seconds ? "bg-accent" : "bg-line"}`}
              />
              {t(item.label)}
              {seconds === item.seconds ? (
                <span className="ml-auto text-xs text-faint">{t("Actual")}</span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <button
          type="button"
          disabled={!dirty || busy}
          onClick={() => {
            setBusy(true);
            setError("");
            void setSessionTtl({ data: { seconds: picked } })
              .then((result) => {
                if (!result.ok) {
                  setError(t("error" in result ? result.error : "No se aplicó."));
                  setBusy(false);
                  return;
                }
                void leaveApp();
              })
              .catch(() => {
                setError(t("No se aplicó."));
                setBusy(false);
              });
          }}
          className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50"
        >
          {busy ? t("Cerrando…") : t("Aplicar y salir")}
        </button>
        {error ? <p className="text-sm text-danger">{t(error)}</p> : null}
      </div>
    </section>
  );
}

function SpacePanel() {
  const [stores, setStores] = useState<StoreSpace[] | null>(null);
  const [error, setError] = useState("");

  const load = () => {
    setError("");
    void storageReport()
      .then((next) => {
        if (!next.ok) {
          setError(t("Sin permiso."));
          return;
        }
        setStores(next.stores);
      })
      .catch(() => setError(t("No se pudo medir.")));
  };

  useEffect(() => {
    load();
  }, []);

  if (error) return <p className="text-sm text-danger">{t(error)}</p>;
  if (!stores) return <p className="text-sm text-muted">{t("Cargando…")}</p>;
  if (stores.length === 0)
    return <p className="text-sm text-muted">{t("Ninguna base conectada.")}</p>;

  return (
    <div className="space-y-4">
      <div className="flex">
        <button
          type="button"
          onClick={load}
          className="ml-auto h-11 rounded-md border border-line px-4 text-sm hover:bg-elevated"
        >
          {t("Actualizar")}
        </button>
      </div>
      <div className="grid gap-3 @2xl:grid-cols-2">
        {stores.map((store) => {
          const measured = store.total != null && store.available != null && store.total > 0;
          const percent = measured
            ? Math.max(
                0,
                Math.min(100, Math.round(((store.total! - store.available!) / store.total!) * 100)),
              )
            : 0;
          return (
            <div key={store.id} className="border border-line bg-surface p-4">
              <p className="text-xs tracking-widest text-faint uppercase">{t(store.label)}</p>
              {measured ? (
                <>
                  <p className="mt-1 font-serif text-3xl">{formatBytes(store.available!)}</p>
                  <p className="mt-1 text-xs text-muted">
                    {t("Disponible de")} {formatBytes(store.total!)}
                    {store.used != null ? ` · base ${formatBytes(store.used)}` : ""}
                  </p>
                  <UsageMeter percent={percent} label={t("Uso de {0}", { 0: store.label })} />
                </>
              ) : (
                <>
                  <p className="mt-1 font-serif text-3xl">
                    {store.used != null ? formatBytes(store.used) : "—"}
                  </p>
                  <p className="mt-1 text-xs text-muted">{t("Ocupado")}</p>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const digits = value >= 10 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[index]}`;
}

function engineLabel(
  id: string,
  engines: { relational: string; documents: string; files: string },
): string {
  if (id === "relational")
    return engines.relational === "postgres" ? t("Postgres") : t("Postgres embebido");
  if (id === "documents") return "Grafeno";
  return engines.files === "minio" ? t("MinIO") : t("Postgres");
}
