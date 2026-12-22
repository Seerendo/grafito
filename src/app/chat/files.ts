import type { ChatFile, ChatMessage } from "@/domain/chat";

/** The files of messages in the browser: where they are, and which are pictures. */

const PICTURE = /^image\/(png|jpe?g|gif|webp|avif|bmp)$/i;

export const isPicture = (file: ChatFile) => PICTURE.test(file.mime);

/** `pass` is the one of the conversation (store.ts). */
export const fileUrl = (id: string, pass: string, download = false) =>
  `/api/chat/files/${encodeURIComponent(id)}?t=${encodeURIComponent(pass)}${download ? "&download" : ""}`;

export type Picture = { file: ChatFile; message: ChatMessage };

/** The pictures of these messages, in the order they were sent. */
export const picturesOf = (messages: readonly ChatMessage[]): Picture[] =>
  messages.flatMap((message) =>
    message.deleted
      ? []
      : (message.files ?? []).filter(isPicture).map((file) => ({ file, message })),
  );
