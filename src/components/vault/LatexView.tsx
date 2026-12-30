import { Download, Play, Save } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { onBeforeRestore } from "@/app/office";
import { t } from "@/app/i18n";
import { isOn, usePlace } from "@/app/places";
import { usePluginEnabled } from "@/app/plugins";
import { toast } from "@/app/toast";
import { PERMISSION } from "@/domain/permissions";
import { compileLatexDoc, readLatex, saveLatex } from "@/server/latex.functions";
import { PdfView } from "./PdfView";

/**
 * LaTeX document: the source on the left, the compiled PDF on the right. Ctrl+S saves a new
 * version and compiles; «Compilar» compiles what is on screen without saving.
 */
export function LatexView({
  docId,
  shareId,
  canEdit,
  title,
  printAs,
  onSaved,
}: {
  docId: string;
  shareId?: string;
  canEdit: boolean;
  title: string;
  /** The document its PDF prints as; without one it does not print. */
  printAs?: string | null;
  onSaved?: () => void;
}) {
  const [source, setSource] = useState<string | null>(null);
  const [saved, setSaved] = useState("");
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [compiling, setCompiling] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<{ error: string; log: string } | null>(null);
  const [loadError, setLoadError] = useState("");
  /** Somebody else saved it since it was read. */
  const [stale, setStale] = useState(false);
  const mark = useRef<string | undefined>(undefined);
  const urlRef = useRef<string | null>(null);
  // Off or its service down: the source still opens and saves; compiling waits.
  usePlace(shareId);
  const latexOn = usePluginEnabled("latex") && isOn(PERMISSION.latexUse, shareId);
  const latexOnRef = useRef(latexOn);
  latexOnRef.current = latexOn;
  const scope = shareId ? { shareId } : {};

  const showPdf = (base64: string) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    // The preview reads the bytes; the object URL only serves «Descargar PDF».
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = url;
    setPdfBytes(bytes);
    setPdfUrl(url);
  };

  const compile = useCallback(
    async (text: string) => {
      setCompiling(true);
      try {
        const result = await compileLatexDoc({ data: { docId, source: text, ...scope } });
        if (result.ok) {
          setProblem(null);
          showPdf(result.pdf);
        } else setProblem({ error: result.error, log: result.log });
      } catch {
        setProblem({ error: "El compilador de LaTeX no está disponible.", log: "" });
      } finally {
        setCompiling(false);
      }
    },
    // scope is derived from shareId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [docId, shareId],
  );

  const [reading, setReading] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setSource(null);
    setLoadError("");
    setStale(false);
    void readLatex({ data: { docId, ...scope } })
      .then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          setLoadError(result.error);
          return;
        }
        mark.current = result.mark;
        setSource(result.content);
        setSaved(result.content);
        if (latexOnRef.current) void compile(result.content);
      })
      .catch(() => {
        if (!cancelled) setLoadError("No se pudo abrir el documento.");
      });
    return () => {
      cancelled = true;
    };
    // scope is derived from shareId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, shareId, compile, reading]);

  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  const save = async (over = false) => {
    if (source === null || !canEdit) return;
    setSaving(true);
    try {
      const from = over ? undefined : mark.current;
      const result = await saveLatex({
        data: { docId, content: source, ...scope, ...(from ? { mark: from } : {}) },
      });
      if (!result.ok) {
        if (result.stale) setStale(true);
        else setProblem({ error: result.error, log: "" });
        return;
      } else {
        mark.current = result.mark;
        setStale(false);
        setSaved(source);
        setProblem(null);
        onSaved?.();
      }
    } catch {
      setProblem({ error: "No se pudo guardar el documento.", log: "" });
      return;
    } finally {
      setSaving(false);
    }
    if (latexOn) void compile(source);
  };

  // Unsaved text is saved when the view goes (its window closed, refreshed or left for another)
  // and before a version is restored.
  const unsaved = useRef<string | null>(null);
  unsaved.current = canEdit && source !== null && source !== saved ? source : null;
  useEffect(() => {
    const flush = async () => {
      const content = unsaved.current;
      if (content === null) return;
      const send = (from?: string) =>
        saveLatex({ data: { docId, content, ...scope, ...(from ? { mark: from } : {}) } });
      let result = await send(mark.current);
      if (!result.ok && result.stale) {
        // Nobody is left to choose: this one goes on top, and the other stays in the history.
        result = await send();
        if (result.ok)
          toast(t("Otra persona también lo cambió: lo suyo está en el historial de versiones."));
      }
      if (!result.ok) throw new Error(result.error);
      mark.current = result.mark;
      setSaved(content);
    };
    const stop = onBeforeRestore(docId, flush);
    // Leaving the page does not wait for a save: the browser asks first.
    const warn = (event: BeforeUnloadEvent) => {
      if (unsaved.current !== null) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      stop();
      window.removeEventListener("beforeunload", warn);
      void flush().catch(() => toast(t("No se pudo guardar el documento."), "danger"));
    };
    // scope is derived from shareId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId, shareId]);

  if (loadError) return <p className="p-6 text-sm text-danger">{t(loadError)}</p>;
  if (source === null) return <p className="p-6 text-sm text-faint">{t("Cargando…")}</p>;
  const dirty = source !== saved;

  return (
    <div data-ui="latex" className="flex min-h-[70vh] flex-col gap-3 lg:h-full">
      <div className="flex flex-wrap items-center gap-2">
        {canEdit ? (
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving || !dirty}
            className="inline-flex h-10 items-center gap-2 rounded-md bg-accent px-3 text-sm font-medium text-accent-fg disabled:opacity-50"
          >
            <Save className="size-4" />
            {saving ? t("Guardando…") : t("Guardar")}
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => void compile(source)}
          disabled={compiling || !latexOn}
          className="inline-flex h-10 items-center gap-2 rounded-md border border-line px-3 text-sm hover:bg-elevated disabled:opacity-50"
        >
          <Play className="size-4" />
          {compiling ? t("Compilando…") : t("Compilar")}
        </button>
        {pdfUrl ? (
          <a
            href={pdfUrl}
            download={`${title || "documento"}.pdf`}
            className="inline-flex h-10 items-center gap-2 rounded-md border border-line px-3 text-sm hover:bg-elevated"
          >
            <Download className="size-4" />
            {t("Descargar PDF")}
          </a>
        ) : null}
        {dirty ? <span className="text-xs text-faint">{t("Cambios sin guardar")}</span> : null}
      </div>
      {stale ? (
        <div
          role="alert"
          data-ui="latex-stale"
          className="flex flex-wrap items-center gap-2 rounded-md border border-danger/40 p-3 text-sm"
        >
          <p className="min-w-0 flex-1 basis-60">
            {t(
              "Otra persona guardó este documento mientras lo cambiabas. Si guardas lo tuyo, lo suyo queda en el historial de versiones; si abres lo suyo, pierdes lo que no guardaste.",
            )}
          </p>
          <button
            type="button"
            onClick={() => void save(true)}
            disabled={saving}
            className="h-10 rounded-md border border-line px-3 hover:bg-elevated"
          >
            {t("Guardar lo mío")}
          </button>
          <button
            type="button"
            onClick={() => setReading((now) => now + 1)}
            className="h-10 rounded-md border border-line px-3 hover:bg-elevated"
          >
            {t("Abrir lo suyo")}
          </button>
        </div>
      ) : null}
      {problem ? (
        <div data-ui="latex-error" className="rounded-md border border-danger/40 p-3 text-sm">
          <p className="text-danger">{t(problem.error)}</p>
          {problem.log ? (
            <details className="mt-2 text-xs">
              <summary className="cursor-pointer text-muted">{t("Ver registro de LaTeX")}</summary>
              <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap text-faint">
                {problem.log.slice(-6000)}
              </pre>
            </details>
          ) : null}
        </div>
      ) : null}
      <div className="grid min-h-0 flex-1 gap-3 lg:grid-cols-2">
        <textarea
          aria-label={t("Código LaTeX")}
          value={source}
          readOnly={!canEdit}
          spellCheck={false}
          onChange={(event) => setSource(event.target.value)}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
              event.preventDefault();
              void save();
            }
          }}
          className="min-h-[50vh] w-full resize-none rounded-md border border-line bg-inset p-3 font-mono text-sm text-fg lg:min-h-0"
        />
        <div className="min-h-[50vh] overflow-auto rounded-md border border-line lg:min-h-0">
          {pdfUrl && pdfBytes ? (
            <PdfView key={pdfUrl} url={pdfUrl} data={pdfBytes} title={title} printAs={printAs} />
          ) : (
            <p className="p-6 text-sm text-faint">
              {compiling
                ? t("Compilando…")
                : latexOn
                  ? t("Sin PDF todavía.")
                  : t("La extensión LaTeX está en pausa.")}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
