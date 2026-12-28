import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { t } from "@/app/i18n";
import { PLAIN, PRIMARY } from "@/app/projects/look";
import { QUIET, SECTION } from "@/app/projects/setup";
import { failed } from "@/app/projects/work";
import { Select } from "@/components/ui/Select";
import type { Settings, Word } from "@/domain/imports/items";
import { importMove, importRead, importSettings } from "@/server/imports.functions";
import { Labeled } from "../parts";
import { Actions, Alert, Check } from "../setup/Bits";

type Read = Extract<Awaited<ReturnType<typeof importRead>>, { ok: true }>;

const PLACES: [string, string][] = [
  ["id", "Identificador"],
  ["title", "Título"],
  ["description", "Descripción"],
  ["type", "Tipo"],
  ["status", "Estado"],
  ["priority", "Prioridad"],
  ["severity", "Gravedad"],
  ["assignee", "Asignado"],
  ["responsible", "Responsable"],
  ["author", "Quién lo creó"],
  ["parent", "Dentro de (identificador)"],
  ["follows", "Va después de (identificadores)"],
  ["version", "Versión prevista"],
  ["labels", "Etiquetas"],
  ["startDate", "Empieza"],
  ["endDate", "Termina"],
  ["deadline", "Límite"],
  ["estimated", "Esfuerzo estimado"],
  ["progress", "Avance"],
  ["createdAt", "Cuándo se creó"],
  ["closedAt", "Cuándo se cerró"],
];
const WORD_NAME: Record<Word, string> = {
  type: "Tipos",
  status: "Estados",
  priority: "Prioridades",
  severity: "Gravedades",
  person: "Personas",
};

