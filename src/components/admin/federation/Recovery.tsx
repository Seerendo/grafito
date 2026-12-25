import { useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import type { RecoveryState } from "@/server/federation/recovery";
import { copyText } from "@/lib/clipboard";
import {
  keepRecoveryCode,
  markRestored,
  newRecoveryCode,
  recoverHub,
} from "@/server/federation.functions";
import { FIELD, PLAIN, PRIMARY, type Result, when } from "./board";
import { Card, Confirm } from "./shared";

/** Bringing a Hub back: from a copy of its database, or with another key (server/federation/recovery.ts). */

type Run = <R extends Result>(action: () => Promise<R>) => Promise<R | null>;

export function Restored({
  state,
  busy,
  run,
}: {
  state: NonNullable<RecoveryState["restored"]>;
  busy: boolean;
  run: Run;
}) {
  return (
    <Card title={t("Este Hub volvió desde una copia")}>
      <div data-ui="hub-restored" className="space-y-2 text-sm text-muted">
        <p>
          {state.from
            ? t("La copia llega hasta el {0}. Lo que se hizo aquí después no está.", {
                0: when(state.from),
              })
            : t("Lo que se hizo aquí después de la copia no está.")}
        </p>
        <p>
          {t("Han vuelto {0} de {1} instancias. No hay que vincularlas otra vez.", {
            0: state.back,
            1: state.nodes,
          })}
        </p>
        <p>
          {t(
            "Revisa lo que cambió después de la copia: instancias revocadas o suspendidas, invitaciones, quién puede pedir y políticas. Las instancias vinculadas después sí necesitan un código nuevo.",
          )}
        </p>
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={() => void run(() => markRestored({ data: { over: true } }))}
        className={PLAIN}
      >
        {t("Ya lo revisé")}
      </button>
    </Card>
  );
}

export function Recovery({ exists, busy, run }: { exists: boolean; busy: boolean; run: Run }) {
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const [typed, setTyped] = useState("");
  const [asking, setAsking] = useState(false);
  const make = async () => {
    const made = await run(() => newRecoveryCode());
    if (made && "code" in made) setCode(made.code);
  };
  const keep = async () => {
    if (await run(() => keepRecoveryCode({ data: { code } }))) setCode("");
  };
  const recover = async (event: FormEvent) => {
    event.preventDefault();
    if (await run(() => recoverHub({ data: { code: typed } }))) setTyped("");
  };
  return (
    <Card title={t("Recuperación del Hub")}>
      <p className="text-sm text-muted">
        {exists
          ? t(
              "Hay un código de recuperación. Sirve para dar otra clave al Hub si la perdió o se la robaron, sin vincular otra vez las instancias.",
            )
          : t(
              "No hay código de recuperación. Sin él, si se pierde la clave del Hub hay que vincular otra vez todas las instancias.",
            )}
      </p>
      {code ? (
        <div className="space-y-3">
          <p className="text-sm">
            {t(
              "Guárdalo fuera de este servidor, por ejemplo en papel. No se vuelve a mostrar y no se puede cambiar por otro. Quien lo tenga puede hacerse pasar por este Hub.",
            )}
          </p>
          <code
            data-ui="hub-recovery-code"
            className="block rounded-md border border-line bg-inset p-3 font-mono text-xs break-all select-all"
          >
            {code}
          </code>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => void copyText(code).then(setCopied)}
              className={PLAIN}
            >
              {copied ? t("Copiado") : t("Copiar")}
            </button>
            <button type="button" disabled={busy} onClick={() => void keep()} className={PRIMARY}>
              {t("Ya lo guardé")}
            </button>
          </div>
        </div>
      ) : exists ? (
        <form onSubmit={(event) => void recover(event)} className="flex flex-wrap items-end gap-3">
          <label className="flex min-w-56 flex-1 flex-col gap-1 text-sm">
            {t("Código de recuperación")}
            <input
              name="hub-recovery"
              value={typed}
              required
              maxLength={200}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setTyped(event.target.value)}
              className={FIELD}
            />
          </label>
          <button type="submit" disabled={busy || !typed.trim()} className={PLAIN}>
            {t("Dar otra clave al Hub")}
          </button>
        </form>
      ) : (
        <button type="button" disabled={busy} onClick={() => void make()} className={PRIMARY}>
          {t("Crear código de recuperación")}
        </button>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <p className="min-w-56 flex-1 text-sm text-muted">
          {t(
            "Al restaurar una copia de la base de datos, el Hub lo nota solo. Si restauraste el disco o la máquina entera, dilo aquí.",
          )}
        </p>
        <button type="button" disabled={busy} onClick={() => setAsking(true)} className={PLAIN}>
          {t("Volvió desde una copia")}
        </button>
      </div>
      {asking ? (
        <Confirm
          title={t("El Hub volvió desde una copia")}
          text={t(
            "Aceptará de nuevo a sus instancias, también a las suspendidas como posible copia. Las órdenes y las invitaciones pendientes se cancelan.",
          )}
          action={t("Confirmar")}
          onClose={() => setAsking(false)}
          onConfirm={() => {
            void run(() => markRestored({ data: { over: false } }));
            setAsking(false);
          }}
        />
      ) : null}
    </Card>
  );
}
