import { CircleAlert, Download, FileSpreadsheet, Server } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/app/i18n";
import { bearerHeader } from "@/lib/auth/bearer";
import { PLAIN, showTime } from "@/app/projects/look";
import { QUIET, SECTION, useSender } from "@/app/projects/setup";
import { failed, localDay } from "@/app/projects/work";
import { Sure } from "@/components/chat/Sure";
import { importMove, importsList } from "@/server/imports.functions";
import type { ListedImport, RowState } from "@/server/imports/store";
import type { ReadProject } from "@/server/projects/projects";
import { Alert } from "../setup/Bits";
import { Prepare } from "./Prepare";
import { Report } from "./Report";
import { ServerDialog } from "./ServerDialog";

const STATE: Record<ListedImport["state"], string> = {
  reading: "Leyendo…",
  draft: "Por preparar",
  running: "Trayendo…",
  done: "Terminada",
  paused: "En pausa",
  failed: "No se pudo leer",
  undoing: "Deshaciendo…",
  undone: "Deshecha",
};
const BUSY = new Set<ListedImport["state"]>(["reading", "running", "undoing"]);
const EVERY_MS = 3_000;

const sum = (counts: Partial<Record<RowState, number>>, ...states: RowState[]) =>
  states.reduce((all, state) => all + (counts[state] ?? 0), 0);