/** What the columns and the words of the other tool mean here, and how it would all come. */
export function Prepare({ id, onClose }: { id: string; onClose: () => void }) {
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const answer = await importRead({ data: { id } }).catch(() => null);
    if (answer?.ok) setRead(answer);
    else setError(failed(answer).error);
  }, [id]);
  useEffect(() => void load(), [load]);
  const back = (
    <button type="button" onClick={onClose} className={`${PLAIN} justify-self-start`}>
      <ArrowLeft className="size-4" />
      {t("Volver a las importaciones")}
    </button>
  );
  if (!read)
    return (
      <div className="grid gap-4">
        {back}
        <p role={error ? "alert" : "status"} className="text-sm text-muted">
          {error ? t(error) : t("Cargando…")}
        </p>
      </div>
    );
  const { settings, ours, checked } = read;
  /** Each choice is kept and looked at again: what is shown is what would come. */
  const change = async (more: Partial<Settings>) => {
    const next = { ...settings, ...more };
    setBusy(true);
    setError("");
    setRead({ ...read, settings: next });
    const answer = await importSettings({ data: { id, settings: next } }).catch(() => null);
    if (!answer?.ok) setError(failed(answer).error);
    await load();
    setBusy(false);
  };
  const start = async () => {
    setBusy(true);
    const answer = await importMove({ data: { id, move: "start" } }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onClose();
    else setError(failed(answer).error);
  };
  const table = read.source === "table";
  const coming = checked ? checked.fresh : 0;
  return (
    <div data-ui="import-prepare" className="grid grid-cols-1 gap-4">
      {back}
      <h2 className="text-lg font-semibold [overflow-wrap:anywhere]">{read.label}</h2>
      {read.missed.length ? (
        <Block title={t("No se dejó leer")}>
          <ul className="list-disc pl-5 text-sm text-muted">
            {read.missed.map((one) => (
              <li key={one}>{t(one)}</li>
            ))}
          </ul>
        </Block>
      ) : null}
      {table ? (
        <Block
          title={t("A dónde va cada columna")}
          hint={t(
            "Con un identificador, traer otra vez la misma tabla reconoce lo que ya está. Sin él cuenta el lugar de cada fila.",
          )}
        >
          <div className="grid gap-3 @lg:grid-cols-2">
            {read.headers.map((header, index) => (
              <Labeled key={index} label={header || t("Columna {0}", { 0: index + 1 })}>
                <Select
                  value={settings.columns[index] ?? ""}
                  onChange={(value) =>
                    void change({
                      // Each place takes one column: the one that had it lets it go.
                      columns: read.headers.map((_, at) =>
                        at === index
                          ? value
                          : settings.columns[at] === value
                            ? ""
                            : (settings.columns[at] ?? ""),
                      ),
                    })
                  }
                >
                  <option value="">{t("No traerla")}</option>
                  {PLACES.map(([place, name]) => (
                    <option key={place} value={place}>
                      {t(name)}
                    </option>
                  ))}
                  {ours.fields.map((field) => (
                    <option key={field.id} value={`fields.${field.id}`}>
                      {t(field.name)}
                    </option>
                  ))}
                </Select>
              </Labeled>
            ))}
            <Labeled label={t("Las fechas como 3/4/2026 son")}>
              <Select
                value={settings.order}
                onChange={(order) => void change({ order: order as Settings["order"] })}
              >
                <option value="dmy">{t("3 de abril: el día va primero")}</option>
                <option value="mdy">{t("4 de marzo: el mes va primero")}</option>
              </Select>
            </Labeled>
          </div>
        </Block>
      ) : null}
      {!table && read.fields.length ? (
        <Block title={t("Sus campos propios")}>
          <div className="grid gap-3 @lg:grid-cols-2">
            {read.fields.map((name) => (
              <Labeled key={name} label={name}>
                <Select
                  value={settings.fields[name] ?? ""}
                  onChange={(value) =>
                    void change({ fields: { ...settings.fields, [name]: value } })
                  }
                >
                  <option value="">{t("No traerlo")}</option>
                  {ours.fields.map((field) => (
                    <option key={field.id} value={field.id}>
                      {t(field.name)}
                    </option>
                  ))}
                </Select>
              </Labeled>
            ))}
          </div>
        </Block>
      ) : null}
      <Block title={t("Lo que no diga su tipo es")}>
        <Select
          label={t("Lo que no diga su tipo es")}
          value={settings.typeId}
          onChange={(typeId) => void change({ typeId })}
          className="max-w-sm"
        >
          {ours.type.map((one) => (
            <option key={one.id} value={one.id}>
              {t(one.name)}
            </option>
          ))}
        </Select>
      </Block>
      {checked
        ? (Object.keys(WORD_NAME) as Word[]).map((kind) =>
            checked.words[kind].length ? (
              <Block
                key={kind}
                title={t(WORD_NAME[kind])}
                hint={
                  kind === "person"
                    ? t(
                        "Solo las que ya participan en el proyecto: traer nombres no da acceso a nadie.",
                      )
                    : undefined
                }
              >
                <div className="grid gap-3 @lg:grid-cols-2">
                  {checked.words[kind].map(({ word, times }) => (
                    <Labeled key={word} label={`${word} (${times})`}>
                      <Select
                        value={settings.words[kind][word] ?? ""}
                        onChange={(value) =>
                          void change({
                            words: {
                              ...settings.words,
                              [kind]: { ...settings.words[kind], [word]: value },
                            },
                          })
                        }
                      >
                        <option value="">
                          {kind === "person" ? t("Nadie de aquí") : t("Sin equivalente")}
                        </option>
                        {ours[kind].map((one) => (
                          <option key={one.id} value={one.id}>
                            {kind === "person" ? one.name : t(one.name)}
                          </option>
                        ))}
                      </Select>
                    </Labeled>
                  ))}
                </div>
              </Block>
            ) : null,
          )
        : null}
      <Block title={t("Además")}>
        <Check
          label={t("Crear las versiones que falten")}
          checked={settings.versions}
          onChange={(versions) => void change({ versions })}
        />
        {table ? null : (
          <>
            <Check
              label={t("Comentarios")}
              checked={settings.comments}
              onChange={(comments) => void change({ comments })}
              hint={t("Con el nombre de quien los escribió. Los internos no se traen.")}
            />
            <Check
              label={t("Archivos")}
              checked={settings.files}
              onChange={(files) => void change({ files })}
              hint={t("Pasan por el antivirus y cuentan en tu espacio.")}
            />
            <Check
              label={t("Horas")}
              checked={settings.times}
              onChange={(times) => void change({ times })}
              hint={t("Las de quien no está aquí quedan con su nombre, sin cuenta.")}
            />
          </>
        )}
      </Block>
      {checked ? (
        <Block title={t("Cómo quedaría")}>
          <p role="status" data-ui="import-sum" className="text-sm">
            {[
              t("Nuevos: {0}", { 0: checked.fresh }),
              checked.same ? t("Ya estaban: {0}", { 0: checked.same }) : "",
              checked.differs ? t("Con cambios allí: {0}", { 0: checked.differs }) : "",
              checked.wrong ? t("No entrarían: {0}", { 0: checked.wrong }) : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {checked.sample.length ? (
            <div className="relative overflow-x-auto">
              <table className="w-full min-w-xl text-left text-sm">
                <caption className="sr-only">{t("Los primeros, como quedarían")}</caption>
                <thead className="text-xs text-muted">
                  <tr>
                    {[t("Identificador"), t("Título"), t("Tipo"), t("Estado"), t("Fechas")].map(
                      (name) => (
                        <th key={name} scope="col" className="py-2 pr-4 font-medium">
                          {name}
                        </th>
                      ),
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {checked.sample.map((one) => (
                    <tr key={one.external}>
                      <td className="py-2 pr-4 font-mono text-xs">{one.external}</td>
                      <td className="py-2 pr-4 [overflow-wrap:anywhere]">{one.title}</td>
                      <td className="py-2 pr-4">{t(one.type)}</td>
                      <td className="py-2 pr-4">{one.status ? t(one.status) : t("El inicial")}</td>
                      <td className="py-2 pr-4 whitespace-nowrap">{one.days || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {checked.notes.length ? (
            <details>
              <summary className="cursor-pointer py-2 text-sm font-medium">
                {t("Lo que no tiene sitio aquí")}
              </summary>
              <ul className="grid gap-1 text-sm text-muted">
                {checked.notes.map(({ note, times }, index) => (
                  <li key={index}>
                    {t(note.message, note.vars)} ({times})
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          {checked.problems.length ? (
            <details>
              <summary className="cursor-pointer py-2 text-sm font-medium text-danger">
                {t("Las filas que no entrarían")}
              </summary>
              <ul className="grid gap-1 text-sm text-muted">
                {checked.problems.map((one) => (
                  <li key={one.n}>
                    {t("Fila {0}", { 0: table ? one.n + 1 : one.n })}
                    {one.title ? ` · ${one.title}` : ""}:{" "}
                    {one.notes.map((note) => t(note.message, note.vars)).join(" ")}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </Block>
      ) : null}
      <Alert text={error} />
      <Actions>
        <button type="button" onClick={onClose} className={QUIET}>
          {t("Seguir otro día")}
        </button>
        <button
          type="button"
          disabled={busy || !checked || checked.total === checked.wrong}
          onClick={() => void start()}
          className={PRIMARY}
        >
          {coming ? t("Traer {0} paquetes", { 0: coming }) : t("Traer")}
        </button>
      </Actions>
    </div>
  );
}

function Block({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className={`${SECTION} @container`}>
      <h3 className="text-sm font-semibold">{title}</h3>
      {hint ? <p className="max-w-prose text-xs text-muted">{hint}</p> : null}
      {children}
    </section>
  );
}
