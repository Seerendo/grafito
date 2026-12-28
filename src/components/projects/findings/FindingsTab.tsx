import { CircleAlert, Plus } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { LEAST_NAME } from "@/app/projects/findings-look";
import { FIELD, PLAIN, PRIMARY, showTime } from "@/app/projects/look";
import { QUIET, SECTION, useSender } from "@/app/projects/setup";
import { failed, useWorkNews } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Sure } from "@/components/chat/Sure";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { LEAST, type Least } from "@/domain/projects/findings";
import { copyText } from "@/lib/clipboard";
import { findingMake, findingsList, sourceChange, sourceSave } from "@/server/findings.functions";
import type { SourceListed } from "@/server/projects/findings";
import type { ReadProject } from "@/server/projects/projects";
import { Labeled } from "../parts";
import { Actions, Alert } from "../setup/Bits";
import { Finding } from "./Finding";

type Found = Extract<Awaited<ReturnType<typeof findingsList>>, { ok: true }>;
type Shown = { id: string; token: string };

/** What the security and monitoring tools found in a project, and which ones may tell it. */
export function FindingsTab({
  project,
  onOpen,
}: {
  project: ReadProject;
  onOpen: (ref: string) => void;
}) {
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<SourceListed | "new" | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [removing, setRemoving] = useState<SourceListed | null>(null);
  const [gone, setGone] = useState(false);
  const load = useCallback(async () => {
    const answer = await findingsList({ data: { projectId: project.id } }).catch(() => null);
    if (answer?.ok) setFound(answer);
    setError(answer?.ok ? "" : failed(answer).error);
  }, [project.id]);
  useEffect(() => void load(), [load]);
  useWorkNews(
    (event) => event.projectId === project.id,
    () => void load(),
  );
  const { busy, send } = useSender(load);
  if (!found)
    return (
      <p role={error ? "alert" : "status"} className="text-sm text-muted">
        {error ? t(error) : t("Cargando…")}
      </p>
    );
  const { sources, findings } = found;
  const listed = findings.filter((one) => (one.goneAt !== null) === gone);
  const locked = project.archived;
  return (
    <div data-ui="findings" className="grid grid-cols-1 gap-4">
      <section data-ui="finding-sources" className={SECTION}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="flex-1 text-base font-semibold">{t("Analizadores")}</h2>
          {locked ? null : (
            <button type="button" onClick={() => setEditing("new")} className={PLAIN}>
              <Plus className="size-4" />
              {t("Nuevo analizador")}
            </button>
          )}
        </div>
        <p className="max-w-prose text-sm text-muted">
          {t(
            "Grype, Trivy, cualquiera que escriba SARIF, Alertmanager y las alertas de GitHub. Lo que encuentran llega aquí una sola vez, y lo grave puede crear un paquete reservado.",
          )}
        </p>
        <Alert text={error} />
        <ul className="divide-y divide-line">
          {sources.map((source) => (
            <li key={source.id} data-source={source.name} className="grid gap-2 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <div className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
                  <p className="font-medium">{source.name}</p>
                  <p className="text-xs text-muted">
                    {source.state === "off"
                      ? t("Apagado")
                      : source.lastAt
                        ? t("Último aviso: {0}", { 0: showTime(source.lastAt) })
                        : t("Todavía no ha llegado ningún aviso.")}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy !== null || (locked && source.state === "off")}
                  onClick={() =>
                    void send(source.id, () =>
                      sourceChange({
                        data: { id: source.id, what: source.state === "on" ? "off" : "on" },
                      }),
                    )
                  }
                  className={QUIET}
                >
                  {source.state === "on" ? t("Apagar") : t("Encender")}
                </button>
                <button
                  type="button"
                  disabled={busy !== null || locked}
                  onClick={() => setEditing(source)}
                  className={QUIET}
                >
                  {t("Editar")}
                </button>
                {source.kind === "report" ? (
                  <button
                    type="button"
                    disabled={busy !== null || locked}
                    onClick={() =>
                      void send(source.id, async () => {
                        const answer = await sourceChange({
                          data: { id: source.id, what: "token" },
                        });
                        if (answer.ok && answer.token)
                          setShown({ id: source.id, token: answer.token });
                        return answer;
                      })
                    }
                    className={QUIET}
                  >
                    {t("Cambiar el token")}
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => setRemoving(source)}
                  className={`${QUIET} text-danger`}
                >
                  {t("Quitar")}
                </button>
              </div>
              {source.problem ? (
                <p role="status" className="flex items-start gap-2 text-danger">
                  <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  {t(source.problem)}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      </section>
      {findings.length ? (
        <section className="grid gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="mr-auto text-base font-semibold">{t("Hallazgos")}</h2>
            <div role="group" aria-label={t("Hallazgos")} className="flex gap-1">
              {[false, true].map((one) => (
                <button
                  key={String(one)}
                  type="button"
                  aria-pressed={gone === one}
                  onClick={() => setGone(one)}
                  className={`${QUIET} ${gone === one ? "bg-elevated text-fg" : ""}`}
                >
                  {one ? t("Ya no se ven") : t("Se ven ahora")} (
                  {findings.filter((each) => (each.goneAt !== null) === one).length})
                </button>
              ))}
            </div>
          </div>
          {listed.length ? (
            <ul
              data-ui="findings-list"
              className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface"
            >
              {listed.map((one) => (
                <Finding key={one.id} one={one}>
                  {one.package ? (
                    <button
                      type="button"
                      onClick={() => onOpen(one.package!.ref)}
                      className={`${QUIET} font-mono text-xs ${one.package.closed ? "line-through" : ""}`}
                    >
                      {one.package.ref}
                    </button>
                  ) : locked ? null : (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void send(one.id, () => findingMake({ data: { id: one.id } }))}
                      className={QUIET}
                    >
                      {t("Crear paquete")}
                    </button>
                  )}
                </Finding>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">{t("Ninguno.")}</p>
          )}
        </section>
      ) : null}
      {editing ? (
        <SourceDialog
          projectId={project.id}
          source={editing === "new" ? null : editing}
          repos={found.repos}
          types={found.types}
          onClose={() => setEditing(null)}
          onDone={(made) => {
            setEditing(null);
            setShown(made);
            void load();
          }}
        />
      ) : null}
      {shown ? <HowTo {...shown} onClose={() => setShown(null)} /> : null}
      {removing ? (
        <Sure
          title={t("¿Quitar el analizador {0}?", { 0: removing.name })}
          text={t("Se borran sus hallazgos. Los paquetes que creó se quedan.")}
          action={t("Quitar")}
          onClose={() => setRemoving(null)}
          onYes={async () => {
            await send(removing.id, () =>
              sourceChange({ data: { id: removing.id, what: "remove" } }),
            );
            setRemoving(null);
          }}
        />
      ) : null}
    </div>
  );
}

function SourceDialog({
  projectId,
  source,
  repos,
  types,
  onClose,
  onDone,
}: {
  projectId: string;
  source: SourceListed | null;
  repos: Found["repos"];
  types: Found["types"];
  onClose: () => void;
  onDone: (made: Shown | null) => void;
}) {
  const [name, setName] = useState(source?.name ?? "");
  const [repoId, setRepoId] = useState("");
  const [typeId, setTypeId] = useState(
    source?.typeId ??
      types.find((one) => one.id === "vulnerability")?.id ??
      types.find((one) => one.id === "bug")?.id ??
      types[0]?.id ??
      "",
  );
  const [least, setLeast] = useState<Least>(source?.least ?? "high");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    const answer = await sourceSave({
      data: { projectId, id: source?.id, name, repoId: repoId || null, typeId, least },
    }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onDone(answer.token ? { id: answer.id, token: answer.token } : null);
    else setError(failed(answer).error);
  };
  return (
    <Modal title={source ? source.name : t("Nuevo analizador")} onClose={onClose} keepOpen>
      <form data-ui="source-form" onSubmit={(event) => void save(event)} className="grid gap-4">
        {source ? null : (
          <Labeled label={t("De dónde llega")}>
            <Select
              value={repoId}
              onChange={(value) => {
                setRepoId(value);
                const repo = repos.find((one) => one.id === value);
                if (repo && !name) setName(repo.name);
              }}
            >
              <option value="">{t("Informes que se envían aquí")}</option>
              {repos.map((repo) => (
                <option key={repo.id} value={repo.id}>
                  {t("Alertas de GitHub de {0}", { 0: repo.name })}
                </option>
              ))}
            </Select>
          </Labeled>
        )}
        {repoId ? (
          <p className="text-sm text-muted">
            {t(
              "En el webhook que ya tiene el repositorio, marca también Dependabot alerts y Code scanning alerts.",
            )}
          </p>
        ) : null}
        <Labeled label={t("Nombre")}>
          <input
            autoFocus
            required
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
            className={FIELD}
          />
        </Labeled>
        <Labeled label={t("Crear un paquete reservado")}>
          <Select value={least} onChange={(value) => setLeast(value as Least)}>
            {LEAST.map((one) => (
              <option key={one} value={one}>
                {t(LEAST_NAME[one])}
              </option>
            ))}
          </Select>
        </Labeled>
        <Labeled label={t("De qué tipo")}>
          <Select value={typeId} onChange={setTypeId}>
            {types.map((one) => (
              <option key={one.id} value={one.id}>
                {t(one.name)}
              </option>
            ))}
          </Select>
        </Labeled>
        <Alert text={error} />
        <Actions>
          <button type="button" onClick={onClose} className={QUIET}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy || !name.trim()} className={PRIMARY}>
            {busy ? t("Guardando…") : t("Guardar")}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}

/** How a report is sent. The token is not shown again. */
function HowTo({ id, token, onClose }: Shown & { onClose: () => void }) {
  const address = `${window.location.origin}/api/projects/findings/${id}`;
  const copy = (text: string) =>
    void copyText(text).then((done) => toast(done ? t("Copiado") : t("No se pudo copiar.")));
  return (
    <Modal title={t("Falta enviar los informes")} onClose={onClose} keepOpen>
      <div data-ui="source-token" className="grid gap-4 text-sm">
        <p>
          {t(
            "Desde donde analices, con el token en la variable GRAFITO_TOKEN. En target va siempre el mismo nombre para lo mismo.",
          )}
        </p>
        {[
          { label: "Token", text: token },
          {
            label: "Grype",
            text: `grype mi-imagen -o json | curl --fail --data-binary @- -H "Authorization: Bearer $GRAFITO_TOKEN" "${address}?target=mi-imagen"`,
          },
        ].map((one) => (
          <div key={one.label} className="grid gap-1">
            <span className="text-xs text-muted">{one.label}</span>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 rounded-md bg-inset p-3 text-xs [overflow-wrap:anywhere]">
                {one.text}
              </code>
              <button
                type="button"
                onClick={() => copy(one.text)}
                aria-label={t("Copiar {0}", { 0: one.label })}
                className={PLAIN}
              >
                {t("Copiar")}
              </button>
            </div>
          </div>
        ))}
        <p className="text-muted">{t("El token no se vuelve a mostrar.")}</p>
        <Actions>
          <button type="button" onClick={onClose} className={PRIMARY}>
            {t("Ya lo he copiado")}
          </button>
        </Actions>
      </div>
    </Modal>
  );
}
