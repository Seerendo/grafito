import { Download, FileText, Folder, Loader2, Lock, Paperclip, Play, X } from "lucide-react";
import { useEffect, useState } from "react";
import { detachFile, setItems, useAttached } from "@/app/chat/attach";
import { fileUrl, isPicture, type Picture } from "@/app/chat/files";
import { itemKey, useItemViews, wantItem } from "@/app/chat/items";
import { renewPass } from "@/app/chat/store";
import { useDesktopWindows } from "@/app/desktop-windows";
import { t } from "@/app/i18n";
import type { ChatFile, ChatItem, ChatMessage } from "@/domain/chat";
import { MediaPlayer } from "@/components/ui/MediaPlayer";
import { mediaKind } from "@/domain/media";
import { formatBytes } from "@/domain/space";

/** What the browser shows by itself; the rest is saved. */
const SHOWN = /^(image\/(?!svg)|video\/|audio\/)|^application\/pdf$/i;
/** A bigger picture is shown as a file, so opening a conversation does not download it. */
const MAX_PICTURE = 8 * 1024 * 1024;
const WIDE = 320;
const HIGH = 260;

/** The files and items of a message. */
export function Extras({
  message,
  pass,
  onPicture,
}: {
  message: ChatMessage;
  pass: string;
  onPicture: (picture: Picture) => void;
}) {
  const { files, items } = message;
  if (!files && !items) return null;
  return (
    <span className="mt-1 flex flex-col gap-1 first:mt-0">
      {files?.map((file) => (
        <File
          key={file.id}
          file={file}
          conversationId={message.conversationId}
          pass={pass}
          onView={() => onPicture({ file, message })}
        />
      ))}
      {items?.map((item) => (
        <Item key={itemKey(item)} item={item} />
      ))}
    </span>
  );
}

const card =
  "flex min-w-0 max-w-80 items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-left text-sm text-fg";

function File({
  file,
  conversationId,
  pass,
  onView,
}: {
  file: ChatFile;
  conversationId: string;
  pass: string;
  onView: () => void;
}) {
  // A picture keeps the pass it was drawn with: a new one would download it again.
  const [own, setOwn] = useState(pass);
  const [failed, setFailed] = useState(0);
  const [playing, setPlaying] = useState(false);
  if ((!own || failed === 1) && pass && pass !== own) setOwn(pass);
  const { width, height } = file;
  if (isPicture(file) && width && height && file.size <= MAX_PICTURE && failed < 2) {
    const scale = Math.min(1, WIDE / width, HIGH / height);
    return (
      <button
        type="button"
        onClick={onView}
        title={file.name}
        data-file={file.id}
        data-ui="chat-picture"
        className="block max-w-full overflow-hidden rounded-lg bg-inset"
        style={{
          width: Math.max(48, Math.round(width * scale)),
          aspectRatio: `${width}/${height}`,
        }}
      >
        {own ? (
          <img
            src={fileUrl(file.id, own)}
            alt={file.name}
            loading="lazy"
            decoding="async"
            onError={() => {
              setFailed(failed + 1);
              if (!failed) void renewPass(conversationId);
            }}
            className="size-full object-contain"
          />
        ) : null}
      </button>
    );
  }
  const shown = SHOWN.test(file.mime);
  const media = mediaKind(file.mime, file.name);
  const name = (
    <>
      <span className="block truncate">{file.name}</span>
      <span className="block text-xs text-faint">{formatBytes(file.size)}</span>
    </>
  );
  const line = (
    <span data-ui="chat-file" className={card}>
      <Paperclip className="size-4 shrink-0 text-faint" />
      {isPicture(file) ? (
        <button type="button" onClick={onView} className="min-w-0 flex-1 text-left hover:underline">
          {name}
        </button>
      ) : (
        <a
          href={fileUrl(file.id, pass, !shown)}
          {...(shown ? { target: "_blank", rel: "noopener noreferrer" } : { download: file.name })}
          className="min-w-0 flex-1 hover:underline"
        >
          {name}
        </a>
      )}
      <a
        href={fileUrl(file.id, pass, true)}
        download={file.name}
        aria-label={t("Descargar {0}", { 0: file.name })}
        title={t("Descargar")}
        className="grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
      >
        <Download className="size-4" />
      </a>
    </span>
  );
  if (!media || !pass) return line;
  // Only what is asked for is downloaded: opening a conversation plays nothing.
  return (
    <span data-ui="chat-media" className="flex w-80 max-w-full flex-col gap-1">
      {playing ? (
        <span
          className={`flex w-full flex-col justify-center overflow-hidden rounded-lg bg-inset ${media === "video" ? "min-h-45" : ""}`}
        >
          <MediaPlayer
            kind={media}
            url={fileUrl(file.id, pass)}
            name={file.name}
            downloadUrl={fileUrl(file.id, pass, true)}
            onRenew={() => void renewPass(conversationId)}
            autoPlay
            className={media === "video" ? "max-h-96 w-full" : "w-full"}
          />
        </span>
      ) : (
        <button
          type="button"
          onClick={() => setPlaying(true)}
          aria-label={t("Reproducir {0}", { 0: file.name })}
          title={t("Reproducir")}
          className={`group/play grid w-full place-items-center rounded-lg bg-inset ${media === "video" ? "h-45" : "h-14"}`}
        >
          <span className="grid size-11 place-items-center rounded-full bg-surface text-fg group-hover/play:bg-accent group-hover/play:text-accent-fg">
            <Play aria-hidden="true" className="size-5" />
          </span>
        </button>
      )}
      {line}
    </span>
  );
}

