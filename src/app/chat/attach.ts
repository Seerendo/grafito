import { create } from "zustand";
import { uploadVaultFile } from "@/app/files";
import { t } from "@/app/i18n";
import { toast } from "@/app/toast";
import type { Picked } from "@/components/vault/VaultPicker";
import { MAX_EXTRAS, type ChatFile } from "@/domain/chat";
import { uuid } from "@/lib/uuid";
import { chatDropFile } from "@/server/chat.functions";

/**
 * What is going to be sent with the message being written: files of the computer, uploaded at
 * once, and items picked from Grafito. Kept by conversation, so looking at another one while a
 * file goes up loses nothing.
 */

export type Upload = {
  key: string;
  name: string;
  size: number;
  sent: number;
  error: string;
  /** Once it is stored. */
  file: ChatFile | null;
  stop: AbortController;
};

export type Attached = { uploads: Upload[]; items: Picked[] };

const NOTHING: Attached = { uploads: [], items: [] };

const useStore = create<Record<string, Attached>>(() => ({}));

export const useAttached = (conversationId: string) =>
  useStore((state) => state[conversationId]) ?? NOTHING;

export const attachedOf = (conversationId: string) =>
  useStore.getState()[conversationId] ?? NOTHING;

function change(conversationId: string, how: (now: Attached) => Partial<Attached>): void {
  useStore.setState((state) => {
    const now = state[conversationId] ?? NOTHING;
    return { [conversationId]: { ...now, ...how(now) } };
  });
}

const setUpload = (conversationId: string, key: string, with_: Partial<Upload>) =>
  change(conversationId, ({ uploads }) => ({
    uploads: uploads.map((item) => (item.key === key ? { ...item, ...with_ } : item)),
  }));

/** The measures of a picture, so its room is kept in the conversation before it arrives. */
async function measure(file: File): Promise<{ width: number | null; height: number | null }> {
  const none = { width: null, height: null };
  if (!/^image\/(png|jpe?g|gif|webp|avif|bmp)$/.test(file.type)) return none;
  try {
    const picture = await createImageBitmap(file);
    const { width, height } = picture;
    picture.close();
    return { width, height };
  } catch {
    return none;
  }
}

export function attachFiles(conversationId: string, files: readonly File[]): void {
  const free = MAX_EXTRAS - attachedOf(conversationId).uploads.length;
  if (files.length > free) toast(t("Como mucho {0} archivos en un mensaje.", { 0: MAX_EXTRAS }));
  for (const file of files.slice(0, Math.max(0, free))) {
    const key = uuid();
    const stop = new AbortController();
    const upload = { key, name: file.name, size: file.size, sent: 0, error: "", file: null, stop };
    change(conversationId, ({ uploads }) => ({ uploads: [...uploads, upload] }));
    void (async () => {
      try {
        const size = await measure(file);
        const stored = await uploadVaultFile(
          file,
          {},
          {
            signal: stop.signal,
            chat: { conversationId, ...size },
            onSent: (sent) => setUpload(conversationId, key, { sent }),
          },
        );
        if (!stored.file) throw new Error(t("No se pudo subir."));
        // Taken away while its last part was going up.
        if (stop.signal.aborted) void drop(stored.file);
        else setUpload(conversationId, key, { file: stored.file });
      } catch (error) {
        if (!stop.signal.aborted)
          setUpload(conversationId, key, {
            error: error instanceof Error ? error.message : t("No se pudo subir."),
          });
      }
    })();
  }
}

const drop = (file: ChatFile) => chatDropFile({ data: { id: file.id } }).catch(() => undefined);

export function detachFile(conversationId: string, key: string): void {
  const upload = attachedOf(conversationId).uploads.find((item) => item.key === key);
  upload?.stop.abort();
  if (upload?.file) void drop(upload.file);
  change(conversationId, ({ uploads }) => ({
    uploads: uploads.filter((item) => item.key !== key),
  }));
}

export const setItems = (conversationId: string, items: Picked[]) =>
  change(conversationId, () => ({ items: items.slice(0, MAX_EXTRAS) }));

/** They leave with the message. */
export const clearAttached = (conversationId: string) =>
  useStore.setState({ [conversationId]: NOTHING });
