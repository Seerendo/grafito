import { PanelLeft } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { tellClinicChanged } from "@/app/calendar/clinic-appointments";
import { t } from "@/app/i18n";
import { usePermissions } from "@/app/permissions";
import { useHoldWindow, useWindowRefresh, useWindowView } from "@/app/window-context";
import { WindowScreen } from "@/components/chrome/WindowScreen";
import { Problem } from "@/components/modules/parts";
import { useTabs, useWhenSeen, type Tab } from "@/components/modules/tabs";
import { useRowMenu } from "@/components/modules/use-row-menu";
import { TabStrip } from "@/components/modules/TabStrip";
import { Sure } from "@/components/ui/Sure";
import { Select } from "@/components/ui/Select";
import type { ClinicCentre } from "@/domain/clinic";
import { useCurrentUser } from "@/lib/auth/use-current-user";
import { clinicReach } from "@/server/clinic.functions";
import { AppointmentPage } from "./AppointmentPage";
import { Appointments } from "./Appointments";
import { Care, CarePage, RecordPage } from "./Care";
import { Catalogs } from "./Catalogs";
import { Menu } from "./Menu";
import { Empty } from "./parts";
import { Nursing, NursingPage } from "./Nursing";
import { PatientPage } from "./PatientPage";
import { Patients } from "./Patients";
import { lookOf, placeOf, sectionsFor, type SectionId } from "./sections";

const FOLDED = "grafito-clinic-menu";
const readFolded = (): boolean => {
  try {
    return localStorage.getItem(FOLDED) === "0";
  } catch {
    return false;
  }
};

/** Salud: the patients of a centre at a time (docs/HIS-DESIGN.md). */
export function ClinicScreen() {
  const [view, setView] = useWindowView("module");
  const place = view?.id === "clinic" ? view.place : undefined;
  // They were sections of their own.
  const wanted =
    place === "admission" || place?.startsWith("visit-")
      ? "patients"
      : place === "services"
        ? "catalogs"
        : place;
  const userId = useCurrentUser()?.id ?? "";
  const can = usePermissions();
  const sections = sectionsFor(can);
  const first = sections[0];
  /** On a narrow window the menu is over the rest, and only when it is asked for. */
  const [over, setOver] = useState(false);
  const [folded, setFolded] = useState(readFolded);
  const [centres, setCentres] = useState<ClinicCentre[] | null>(null);
  const [orgId, setOrgId] = useState("");
  const [error, setError] = useState("");
  /** What was changed or asked again: every list reads itself. */
  const [seen, setSeen] = useState(0);
  /** Only what was asked again: opening a patient is written down, and is not done for nothing. */
  const [asked, setAsked] = useState(0);
  const changed = useCallback(() => {
    setSeen((count) => count + 1);
    tellClinicChanged();
  }, []);
  useWindowRefresh(() => {
    changed();
    setAsked((count) => count + 1);
  });

  useEffect(() => {
    let on = true;
    void clinicReach({ data: {} })
      .catch(() => null)
      .then((answer) => {
        if (!on) return;
        setError(answer?.ok ? "" : (answer?.error ?? "No se pudo completar."));
        if (!answer?.ok) return;
        setCentres(answer.centres);
        setOrgId((had) =>
          answer.centres.some((one) => one.id === had) ? had : (answer.centres[0]?.id ?? ""),
        );
      });
    return () => {
      on = false;
    };
  }, [asked]);

  if (!centres || !orgId || !first)
    return (
      <WindowScreen>
        <div className="p-4">
          <Problem>{error ? t(error) : ""}</Problem>
          {error ? null : !centres ? (
            <p className="text-sm text-muted">{t("Cargando…")}</p>
          ) : (
            <Empty text={t("No perteneces a ninguna organización con Salud.")} />
          )}
        </div>
      </WindowScreen>
    );
  const fold = () => {
    setFolded(!folded);
    try {
      localStorage.setItem(FOLDED, folded ? "1" : "0");
    } catch {
      // It stays for as long as the window.
    }
  };
  return (
    <Workspace
      store={`grafito-clinic-tabs:${userId}`}
      active={wanted ?? first}
      onShow={(place) => {
        setOver(false);
        setView({ kind: "module", id: "clinic", place });
      }}
      sections={sections}
      centres={centres}
      orgId={orgId}
      seen={seen}
      asked={asked}
      onChanged={changed}
      menu={{ over, folded, onOver: () => setOver(!over), onFold: fold }}
      side={(section, onPick, onLeave) => (
        <>
          {centres.length > 1 ? (
            <Select
              label={t("Organización")}
              value={orgId}
              // Its sections begin again: what is being written in them is not lost for nothing.
              onChange={(id) => onLeave(() => setOrgId(id))}
              className="m-2 text-sm"
            >
              {centres.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name}
                </option>
              ))}
            </Select>
          ) : null}
          <div className="min-h-0 flex-1">
            <Menu section={section} can={can} onPick={onPick} />
          </div>
        </>
      )}
    />
  );
}

/** What every tab is given. */
export type InTab = {
  orgId: string;
  centres: ClinicCentre[];
  /** Whether it is the one in sight. */
  active: boolean;
  seen: number;
  asked: number;
  onOpen: (place: string) => void;
  /** It is now something else: what was being made in it is made. */
  onSwap: (place: string) => void;
  onChanged: () => void;
  onTell: (change: Omit<Tab, "key">) => void;
};

