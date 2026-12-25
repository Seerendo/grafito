import { useEffect, useRef, useState, type ComponentType } from "react";
import { readDrawing, saveDrawing } from "@/server/drawing.functions";
import { useVault } from "@/app/vault/store";
import { onBeforeRestore } from "@/app/office";
import { createSaveQueue, type FlushResult, type SaveQueue } from "@/app/save-queue";
import { bearerHeader } from "@/lib/auth/bearer";
import { missingPartText } from "@/app/missing-part";
import { isMissingPart } from "@/lib/missing-part";
import { mergeDrawing, type Piece } from "@/domain/vault/drawing-merge";
import { findByTitle } from "@/domain/vault/links";
import { getLocale, t } from "@/app/i18n";
import { printPicture, usePrinter } from "@/app/print";

/**
 * Editable Excalidraw files autosave after changes and at least every two seconds during
 * continuous drawing. Flush pending work when closing or switching tabs. Saves create grouped
 * file versions. Read through readDrawing because saves replace and delete storage objects.
 * Lazy-load Excalidraw and locally hosted fonts. Element links accept note titles, wiki links
 * or IDs and open notes in Grafito. Before a version restore, pending changes are saved and the
 * restore waits for them (it is aborted if they cannot be saved); the canvas then stays read-only
 * until the restore remounts this view (FileView keys it on the reload generation, bumped on
 * success and failure alike), so an autosave cannot write the old scene over the restored one.
 * When somebody else saved meanwhile, what both did is put together on the board and saved.
 */

type Lib = typeof import("@excalidraw/excalidraw");
/** What Excalidraw says of what is on the board. */
type Board = {
  getSceneElements: () => readonly unknown[];
  getSceneElementsIncludingDeleted: () => readonly Piece[];
  updateScene: (scene: { elements: readonly unknown[]; captureUpdate: string }) => void;
  addFiles: (files: unknown[]) => void;
  getAppState: () => Record<string, unknown>;
  getFiles: () => Record<string, unknown>;
};
type SavedScene = {
  elements: Piece[];
  appState?: Record<string, unknown>;
  files?: Record<string, unknown>;
};
type Scene = {
  elements: readonly unknown[];
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
};

let loader: Promise<Lib> | null = null;

function loadExcalidraw(): Promise<Lib> {
  // Browser-only import: Excalidraw accesses window on load. import.meta.env.SSR removes it from server builds.
  if (import.meta.env.SSR) return Promise.reject(new Error("Excalidraw solo en el navegador"));
  loader ??= (async () => {
    (window as unknown as { EXCALIDRAW_ASSET_PATH: string }).EXCALIDRAW_ASSET_PATH =
      `${window.location.origin}/excalidraw/`;
    await import("@excalidraw/excalidraw/index.css");
    return import("@excalidraw/excalidraw");
  })();
  // What failed is asked for again the next time.
  loader.catch(() => (loader = null));
  return loader;
}

/** Debounce delay after a drawing change. */
const SAVE_DELAY_MS = 600;
/** Maximum delay while drawing continuously. */
const SAVE_MAX_WAIT_MS = 2000;

/** Keepalive payload budget below the browser's 64 KB limit. */
const KEEPALIVE_MAX = 60_000;

/** Determine dark mode from background luminance. */
function darkTheme(): boolean {
  const color = getComputedStyle(document.body).backgroundColor;
  const parts = color.match(/[\d.]+/g)?.map(Number) ?? [255, 255, 255];
  const [r = 255, g = 255, b = 255] = parts;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
}

/**
 * Only element versions, images and canvas color change persisted drawing content. Panning and
 * zooming do not trigger saves.
 */
function sceneKey(
  lib: Lib,
  elements: readonly unknown[],
  appState: Record<string, unknown>,
  files: Record<string, unknown>,
): string {
  return `${lib.getSceneVersion(elements as never)}|${elements.length}|${Object.keys(files).length}|${String(appState.viewBackgroundColor ?? "")}`;
}

