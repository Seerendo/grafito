import { useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { CAPABILITIES, type Capability } from "@/domain/federation/capabilities";
import {
  joinHub,
  leaveHub,
  nodeState,
  pauseLink,
  readCode,
  rotateKey,
  saveDelegated,
} from "@/server/federation.functions";
import { CAPABILITY_LABEL, DANGER, FIELD, PLAIN, PRIMARY, useBoard, when } from "./board";
import { ReportView } from "./Report";
import { Card, Confirm, Events, Failure, Fingerprint, SelfCard } from "./shared";

type State = Extract<Awaited<ReturnType<typeof nodeState>>, { ok: true }>;
type Delegation = State["delegation"];
type Run = ReturnType<typeof useBoard<State>>["run"];

const read = () => nodeState();

/** The Hub of this instance, what it may ask for, and the way out. */
export function NodeBoard() {
  const { data, error, busy, run } = useBoard<State>(read);
  if (!data)
    return error ? (
      <Failure text={error} />
    ) : (
      <p className="text-sm text-muted">{t("Cargando…")}</p>
    );
  const { link } = data;
  const linked = link && link.state !== "revoked" && link.state !== "disconnected";
  // A restored copy holds the link but not the key: it has to join again.
  const usable = linked && data.self.keyId;
  return (
    <div data-ui="federation-node" className="space-y-4">
      <Failure text={error} />
      {link ? <Link link={link} busy={busy} run={run} /> : null}
      {usable ? (
        <DelegationCard saved={data.delegation} report={link.report} busy={busy} run={run} />
      ) : (
        <Join name={data.self.name} busy={busy} run={run} />
      )}
      {linked ? (
        <SelfCard
          self={data.self}
          busy={busy}
          run={run}
          onRotate={link.state === "suspended" ? undefined : () => void run(() => rotateKey())}
        />
      ) : null}
      <Events events={data.events} days={data.days} busy={busy} run={run} />
    </div>
  );
}

const STATE: Record<NonNullable<State["link"]>["state"], string> = {
  enrolling: "Esperando que el Hub la apruebe",
  active: "Activa",
  suspended: "Suspendida por el Hub",
  revoked: "Revocada por el Hub",
  disconnected: "Desvinculada",
};

function Link({ link, busy, run }: { link: NonNullable<State["link"]>; busy: boolean; run: Run }) {
  const [leaving, setLeaving] = useState(false);
  const linked = link.state !== "revoked" && link.state !== "disconnected";
  return (
    <Card title={t("Hub")}>
      <div data-link={link.state} className="space-y-1 text-sm">
        <p>
          {link.hubName || link.hubUrl}
          <span
            className={`ml-2 text-xs ${link.state === "active" && !link.paused ? "text-accent" : "text-muted"}`}
          >
            {t(link.paused ? "Suspendida aquí" : STATE[link.state])}
          </span>
        </p>
        {link.hubName ? <p className="text-xs break-all text-muted">{link.hubUrl}</p> : null}
        {linked && link.hubKeyId ? (
          <p className="text-xs text-muted">
            {t("Huella del Hub")}: <Fingerprint keyId={link.hubKeyId} />
          </p>
        ) : null}
        {link.contactAt ? (
          <p className="text-xs text-faint">
            {t("Último contacto: {0}", { 0: when(link.contactAt) })}
          </p>
        ) : null}
        {link.reason === "duplicate" ? (
          <p className="text-danger">
            {t(
              "El Hub recibió mensajes de dos copias de esta instancia. Su administrador tiene que revocarla, y después se vincula otra vez con un código nuevo.",
            )}
          </p>
        ) : null}
        {linked && link.error ? <p className="text-danger">{t(link.error)}</p> : null}
      </div>
      {linked ? (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(() => pauseLink({ data: { paused: !link.paused } }))}
            className={PLAIN}
          >
            {link.paused ? t("Reanudar") : t("Suspender")}
          </button>
          <button type="button" disabled={busy} onClick={() => setLeaving(true)} className={DANGER}>
            {t("Desvincular")}
          </button>
        </div>
      ) : null}
      {leaving ? (
        <Confirm
          title={t("Desvincular del Hub")}
          text={t(
            "El Hub deja de tener acceso ahora mismo. Tus datos no se tocan. Para volver hará falta un código nuevo.",
          )}
          action={t("Desvincular")}
          onClose={() => setLeaving(false)}
          onConfirm={() => {
            setLeaving(false);
            void run(() => leaveHub());
          }}
        />
      ) : null}
    </Card>
  );
}

const ALL = Object.keys(CAPABILITIES) as Capability[];

