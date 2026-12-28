import { ChevronDown, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import type { ReactNode } from "react";
import { t } from "@/app/i18n";

const ROUND =
  "grid size-9 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg";

/** The lists there are, at the left of what each one has. Whoever uses it says where it has room. */
export function SidePanel({
  ui,
  label,
  head,
  open,
  onTurn,
  className,
  children,
}: {
  ui: string;
  label: string;
  head: ReactNode;
  open: boolean;
  onTurn: (on: boolean) => void;
  className: string;
  children: ReactNode;
}) {
  if (!open)
    return (
      <button
        type="button"
        aria-label={t("Ver el panel de listas")}
        title={t("Ver el panel de listas")}
        onClick={() => onTurn(true)}
        className={`${ROUND} ${className}`}
      >
        <PanelLeftOpen className="size-4" />
      </button>
    );
  return (
    <nav
      data-ui={ui}
      aria-label={label}
      className={`sticky top-0 max-h-full gap-4 self-start border-r border-line pr-4 ${className}`}
    >
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">{head}</div>
        <button
          type="button"
          aria-label={t("Ocultar el panel")}
          title={t("Ocultar el panel")}
          onClick={() => onTurn(false)}
          className={ROUND}
        >
          <PanelLeftClose className="size-4" />
        </button>
      </div>
      {children}
    </nav>
  );
}

export function PanelGroup({ name, children }: { name: string; children: ReactNode }) {
  return (
    <details open className="group/list">
      <summary className="flex h-8 cursor-pointer list-none items-center gap-1 text-xs font-medium text-muted hover:text-fg">
        <ChevronDown aria-hidden="true" className="size-3.5 -rotate-90 group-open/list:rotate-0" />
        {name}
      </summary>
      <ul className="grid gap-0.5">{children}</ul>
    </details>
  );
}

export function PanelRow({
  data,
  on,
  label,
  count = "",
  onClick,
}: {
  data: Record<`data-${string}`, string>;
  on: boolean;
  label: string;
  count?: number | string;
  onClick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        {...data}
        aria-pressed={on}
        title={label}
        onClick={onClick}
        className={`flex min-h-10 w-full items-center gap-2 rounded-md px-2.5 text-left text-sm ${
          on ? "bg-elevated font-medium text-fg" : "text-muted hover:bg-elevated hover:text-fg"
        }`}
      >
        <span className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]">{label}</span>
        <span className="text-xs tabular-nums">{count}</span>
      </button>
    </li>
  );
}