function Item({ item }: { item: ChatItem }) {
  const found = useItemViews((state) => state[itemKey(item)]);
  useEffect(() => wantItem(item), [item]);
  if (!found)
    return (
      <span data-ui="chat-item" className={`${card} text-faint`}>
        {found === null ? (
          <Lock className="size-4 shrink-0" />
        ) : (
          <Loader2 className="size-4 shrink-0 animate-spin" />
        )}
        {found === null ? t("Algo de Grafito que no está compartido contigo") : t("Cargando…")}
      </span>
    );
  const Icon = found.type === "folder" ? Folder : found.type === "file" ? Paperclip : FileText;
  return (
    <button
      type="button"
      data-ui="chat-item"
      onClick={() => {
        if (found.view) useDesktopWindows.getState().open(found.view);
        else if (found.href) window.open(found.href, "_blank", "noopener");
      }}
      className={`${card} hover:bg-elevated`}
    >
      <Icon className="size-4 shrink-0 text-accent" />
      <span className="min-w-0">
        <span className="block truncate">{found.title}</span>
        <span className="block text-xs text-faint">{t("Abrir en Grafito")}</span>
      </span>
    </button>
  );
}

/** What goes with the message being written, each with the button that takes it away. */
export function Attached({
  conversationId,
  give,
  onGive,
}: {
  conversationId: string;
  /** Null when the role does not share. */
  give: boolean | null;
  onGive: (give: boolean) => void;
}) {
  const { uploads, items } = useAttached(conversationId);
  if (!uploads.length && !items.length) return null;
  const chip =
    "relative flex max-w-60 items-center gap-2 overflow-hidden rounded-md border border-line bg-inset py-1 pr-1 pl-2 text-xs";
  const drop = (name: string, onClick: () => void) => (
    <button
      type="button"
      aria-label={t("Quitar {0}", { 0: name })}
      onClick={onClick}
      className="grid size-6 shrink-0 place-items-center rounded text-muted hover:bg-elevated hover:text-fg"
    >
      <X className="size-3.5" />
    </button>
  );
  return (
    <div data-ui="chat-attached" className="mb-2">
      <ul className="flex flex-wrap gap-2">
        {uploads.map((upload) => (
          <li
            key={upload.key}
            data-ready={Boolean(upload.file)}
            title={upload.error || upload.name}
            className={`${chip} ${upload.error ? "border-danger/60" : ""}`}
          >
            {upload.file || upload.error ? (
              <Paperclip className="size-3.5 shrink-0 text-faint" />
            ) : (
              <Loader2 className="size-3.5 shrink-0 animate-spin text-faint" />
            )}
            <span className="min-w-0">
              <span className="block truncate">{upload.name}</span>
              {upload.error ? (
                <span role="alert" className="block text-danger">
                  {t(upload.error)}
                </span>
              ) : null}
            </span>
            {drop(upload.name, () => detachFile(conversationId, upload.key))}
            {upload.file || upload.error ? null : (
              <span
                className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-accent"
                style={{ transform: `scaleX(${upload.size ? upload.sent / upload.size : 0})` }}
              />
            )}
          </li>
        ))}
        {items.map((item) => (
          <li key={`${item.shareId}:${item.docId}`} className={chip}>
            {item.kind === "portfolio" ? (
              <Folder className="size-3.5 shrink-0 text-accent" />
            ) : (
              <FileText className="size-3.5 shrink-0 text-accent" />
            )}
            <span className="truncate">{item.title}</span>
            {drop(item.title, () =>
              setItems(
                conversationId,
                items.filter((other) => other !== item),
              ),
            )}
          </li>
        ))}
      </ul>
      {give !== null && items.some((item) => !item.shareId) ? (
        <label className="mt-2 flex items-center gap-2 text-xs text-muted">
          <input
            type="checkbox"
            checked={give}
            onChange={(event) => onGive(event.target.checked)}
            className="size-4 accent-[var(--color-accent)]"
          />
          {t("Compartir lo mío, para leer, con quienes están en la conversación")}
        </label>
      ) : null}
    </div>
  );
}
