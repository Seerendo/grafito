import { Copy, Download, Lock, LockKeyhole, LockOpen, ShieldAlert } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import {
  draftKey,
  encryptNow,
  forgetKey,
  numberOf,
  saveCode,
  setChecked,
  takeKey,
  unlock,
  useKeys,
  wayOf,
} from "@/app/chat/keys";
import { useChatLive } from "@/app/chat/live";
import { useChatStore } from "@/app/chat/store";
import { t } from "@/app/i18n";
import { toast } from "@/app/toast";
import { Modal } from "@/components/ui/Modal";
import type { Conversation } from "@/domain/chat";
import { makeCode } from "@/domain/chat-crypto";
import { copyText } from "@/lib/clipboard";

const MAIN =
  "h-10 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50";
const PLAIN = "h-10 rounded-md px-4 text-sm text-muted hover:bg-elevated hover:text-fg";

/** The recovery code, to be copied or saved, and the box that says it was. */
function Code({
  code,
  saved,
  onSaved,
}: {
  code: string;
  saved: boolean;
  onSaved: (yes: boolean) => void;
}) {
  const download = () => {
    const url = URL.createObjectURL(
      new Blob([`${t("Código de recuperación del chat de Grafito")}\n\n${code}\n`], {
        type: "text/plain",
      }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "grafito-chat.txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <>
      <p
        data-ui="chat-recovery"
        className="my-4 rounded-lg border border-line bg-inset p-4 text-center font-mono text-lg leading-relaxed tracking-wide break-words select-all"
      >
        {code}
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <button
          type="button"
          onClick={() => void copyText(code).then((copied) => copied && toast(t("Copiado")))}
          className={`${PLAIN} flex items-center gap-2 border border-line`}
        >
          <Copy className="size-4" /> {t("Copiar")}
        </button>
        <button
          type="button"
          onClick={download}
          className={`${PLAIN} flex items-center gap-2 border border-line`}
        >
          <Download className="size-4" /> {t("Guardar en un archivo")}
        </button>
      </div>
      <label className="mt-4 flex items-start gap-2 text-left text-sm">
        <input
          type="checkbox"
          checked={saved}
          onChange={(event) => onSaved(event.target.checked)}
          className="mt-0.5 size-4 shrink-0 accent-[var(--color-accent)]"
        />
        {t("Guardé el código en un lugar seguro")}
      </label>
    </>
  );
}

/** Make the person's key: the first time the chat is opened, or in place of one that was lost. */
export function Protect({ how, onDone }: { how: "create" | "reset"; onDone?: () => void }) {
  const guest = useChatStore((state) => state.guest);
  const [draft, setDraft] = useState<Awaited<ReturnType<typeof draftKey>> | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let gone = false;
    void draftKey().then((made) => gone || setDraft(made));
    return () => {
      gone = true;
    };
  }, []);
  const go = async () => {
    if (!draft) return;
    setBusy(true);
    const problem = await takeKey(draft, how);
    setBusy(false);
    if (problem) toast(t(problem), "danger");
    else onDone?.();
  };
  return (
    <div data-ui="chat-protect">
      <p className="text-sm text-muted">
        {t(
          "Tus conversaciones directas y tus grupos van cifrados de punto a punto: solo los leen quienes están en ellos. Con este código los abres en otro navegador.",
        )}
      </p>
      {guest ? (
        <p className="mt-3 text-sm">
          {t("Es solo para esta instancia: el de la tuya es otro, y no abre estos mensajes.")}
        </p>
      ) : null}
      {draft ? <Code code={draft.code} saved={saved} onSaved={setSaved} /> : null}
      <p className="mt-3 text-sm text-muted">
        {t(
          "No se vuelve a mostrar. Si lo pierdes y no te queda ningún navegador con la clave, nadie podrá recuperar esos mensajes, tampoco un administrador.",
        )}
      </p>
      <div className="mt-4 flex justify-end">
        <button type="button" disabled={!saved || busy} onClick={() => void go()} className={MAIN}>
          {t("Continuar")}
        </button>
      </div>
    </div>
  );
}

