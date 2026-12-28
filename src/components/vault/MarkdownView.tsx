import DOMPurify from "dompurify";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MermaidDiagram } from "./MermaidDiagram";
import { usePluginEnabled } from "@/app/plugins";
import { t, useLocale } from "@/app/i18n";
import { useFileLinks } from "@/app/files";
import { renderMarkdown } from "@/domain/vault/markdown";
import type { Document } from "@/domain/vault/types";

/**
 * A note as a document: Grafito's Markdown (domain/vault/markdown.ts) turned into HTML,
 * sanitized with DOMPurify (raw HTML is allowed, scripts and forms are not), with Mermaid
 * diagrams and vault images drawn in place. Links, #tags, [[notes]], the table of contents and
 * task boxes answer clicks here.
 */

let hooked = false;

/** Sanitize the rendered note. Nothing runs, nothing covers the page, nothing is submitted. */
function sanitize(html: string): string {
  if (!hooked) {
    hooked = true;
    DOMPurify.addHook("afterSanitizeAttributes", (node) => {
      const element = node as HTMLElement;
      // Only the task boxes Grafito draws (a raw <input> becomes nothing useful).
      if (element.tagName === "INPUT" && element.getAttribute("type") !== "checkbox")
        element.remove();
      // Inline styles may color and space things, never lay them over the page.
      const style = element.getAttribute?.("style");
      if (style && /position\s*:|z-index\s*:/i.test(style)) element.removeAttribute("style");
      if (element.tagName === "A" && element.getAttribute("target") === "_blank")
        element.setAttribute("rel", "noopener noreferrer");
    });
  }
  return DOMPurify.sanitize(html, {
    ADD_ATTR: ["target", "loading", "referrerpolicy"],
    FORBID_TAGS: [
      "style",
      "form",
      "button",
      "textarea",
      "select",
      "option",
      "iframe",
      "frame",
      "object",
      "embed",
      "dialog",
      "template",
    ],
    FORBID_ATTR: ["autofocus", "formaction", "srcset"],
  });
}

/** Shows a file of the vault inside an <img data-vault-src>, by asking for its link. */
function VaultImage({ element, file }: { element: HTMLImageElement; file: Document }) {
  const { links } = useFileLinks(file.id, file.file);
  useEffect(() => {
    if (links?.url) element.src = links.url;
  }, [element, links?.url]);
  return null;
}

export function MarkdownView({
  source,
  title,
  onWiki,
  onTag,
  noteExists,
  onToggleTask,
  onLink,
  resolveFile,
  externalImages = true,
  variant = "app",
}: {
  source: string;
  title: string;
  onWiki: (title: string) => void;
  onTag: (tag: string) => void;
  noteExists: (title: string) => boolean;
  /** Without this callback, checkboxes render but cannot be toggled. */
  onToggleTask?: (line: number) => void;
  /** A link of its own: whether it was opened here. */
  onLink?: (href: string) => boolean;
  /** A file of the vault by name, for ![images](foto.png) and ![[embeds]]. */
  resolveFile?: (name: string) => Document | null;
  /** Images from other sites; off in shared views (they would tell those sites who reads). */
  externalImages?: boolean;
  variant?: "app" | "print";
}) {
  const mermaidOn = usePluginEnabled("mermaid") || variant === "print";
  const locale = useLocale();
  const article = useRef<HTMLElement>(null);
  const shown = useRef<string | null>(null);
  const [slots, setSlots] = useState<{
    diagrams: { element: HTMLElement; chart: string }[];
    images: { element: HTMLImageElement; file: Document }[];
  }>({ diagrams: [], images: [] });

  // Which notes exist changes the look of links: part of what is drawn.
  const existsKey = useMemo(() => {
    const names = [...source.matchAll(/\[\[([^\]|#]+)|\]\(<?([^)>#:]+?)(?:\.md)?(?:#[^)>]*)?>?\)/g)]
      .map((match) => (match[1] ?? match[2] ?? "").trim())
      .filter(Boolean);
    return names.map((name) => (noteExists(name) ? "1" : "0")).join("");
  }, [source, noteExists]);

  const rendered = useMemo(
    () =>
      renderMarkdown(source, { title, noteExists, mermaid: mermaidOn, externalImages, label: t }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [source, title, mermaidOn, externalImages, existsKey, locale],
  );
  const html = useMemo(
    () => (typeof window === "undefined" ? "" : sanitize(rendered.html)),
    [rendered.html],
  );

  // The HTML is set only when it changes, so diagrams and images already drawn stay.
  useLayoutEffect(() => {
    const root = article.current;
    if (!root || shown.current === html) return;
    shown.current = html;
    root.innerHTML = html;
    for (const box of root.querySelectorAll<HTMLInputElement>("input.md-task"))
      box.disabled = !onToggleTask;
    const diagrams = [...root.querySelectorAll<HTMLElement>("[data-mermaid]")].flatMap(
      (element) => {
        const chart = rendered.mermaid[Number(element.dataset.mermaid)];
        return chart === undefined ? [] : [{ element, chart }];
      },
    );
    const images = [...root.querySelectorAll<HTMLImageElement>("img[data-vault-src]")].flatMap(
      (element) => {
        const name = element.dataset.vaultSrc ?? "";
        const file = resolveFile?.(name) ?? null;
        if (file?.kind === "file" && file.file?.mime.startsWith("image/"))
          return [{ element, file }];
        // Not a picture of this vault: say which file was meant.
        const missing = document.createElement("span");
        missing.className = "md-img-missing";
        missing.textContent = element.alt || name;
        element.replaceWith(missing);
        return [];
      },
    );
    setSlots({ diagrams, images });
  }, [html, rendered.mermaid, onToggleTask, resolveFile]);

  const goTo = (anchor: string) => {
    const target = article.current?.querySelector(`#${CSS.escape(`md-${anchor}`)}`);
    target?.scrollIntoView({ block: "start", behavior: "smooth" });
  };

  return (
    <>
      <article
        ref={article}
        id="note-top"
        data-ui="markdown"
        className="md-doc w-full px-4 py-3 font-serif text-sm leading-normal text-fg sm:px-5"
        onClick={(event) => {
          const target = event.target as HTMLElement;
          const box = target.closest<HTMLInputElement>("input.md-task");
          if (box) {
            event.preventDefault();
            const line = rendered.tasks[Number(box.dataset.task)];
            if (onToggleTask && line !== undefined) onToggleTask(line);
            return;
          }
          const link = target.closest<HTMLAnchorElement>("a");
          if (!link) return;
          if (link.dataset.goto) {
            event.preventDefault();
            goTo(link.dataset.goto);
          } else if (link.dataset.wiki) {
            event.preventDefault();
            onWiki(link.dataset.wiki);
          } else if (link.dataset.tag) {
            event.preventDefault();
            onTag(link.dataset.tag);
          } else if (
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey &&
            onLink?.(link.getAttribute("href") ?? "")
          ) {
            event.preventDefault();
          }
        }}
      />
      {slots.diagrams.map((slot, index) =>
        createPortal(
          <MermaidDiagram chart={slot.chart} variant={variant} />,
          slot.element,
          `d${index}`,
        ),
      )}
      {slots.images.map((slot, index) => (
        <VaultImage key={`i${index}`} element={slot.element} file={slot.file} />
      ))}
    </>
  );
}