/** What comes from other tools and what goes out whole, for who manages the project. */
export function ImportTab({
  project,
  onOpen,
}: {
  project: ReadProject;
  onOpen: (ref: string) => void;
}) {
  const [imports, setImports] = useState<ListedImport[] | null>(null);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [asking, setAsking] = useState(false);
  const [preparing, setPreparing] = useState<string | null>(null);
  const [reading, setReading] = useState<ListedImport | null>(null);
  const [undoing, setUndoing] = useState<ListedImport | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const load = useCallback(async () => {
    const answer = await importsList({ data: { projectId: project.id } }).catch(() => null);
    if (answer?.ok) setImports(answer.imports);
    else setError(failed(answer).error);
  }, [project.id]);
  useEffect(() => void load(), [load]);
  const going = imports?.some((one) => BUSY.has(one.state)) ?? false;
  useEffect(() => {
    if (!going) return;
    const timer = setInterval(() => void load(), EVERY_MS);
    return () => clearInterval(timer);
  }, [going, load]);
  const { busy, send } = useSender(load);
  const move = (one: ListedImport, what: "start" | "pause" | "drop" | "undo") =>
    void send(one.id, () => importMove({ data: { id: one.id, move: what } }));

  const upload = async (file: File) => {
    setSending(true);
    setError("");
    const answer = await fetch(
      `/api/projects/import/${project.id}?name=${encodeURIComponent(file.name)}`,
      {
        method: "POST",
        body: file,
        headers: { "content-type": "application/octet-stream", ...bearerHeader() },
      },
    )
      .then(async (it) => (await it.json()) as { id?: string; error?: string })
      .catch(() => null);
    setSending(false);
    if (!answer?.id) return setError(answer?.error ?? "No se pudo completar.");
    setPreparing(answer.id);
    void load();
  };

  // Not a plain link: over HTTP the session goes in a header, which a link does not carry.
  const takeOut = async () => {
    setSending(true);
    setError("");
    const saved = await fetch(`/api/projects/export/${project.id}?today=${localDay()}`, {
      headers: bearerHeader(),
    })
      .then(async (answer) => {
        if (!answer.ok) return false;
        const url = URL.createObjectURL(await answer.blob());
        const link = document.createElement("a");
        link.href = url;
        link.download = `${project.code}.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
        return true;
      })
      .catch(() => false);
    setSending(false);
    if (!saved) setError("No se pudo descargar");
  };

  if (preparing)
    return (
      <Prepare
        id={preparing}
        onClose={() => {
          setPreparing(null);
          void load();
        }}
      />
    );
  return (
    <div data-ui="imports" className="grid grid-cols-1 gap-4">
      <Alert text={error} />
      {project.archived ? null : (
        <section className={SECTION}>
          <h2 className="text-base font-semibold">{t("Traer de otra herramienta")}</h2>
          <p className="max-w-prose text-sm text-muted">
            {t(
              "Antes de traer nada verás qué entra y qué no tiene sitio aquí. Traer otra vez lo mismo no lo repite, y se puede deshacer.",
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <input
              ref={picker}
              type="file"
              accept=".csv,.tsv,.txt,.xlsx"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void upload(file);
              }}
            />
            <button
              type="button"
              disabled={sending}
              onClick={() => picker.current?.click()}
              className={PLAIN}
            >
              <FileSpreadsheet className="size-4" />
              {sending ? t("Leyendo…") : t("Una tabla (CSV o XLSX)")}
            </button>
            <button type="button" onClick={() => setAsking(true)} className={PLAIN}>
              <Server className="size-4" />
              {t("Un proyecto de OpenProject")}
            </button>
          </div>
        </section>
      )}
      {imports?.length ? (
        <section className={SECTION}>
          <h2 className="text-base font-semibold">{t("Importaciones")}</h2>
          <ul className="divide-y divide-line">
            {imports.map((one) => {
              const { counts, rest } = one;
              const all = [...Object.values(counts), ...Object.values(rest)];
              const left = sum(counts, "waiting", "made", "undo") + sum(rest, "waiting");
              const failures = sum(counts, "failed") + sum(rest, "failed");
              return (
                <li key={one.id} data-import={one.label} className="grid gap-2 py-3 text-sm">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <div className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
                      <p className="font-medium">{one.label}</p>
                      <p className="text-xs text-muted">
                        {[
                          t(STATE[one.state]),
                          one.source === "openproject" ? "OpenProject" : t("Tabla"),
                          one.by,
                          showTime(one.at),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                      <p className="text-xs text-muted">
                        {[
                          sum(counts, "made", "done") &&
                            t("Traídos: {0}", { 0: sum(counts, "made", "done") }),
                          sum(counts, "same") && t("Ya estaban: {0}", { 0: sum(counts, "same") }),
                          sum(counts, "differs") &&
                            t("Con cambios allí: {0}", { 0: sum(counts, "differs") }),
                          failures && t("No entraron: {0}", { 0: failures }),
                          sum(counts, "undone") &&
                            t("Deshechos: {0}", { 0: sum(counts, "undone") }),
                          sum(counts, "kept") &&
                            t("Se quedan porque alguien los cambió: {0}", {
                              0: sum(counts, "kept"),
                            }),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    </div>
                    {one.state === "draft" && !project.archived ? (
                      <button type="button" onClick={() => setPreparing(one.id)} className={QUIET}>
                        {t("Preparar")}
                      </button>
                    ) : null}
                    {one.state === "running" ? (
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => move(one, "pause")}
                        className={QUIET}
                      >
                        {t("Pausar")}
                      </button>
                    ) : null}
                    {one.state === "paused" ? (
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => move(one, "start")}
                        className={QUIET}
                      >
                        {t("Continuar")}
                      </button>
                    ) : null}
                    {["running", "paused", "done", "undone"].includes(one.state) ? (
                      <button type="button" onClick={() => setReading(one)} className={QUIET}>
                        {t("Ver el informe")}
                      </button>
                    ) : null}
                    {["done", "paused"].includes(one.state) && sum(counts, "made", "done") ? (
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => setUndoing(one)}
                        className={QUIET}
                      >
                        {t("Deshacer")}
                      </button>
                    ) : null}
                    {["draft", "reading", "failed"].includes(one.state) ? (
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => move(one, "drop")}
                        className={QUIET}
                      >
                        {t("Quitar")}
                      </button>
                    ) : null}
                  </div>
                  {BUSY.has(one.state) && all.length && one.state !== "reading" ? (
                    <progress
                      aria-label={t(STATE[one.state])}
                      max={all.reduce((a, b) => a + b, 0)}
                      value={all.reduce((a, b) => a + b, 0) - left}
                      className="h-2 w-full accent-accent"
                    />
                  ) : null}
                  {one.problem ? (
                    <p role="status" className="flex items-start gap-2 text-danger">
                      <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                      {t(one.problem)}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      <section className={SECTION}>
        <h2 className="text-base font-semibold">{t("Llevar el proyecto entero")}</h2>
        <p className="max-w-prose text-sm text-muted">
          {t(
            "Un archivo JSON con los paquetes que ves, sus campos y lo que une a unos con otros. Los listados y las horas se descargan en CSV o XLSX desde su pantalla.",
          )}
        </p>
        <button
          type="button"
          disabled={sending}
          onClick={() => void takeOut()}
          className={`${PLAIN} justify-self-start`}
        >
          <Download className="size-4" />
          {t("Descargar en JSON")}
        </button>
      </section>
      {asking ? (
        <ServerDialog
          projectId={project.id}
          onClose={() => setAsking(false)}
          onDone={() => {
            setAsking(false);
            void load();
          }}
        />
      ) : null}
      {reading ? (
        <Report
          one={reading}
          onOpen={onOpen}
          onClose={() => {
            setReading(null);
            void load();
          }}
        />
      ) : null}
      {undoing ? (
        <Sure
          title={t("Deshacer la importación")}
          text={t(
            "Lo que trajo y nadie ha tocado va a la papelera, con sus comentarios, archivos y horas. Lo que alguien haya cambiado se queda.",
          )}
          action={t("Deshacer")}
          onClose={() => setUndoing(null)}
          onYes={async () => {
            move(undoing, "undo");
            setUndoing(null);
          }}
        />
      ) : null}
    </div>
  );
}
