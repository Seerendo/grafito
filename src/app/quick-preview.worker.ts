import wasmUrl from "./quick-preview.wasm?url&no-inline";
import { inspectPreview, type Preview } from "@/domain/vault/quick-preview";

const scope = self as unknown as {
  postMessage(result: Preview): void;
  onmessage: (event: MessageEvent<{ bytes: Uint8Array; size?: number }>) => void;
};

// The worker gets a bounded prefix, never an account, token or URL for the file.
scope.onmessage = async ({ data }) => {
  try {
    const response = await fetch(wasmUrl);
    if (!response.ok) throw new Error("Wasm unavailable");
    const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {});
    scope.postMessage(inspectPreview(instance, data.bytes, data.size));
  } catch {
    scope.postMessage({ kind: "failed" });
  }
};