function DelegationList({
  value,
  onChange,
}: {
  value: Delegation;
  onChange: (next: Delegation) => void;
}) {
  const set = (capability: Capability, approval: boolean | null) =>
    onChange([
      ...value.filter((item) => item.capability !== capability),
      ...(approval === null ? [] : [{ capability, approval }]),
    ]);
  return (
    <ul className="divide-y divide-line">
      {ALL.map((capability) => {
        const given = value.find((item) => item.capability === capability);
        const rule = CAPABILITIES[capability].approval;
        return (
          <li key={capability} className="flex min-h-11 flex-wrap items-center gap-x-6 text-sm">
            <label className="flex min-h-11 min-w-56 flex-1 items-center gap-3">
              <input
                type="checkbox"
                name={capability}
                checked={!!given}
                // With approval until the administrator says otherwise.
                onChange={(event) => set(capability, event.target.checked ? rule !== "none" : null)}
                className="size-4"
              />
              {t(CAPABILITY_LABEL[capability])}
            </label>
            {given && rule !== "none" ? (
              <label className="flex min-h-11 items-center gap-2 text-xs text-muted">
                <input
                  type="checkbox"
                  checked={given.approval}
                  disabled={rule === "always"}
                  onChange={(event) => set(capability, event.target.checked)}
                  className="size-4"
                />
                {t("Pedir mi aprobación")}
              </label>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

const PREVIEW =
  "Con los cinco primeros, el Hub recibe cada poco cifras y estados, sin nombres ni documentos. El resto solo se guarda: todavía no puede pedir nada de eso.";

function DelegationCard({
  saved,
  report,
  busy,
  run,
}: {
  saved: Delegation;
  report: NonNullable<State["link"]>["report"];
  busy: boolean;
  run: Run;
}) {
  const [value, setValue] = useState(saved);
  return (
    <Card title={t("Lo que delego")}>
      <p className="text-sm text-muted">{t(PREVIEW)}</p>
      <DelegationList value={value} onChange={setValue} />
      {report ? (
        <details className="text-sm">
          <summary className="min-h-11 cursor-pointer content-center">
            {t("Lo último que se envió")}
          </summary>
          <ReportView report={report} delegated={saved} />
        </details>
      ) : null}
      <button
        type="button"
        disabled={busy}
        onClick={() => void run(() => saveDelegated({ data: { delegation: value } }))}
        className={PRIMARY}
      >
        {t("Guardar")}
      </button>
    </Card>
  );
}

function Join({ name: known, busy, run }: { name: string; busy: boolean; run: Run }) {
  const [code, setCode] = useState("");
  const [hub, setHub] = useState<{ url: string; keyId: string } | null>(null);
  const [name, setName] = useState(known);
  const [delegation, setDelegation] = useState<Delegation>([]);
  const [allowPrivate, setAllowPrivate] = useState(false);
  const [caPem, setCaPem] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!hub) {
      const answer = await run(() => readCode({ data: { code } }));
      if (answer && "url" in answer) setHub({ url: answer.url, keyId: answer.keyId });
      return;
    }
    const joined = await run(() =>
      joinHub({ data: { code, name, delegation, allowPrivate, caPem } }),
    );
    if (joined) setCode("");
  };
  return (
    <Card title={t("Vincular con un Hub")}>
      <form onSubmit={(event) => void submit(event)} className="space-y-4">
        <label className="flex flex-col gap-1 text-sm">
          {t("Código de vinculación")}
          <textarea
            name="join-code"
            rows={4}
            value={code}
            required
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setCode(event.target.value);
              setHub(null);
            }}
            className="rounded-md border border-line bg-inset px-3 py-2 font-mono text-xs"
          />
        </label>
        {hub ? (
          <>
            <div data-ui="join-hub" className="space-y-1 text-sm">
              <p className="break-all">{hub.url}</p>
              <p className="text-xs text-muted">
                {t("Huella del Hub")}: <Fingerprint keyId={hub.keyId} />
              </p>
              <p className="text-muted">
                {t("Comprueba con el administrador del Hub que la huella es la misma.")}
              </p>
            </div>
            <label className="flex max-w-md flex-col gap-1 text-sm">
              {t("Nombre de esta instancia")}
              <input
                name="join-name"
                value={name}
                maxLength={80}
                required
                onChange={(event) => setName(event.target.value)}
                className={FIELD}
              />
            </label>
            <div>
              <h3 className="text-sm font-medium">{t("Lo que delego")}</h3>
              <p className="mt-1 text-sm text-muted">{t(PREVIEW)}</p>
              <DelegationList value={delegation} onChange={setDelegation} />
            </div>
            <details className="text-sm">
              <summary className="min-h-11 cursor-pointer content-center">
                {t("Red y certificado")}
              </summary>
              <label className="flex min-h-11 items-center gap-3">
                <input
                  type="checkbox"
                  name="allow-private"
                  checked={allowPrivate}
                  onChange={(event) => setAllowPrivate(event.target.checked)}
                  className="size-4"
                />
                {t("El Hub está en mi red privada")}
              </label>
              <label className="flex flex-col gap-1">
                {t("Certificado de la autoridad del Hub, si no es pública (PEM)")}
                <textarea
                  name="ca-pem"
                  rows={3}
                  value={caPem}
                  spellCheck={false}
                  onChange={(event) => setCaPem(event.target.value)}
                  className="rounded-md border border-line bg-inset px-3 py-2 font-mono text-xs"
                />
              </label>
            </details>
          </>
        ) : null}
        <button type="submit" disabled={busy} className={PRIMARY}>
          {hub ? t("Vincular") : t("Continuar")}
        </button>
      </form>
    </Card>
  );
}
