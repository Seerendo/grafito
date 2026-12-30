import { useState } from "react";
import { sawUpTo, useChatStore } from "@/app/chat/store";
import { t } from "@/app/i18n";
import { toast } from "@/app/toast";
import type { MenuEvent } from "@/app/touch";
import type { ContextItem } from "@/components/ui/ContextMenu";
import { useContextMenu } from "@/components/ui/use-context-menu";
import { unreadOf, type Conversation } from "@/domain/chat";
import { chatChangeGroup, type GroupChange } from "@/server/chat.functions";
import { BackupDialog } from "./BackupDialog";
import { Members, RenameGroup } from "./ChatDialogs";
import { PostingDialog } from "./PostingDialog";
import { Sure } from "@/components/ui/Sure";

type Dialog = "posting" | "members" | "rename" | "leave" | "backup";

/**
 * What can be done with a conversation, the same from its button, from its name in the list and
 * from its background: the menu, and the dialogs it opens.
 */
export function useConversationMenu(onGone: (id: string) => void) {
  const menu = useContextMenu();
  const [asked, setAsked] = useState<{ id: string; what: Dialog } | null>(null);
  // As it is now: its people and its name change while the dialog is open.
  const conversation = useChatStore((state) =>
    asked ? state.conversations?.find((item) => item.id === asked.id) : undefined,
  );
  const close = () => setAsked(null);
  const act = async (id: string, what: GroupChange) => {
    const answer = await chatChangeGroup({ data: { conversationId: id, change: what } }).catch(
      () => null,
    );
    if (!answer?.ok) toast(answer?.error ?? "No se pudo completar.", "danger");
    return Boolean(answer?.ok);
  };

  /** `first` are the options of the place it was opened from. */
  const open = (event: MenuEvent, item: Conversation, first: ContextItem[] = []) => {
    const { id, kind, last } = item;
    const ask = (what: Dialog) => () => setAsked({ id, what });
    menu.open(event, [
      ...first,
      ...(unreadOf(item)
        ? [{ label: t("Marcar como leída"), onClick: () => sawUpTo(id, last) }]
        : []),
      {
        label: item.muted ? t("Activar avisos") : t("Silenciar"),
        onClick: () => void act(id, { do: "mute", muted: !item.muted }),
      },
      ...(typeof Notification !== "undefined" && Notification.permission === "default"
        ? [
            {
              label: t("Avisar también fuera de Grafito"),
              onClick: () => void Notification.requestPermission().catch(() => undefined),
            },
          ]
        : []),
      ...(kind === "direct" ? [] : [{ label: t("Personas"), onClick: ask("members") }]),
      ...(item.admin ? [{ label: t("Cambiar el nombre"), onClick: ask("rename") }] : []),
      ...(item.runs ? [{ label: t("Quién puede escribir"), onClick: ask("posting") }] : []),
      { label: t("Guardar una copia"), onClick: ask("backup") },
      ...(kind === "group"
        ? [{ label: t("Salir del grupo"), danger: true, onClick: ask("leave") }]
        : []),
    ]);
  };

  const element = (
    <>
      {menu.element}
      {conversation && asked?.what === "leave" ? (
        <Sure
          title={t("¿Salir de «{0}»?", { 0: conversation.name })}
          text={t("Dejas de ver sus mensajes hasta que alguien te vuelva a añadir.")}
          action={t("Salir del grupo")}
          onClose={close}
          onYes={async () => {
            if (await act(asked.id, { do: "leave" })) onGone(asked.id);
            close();
          }}
        />
      ) : null}
      {conversation && asked?.what === "members" ? (
        <Members conversation={conversation} onClose={close} />
      ) : null}
      {conversation && asked?.what === "posting" ? (
        <PostingDialog place={{ conversationId: conversation.id }} onClose={close} />
      ) : null}
      {conversation && asked?.what === "backup" ? (
        <BackupDialog conversation={conversation} onClose={close} />
      ) : null}
      {conversation && asked?.what === "rename" ? (
        <RenameGroup conversation={conversation} onClose={close} />
      ) : null}
    </>
  );
  return { open, members: (id: string) => setAsked({ id, what: "members" }), element };
}
