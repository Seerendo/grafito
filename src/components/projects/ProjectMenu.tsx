import {
  CalendarRange,
  ChartGantt,
  ChartPie,
  FileInput,
  Gauge,
  History,
  Info,
  Kanban,
  LifeBuoy,
  ListTodo,
  PanelLeftClose,
  PanelLeftOpen,
  Repeat,
  Rocket,
  Settings,
  ShieldAlert,
  Bug,
  Users,
  Video,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { t } from "@/app/i18n";

const ICONS: Record<string, LucideIcon> = {
  resumen: Info,
  trabajo: ListTodo,
  tableros: Kanban,
  plan: CalendarRange,
  gantt: ChartGantt,
  sprints: Repeat,
  versiones: Rocket,
  tracker: Bug,
  informes: ChartPie,
  carga: Gauge,
  soporte: LifeBuoy,
  videollamadas: Video,
  participantes: Users,
  historial: History,
  reglas: Workflow,
  hallazgos: ShieldAlert,
  importar: FileInput,
  ajustes: Settings,
};

/** The places of a project, at its left where there is room; folded, only their icons. */
export function ProjectMenu({
  label,
  places,
  chosen,
  open,
  onTurn,
  onChoose,
}: {
  label: string;
  places: { id: string; label: string }[];
  chosen: string;
  open: boolean;
  onTurn: (on: boolean) => void;
  onChoose: (id: string) => void;
}) {
  const turn = open ? t("Ocultar el panel") : t("Ver el panel");
  const Turn = open ? PanelLeftClose : PanelLeftOpen;
  return (
    <nav
      data-ui="project-menu"
      aria-label={label}
      className={`hidden shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-line bg-surface p-2 @5xl:flex ${open ? "w-56" : "w-15"}`}
    >
      <button
        type="button"
        aria-label={turn}
        title={turn}
        onClick={() => onTurn(!open)}
        className={`grid size-10 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg ${open ? "self-end" : ""}`}
      >
        <Turn className="size-4" />
      </button>
      {places.map((one) => {
        const Icon = ICONS[one.id] ?? Info;
        const on = one.id === chosen;
        return (
          <button
            key={one.id}
            type="button"
            aria-current={on ? "page" : undefined}
            aria-label={one.label}
            title={open ? undefined : one.label}
            onClick={() => onChoose(one.id)}
            className={`flex min-h-10 shrink-0 items-center gap-3 rounded-md px-2.5 text-left text-sm ${
              on ? "bg-elevated font-medium text-fg" : "text-muted hover:bg-elevated hover:text-fg"
            }`}
          >
            <Icon aria-hidden="true" className="size-4 shrink-0" />
            {open ? <span className="min-w-0 flex-1 truncate">{one.label}</span> : null}
          </button>
        );
      })}
    </nav>
  );
}
