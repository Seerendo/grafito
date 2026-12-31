import { UserPlus } from "lucide-react";
import { useState } from "react";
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
import type { InTab } from "./ClinicScreen";
import { PATIENT_COLUMNS, PERSON_COLUMNS } from "./columns";
import { Making, type Made } from "./Making";
import { Empty, NoMatch } from "./parts";
import { personPlace } from "./sections";
import { nameOf } from "./text";
import { usePatients } from "./use-patients";

/** The patients, or everybody: each patient is a person, and not every person is a patient. */
export function Patients({ people = false, ...tab }: InTab & { people?: boolean }) {
  const { orgId, seen, onOpen } = tab;
  const registers = useCan(PERMISSION.clinicRegister);
  const appoints = useCan(PERMISSION.clinicAppoint);
  const [making, setMaking] = useState<Made | null>(null);
  const [picked, setPicked] = useState("");
  const [query, setQuery] = useState("");
  const [order, setOrder] = useState<PatientOrder>("-updated");
  const [page, setPage] = useState(0);
  const name = people ? "clinic-persons" : "clinic-patients";
  const columns = people ? PERSON_COLUMNS : PATIENT_COLUMNS;
  const chosen = useColumns(name, columns);
  const { found, failed, retry } = usePatients(orgId, { query, order, page, people }, seen);
  const one = found?.patients.find((patient) => patient.id === picked);
  const open = (id: string) => onOpen(people ? personPlace(id) : id);
  const make = (look: string) =>
    registers ? (
      <button
        type="button"
        onClick={() => setMaking({ what: people ? "person" : "patient" })}
        className={look}
      >
        <UserPlus className="size-4" aria-hidden="true" />
        {people ? t("Nueva persona") : t("Nuevo paciente")}
      </button>
    ) : null;
  return (
    <>
      {making ? <Making made={making} tab={tab} onBack={() => setMaking(null)} /> : null}
      <div className={making ? "hidden" : "h-full"}>
        <ListPage
          bar={
            <Bar chosen={one && nameOf(one)} onOpen={() => open(picked)}>
              {people && one && (registers || one.number !== null) ? (
                // The record of whoever has none yet is where they are given it.
                <button type="button" onClick={() => onOpen(one.id)} className={BAR}>
                  {one.number === null ? t("Registrar como paciente") : t("Ver paciente")}
                </button>
              ) : null}
              {appoints && one && one.number !== null ? (
                <button
                  type="button"
                  onClick={() => setMaking({ what: "appointment", patient: one })}
                  className={BAR}
                >
                  {t("Dar cita")}
                </button>
              ) : null}
            </Bar>
          }
          tools={
            <>
              <SearchField
                value={query}
                onChange={(text) => {
                  setQuery(text);
                  setPage(0);
                }}
                placeholder={people ? t("Buscar persona") : t("Buscar paciente")}
                className="h-11 min-w-52 flex-1"
              />
              <ColumnsButton columns={columns} chosen={chosen} />
              {make(PRIMARY)}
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
              name={name}
              label={people ? t("Personas") : t("Pacientes")}
              columns={chosen.shown}
              rows={found.patients}
              keyOf={(one) => one.id}
              chosen={picked}
              onChoose={setPicked}
              onOpen={(one) => open(one.id)}
              order={order}
              onOrder={(next) => {
                setOrder(next as PatientOrder);
                setPage(0);
              }}
            />
          ) : query.trim() ? (
            <NoMatch
              text={
                people
                  ? t("Nadie coincide con la búsqueda.")
                  : t("Ningún paciente coincide con la búsqueda.")
              }
              onClear={() => {
                setQuery("");
                setPage(0);
              }}
            >
              {make(PLAIN)}
            </NoMatch>
          ) : (
            <Empty text={people ? t("Todavía no hay personas.") : t("Todavía no hay pacientes.")}>
              {make(PLAIN)}
            </Empty>
          )}
        </ListPage>
      </div>
    </>
  );
}
