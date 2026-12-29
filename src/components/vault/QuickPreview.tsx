import { useEffect, useRef, useState } from "react";
import { useVault } from "@/app/vault/store";
import { useFileLinks } from "@/app/files";
import { t } from "@/app/i18n";
import { MediaPlayer } from "@/components/ui/MediaPlayer";
import { Modal } from "@/components/ui/Modal";
import { PREFIX, readPrefix, type Preview } from "@/domain/vault/quick-preview";
import type { Document } from "@/domain/vault/types";
import { loadPdfJs } from "./pdf-lib";

/** A transient view. Do not activate a document, start an editor or consume a search passage. */
export function QuickPreview({ id, onClose }: { id: string; onClose: () => void }) {
  const doc = useVault((state) => state.documents.find((item) => item.id === id));
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement;
    panel.current?.focus({ preventScroll: true });
    const close = (event: KeyboardEvent) => {
      if (event.isComposing || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey)
        return;
      const target = event.target;
      if (event.key !== "Escape" && event.key !== " ") return;
      if (
        event.key === " " &&
        target instanceof HTMLElement &&
        target.closest("button,video,audio,input,textarea,select,[contenteditable=true]")
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) onClose();
    };
    window.addEventListener("keydown", close, true);
    return () => {
      window.removeEventListener("keydown", close, true);
      if (before instanceof HTMLElement && before.isConnected)
        before.focus({ preventScroll: true });
    };
  }, [onClose]);

  return (
    <Modal title={doc?.title ?? t("Vista previa")} onClose={onClose} wide>
      <div ref={panel} data-ui="quick-preview" tabIndex={-1} className="outline-none">
        <div className="mb-3 flex items-center justify-between gap-3 text-sm">
          <span className="text-muted">{t("Vista previa · Espacio o Esc para cerrar")}</span>
          <button
            type="button"
            onClick={onClose}
            className="min-h-9 rounded-md border border-line px-3 hover:bg-elevated"
          >
            {t("Cerrar")}
          </button>
        </div>
        <div className="grid min-h-36 place-items-center rounded-lg bg-inset p-3 text-sm text-fg">
          {doc ? (
            <PreviewBody key={`${doc.id}:${doc.updatedAt}:${doc.file?.key ?? ""}`} doc={doc} />
          ) : (
            t("Este documento ya no está.")
          )}
        </div>
      </div>
    </Modal>
  );
}

function PreviewBody({ doc }: { doc: Document }) {
  const { links, status, retry } = useFileLinks(doc.id, doc.file);
  const url = links?.url;
  const [result, setResult] = useState<Preview | null>(null);
  useEffect(() => {
    if (doc.kind === "file" && !url) return;
    const controller = new AbortController();
    let worker: Worker | undefined;
    const fail = () => {
      if (!controller.signal.aborted) setResult({ kind: "failed" });
    };
    const inspect = async () => {
      const bytes =
        doc.kind === "markdown"
          ? new TextEncoder().encode(doc.content.slice(0, PREFIX + 1))
          : await readPrefix(
              await fetch(url!, {
                signal: controller.signal,
                headers: { Range: `bytes=0-${PREFIX - 1}` },
              }),
            );
      if (controller.signal.aborted) return;
      const size = doc.kind === "markdown" ? bytes.length : doc.file?.size;
      const slice = bytes.slice(0, PREFIX);
      worker = new Worker(new URL("../../app/quick-preview.worker.ts", import.meta.url), {
        type: "module",
      });
      worker.onmessage = (event: MessageEvent<Preview>) => {
        if (!controller.signal.aborted) setResult(event.data);
        worker?.terminate();
      };
      worker.onerror = fail;
      worker.postMessage({ bytes: slice, size }, [slice.buffer]);
    };
    void inspect().catch(fail);
    return () => {
      controller.abort();
      worker?.terminate();
    };
  }, [doc, url]);

  const failed = () => setResult({ kind: "failed" });
  if (doc.kind === "file" && !url && status.state !== "loading" && status.state !== "pending") {
    return (
      <button type="button" className="underline" onClick={retry}>
        {t("Reintentar")}
      </button>
    );
  }
  if (!result) return <span role="status">{t("Cargando…")}</span>;
  if (result.kind === "failed")
    return <p role="alert">{t("No se pudo cargar la vista previa.")}</p>;
  if (result.kind === "text")
    return (
      <div className="w-full min-w-0">
        <pre
          tabIndex={0}
          className="max-h-[52dvh] overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]"
        >
          {result.text || t("Archivo vacío")}
        </pre>
        {result.truncated ? (
          <p className="mt-2 text-xs text-muted">
            {t("Vista parcial · hasta 400 líneas o 64 KiB")}
          </p>
        ) : null}
      </div>
    );
  if (url) {
    if (result.kind === "image")
      return (
        <img
          className="max-h-[55dvh] max-w-full object-contain"
          alt={doc.title}
          src={url}
          onError={failed}
        />
      );
    if (result.kind === "audio" || result.kind === "video")
      return (
        <MediaPlayer
          kind={result.kind}
          url={url}
          name={doc.file?.name ?? doc.title}
          downloadUrl={links?.downloadUrl}
          onRenew={retry}
          className={result.kind === "video" ? "max-h-[55dvh] max-w-full" : "w-full"}
        />
      );
    if (result.kind === "pdf") return <FirstPage url={url} />;
  }
  return <p>{t("Sin vista previa para este tipo de archivo.")}</p>;
}

function FirstPage({ url }: { url: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  useEffect(() => {
    let cancelled = false;
    let destroy: (() => void) | undefined;
    const draw = async () => {
      const lib = await loadPdfJs();
      if (cancelled) return;
      const task = lib.getDocument({
        url,
        disableAutoFetch: true,
        disableStream: true,
        useSystemFonts: true,
      });
      destroy = () => void task.destroy().catch(() => undefined);
      const pdf = await task.promise;
      if (cancelled) return;
      const page = await pdf.getPage(1);
      const target = canvas.current;
      if (!target || cancelled) return;
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({
        scale: Math.min(2, 1600 / Math.max(base.width, base.height)),
      });
      target.width = Math.ceil(viewport.width);
      target.height = Math.ceil(viewport.height);
      const render = page.render({ canvas: target, viewport });
      destroy = () => {
        render.cancel();
        void task.destroy().catch(() => undefined);
      };
      await render.promise;
      if (!cancelled) setStatus("ready");
    };
    void draw().catch(() => {
      if (!cancelled) setStatus("failed");
    });
    return () => {
      cancelled = true;
      destroy?.();
    };
  }, [url]);
  return (
    <>
      {status === "loading" ? <span role="status">{t("Cargando…")}</span> : null}
      {status === "failed" ? <span role="alert">{t("No se pudo mostrar el PDF.")}</span> : null}
      <canvas
        ref={canvas}
        hidden={status !== "ready"}
        className="max-h-[55dvh] max-w-full object-contain"
        aria-label={t("Primera página del PDF")}
      />
    </>
  );
}