export function DrawingView({
  docId,
  shareId,
  canEdit,
  title,
  printAs = null,
  onSaved,
  onOpenNote,
}: {
  docId: string;
  shareId?: string;
  canEdit: boolean;
  title: string;
  /** The document it prints as; without one it does not print. */
  printAs?: string | null;
  onSaved?: () => void;
  onOpenNote?: (id: string) => void;
}) {
  const [lib, setLib] = useState<Lib | null>(null);
  const [scene, setScene] = useState<Scene | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState<"" | "saving" | "saved" | "error">("");
  // Set once a restore has saved pending changes; this instance is replaced when it ends.
  const [restoring, setRestoring] = useState(false);
  const frozen = useRef(false);
  const queue = useRef<SaveQueue<string>>(createSaveQueue(async () => false));
  const start = useRef<{ mark?: string; pieces: readonly Piece[] }>({ pieces: [] });
  const board = useRef<Board | null>(null);
  const waitingSince = useRef(0);
  const timer = useRef(0);

  useEffect(() => {
    let cancelled = false;
    setScene(null);
    setError("");
    setStatus("");
    const where = { docId, ...(shareId ? { shareId } : {}) };
    /** What the server has, as far as this board knows. */
    const known = start.current;
    known.mark = undefined;
    known.pieces = [];
    /** Both drawings in one, on the board too while it is there. */
    const together = async (content: string): Promise<string | null> => {
      const [loaded, now] = await Promise.all([loadExcalidraw(), readDrawing({ data: where })]);
      if (!now.ok) return null;
      const theirs = JSON.parse(now.content) as SavedScene;
      const mine = JSON.parse(content) as SavedScene;
      const theirPieces = loaded.restoreElements(theirs.elements as never, null) as Piece[];
      const files = { ...theirs.files, ...mine.files };
      const on = cancelled ? null : board.current;
      const elements = mergeDrawing(
        known.pieces,
        on ? on.getSceneElementsIncludingDeleted() : mine.elements,
        theirPieces,
      );
      if (on) {
        on.addFiles(Object.values(theirs.files ?? {}));
        on.updateScene({ elements, captureUpdate: loaded.CaptureUpdateAction.NEVER });
      }
      known.mark = now.mark;
      known.pieces = theirs.elements;
      return loaded.serializeAsJSON(
        elements as never,
        mine.appState as never,
        files as never,
        "local",
      );
    };
    // A new queue per drawing; the previous one finishes its own saves with its own docId.
    const drawing = createSaveQueue<string>(async (content) => {
      setStatus("saving");
      let next = content;
      for (let left = 3; ; left -= 1) {
        const result = await saveDrawing({
          data: { ...where, content: next, ...(known.mark ? { mark: known.mark } : {}) },
        });
        if (result.ok) {
          known.mark = result.mark;
          known.pieces = (JSON.parse(next) as SavedScene).elements;
          return true;
        }
        const both = "stale" in result && result.stale && left ? await together(next) : null;
        if (both === null) {
          setError(t(result.error));
          return false;
        }
        next = both;
      }
    });
    queue.current = drawing;
    void (async () => {
      try {
        const [loaded, result] = await Promise.all([
          loadExcalidraw(),
          readDrawing({ data: { docId, ...(shareId ? { shareId } : {}) } }),
        ]);
        if (!result.ok) throw new Error(result.error);
        const restored = loaded.restore(JSON.parse(result.content) as never, null, null);
        if (cancelled) return;
        known.mark = result.mark;
        known.pieces = (JSON.parse(result.content) as SavedScene).elements;
        drawing.markSaved(
          sceneKey(loaded, restored.elements, restored.appState as never, restored.files as never),
        );
        setLib(loaded);
        setScene({
          elements: restored.elements,
          appState: { ...restored.appState, collaborators: new Map() },
          files: restored.files,
        });
      } catch (problem) {
        if (!cancelled)
          setError(isMissingPart(problem) ? missingPartText() : t("No se pudo abrir el dibujo."));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [docId, shareId]);

  // Escape closes a dialog of Excalidraw only from inside it. Exporting or copying turns off the
  // button that was pressed, and with it the focus: from then on the key is handed to the dialog.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !event.isTrusted) return;
      const dialog = document.querySelector(".excalidraw-modal-container .Modal__content");
      if (!dialog || dialog.contains(document.activeElement)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  /** Save pending changes now; resolves once nothing is left to save. */
  const flush = async (): Promise<FlushResult> => {
    window.clearTimeout(timer.current);
    waitingSince.current = 0;
    const result = await queue.current.flush();
    if (result === "failed") setStatus("error");
    if (result === "saved") {
      setStatus("saved");
      onSaved?.();
    }
    return result;
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;

  // Flush immediately when closing, switching tabs or leaving the page.
  useEffect(() => {
    const now = () => void flushRef.current();
    const onHidden = () => {
      if (document.visibilityState === "hidden") now();
    };
    // Normal requests are canceled on unload; send pending drawing content through keepalive POST /api/drawings/:id.
    const onLeave = () => {
      const waiting = queue.current.pending();
      if (!waiting || queue.current.busy() || waiting.value.length > KEEPALIVE_MAX) return now();
      const next = queue.current.take();
      if (!next) return now();
      window.clearTimeout(timer.current);
      void fetch(`/api/drawings/${encodeURIComponent(docId)}`, {
        method: "POST",
        keepalive: true,
        credentials: "include",
        headers: { "content-type": "application/json", ...bearerHeader() },
        body: JSON.stringify({
          content: next.value,
          ...(shareId ? { shareId } : {}),
          ...(start.current.mark ? { mark: start.current.mark } : {}),
        }),
      }).catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", onLeave);
    // Restoring a version waits until pending changes are saved and aborts if they cannot be;
    // then edits stop until the restore remounts this view, so none land after it.
    const stopRestore = onBeforeRestore(docId, async () => {
      if ((await flushRef.current()) === "failed")
        throw new Error("Pending drawing changes could not be saved.");
      frozen.current = true;
      setRestoring(true);
    });
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", onLeave);
      stopRestore();
      now();
    };
  }, [docId, shareId]);

  usePrinter(
    printAs ?? "",
    printAs && lib && scene
      ? async () => {
          const drawing = board.current;
          if (!drawing) return;
          const blob = await lib.exportToBlob({
            elements: drawing.getSceneElements() as never,
            appState: {
              ...drawing.getAppState(),
              exportBackground: true,
              exportWithDarkMode: false,
            } as never,
            files: drawing.getFiles() as never,
            mimeType: "image/png",
            exportPadding: 16,
            maxWidthOrHeight: 4000,
          });
          const url = URL.createObjectURL(blob);
          await printPicture(url, title, () => URL.revokeObjectURL(url));
        }
      : null,
  );

  if (error && !scene) return <p className="text-sm text-danger">{error}</p>;
  if (!lib || !scene) return <p className="text-sm text-faint">{t("Cargando…")}</p>;

  const Excalidraw = lib.Excalidraw as unknown as ComponentType<Record<string, unknown>>;
  const Menu = lib.MainMenu;
  const openLink = (link: string): string | null => {
    const key = link
      .replace(/^\[\[|\]\]$/g, "")
      .replace(/^https?:\/\//, "")
      .trim();
    const documents = useVault.getState().documents;
    const target = documents.find((item) => item.id === key) ?? findByTitle(documents, key);
    return target?.id ?? null;
  };

  return (
    <div data-ui="drawing" className="relative h-full min-h-0 overflow-hidden">
      <Excalidraw
        initialData={scene}
        excalidrawAPI={(api: Board) => {
          board.current = api;
        }}
        viewModeEnabled={!canEdit || restoring}
        theme={darkTheme() ? "dark" : "light"}
        langCode={getLocale() === "en" ? "en" : "es-ES"}
        UIOptions={UI_OPTIONS}
        onChange={(
          elements: readonly unknown[],
          appState: Record<string, unknown>,
          files: Record<string, unknown>,
        ) => {
          if (!canEdit || frozen.current) return;
          const key = sceneKey(lib, elements, appState, files);
          const serialize = () =>
            lib.serializeAsJSON(elements as never, appState as never, files as never, "local");
          if (!queue.current.offer(key, serialize)) return;
          const started = waitingSince.current || Date.now();
          waitingSince.current = started;
          window.clearTimeout(timer.current);
          const late = Date.now() - started >= SAVE_MAX_WAIT_MS;
          timer.current = window.setTimeout(
            () => void flushRef.current(),
            late ? 0 : SAVE_DELAY_MS,
          );
        }}
        onLinkOpen={(
          element: { link?: string | null },
          event: CustomEvent<{ nativeEvent: Event }>,
        ) => {
          const target = element.link ? openLink(element.link) : null;
          if (!target || !onOpenNote) return;
          event.preventDefault();
          void flushRef.current();
          onOpenNote(target);
        }}
      >
        {/* Grafito drawing menu excludes external Excalidraw links and standalone file open/save actions. */}
        <Menu>
          <Menu.DefaultItems.SaveAsImage />
          <Menu.DefaultItems.SearchMenu />
          <Menu.DefaultItems.Help />
          <Menu.DefaultItems.ClearCanvas />
          <Menu.Separator />
          <Menu.DefaultItems.ChangeCanvasBackground />
        </Menu>
      </Excalidraw>
      {canEdit && status ? (
        <span
          className={`pointer-events-none absolute right-3 bottom-3 z-10 rounded-full bg-surface/90 px-2.5 py-1 text-xs ${
            status === "error" ? "text-danger" : "text-muted"
          }`}
        >
          {status === "saving"
            ? t("Guardando…")
            : status === "saved"
              ? t("Guardado")
              : error || t("No se pudo guardar.")}
        </span>
      ) : null}
    </div>
  );
}

/** Keep the object outside the component for stable identity. */
const UI_OPTIONS = {
  canvasActions: { loadScene: false, saveToActiveFile: false, toggleTheme: false },
};