function Unlock() {
  const [code, setCode] = useState("");
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lost, setLost] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setWrong(!(await unlock(code)));
    setBusy(false);
  };
  return (
    <form onSubmit={(event) => void submit(event)} data-ui="chat-unlock" className="min-w-0 flex-1">
      <div className="text-sm">
        <p>
          {t(
            "Este navegador no tiene tu clave. Escribe tu código de recuperación para leer los mensajes cifrados.",
          )}
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <input
            value={code}
            onChange={(event) => {
              setCode(event.target.value);
              setWrong(false);
            }}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            aria-label={t("Código de recuperación")}
            aria-invalid={wrong}
            placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
            className="h-10 min-w-0 flex-[1_1_16rem] rounded-md border border-line bg-inset px-3 font-mono text-sm"
          />
          <button type="submit" disabled={busy || !code.trim()} className={MAIN}>
            {t("Desbloquear")}
          </button>
          <button type="button" onClick={() => setLost(true)} className={PLAIN}>
            {t("Lo perdí")}
          </button>
        </div>
      </div>
      {wrong ? (
        <p role="alert" className="mt-1 text-sm text-danger">
          {t("Ese no es tu código.")}
        </p>
      ) : null}
      {lost ? (
        <Modal title={t("Empezar con una clave nueva")} onClose={() => setLost(false)}>
          <p className="mb-3 rounded-md border border-danger/50 p-3 text-sm">
            {t(
              "Los mensajes cifrados de antes no se podrán leer más con esta cuenta, y tus conversaciones dirán que cambiaste la clave. Si tienes otro navegador con el chat abierto, saca de ahí un código nuevo.",
            )}
          </p>
          <Protect how="reset" onDone={() => setLost(false)} />
        </Modal>
      ) : null}
    </form>
  );
}

/** Over the chat while this browser cannot open what is encrypted. */
export function UnlockBar() {
  const status = useKeys((state) => state.status);
  if (status !== "locked") return null;
  return (
    <div className="flex shrink-0 gap-3 border-b border-line bg-elevated px-4 py-3">
      <Lock className="mt-0.5 size-5 shrink-0 text-accent" />
      <Unlock />
    </div>
  );
}

/** The person's key: another code, or taking it away from this browser. */
export function EncryptionDialog({ onClose }: { onClose: () => void }) {
  const status = useKeys((state) => state.status);
  const [code, setCode] = useState("");
  const [saved, setSaved] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const save = async () => {
    const problem = await saveCode(code);
    if (problem) toast(t(problem), "danger");
    else {
      toast(t("El código anterior ya no sirve."));
      onClose();
    }
  };
  return (
    <Modal title={t("Cifrado del chat")} onClose={onClose}>
      {status === "unsupported" ? (
        <p className="text-sm text-muted">
          {t("Este navegador solo puede cifrar si Grafito se abre con https.")}
        </p>
      ) : status === "locked" ? (
        <Unlock />
      ) : code ? (
        <>
          <p className="text-sm text-muted">
            {t("Este será tu código. El anterior deja de servir al continuar.")}
          </p>
          <Code code={code} saved={saved} onSaved={setSaved} />
          <div className="mt-4 flex justify-end">
            <button type="button" disabled={!saved} onClick={() => void save()} className={MAIN}>
              {t("Continuar")}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="text-sm text-muted">
            {t(
              "Este navegador tiene tu clave. Los textos de las conversaciones directas y los grupos solo los leen quienes están en ellos. Los archivos no van cifrados, para que el antivirus los revise, ni los canales de las organizaciones.",
            )}
          </p>
          {forgetting ? (
            <p role="alert" className="mt-4 rounded-md border border-danger/50 p-3 text-sm">
              {t("Para volver a leer aquí hará falta tu código de recuperación. ¿Lo tienes?")}
            </p>
          ) : null}
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                if (!forgetting) return setForgetting(true);
                void forgetKey().then(onClose);
              }}
              className="h-10 rounded-md border border-danger/50 px-4 text-sm text-danger"
            >
              {forgetting ? t("Sí, quitarla") : t("Quitar la clave de este navegador")}
            </button>
            {forgetting ? null : (
              <button type="button" onClick={() => setCode(makeCode())} className={MAIN}>
                {t("Código nuevo")}
              </button>
            )}
          </div>
        </>
      )}
    </Modal>
  );
}

/**
 * The number of the conversation: the same on the screens of everybody in it when nobody else was
 * given its key. Saying so is remembered here, and the padlock tells when a key is another.
 */
