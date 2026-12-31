import { ArrowLeft, Upload } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { intl, t } from "@/app/i18n";
import { DataTable } from "@/components/modules/DataTable";
import { ListPage, Said } from "@/components/modules/ListPage";
import { Problem } from "@/components/modules/parts";
import { moment, PRIMARY } from "@/components/modules/text";
import type { Column } from "@/components/modules/use-columns";
import { NotRead } from "@/components/ui/NotRead";
import { Pager } from "@/components/ui/Pager";
import { SearchField } from "@/components/ui/SearchField";
import {
  CODE_NAMES,
  shownCode,
  type ClinicCode,
  type CodeSource,
  type CodeSystem,
} from "@/domain/clinic-codes";
import { CodesFileError, codesIn } from "@/domain/clinic-codes-file";
import { uuid } from "@/lib/uuid";
import { clinicCodes, loadClinicCodes } from "@/server/clinic-catalog.functions";
import { Empty, NoMatch } from "./parts";

const SLICE = 2_000;
type Found = { codes: ClinicCode[]; more: boolean; source: CodeSource | null; loads: boolean };

/** An international list: it is looked at here, and it comes whole from its official file. */
export function Codes({ system, onBack }: { system: CodeSystem; onBack: () => void }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [picked, setPicked] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState("");
  /** How much of a file is in, of a hundred. */
  const [loaded, setLoaded] = useState<number | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const turn = useRef(0);
  const read = useCallback(async () => {
    const mine = ++turn.current;
    const answer = await clinicCodes({ data: { system, query, page } }).catch(() => null);
    if (mine !== turn.current) return;
    setFailed(!answer?.ok);
    if (answer?.ok) setFound(answer);
  }, [system, query, page]);
  useEffect(() => {
    const timer = window.setTimeout(() => void read(), query ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [read, query]);
  const load = async (chosen: File) => {
    setError("");
    setLoaded(0);
    try {
      const data = new Uint8Array(await chosen.arrayBuffer());
      const codes = await codesIn(system, { name: chosen.name, data });
      const loadId = uuid();
      for (let at = 0; at < codes.length; at += SLICE) {
        const last = at + SLICE >= codes.length;
        const answer = await loadClinicCodes({
          data: {
            system,
            loadId,
            codes: codes.slice(at, at + SLICE),
            ...(last ? { file: chosen.name.slice(0, 200) } : {}),
          },
        });
        if (!answer.ok) throw new CodesFileError(answer.error);
        setLoaded(Math.round((Math.min(at + SLICE, codes.length) / codes.length) * 100));
      }
      setQuery("");
      setPage(0);
      await read();
    } catch (problem) {
      setError(
        t(problem instanceof CodesFileError ? problem.message : "No se pudo leer ese archivo."),
      );
    } finally {
      setLoaded(null);
    }
  };
  const columns: Column<ClinicCode>[] = [
    {
      id: "code",
      name: "Código",
      cell: ({ code }) => <span className="font-mono">{shownCode(system, code)}</span>,
    },
    {
      id: "name",
      name: "Nombre",
      cell: ({ name }) => (
        <span className="block min-w-64 whitespace-normal [overflow-wrap:anywhere]">{name}</span>
      ),
    },
  ];
  const source = found?.source;
  return (
    <div
      className="h-full"
      data-ui="clinic-codes"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || loaded !== null) return;
        event.preventDefault();
        onBack();
      }}
    >
      <ListPage
        tools={
          <>
            <button
              type="button"
              aria-label={t("Volver")}
              title={t("Volver")}
              autoFocus
              disabled={loaded !== null}
              onClick={onBack}
              className="grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg disabled:opacity-40"
            >
              <ArrowLeft className="size-5" aria-hidden="true" />
            </button>
            <h2 className="font-serif text-xl [overflow-wrap:anywhere]">{t(CODE_NAMES[system])}</h2>
            <SearchField
              value={query}
              onChange={(text) => {
                setQuery(text);
                setPage(0);
              }}
              placeholder={t("Buscar en el catálogo")}
              className="h-11 min-w-52 flex-1"
            />
            {found?.loads ? (
              <>
                <input
                  ref={file}
                  type="file"
                  hidden
                  accept=".zip,.xlsx,.csv,.txt"
                  aria-label={t("Cargar archivo oficial")}
                  onChange={(event) => {
                    const [chosen] = event.target.files ?? [];
                    event.target.value = "";
                    if (chosen) void load(chosen);
                  }}
                />
                <button
                  type="button"
                  disabled={loaded !== null}
                  onClick={() => file.current?.click()}
                  className={PRIMARY}
                >
                  <Upload className="size-4" aria-hidden="true" />
                  {loaded === null
                    ? t("Cargar archivo oficial")
                    : t("Cargando… {0} %", { 0: loaded })}
                </button>
              </>
            ) : null}
          </>
        }
        bar={
          error ? (
            <div className="border-b border-line px-3 py-2">
              <Problem>{error}</Problem>
            </div>
          ) : null
        }
        foot={
          source ? (
            <div className="flex shrink-0 flex-wrap items-center gap-x-3 border-t border-line px-3 py-1 text-xs text-muted">
              <p className="min-w-0 flex-1 py-2 [overflow-wrap:anywhere]">
                {[
                  t("{0} códigos", { 0: source.codes.toLocaleString(intl()) }),
                  source.file,
                  moment(source.at),
                  // Its licence asks for it wherever the list is shown.
                  ...(system === "loinc" ? ["LOINC® · loinc.org/license"] : []),
                ].join(" · ")}
              </p>
              <Pager page={page} more={found.more} onPage={setPage} />
            </div>
          ) : null
        }
      >
        {failed ? (
          <NotRead onRetry={() => void read()} />
        ) : !found ? (
          <Said>
            <p className="text-sm text-muted">{t("Cargando…")}</p>
          </Said>
        ) : found.codes.length ? (
          <DataTable
            name="clinic-codes-table"
            label={t(CODE_NAMES[system])}
            columns={columns}
            rows={found.codes}
            keyOf={({ code }) => code}
            chosen={picked}
            onChoose={setPicked}
            onOpen={({ code }) => setPicked(code)}
          />
        ) : query.trim() ? (
          <NoMatch text={t("Nada coincide con la búsqueda.")} onClear={() => setQuery("")} />
        ) : (
          <Empty text={t("Todavía no hay nada aquí.")} />
        )}
      </ListPage>
    </div>
  );
}
