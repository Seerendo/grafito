import { CircleAlert, Plus } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { PROVIDER_NAME } from "@/app/projects/code-look";
import { FIELD, PLAIN, PRIMARY, showTime } from "@/app/projects/look";
import { QUIET, SECTION, useSender } from "@/app/projects/setup";
import { failed } from "@/app/projects/work";
import { toast } from "@/app/toast";
import { Sure } from "@/components/chat/Sure";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { PROVIDERS, type Provider } from "@/domain/projects/code";
import { copyText } from "@/lib/clipboard";
import { repoChange, repoLink, reposList } from "@/server/code.functions";
import type { RepoListed } from "@/server/projects/code-hook";
import { Labeled } from "../parts";
import { Actions, Alert, Check } from "./Bits";

type Shown = { id: string; provider: Provider; secret: string };

/** The repositories a project listens to. */
export function Repos({ projectId, locked }: { projectId: string; locked: boolean }) {
  const [repos, setRepos] = useState<RepoListed[] | null>(null);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [shown, setShown] = useState<Shown | null>(null);
  const [removing, setRemoving] = useState<RepoListed | null>(null);
  const [signing, setSigning] = useState<RepoListed | null>(null);
  const load = useCallback(async () => {
    const answer = await reposList({ data: { projectId } }).catch(() => null);
    if (answer?.ok) setRepos(answer.repos);
    setError(answer?.ok ? "" : failed(answer).error);
  }, [projectId]);
  useEffect(() => void load(), [load]);
  const { busy, send } = useSender(load);
  const renew = (repo: RepoListed) =>
    void send(repo.id, async () => {
      const answer = await repoChange({ data: { id: repo.id, change: { what: "secret" } } });
      if (answer.ok && answer.secret)
        setShown({ id: repo.id, provider: repo.provider, secret: answer.secret });
      return answer;
    });
  return (
    <section data-ui="project-repos" className={SECTION}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex-1 text-base font-semibold">{t("Repositorios")}</h2>
        {locked ? null : (
          <button type="button" onClick={() => setAdding(true)} className={PLAIN}>
            <Plus className="size-4" />
            {t("Enlazar repositorio")}
          </button>
        )}
      </div>
      <p className="max-w-prose text-sm text-muted">
        {t(
          "Un commit, una rama o una petición de cambios que nombre un paquete (como ABC-0042) queda enlazado a él. Para que además cambie algo, crea una regla en Reglas.",
        )}
      </p>
      <Alert text={error} />
      {repos?.length === 0 ? (
        <p className="text-sm text-muted">{t("Todavía no hay ninguno.")}</p>
      ) : null}
      <ul className="divide-y divide-line">
        {repos?.map((repo) => (
          <li key={repo.id} data-repo={repo.url} className="grid gap-2 py-3 text-sm">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <div className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
                <a
                  href={repo.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {repo.url.replace(/^https?:\/\//, "")}
                </a>
                <p className="text-xs text-muted">
                  {repo.state === "off"
                    ? t("Apagado")
                    : repo.lastAt
                      ? t("Último aviso: {0}", { 0: showTime(repo.lastAt) })
                      : t("Todavía no ha llegado ningún aviso.")}
                </p>
              </div>
              <button
                type="button"
                disabled={busy !== null || (locked && repo.state === "off")}
                onClick={() =>
                  void send(repo.id, () =>
                    repoChange({
                      data: { id: repo.id, change: { what: repo.state === "on" ? "off" : "on" } },
                    }),
                  )
                }
                className={QUIET}
              >
                {repo.state === "on" ? t("Apagar") : t("Encender")}
              </button>
              {repo.provider === "gitlab" ? (
                <button
                  type="button"
                  disabled={busy !== null || locked}
                  onClick={() => setSigning(repo)}
                  className={QUIET}
                >
                  {t("Token de firma")}
                </button>
              ) : null}
              <button
                type="button"
                disabled={busy !== null || locked}
                onClick={() => renew(repo)}
                className={QUIET}
              >
                {t("Cambiar el secreto")}
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => setRemoving(repo)}
                className={`${QUIET} text-danger`}
              >
                {t("Quitar")}
              </button>
            </div>
            {repo.problem ? (
              <p role="status" className="flex items-start gap-2 text-danger">
                <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                {t(repo.problem)}
              </p>
            ) : null}
            <Check
              label={t("Al publicar allí una versión, darla por publicada aquí")}
              hint={t("Si hay una abierta con el mismo nombre: v1.2.0 es la 1.2.0.")}
              checked={repo.releases}
              disabled={busy !== null || locked}
              onChange={(on) =>
                void send(repo.id, () =>
                  repoChange({ data: { id: repo.id, change: { what: "releases", on } } }),
                )
              }
            />
          </li>
        ))}
      </ul>
      {adding ? (
        <LinkDialog
          projectId={projectId}
          onClose={() => setAdding(false)}
          onDone={(made) => {
            setAdding(false);
            setShown(made);
            void load();
          }}
        />
      ) : null}
      {shown ? <HowTo {...shown} onClose={() => setShown(null)} /> : null}
      {signing ? (
        <SigningDialog
          repo={signing}
          onClose={() => setSigning(null)}
          onDone={() => {
            setSigning(null);
            void load();
          }}
        />
      ) : null}
      {removing ? (
        <Sure
          title={t("¿Quitar el repositorio?")}
          text={t(
            "Los paquetes pierden lo que tienen enlazado de él. En el repositorio no cambia nada.",
          )}
          action={t("Quitar")}
          onClose={() => setRemoving(null)}
          onYes={async () => {
            await send(removing.id, () =>
              repoChange({ data: { id: removing.id, change: { what: "remove" } } }),
            );
            setRemoving(null);
          }}
        />
      ) : null}
    </section>
  );
}

function LinkDialog({
  projectId,
  onClose,
  onDone,
}: {
  projectId: string;
  onClose: () => void;
  onDone: (made: Shown) => void;
}) {
  const [provider, setProvider] = useState<Provider>("github");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    const answer = await repoLink({ data: { projectId, provider, url } }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onDone({ id: answer.id, provider, secret: answer.secret });
    else setError(failed(answer).error);
  };
  return (
    <Modal title={t("Enlazar repositorio")} onClose={onClose} keepOpen>
      <form data-ui="repo-form" onSubmit={(event) => void save(event)} className="grid gap-4">
        <Labeled label={t("Dónde está")}>
          <Select value={provider} onChange={(value) => setProvider(value as Provider)}>
            {PROVIDERS.map((one) => (
              <option key={one} value={one}>
                {PROVIDER_NAME[one]}
              </option>
            ))}
          </Select>
        </Labeled>
        <Labeled label={t("Dirección del repositorio")}>
          <input
            autoFocus
            type="url"
            inputMode="url"
            autoComplete="off"
            required
            maxLength={500}
            placeholder={`https://${provider}.com/…`}
            value={url}
            onChange={(event) => {
              setUrl(event.target.value);
              if (/^https?:\/\/[^/]*gitlab/i.test(event.target.value)) setProvider("gitlab");
            }}
            className={FIELD}
          />
        </Labeled>
        <Alert text={error} />
        <Actions>
          <button type="button" onClick={onClose} className={QUIET}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy || !url.trim()} className={PRIMARY}>
            {busy ? t("Guardando…") : t("Enlazar")}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}

function SigningDialog({
  repo,
  onClose,
  onDone,
}: {
  repo: RepoListed;
  onClose: () => void;
  onDone: () => void;
}) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async (value: string) => {
    if (busy) return;
    setBusy(true);
    const answer = await repoChange({
      data: { id: repo.id, change: { what: "signing", token: value } },
    }).catch(() => null);
    setBusy(false);
    if (answer?.ok) onDone();
    else setError(failed(answer).error);
  };
  return (
    <Modal title={t("Token de firma")} onClose={onClose} keepOpen>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save(token);
        }}
        className="grid gap-4"
      >
        <p className="text-sm text-muted">
          {t(
            "GitLab 19 o posterior puede firmar cada aviso, que es más seguro. Genera el token en el webhook de GitLab y pégalo aquí: desde entonces solo valen los avisos firmados.",
          )}
        </p>
        <Labeled label={t("Token de firma")}>
          <input
            type="password"
            autoComplete="off"
            maxLength={300}
            placeholder="whsec_…"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            className={FIELD}
          />
        </Labeled>
        <Alert text={error} />
        <Actions>
          {repo.signed ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void save("")}
              className={`${QUIET} mr-auto text-danger`}
            >
              {t("Dejar de pedir firma")}
            </button>
          ) : null}
          <button type="button" onClick={onClose} className={QUIET}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy || !token.trim()} className={PRIMARY}>
            {t("Guardar")}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}

