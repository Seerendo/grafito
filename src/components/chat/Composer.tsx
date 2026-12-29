import {
  Bold,
  Building2,
  Code,
  Folder,
  ImagePlus,
  Italic,
  ListChecks,
  Paperclip,
  SendHorizontal,
  Smile,
  SquareCode,
  Strikethrough,
  Type,
  Underline,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { attachedOf, attachFiles, clearAttached, setItems, useAttached } from "@/app/chat/attach";
import { mentionsIn, pickPerson } from "@/app/chat/mentions";
import { change, drafts, send, tellTyping } from "@/app/chat/store";
import { t } from "@/app/i18n";
import { useCan } from "@/app/permissions";
import { toast } from "@/app/toast";
import { useCoarsePointer } from "@/app/touch";
import { VaultPicker } from "@/components/vault/VaultPicker";
import { MAX_TEXT, type ChatMessage, type Conversation, type Quote } from "@/domain/chat";
import { FENCE, inBlock, plainOf } from "@/domain/chat-format";
import { chatChoices } from "@/server/chat.functions";
import { Attached } from "./Extras";
import { useEmojiPicker } from "./use-emoji-picker";
import { useMentions } from "./use-mentions";
import { useTasks } from "./use-tasks";

export const TOOL =
  "grid size-8 shrink-0 place-items-center rounded text-muted hover:bg-elevated hover:text-fg";

const FORMATS = [
  { label: "Negrita", sign: "**", Icon: Bold, key: "B" },
  { label: "Itálica", sign: "*", Icon: Italic, key: "I" },
  { label: "Subrayado", sign: "__", Icon: Underline, key: "U" },
  { label: "Tachado", sign: "~~", Icon: Strikethrough, key: "" },
  { label: "Código", sign: "`", Icon: Code, key: "E" },
  { label: "Bloque de código", sign: FENCE, Icon: SquareCode, key: "" },
] as const;
const SHORTCUTS: Record<string, string> = Object.fromEntries(
  FORMATS.flatMap(({ key, sign }) => (key ? [[key.toLowerCase(), sign]] : [])),
);
/** The buttons of the format, until they are hidden again. */
let shown = false;

/** What a message answers. */
export function Quoted({ quote, onClick }: { quote: Quote; onClick?: () => void }) {
  const inside = (
    <>
      <span className="block truncate font-medium text-muted">{quote.author}</span>
      <span className={`line-clamp-2 ${quote.deleted ? "italic" : ""}`}>
        {quote.deleted
          ? t("Mensaje eliminado")
          : quote.locked
            ? t("Mensaje cifrado")
            : plainOf(quote.text)}
      </span>
    </>
  );
  const look = "block border-l-4 border-line pl-2.5 text-left text-xs whitespace-normal text-faint";
  return onClick ? (
    <button
      type="button"
      data-ui="chat-quote"
      onClick={onClick}
      className={`${look} mb-1 max-w-full hover:border-accent hover:text-muted`}
    >
      {inside}
    </button>
  ) : (
    <span className={`${look} min-w-0 flex-1`}>{inside}</span>
  );
}

/** Where a message is written, or one already sent is changed. */
export function Composer({
  conversation,
  placeholder,
  editing,
  replying,
  onReplied,
  onDone,
  onSent,
}: {
  conversation: Pick<Conversation, "id" | "kind" | "posting">;
  placeholder: string;
  editing: ChatMessage | null;
  replying: Quote | null;
  onReplied: () => void;
  onDone: () => void;
  onSent: () => void;
}) {
  const conversationId = conversation.id;
  const [text, setText] = useState(editing?.text ?? drafts.get(conversationId) ?? "");
  const [busy, setBusy] = useState(false);
  const [formatting, setFormatting] = useState(shown);
  const [picking, setPicking] = useState<"own" | "org" | null>(null);
  const emojis = useEmojiPicker(t("Emojis"));
  const [give, setGive] = useState(true);
  const attached = useAttached(conversationId);
  const attaches = conversation.posting === "all";
  const mayUpload = useCan("files.upload") && attaches;
  const mayShare = useCan("notes.share");
  const input = useRef<HTMLInputElement>(null);
  const pictures = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const touch = useCoarsePointer();
  useEffect(() => {
    const element = field.current;
    // On a phone the keyboard would cover the conversation that was just opened.
    if (element && (!touch || editing)) {
      element.focus();
      element.setSelectionRange(element.value.length, element.value.length);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (replying) field.current?.focus();
  }, [replying]);
  const write = (value: string) => {
    setText(value);
    if (editing) return;
    if (value.trim()) tellTyping(conversationId);
    if (value) drafts.set(conversationId, value);
    else drafts.delete(conversationId);
  };
  /** As if it had been typed: it can be undone. */
  const put = (
    start: number,
    end: number,
    value: string,
    from = start + value.length,
    to = from,
  ) => {
    const element = field.current;
    if (!element || text.length - (end - start) + value.length > MAX_TEXT) return;
    element.focus();
    element.setSelectionRange(start, end);
    // At once: the next letter may come before the next frame.
    if (document.execCommand("insertText", false, value)) element.setSelectionRange(from, to);
    else {
      write(text.slice(0, start) + value + text.slice(end));
      requestAnimationFrame(() => element.setSelectionRange(from, to));
    }
  };
  const insert = (value: string) => {
    const element = field.current;
    const start = element?.selectionStart ?? text.length;
    put(start, element?.selectionEnd ?? start, value);
  };
  /** Put what is selected between two signs, or take them away. */
  const wrap = (sign: string) => {
    const element = field.current;
    if (!element) return;
    const { selectionStart: start, selectionEnd: end, value } = element;
    const inside = value.slice(start, end);
    if (sign === FENCE) {
      const before = `${start && value[start - 1] !== "\n" ? "\n" : ""}${FENCE}\n`;
      put(
        start,
        end,
        `${before}${inside}\n${FENCE}`,
        start + before.length,
        start + before.length + inside.length,
      );
      return;
    }
    const size = sign.length;
    if (value.slice(start - size, start) === sign && value.slice(end, end + size) === sign)
      put(start - size, end + size, inside, start - size, end - size);
    else put(start, end, sign + inside + sign, start + size, end + size);
  };
  const people = useMentions(conversation, field, (at, person) => {
    pickPerson(conversationId, person);
    put(at, field.current?.selectionStart ?? at, `@${person.name} `);
  });
  const tasks = useTasks(conversationId, field, (at, ref) =>
    put(at, field.current?.selectionStart ?? at, `${ref} `),
  );
  /** The same as writing a #: the list opens over the field. */
  const nameTask = () => {
    const element = field.current;
    if (!element) return;
    const before = element.value.slice(0, element.selectionStart);
    if (!/(^|\s)#$/.test(before)) insert(!before || /\s$/.test(before) ? "#" : " #");
    element.focus();
    tasks.look();
  };
  const uploading = attached.uploads.some((item) => !item.file && !item.error);
  const extras = attached.uploads.some((item) => item.file) || attached.items.length > 0;
  const ready = editing
    ? Boolean(text.trim() || editing.files || editing.items)
    : !uploading && Boolean(text.trim() || extras);
  const submit = async () => {
    if (!ready || busy) return;
    if (!editing) {
      onSent();
      const { uploads, items } = attachedOf(conversationId);
      send(conversationId, {
        text,
        mentions: mentionsIn(conversationId, text),
        files: uploads.flatMap((item) => (item.file ? [item.file] : [])),
        items: items.map((item) => ({
          kind: item.kind === "portfolio" ? "portfolio" : "document",
          id: item.docId,
          shareId: item.shareId,
          title: item.title,
        })),
        give: give && mayShare,
        ...(replying ? { reply: replying } : {}),
      });
      onReplied();
      clearAttached(conversationId);
      write("");
      field.current?.focus();
      return;
    }
    if (text.trim() !== editing.text) {
      setBusy(true);
      const problem = await change(
        editing,
        text,
        mentionsIn(conversationId, text, editing.mentions),
      );
      setBusy(false);
      if (problem) return toast(problem, "danger");
    }
    onDone();
  };
  const onKey = (event: KeyboardEvent) => {
    if (people.onKey(event) || tasks.onKey(event)) return;
    const sign =
      (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey
        ? SHORTCUTS[event.key.toLowerCase()]
        : undefined;
    if (sign) {
      event.preventDefault();
      wrap(sign);
      return;
    }
    if (event.key === "Escape" && (editing || replying)) {
      event.stopPropagation();
      if (editing) onDone();
      else onReplied();
    }
    // While an accent or a character is being composed, Enter is not «send».
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || touch) return;
    // In a block of code the lines go on until it is closed.
    if (inBlock(text, field.current?.selectionStart ?? 0)) return;
    event.preventDefault();
    void submit();
  };
  const onFiles = (event: React.ChangeEvent<HTMLInputElement>) => {
    attachFiles(conversationId, [...(event.target.files ?? [])]);
    event.target.value = "";
  };
  const tool = (label: string, Icon: typeof Smile, onClick: (event: React.MouseEvent) => void) => (
    <button type="button" aria-label={label} title={label} onClick={onClick} className={TOOL}>
      <Icon className="size-4.5" />
    </button>
  );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      className="shrink-0 px-5 pb-4 @max-2xl:px-3 @max-2xl:pb-3"
    >
      {editing ? (
        <p className="mb-2 flex items-center gap-2 text-xs text-muted">
          {t("Editando un mensaje")}
          <button type="button" onClick={onDone} className="text-accent hover:underline">
            {t("Cancelar")}
          </button>
        </p>
      ) : null}
      {replying ? (
        <div data-ui="chat-replying" className="mb-2 flex items-center gap-2">
          <Quoted quote={replying} />
          <button
            type="button"
            aria-label={t("No responder a ese mensaje")}
            onClick={onReplied}
            className="grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
          >
            <X className="size-4" />
          </button>
        </div>
      ) : null}
      {editing ? null : (
        <Attached conversationId={conversationId} give={mayShare ? give : null} onGive={setGive} />
      )}
      <div
        data-field
        className="relative rounded-lg border border-line bg-inset focus-within:border-muted"
      >
        <input
          ref={input}
          type="file"
          multiple
          hidden
          aria-label={t("Archivos del equipo")}
          onChange={onFiles}
        />
        <input
          ref={pictures}
          type="file"
          accept="image/*,video/*"
          multiple
          hidden
          aria-label={t("Imágenes del equipo")}
          onChange={onFiles}
        />
        {people.element}
        {tasks.element}
        {formatting ? (
          <div
            data-ui="chat-format"
            role="toolbar"
            aria-label={t("Formato")}
            className="flex items-center gap-0.5 border-b border-line p-1"
          >
            {FORMATS.map(({ label, sign, Icon, key }) => (
              <button
                key={sign}
                type="button"
                aria-label={t(label)}
                title={`${t(label)}${key ? ` (Ctrl+${key})` : ""}`}
                // The text stays selected.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => wrap(sign)}
                className={TOOL}
              >
                <Icon className="size-4" />
              </button>
            ))}
          </div>
        ) : null}
        <textarea
          ref={field}
          data-ui="chat-text"
          value={text}
          rows={1}
          maxLength={MAX_TEXT}
          onChange={(event) => {
            write(event.target.value);
            people.look();
            tasks.look();
          }}
          onSelect={() => {
            people.look();
            tasks.look();
          }}
          onBlur={() => {
            people.close();
            tasks.close();
          }}
          {...people.aria}
          {...tasks.aria}
          onKeyDown={onKey}
          onPaste={(event) => {
            const files = [...event.clipboardData.files];
            // Copied from a document, a picture of the text comes along: the text is what is meant.
            if (editing || !mayUpload || !files.length || event.clipboardData.getData("text"))
              return;
            event.preventDefault();
            attachFiles(conversationId, files);
          }}
          placeholder={placeholder}
          aria-label={t("Escribe un mensaje")}
          className="field-sizing-content block max-h-60 min-h-11 w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-[15px] leading-normal text-fg outline-none placeholder:text-faint"
        />
        <div className="flex items-center gap-0.5 p-1.5">
          {editing ? null : (
            <>
              {mayUpload ? (
                <>
                  {tool(t("Adjuntar archivos"), Paperclip, () => input.current?.click())}
                  {tool(t("Adjuntar imágenes"), ImagePlus, () => pictures.current?.click())}
                </>
              ) : null}
              {attaches ? tool(t("De la Carpeta Personal"), Folder, () => setPicking("own")) : null}
              {attaches ? tool(t("De una organización"), Building2, () => setPicking("org")) : null}
              <span className="mx-1 h-5 w-px bg-line" />
            </>
          )}
          {tasks.off ? null : tool(t("Nombrar una tarea (#)"), ListChecks, nameTask)}
          {tool(t("Emojis"), Smile, (event) => emojis.open(event, insert))}
          <button
            type="button"
            aria-label={t("Formato")}
            title={t("Formato")}
            aria-pressed={formatting}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setFormatting((shown = !shown))}
            className={`${TOOL} aria-pressed:bg-elevated aria-pressed:text-fg`}
          >
            <Type className="size-4.5" />
          </button>
          <button
            type="submit"
            disabled={!ready || busy}
            aria-label={editing ? t("Guardar") : t("Enviar")}
            title={editing ? t("Guardar") : t("Enviar")}
            className="ml-auto grid h-8 w-10 shrink-0 place-items-center rounded-md bg-accent text-accent-fg disabled:opacity-40"
          >
            <SendHorizontal className="size-4" />
          </button>
        </div>
      </div>
      {emojis.element}
      {picking ? (
        <VaultPicker
          ui="chat-vault-picker"
          title={t("Compartir algo de Grafito")}
          folders
          load={(query) => chatChoices({ data: { query } })}
          start={picking}
          chosen={attached.items}
          onClose={() => setPicking(null)}
          onPick={(items) => {
            setItems(conversationId, items);
            setPicking(null);
            field.current?.focus();
          }}
        />
      ) : null}
    </form>
  );
}
