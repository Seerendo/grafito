import {
  AppWindow,
  Bot,
  Boxes,
  Braces,
  CalendarDays,
  Compass,
  FileSpreadsheet,
  FolderKanban,
  GitBranch,
  HardDrive,
  LifeBuoy,
  Link2,
  Mail,
  MessagesSquare,
  PenTool,
  Puzzle,
  RefreshCw,
  Sigma,
  Signature,
  Table2,
  Video,
  Waypoints,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { refreshPluginFlags } from "@/app/plugins";
import { Switch } from "@/components/ui/Switch";
import { useLegend } from "@/components/ui/use-legend";
import { canSwitch, extensionPhase } from "@/domain/extensions";
import { MODULES } from "@/domain/modules/catalog";
import { checkExtensions, setPluginEnabled } from "@/server/admin.functions";
import type { AdminView } from "./Boards";
import { PluginReach } from "./PluginReach";

type Plugin = AdminView["plugins"][number];

/** By the id in `app_plugin`; one without its own gets the piece of a puzzle. */
const ICONS: Record<string, LucideIcon> = {
  api: Braces,
  aplicaciones: AppWindow,
  asistentes: Bot,
  calendario: CalendarDays,
  chat: MessagesSquare,
  correo: Mail,
  descubrimiento: Compass,
  dibujos: PenTool,
  firmas: Signature,
  git: GitBranch,
  grafo: Waypoints,
  inventario: Boxes,
  latex: Sigma,
  mermaid: Workflow,
  mesa: LifeBuoy,
  office: FileSpreadsheet,
  proyectos: FolderKanban,
  tablas: Table2,
  videollamadas: Video,
  vinculos: Link2,
  webdav: HardDrive,
};

/** Administración → Extensiones: a card for each one, with its switch. */
export function PluginGrid({ view, reload }: { view: AdminView; reload: () => void }) {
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
    <section className="space-y-4">
      <div className="flex justify-end">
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
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(14rem,100%),1fr))] gap-3">
        {items.map((plugin) => {
          const waits = MODULES.find((module) => module.id === plugin.id)?.needs?.find((id) =>
            items.some((one) => one.id === id && !one.active),
          );
          return (
            <PluginCard
              key={plugin.id}
              plugin={plugin}
              missing={(waits && MODULES.find((module) => module.id === waits)?.name) || ""}
              error={problem?.id === plugin.id ? problem.error : ""}
              busy={busy !== ""}
              onToggle={(enabled) => void toggle(plugin.id, enabled)}
              onReach={() => {
                void refreshPluginFlags(true);
                reload();
              }}
            />
          );
        })}
      </ul>
    </section>
  );
}

function PluginCard({
  plugin,
  missing,
  error,
  busy,
  onToggle,
  onReach,
}: {
  plugin: Plugin;
  /** The name of the one it needs, when that one is not there. */
  missing: string;
  error: string;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
  onReach: () => void;
}) {
  const card = useRef<HTMLLIElement>(null);
  const description = t(plugin.description);
  const { handlers, legend } = useLegend(card, description);
  const describes = useId();
  const Icon = ICONS[plugin.id] ?? Puzzle;
  const status = {
    local: "",
    connected: t("Conectada"),
    paused: t("En pausa: sin conexión"),
    offline: t("Sin conexión"),
  }[extensionPhase(plugin.enabled, plugin.check)];
  return (
    <li
      ref={card}
      {...handlers}
      data-extension={plugin.id}
      className="flex flex-col rounded-lg border border-line bg-surface transition-colors hover:bg-elevated"
    >
      <div className="flex-1 px-4 pt-3 pb-1">
        <div className="flex items-center justify-between gap-3">
          <Icon
            className={`size-7 shrink-0 transition-colors ${plugin.enabled ? "text-accent" : "text-faint"}`}
            strokeWidth={1.5}
            aria-hidden="true"
          />
          <Switch
            checked={plugin.enabled}
            ariaLabel={t(plugin.name)}
            describedBy={describes}
            disabled={busy || !canSwitch(plugin.enabled, plugin.check)}
            onChange={onToggle}
          />
        </div>
        <p className={`mt-2 text-sm font-medium ${plugin.enabled ? "text-fg" : "text-muted"}`}>
          {t(plugin.name)}
        </p>
        <p id={describes} className="sr-only">
          {description}
        </p>
        {status ? (
          <p
            data-ui="extension-status"
            className={`mt-0.5 text-xs ${plugin.check.ok ? "text-faint" : "text-danger"}`}
          >
            {status}
            {plugin.check.ok ? "" : ` · ${t(plugin.check.detail)}`}
          </p>
        ) : null}
        {plugin.enabled && missing ? (
          <p data-ui="extension-needs" className="mt-0.5 text-xs text-danger">
            {t("Necesita {0}, que está desactivada.", { 0: t(missing) })}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="mt-0.5 text-xs text-danger">
            {t("No se pudo activar")}: {t(error)}
          </p>
        ) : null}
      </div>
      <div className="px-4 pb-2">
        {MODULES.some((module) => module.id === plugin.id && !module.fixed) ? (
          <PluginReach
            id={plugin.id}
            name={t(plugin.name)}
            reach={plugin.reach}
            onSaved={onReach}
          />
        ) : null}
      </div>
      {legend}
    </li>
  );
}