/** What has to be written on the other side. The secret is not shown again. */
function HowTo({ id, provider, secret, onClose }: Shown & { onClose: () => void }) {
  const address = `${window.location.origin}/api/projects/hook/${id}`;
  const copy = (text: string) =>
    void copyText(text).then((done) => toast(done ? t("Copiado") : t("No se pudo copiar.")));
  return (
    <Modal
      title={t("Falta avisar a {0}", { 0: PROVIDER_NAME[provider] })}
      onClose={onClose}
      keepOpen
    >
      <div data-ui="repo-secret" className="grid gap-4 text-sm">
        <p>
          {provider === "github"
            ? t(
                "En el repositorio, abre Settings → Webhooks → Add webhook. Elige application/json y los eventos Pushes, Pull requests, Pull request reviews, Issues, Workflow runs, Releases y Deployment statuses.",
              )
            : t(
                "En el proyecto de GitLab, abre Settings → Webhooks → Add new webhook. Marca Push, Issues, Merge request, Pipeline, Deployment y Releases.",
              )}
        </p>
        {[
          { label: provider === "github" ? "Payload URL" : "URL", text: address },
          { label: provider === "github" ? "Secret" : "Secret token", text: secret },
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
        <p className="text-muted">{t("El secreto no se vuelve a mostrar.")}</p>
        <Actions>
          <button type="button" onClick={onClose} className={PRIMARY}>
            {t("Ya lo he copiado")}
          </button>
        </Actions>
      </div>
    </Modal>
  );
}
