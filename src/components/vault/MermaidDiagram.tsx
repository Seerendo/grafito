import { useEffect, useId, useState } from "react";
import { isLightTheme } from "@/app/theme";
import { t } from "@/app/i18n";
import { quoteFlowchartLabels } from "@/domain/vault/mermaid-fix";

/**
 * Mermaid keeps one global configuration and one rendering at a time: several diagrams drawn at
 * once (a note with many fences) overwrite each other's settings and fail. Every diagram waits
 * for the previous one here.
 */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => undefined);
  return run;
}

/** Grafito's colors for diagrams, read from the theme (so a diagram matches the page). */
function themeVariables(print: boolean): Record<string, string> {
  if (print || typeof window === "undefined") return {};
  const style = getComputedStyle(document.documentElement);
  const color = (name: string) => style.getPropertyValue(`--color-${name}`).trim();
  const [fg, muted, line, inset, elevated, surface, accent] = [
    "fg",
    "muted",
    "line",
    "inset",
    "elevated",
    "surface",
    "accent",
  ].map(color);
  if (!fg || !surface) return {};
  return {
    background: inset!,
    primaryColor: elevated!,
    primaryTextColor: fg,
    primaryBorderColor: accent!,
    secondaryColor: surface,
    secondaryTextColor: fg,
    secondaryBorderColor: line!,
    tertiaryColor: inset!,
    tertiaryTextColor: fg,
    tertiaryBorderColor: line!,
    lineColor: muted!,
    textColor: fg,
    mainBkg: elevated!,
    nodeBorder: accent!,
    clusterBkg: surface,
    clusterBorder: line!,
    titleColor: fg,
    edgeLabelBackground: surface,
    actorBkg: elevated!,
    actorBorder: accent!,
    actorTextColor: fg,
    actorLineColor: muted!,
    signalColor: fg,
    signalTextColor: fg,
    labelBoxBkgColor: elevated!,
    labelBoxBorderColor: line!,
    labelTextColor: fg,
    loopTextColor: fg,
    noteBkgColor: surface,
    noteTextColor: fg,
    noteBorderColor: line!,
    sectionBkgColor: elevated!,
    altSectionBkgColor: surface,
    taskBkgColor: elevated!,
    taskBorderColor: accent!,
    taskTextColor: fg,
    taskTextOutsideColor: fg,
    gridColor: line!,
  };
}

export function MermaidDiagram({
  chart,
  variant = "app",
}: {
  chart: string;
  variant?: "app" | "print";
}) {
  const reactId = useId().replace(/:/g, "");
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [theme, setTheme] = useState<"dark" | "default">(
    variant === "print" || isLightTheme() ? "default" : "dark",
  );

  useEffect(() => {
    if (variant === "print") {
      setTheme("default");
      return;
    }
    const read = () => setTheme(isLightTheme() ? "default" : "dark");
    read();
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-tone"],
    });
    return () => observer.disconnect();
  }, [variant]);

  useEffect(() => {
    let cancelled = false;
    setSvg(null);
    setError(null);
    void serial(async () => {
      if (cancelled) return;
      try {
        const mermaid = (await import("mermaid")).default;
        const print = variant === "print";
        const variables = themeVariables(print);
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          // Disallow images in diagram labels to prevent tracking pixels in shared notes.
          dompurifyConfig: { FORBID_TAGS: ["img", "image"] },
          // The page's colors (base theme), or Mermaid's own when they cannot be read.
          theme: Object.keys(variables).length ? "base" : theme,
          themeVariables: { ...variables, darkMode: theme === "dark" },
          fontFamily: print ? "Georgia, serif" : "Outfit, sans-serif",
          suppressErrorRendering: true,
          // Natural size on screen: a wide (LR) diagram scrolls instead of shrinking to
          // unreadable text. On paper it fits the page.
          flowchart: { htmlLabels: false, useMaxWidth: print },
          sequence: { useMaxWidth: print },
          gantt: { useMaxWidth: print },
          class: { useMaxWidth: print },
          state: { useMaxWidth: print },
          er: { useMaxWidth: print },
          journey: { useMaxWidth: print },
          mindmap: { useMaxWidth: print },
          timeline: { useMaxWidth: print },
        });
        const id = `grafito${reactId}${theme}${variant}`;
        const source = chart.trim();
        let rendered: { svg: string };
        try {
          rendered = await mermaid.render(id, source);
        } catch (error) {
          // Retry with quoted labels when punctuation makes unquoted Mermaid labels invalid.
          const quoted = quoteFlowchartLabels(source);
          if (quoted === source) throw error;
          rendered = await mermaid.render(`${id}q`, quoted).catch(() => {
            throw error;
          });
        }
        if (!cancelled) setSvg(rendered.svg);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : t("Diagrama inválido"));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [chart, reactId, theme, variant]);

  if (error) {
    return (
      <figure
        data-mermaid-status="error"
        className="mt-4 overflow-hidden rounded-lg border border-danger/40 bg-inset font-sans"
      >
        <figcaption className="border-b border-line px-3 py-1.5 text-xs text-danger">
          {t("Diagrama inválido")}: {t(error)}
        </figcaption>
        <pre className="overflow-x-auto p-3 font-mono text-xs leading-normal">
          <code>{chart}</code>
        </pre>
      </figure>
    );
  }
  if (!svg) {
    return (
      <p data-mermaid-status="pending" className="mt-4 font-sans text-sm text-faint">
        {t("Dibujando diagrama…")}
      </p>
    );
  }
  return (
    <div
      data-mermaid-status="ready"
      className={`mt-4 overflow-x-auto rounded-lg bg-inset p-4 [&_svg]:mx-auto [&_svg]:h-auto ${variant === "print" ? "[&_svg]:max-w-full" : "[&_svg]:max-w-none"}`}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
