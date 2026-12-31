import { ClipboardPlus, UserPlus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { useCan } from "@/app/permissions";
import { ColumnsButton, DataTable } from "@/components/modules/DataTable";
import { Bar, ListPage, Said } from "@/components/modules/ListPage";
import { BAR, PLAIN, PRIMARY } from "@/components/modules/text";
import { useColumns } from "@/components/modules/use-columns";
import { NotRead } from "@/components/ui/NotRead";
import { Pager } from "@/components/ui/Pager";
import { SearchField } from "@/components/ui/SearchField";
import type { PatientOrder } from "@/domain/clinic";
import { PERMISSION } from "@/domain/permissions";
import { Admissions } from "./Admissions";
import type { InTab } from "./ClinicScreen";
import { PATIENT_COLUMNS } from "./columns";
import { Making, type Made } from "./Making";
import { Empty, NoMatch } from "./parts";
import { nameOf } from "./text";
import { usePatients } from "./use-patients";

const VIEWS = [
  ["patients", "Todos"],
  ["here", "Aquí ahora"],
  ["visits", "Admisiones"],
] as const;
type View = (typeof VIEWS)[number][0];
const STORE = "grafito-clinic-view";
const readView = (): View => {
  try {
    const saved = localStorage.getItem(STORE);
    return VIEWS.find(([id]) => id === saved)?.[0] ?? "patients";
  } catch {
    return "patients";
  }
};

/** The patients: all of them, those who are here now, and each time they came. */
export function Patients(tab: InTab) {
  const registers = useCan(PERMISSION.clinicRegister);
  const appoints = useCan(PERMISSION.clinicAppoint);
  const [wanted, setView] = useState(readView);
  const [making, setMaking] = useState<Made | null>(null);
  const view = registers ? wanted : "patients";
  const pick = (next: View) => {
    setView(next);
    try {
      localStorage.setItem(STORE, next);
    } catch {
      // It stays for as long as the window.
    }
  };
  const list = {
    ...tab,
    active: tab.active && !making,
    onMake: setMaking,
    registers,
    appoints,
    views: registers ? (
      <div
        role="group"
        aria-label={t("Mostrar")}
        className="flex shrink-0 rounded-md border border-line bg-inset p-1"
      >
        {VIEWS.map(([id, name]) => (
          <button
            key={id}
            type="button"
            aria-pressed={view === id}
            onClick={() => pick(id)}
            className="h-9 rounded px-3 text-sm text-muted hover:text-fg aria-pressed:bg-accent aria-pressed:text-accent-fg"
          >
            {t(name)}
          </button>
        ))}
      </div>
    ) : null,
    make: registers ? (
      <>
        <button type="button" onClick={() => setMaking({ what: "visit" })} className={PLAIN}>
          <ClipboardPlus className="size-4" aria-hidden="true" />
          {t("Nueva admisión")}
        </button>
        <button type="button" onClick={() => setMaking({ what: "patient" })} className={PRIMARY}>
          <UserPlus className="size-4" aria-hidden="true" />
          {t("Nuevo paciente")}
        </button>
      </>
    ) : null,
  };
  return (
    <>
      {making ? <Making made={making} tab={tab} onBack={() => setMaking(null)} /> : null}
      <div className={making ? "hidden" : "h-full"}>
        {view === "patients" ? (
          <PatientList {...list} />
        ) : (
          <Admissions key={view} {...list} all={view === "visits"} />
        )}
      </div>
    </>
  );
}

/** What each of the lists is given besides: which one it is, and what is made from it. */
export type InList = InTab & {
  views: ReactNode;
  make: ReactNode;
  registers: boolean;
  appoints: boolean;
  onMake: (made: Made) => void;
};

function PatientList({ orgId, seen, onOpen, views, make, registers, appoints, onMake }: InList) {
  const [picked, setPicked] = useState("");
  const [query, setQuery] = useState("");
  const [order, setOrder] = useState<PatientOrder>("-updated");
  const [page, setPage] = useState(0);
  const chosen = useColumns("clinic-patients", PATIENT_COLUMNS);
  const { found, failed, retry } = usePatients(orgId, { query, order, page }, seen);
  const one = found?.patients.find((patient) => patient.id === picked);
  const another = registers ? (
    <button type="button" onClick={() => onMake({ what: "patient" })} className={PLAIN}>
      <UserPlus className="size-4" aria-hidden="true" />
      {t("Nuevo paciente")}
    </button>
  ) : null;
  return (
    <ListPage
      bar={
        <Bar chosen={one && nameOf(one)} onOpen={() => onOpen(picked)}>
          {registers ? (
            <button
              type="button"
              onClick={() => onMake({ what: "visit", patient: one })}
              className={BAR}
            >
              {t("Admitir")}
            </button>
          ) : null}
          {appoints ? (
            <button
              type="button"
              onClick={() => onMake({ what: "appointment", patient: one })}
              className={BAR}
            >
              {t("Dar cita")}
            </button>
          ) : null}
        </Bar>
      }
      tools={
        <>
          {views}
          <SearchField
            value={query}
            onChange={(text) => {
              setQuery(text);
              setPage(0);
            }}
            placeholder={t("Buscar paciente")}
            className="h-11 min-w-52 flex-1"
          />
          <ColumnsButton columns={PATIENT_COLUMNS} chosen={chosen} />
          {make}
        </>
      }
      foot={
        found && (page > 0 || found.more) ? (
          <div className="shrink-0 border-t border-line px-3 py-1">
            <Pager page={page} more={found.more} onPage={setPage} />
          </div>
        ) : null
      }
    >
      {failed ? (
        <NotRead onRetry={retry} />
      ) : !found ? (
        <Said>
          <p className="text-sm text-muted">{t("Cargando…")}</p>
        </Said>
      ) : found.patients.length ? (
        <DataTable
          name="clinic-patients"
          label={t("Pacientes")}
          columns={chosen.shown}
          rows={found.patients}
          keyOf={(one) => one.id}
          chosen={picked}
          onChoose={setPicked}
          onOpen={(one) => onOpen(one.id)}
          order={order}
          onOrder={(next) => {
            setOrder(next as PatientOrder);
            setPage(0);
          }}
        />
      ) : query.trim() ? (
        <NoMatch
          text={t("Ningún paciente coincide con la búsqueda.")}
          onClear={() => {
            setQuery("");
            setPage(0);
          }}
        >
          {another}
        </NoMatch>
      ) : (
        <Empty text={t("Todavía no hay pacientes.")}>{another}</Empty>
      )}
    </ListPage>
  );
}