function Workspace({
  store,
  active,
  onShow,
  sections,
  centres,
  orgId,
  seen,
  asked,
  onChanged,
  menu,
  side,
}: {
  store: string;
  active: string;
  onShow: (place: string) => void;
  sections: SectionId[];
  centres: ClinicCentre[];
  orgId: string;
  seen: number;
  asked: number;
  onChanged: () => void;
  menu: { over: boolean; folded: boolean; onOver: () => void; onFold: () => void };
  side: (
    section: SectionId | null,
    onPick: (id: SectionId, keep: boolean) => void,
    onLeave: (go: () => void) => void,
  ) => ReactNode;
}) {
  const tabs = useTabs(store, active, onShow);
  /** What is done once it is sure that what is not saved is lost. */
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  useHoldWindow(
    tabs.list.some((one) => one.dirty),
    (close) => setLeaving(() => close),
  );
  const leave = (go: () => void) =>
    tabs.list.some((one) => one.dirty && placeOf(one.key).kind === "section")
      ? setLeaving(() => go)
      : go();
  /** Those that were in sight once: the rest are not read until they are. */
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set([active]));
  if (!opened.has(active)) setOpened(new Set([...opened, active]));
  const place = placeOf(active);
  const toggle = (narrow: boolean) => (
    <button
      type="button"
      aria-label={t("Menú")}
      title={t("Menú")}
      aria-expanded={narrow ? menu.over : !menu.folded}
      onClick={narrow ? menu.onOver : menu.onFold}
      className={`size-11 shrink-0 place-items-center text-muted hover:text-fg ${narrow ? "grid @3xl:hidden" : "hidden @3xl:grid"}`}
    >
      <PanelLeft aria-hidden="true" className="size-4" />
    </button>
  );
  return (
    <WindowScreen>
      <div className="flex shrink-0 items-end border-b border-line bg-surface">
        {toggle(true)}
        {toggle(false)}
        <TabStrip tabs={tabs} active={active} lookOf={lookOf} />
      </div>
      <div className="flex min-h-0 flex-1">
        <aside
          data-ui="clinic-menu"
          className={`min-h-0 flex-col border-line bg-surface @3xl:w-64 @3xl:shrink-0 @3xl:border-r ${menu.over ? "flex flex-1 @3xl:flex-none" : "hidden"} ${menu.folded ? "@3xl:hidden" : "@3xl:flex"}`}
        >
          {side(place.kind === "section" ? place.id : null, tabs.open, leave)}
        </aside>
        <div className={`min-h-0 min-w-0 flex-1 @3xl:block ${menu.over ? "hidden" : ""}`}>
          {tabs.list.map(({ key }) =>
            opened.has(key) ? (
              <TabBody
                key={key}
                place={key}
                sections={sections}
                active={key === active}
                orgId={orgId}
                centres={centres}
                seen={seen}
                asked={asked}
                onOpen={tabs.open}
                onSwap={(to) => tabs.swap(key, to)}
                onChanged={onChanged}
                tell={tabs.tell}
              />
            ) : null,
          )}
        </div>
      </div>
      {leaving ? (
        <Sure
          title={t("¿Salir sin guardar?")}
          text={t("Se pierden los cambios que no has guardado.")}
          action={t("Salir sin guardar")}
          onClose={() => setLeaving(null)}
          onYes={async () => {
            setLeaving(null);
            leaving();
          }}
        />
      ) : null}
    </WindowScreen>
  );
}

function TabBody({
  place: key,
  sections,
  tell,
  ...rest
}: Omit<InTab, "onTell"> & {
  place: string;
  sections: SectionId[];
  tell: (key: string, change: Omit<Tab, "key">) => void;
}) {
  const onTell = useCallback((change: Omit<Tab, "key">) => tell(key, change), [tell, key]);
  const menu = useRowMenu();
  const inside: InTab = {
    ...rest,
    seen: useWhenSeen(rest.seen, rest.active),
    asked: useWhenSeen(rest.asked, rest.active),
    onTell,
  };
  const place = placeOf(key);
  const draw = () => {
    if (place.kind === "patient") return <PatientPage id={place.id} {...inside} />;
    if (place.kind === "person") return <PatientPage id={place.id} person {...inside} />;
    if (place.kind === "appointment") return <AppointmentPage id={place.id} {...inside} />;
    if (place.kind === "nursing")
      return sections.includes("nursing") ? (
        <NursingPage id={place.id} {...inside} />
      ) : (
        <Empty text={t("No tienes permiso para verlo.")} />
      );
    if (place.kind === "care" || place.kind === "record")
      return !sections.includes("care") ? (
        <Empty text={t("No tienes permiso para verlo.")} />
      ) : place.kind === "care" ? (
        <CarePage id={place.id} {...inside} />
      ) : (
        <RecordPage id={place.id} {...inside} />
      );
    if (!sections.includes(place.id)) return <Empty text={t("No tienes permiso para verlo.")} />;
    if (place.id === "catalogs") return <Catalogs key={rest.orgId} {...inside} />;
    if (place.id === "appointments") return <Appointments key={rest.orgId} {...inside} />;
    if (place.id === "nursing") return <Nursing key={rest.orgId} {...inside} />;
    if (place.id === "care") return <Care key={rest.orgId} {...inside} />;
    if (place.id === "persons") return <Patients key={rest.orgId} people {...inside} />;
    // Another centre is another list, from its start.
    return <Patients key={rest.orgId} {...inside} />;
  };
  return (
    <div
      data-ui="module-tab"
      onContextMenu={menu.onContextMenu}
      className={`h-full ${rest.active ? "" : "hidden"}`}
    >
      {draw()}
      {menu.element}
    </div>
  );
}
