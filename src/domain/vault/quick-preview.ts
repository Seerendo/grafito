/** A read-only prefix of one authorized file. See rust/quick-preview.rs. */
export const PREFIX = 65_536;
export type Preview =
  | { kind: "image" | "audio" | "video" | "pdf" | "unknown" | "failed" }
  | { kind: "text"; text: string; truncated: boolean };

export function previewKey(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "isComposing">,
  selection: readonly string[],
) {
  return event.key === " " &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    !event.isComposing &&
    selection.length === 1 &&
    selection[0]?.startsWith("doc:")
    ? selection[0].slice(4)
    : null;
}

/** Stop reading even on a server that ignores Range. Never decode the entire file as text. */
export async function readPrefix(response: Response): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.ok || !response.body) throw new Error("Preview unavailable");
  const reader = response.body.getReader();
  const prefix = new Uint8Array(PREFIX);
  let length = 0;
  try {
    while (length < PREFIX) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const part = chunk.value.subarray(0, PREFIX - length);
      prefix.set(part, length);
      length += part.length;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return prefix.subarray(0, length);
}

export function inspectPreview(
  instance: WebAssembly.Instance,
  data: Uint8Array,
  size?: number,
): Preview {
  const wasm = instance.exports as {
    memory: WebAssembly.Memory;
    input: () => number;
    inspect: (length: number) => number;
  };
  const bytes = data.subarray(0, PREFIX);
  new Uint8Array(wasm.memory.buffer, wasm.input(), bytes.length).set(bytes);
  const result = wasm.inspect(bytes.length);
  const length = result >>> 8;
  switch (result & 255) {
    case 1:
      return {
        kind: "text",
        text: new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)),
        truncated: length < (size ?? bytes.length) || (size == null && length === PREFIX),
      };
    case 2:
      return { kind: "image" };
    case 3:
      return { kind: "pdf" };
    case 4:
      return { kind: "audio" };
    case 5:
      return { kind: "video" };
    default:
      return { kind: "unknown" };
  }
}