function ConversationNumber({ conversation: { id, kind } }: { conversation: Conversation }) {
  const way = useKeys((state) => state.ways[id]);
  const me = useChatLive((state) => state.me);
  const [found, setFound] = useState<Awaited<ReturnType<typeof numberOf>> | undefined>();
  const check = way?.check ?? "none";
  const hold = check === "changed" && kind === "direct";
  useEffect(() => {
    let gone = false;
    if (!hold) void numberOf(id).then((now) => gone || setFound(now));
    return () => {
      gone = true;
    };
  }, [id, way, hold]);
  const known = way?.people.filter((one) => one.userId !== me).map((one) => one.name) ?? [];
  const names = known.slice(0, 8).join(", ") + (known.length > 8 ? ` (+${known.length - 8})` : "");
  return (
    <section data-ui="chat-number" data-check={check} className="mt-4 border-t border-line pt-4">
      <h3 className="text-sm font-medium">{t("Número de la conversación")}</h3>
      {check === "changed" ? (
        <p role="alert" className="mt-2 flex gap-2 rounded-md border border-danger/50 p-3 text-sm">
          <ShieldAlert className="size-5 shrink-0 text-danger" aria-hidden="true" />
          {hold
            ? t(
                "Cambió desde que lo comparaste: una de las dos claves es otra. Suele ser que alguien hizo una clave nueva. Pregúntale por otro medio antes de seguir.",
              )
            : t(
                "Cambió desde que lo comparaste: entró alguien o alguien hizo una clave nueva. Vuelve a compararlo.",
              )}
        </p>
      ) : null}
      {hold ? (
        <div className="mt-4 flex justify-end">
          <button type="button" onClick={() => void setChecked(id, null)} className={MAIN}>
            {t("Seguir con la clave nueva")}
          </button>
        </div>
      ) : found === undefined ? (
        <p className="mt-2 text-sm text-muted">{t("Cargando…")}</p>
      ) : found === null ? (
        <p className="mt-2 text-sm text-muted">
          {t("Todavía no hay número: hace falta que las dos partes tengan su clave.")}
        </p>
      ) : (
        <>
          <p className="mt-1 text-sm text-muted">
            {t(
              "Compáralo en persona o por teléfono, no por este chat, con: {0}. Si todos ven el mismo, nadie más tiene la clave.",
              { 0: names },
            )}
          </p>
          <p
            data-ui="chat-number-digits"
            className="mt-3 grid grid-cols-4 gap-y-1 rounded-lg border border-line bg-inset p-4 text-center font-mono text-base"
          >
            {found.number.split(" ").map((group, index) => (
              <span key={index}>{group} </span>
            ))}
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            {check === "same" ? (
              <>
                <p className="mr-auto text-sm text-accent">{t("Comparado en este navegador")}</p>
                <button type="button" onClick={() => void setChecked(id, null)} className={PLAIN}>
                  {t("Quitar la marca")}
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() =>
                  void setChecked(id, {
                    keys: found.people.map((one) => one.publicKey),
                    strict: kind === "direct",
                  })
                }
                className={MAIN}
              >
                {t("Es el mismo")}
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/** The padlock next to the name of a conversation, and why it is open. */
export function Padlock({ conversation }: { conversation: Conversation }) {
  const { id, kind } = conversation;
  const status = useKeys((state) => state.status);
  const way = useKeys((state) => state.ways[id]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (kind !== "space") void wayOf(id);
  }, [id, kind, status]);
  if (kind !== "space" && !way) return null;
  const closed = Boolean(way?.epoch);
  const check = way?.check ?? "none";
  const label =
    check === "changed"
      ? t("El número de la conversación cambió")
      : !closed
        ? t("Sin cifrar de punto a punto")
        : check === "same"
          ? t("Cifrada de punto a punto y comparada")
          : t("Cifrada de punto a punto");
  const Icon =
    check === "changed" ? ShieldAlert : !closed ? LockOpen : check === "same" ? LockKeyhole : Lock;
  const waiting = way?.waiting ?? [];
  return (
    <>
      <button
        type="button"
        data-ui="chat-padlock"
        data-closed={closed}
        data-check={check}
        aria-label={label}
        title={label}
        onClick={() => setOpen(true)}
        className={`grid size-7 shrink-0 place-items-center rounded-md hover:bg-elevated ${check === "changed" ? "text-danger" : closed ? "text-accent" : "text-faint"}`}
      >
        <Icon className="size-4" />
      </button>
      {open ? (
        <Modal title={label} onClose={() => setOpen(false)}>
          <p className="text-sm text-muted">
            {kind === "space"
              ? t(
                  "Los canales de las organizaciones no van cifrados de punto a punto: quien llega lee lo que se escribió antes.",
                )
              : closed
                ? t(
                    "Lo que se escribe solo lo leen quienes están en la conversación. Los archivos no van cifrados, para que el antivirus los revise.",
                  )
                : waiting.length
                  ? t("Se cifrará sola cuando abran el chat: {0}.", {
                      0:
                        waiting.slice(0, 8).join(", ") +
                        (waiting.length > 8 ? ` (+${waiting.length - 8})` : ""),
                    })
                  : t("Se cifra desde el próximo mensaje.")}
          </p>
          {kind !== "space" && status === "ready" && (closed || check !== "none") ? (
            <ConversationNumber conversation={conversation} />
          ) : null}
          {kind === "group" && !closed && waiting.length && status === "ready" ? (
            <div className="mt-4 flex flex-col items-end gap-2">
              <p className="self-stretch text-sm text-muted">
                {t(
                  "Si la cifras ya, no podrán leerla hasta que abran el chat y alguien del grupo esté conectado.",
                )}
              </p>
              <button
                type="button"
                onClick={() => void encryptNow(id).then(() => setOpen(false))}
                className={MAIN}
              >
                {t("Cifrar ya")}
              </button>
            </div>
          ) : null}
        </Modal>
      ) : null}
    </>
  );
}
