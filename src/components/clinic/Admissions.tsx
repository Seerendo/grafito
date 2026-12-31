import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { ColumnsButton, DataTable } from "@/components/modules/DataTable";
import { Bar, ListPage, Said } from "@/components/modules/ListPage";
import { Problem } from "@/components/modules/parts";
import { BAR } from "@/components/modules/text";
import { useColumns } from "@/components/modules/use-columns";
import { NotRead } from "@/components/ui/NotRead";
import { Pager } from "@/components/ui/Pager";
import { SearchField } from "@/components/ui/SearchField";
import type { Admission as Admitted } from "@/domain/clinic";
import { admissionBoard } from "@/server/clinic-admission.functions";
import { ADMISSION_COLUMNS } from "./columns";
import { Empty, NoMatch } from "./parts";
import { nameOf } from "./text";
import type { InList } from "./Patients";
import { visitPlace } from "./sections";
import { Steps } from "./Steps";

const EVERY_MS = 30_000;

/** Who is here now, or everybody who came. */
export function Admissions({
  orgId,
  active,
  seen,
  onOpen,
  onChanged,
  views,
  make,
  all,
}: InList & { all: boolean }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [found, setFound] = useState<{
    waiting: Admitted[];
    more: boolean;
    query: string;
  } | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState("");
  const chosen = useColumns("clinic-admissions", ADMISSION_COLUMNS);
  const turn = useRef(0);
  const load = useCallback(async () => {
    const mine = ++turn.current;
    const answer = await admissionBoard({ data: { orgId, all, query, page } }).catch(() => null);
    if (mine !== turn.current) return;
    setFailed(!answer?.ok);
    if (answer?.ok) setFound({ ...answer, query });
  }, [orgId, all, query, page]);
  useEffect(() => {
    const wait = setTimeout(() => void load(), query ? 300 : 0);
    return () => clearTimeout(wait);
  }, [load, seen, query]);
  // Only what is in sight is kept up to date.
  useEffect(() => {
    if (!active || all) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, EVERY_MS);
    return () => window.clearInterval(timer);
  }, [active, all, load]);
  const one = found?.waiting.find((admission) => admission.id === picked);
  return (
    <ListPage
      bar={
        <Bar chosen={one && nameOf(one.patient)} onOpen={() => onOpen(visitPlace(picked))}>
          {one ? (
            <>
              <button type="button" onClick={() => onOpen(one.patient.id)} className={BAR}>
                {t("Ver ficha")}
              </button>
              <Steps
                key={one.id}
                admission={one}
                small
                onError={setError}
                onDone={async () => {
                  await load();
                  onChanged();
                }}
              />
            </>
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
            placeholder={t("Buscar por paciente")}
            className="h-11 min-w-52 flex-1"
          />
          <ColumnsButton columns={ADMISSION_COLUMNS} chosen={chosen} />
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
      <div className="flex h-full flex-col">
        {error ? (
          <Said>
            <Problem>{error}</Problem>
          </Said>
        ) : null}
        <div className="min-h-0 flex-1">
          {/* What was there stays while it cannot be read again, but not as what another search finds. */}
          {failed && found?.query !== query ? (
            <NotRead onRetry={() => void load()} />
          ) : !found ? (
            <Said>
              <p className="text-sm text-muted">{t("Cargando…")}</p>
            </Said>
          ) : found.waiting.length ? (
            <DataTable
              name="clinic-board"
              label={t("Admisiones")}
              columns={chosen.shown}
              rows={found.waiting}
              keyOf={(one) => one.id}
              chosen={picked}
              onChoose={setPicked}
              onOpen={(one) => onOpen(visitPlace(one.id))}
            />
          ) : query.trim() ? (
            <NoMatch
              text={t("Ninguna admisión coincide con la búsqueda.")}
              onClear={() => {
                setQuery("");
                setPage(0);
              }}
            />
          ) : (
            <Empty text={all ? t("Todavía no hay admisiones.") : t("No hay nadie esperando.")} />
          )}
        </div>
      </div>
    </ListPage>
  );
}
