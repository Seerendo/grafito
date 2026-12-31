import { X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { t } from "@/app/i18n";
import { useContextMenu } from "@/components/ui/use-context-menu";
import { Sure } from "@/components/ui/Sure";
import { useTabDrag } from "@/components/ui/use-tab-drag";
import type { Tab, useTabs } from "./tabs";

/** The tabs that are open, on top of the window, as the windows are in the bar outside. */
export function TabStrip({
  tabs,
  active,
  lookOf,
}: {
  tabs: ReturnType<typeof useTabs>;
  active: string;
  lookOf: (key: string) => { name: string; icon: LucideIcon };
}) {
  const [leaving, setLeaving] = useState<Tab[] | null>(null);
  const menu = useContextMenu();
  const close = (...gone: Tab[]) =>
    gone.some((tab) => tab.dirty) ? setLeaving(gone) : tabs.close(...gone.map(({ key }) => key));
  const openMenu = (event: MouseEvent, tab: Tab) => {
    const others = tabs.list.filter((one) => one !== tab);
    const after = tabs.list.slice(tabs.list.indexOf(tab) + 1);
    menu.open(event, [
      { label: t("Abrir"), onClick: () => tabs.open(tab.key, false) },
      ...(tab.key === tabs.passing
        ? [{ label: t("Mantener abierta"), onClick: () => tabs.open(tab.key) }]
        : []),
      // The last one stays.
      ...(others.length
        ? [
            { label: t("Cerrar"), onClick: () => close(tab) },
            { label: t("Cerrar las demás"), onClick: () => close(...others) },
          ]
        : []),
      ...(after.length
        ? [{ label: t("Cerrar las de la derecha"), onClick: () => close(...after) }]
        : []),
    ]);
  };
  return (
    <div
      role="tablist"
      data-ui="module-tabs"
      className="flex min-w-0 flex-1 [scrollbar-width:thin] items-stretch gap-1 overflow-x-auto px-1 pt-1"
    >
      {tabs.list.map((tab) => (
        <OneTab
          key={tab.key}
          tab={tab}
          look={lookOf(tab.key)}
          on={tab.key === active}
          passing={tab.key === tabs.passing}
          alone={tabs.list.length === 1}
          onOpen={(keep) => tabs.open(tab.key, keep)}
          onClose={() => close(tab)}
          onMenu={(event) => openMenu(event, tab)}
          onMove={(to) => tabs.move(tab.key, to)}
        />
      ))}
      {leaving ? (
        <Sure
          title={t("¿Salir sin guardar?")}
          text={t("Se pierden los cambios que no has guardado.")}
          action={t("Salir sin guardar")}
          onClose={() => setLeaving(null)}
          onYes={async () => {
            tabs.close(...leaving.map(({ key }) => key));
            setLeaving(null);
          }}
        />
      ) : null}
      {menu.element}
    </div>
  );
}

function OneTab({
  tab,
  look: { name, icon: Icon },
  on,
  passing,
  alone,
  onOpen,
  onClose,
  onMenu,
  onMove,
}: {
  tab: Tab;
  look: { name: string; icon: LucideIcon };
  on: boolean;
  passing: boolean;
  alone: boolean;
  onOpen: (keep: boolean) => void;
  onClose: () => void;
  onMenu: (event: MouseEvent) => void;
  onMove: (to: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const { moving, handlers } = useTabDrag(onMove);
  useEffect(() => {
    if (on) box.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [on]);
  const title = tab.title ?? name;
  return (
    <div
      ref={box}
      data-tab={tab.key}
      {...handlers}
      onDoubleClick={() => onOpen(true)}
      onContextMenu={onMenu}
      onAuxClick={(event) => {
        if (event.button === 1 && !alone) onClose();
      }}
      className={`flex max-w-56 shrink-0 items-center rounded-t-md border border-b-0 text-sm ${on ? "border-line bg-bg text-fg" : "border-transparent text-muted hover:bg-elevated hover:text-fg"} ${moving ? "relative z-10 shadow-lg" : ""}`}
    >
      <button
        type="button"
        role="tab"
        aria-selected={on}
        title={title}
        onClick={() => onOpen(false)}
        className="flex h-10 min-w-0 items-center gap-2 pr-2 pl-3 @3xl:h-9"
      >
        <Icon aria-hidden="true" className={`size-4 shrink-0 ${on ? "text-accent" : ""}`} />
        <span className={`truncate ${passing ? "italic" : ""}`}>{title}</span>
        {tab.dirty ? (
          <span
            role="img"
            aria-label={t("Sin guardar")}
            title={t("Sin guardar")}
            className="size-2 shrink-0 rounded-full bg-accent"
          />
        ) : null}
      </button>
      {alone ? null : (
        <button
          type="button"
          aria-label={t("Cerrar {0}", { 0: title })}
          title={t("Cerrar")}
          onClick={onClose}
          data-tab-close
          className="mr-1 grid size-8 shrink-0 place-items-center rounded text-faint hover:bg-elevated hover:text-fg @3xl:size-6"
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      )}
    </div>
  );
}
