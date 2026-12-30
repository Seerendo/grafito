import { Hash, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { openChat } from "@/app/chat/open";
import { addToDraft } from "@/app/chat/store";
import { t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import { NotRead } from "@/components/ui/NotRead";
import { SearchField } from "@/components/ui/SearchField";
import type { Conversation } from "@/domain/chat";
import { chatList } from "@/server/chat.functions";
import { Avatar } from "@/components/ui/Avatar";

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Take the name of something to a conversation. It is left written there, for the person to send. */
export function ToChat({ text, onClose }: { text: string; onClose: () => void }) {
  const [all, setAll] = useState<Conversation[] | null | undefined>();
  const [query, setQuery] = useState("");
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let live = true;
    void chatList()
      .catch(() => null)
      .then((answer) => live && setAll(answer?.ok ? answer.conversations : null));
    return () => {
      live = false;
    };
  }, [turn]);
  const shown = all?.filter(
    (one) =>
      one.posting !== "read" &&
      (one.kind !== "direct" || one.peerId) &&
      plain(one.name).includes(plain(query.trim())),
  );
  return (
    <Modal title={t("Llevar {0} a un chat", { 0: text })} onClose={onClose}>
      <div data-ui="to-chat" className="grid gap-3">
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder={t("Buscar una conversación")}
          className="h-11"
        />
        {all === undefined ? (
          <p className="text-sm text-faint">{t("Cargando…")}</p>
        ) : all === null ? (
          <NotRead
            onRetry={() => {
              setAll(undefined);
              setTurn((now) => now + 1);
            }}
          />
        ) : shown?.length ? (
          <ul className="max-h-80 overflow-y-auto rounded-lg border border-line">
            {shown.map((one) => (
              <li key={one.id} className="border-b border-line last:border-0">
                <button
                  type="button"
                  onClick={() => {
                    addToDraft(one.id, `${text} `);
                    openChat(one.id);
                    onClose();
                  }}
                  className="flex min-h-11 w-full items-center gap-3 px-3 py-1.5 text-left text-sm hover:bg-elevated"
                >
                  {one.kind === "direct" ? (
                    <Avatar id={one.peerId!} name={one.name} className="size-7 text-xs" />
                  ) : (
                    <span className="grid size-7 shrink-0 place-items-center text-muted">
                      {one.kind === "space" ? (
                        <Hash aria-hidden="true" className="size-4" />
                      ) : (
                        <Users aria-hidden="true" className="size-4" />
                      )}
                    </span>
                  )}
                  <span className="min-w-0 truncate" title={one.name}>
                    {one.name}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">{t("No hay ninguna conversación con ese nombre.")}</p>
        )}
      </div>
    </Modal>
  );
}
