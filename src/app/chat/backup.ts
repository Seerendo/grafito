import { useVault } from "@/app/vault/store";
import { intl, t } from "@/app/i18n";
import { shortOf, type ChatMessage, type Conversation } from "@/domain/chat";
import { chatBackupPage } from "@/server/chat.functions";
import { openMessages } from "./open-sealed";

/** Save a conversation as notes in the Carpeta Personal, with what this browser can open. */

/** A note takes 400,000 letters. */
const PART = 300_000;

const NEVER = "No se pudo guardar la copia.";

export type Saved = { messages: number; locked: number; notes: number };

function textOf(message: ChatMessage): string {
  if (message.kind === "system") return `*${t(message.text)}*`;
  const time = new Date(message.at).toLocaleTimeString(intl(), {
    hour: "2-digit",
    minute: "2-digit",
  });
  const said = message.deleted
    ? `*${t("Mensaje eliminado")}*`
    : message.locked
      ? `*${t("Mensaje cifrado: aquí falta su clave")}*`
      : message.text;
  const reply = message.reply
    ? `> ${message.reply.author}: ${(message.reply.locked ? "…" : message.reply.text).replaceAll("\n", " ")}\n\n`
    : "";
  const files = [
    ...(message.files ?? []).map((file) => `- ${t("Archivo")}: ${file.name}`),
    ...(message.items?.length && !message.text ? [`- ${t(shortOf(message))}`] : []),
  ].join("\n");
  const edited = message.editedAt ? ` · ${t("editado")}` : "";
  return [`**${message.author}** · ${time}${edited}`, reply + said, files]
    .filter(Boolean)
    .join("\n\n");
}

function folder(): string | null {
  const vault = useVault.getState();
  const name = t("Copias del chat");
  return (
    vault.portfolios.find((item) => item.parentId === null && item.name === name)?.id ??
    vault.createPortfolio(null, name, { quiet: true })
  );
}

/** Returns what was saved, or what went wrong. */
export async function saveCopy(
  { id, name }: Pick<Conversation, "id" | "name">,
  onRead: (messages: number) => void,
): Promise<Saved | string> {
  const parts: string[] = [];
  let part = "";
  let day = "";
  let after = 0;
  const saved: Saved = { messages: 0, locked: 0, notes: 0 };
  for (;;) {
    const answer = await chatBackupPage({ data: { conversationId: id, after } }).catch(() => null);
    if (!answer?.ok) return answer?.error ?? NEVER;
    for (const message of await openMessages(answer.messages)) {
      const today = new Date(message.at).toLocaleDateString(intl(), { dateStyle: "full" });
      const text = textOf(message);
      if (part.length + text.length > PART) {
        parts.push(part);
        part = "";
        day = "";
      }
      if (today !== day) part += `## ${today}\n\n`;
      day = today;
      part += `${text}\n\n`;
      saved.messages += 1;
      if (message.locked) saved.locked += 1;
      after = message.seq;
    }
    onRead(saved.messages);
    if (!answer.later) break;
  }
  if (part) parts.push(part);
  if (!parts.length) return saved;
  const vault = useVault.getState();
  const place = folder();
  const title = `${name || t("Cuenta eliminada")} ${new Date().toLocaleDateString("sv")}`.replace(
    /[\\/]/g,
    "-",
  );
  for (const [index, content] of parts.entries()) {
    const number = parts.length > 1 ? ` (${index + 1})` : "";
    const heading = `# ${name || t("Cuenta eliminada")}${number}\n\n`;
    if (
      !vault.createDocument(place, title + number, heading + content, { open: false, quiet: true })
    )
      return "Tu rol no permite crear notas.";
    saved.notes += 1;
  }
  return saved;
}
