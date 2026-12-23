import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Italic,
  List,
  ListOrdered,
  Quote,
  Redo2,
  RemoveFormatting,
  Strikethrough,
  Underline,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { linkPieces } from "@/domain/chat";
import {
  joined,
  MAX_TEXT,
  plainText,
  TEXT_COLORS,
  type TextBlock,
  type TextRun,
  type TextStyle,
} from "@/domain/vault/app-text";

/**
 * The text of an application, shown and written. It is written as it will look, with the buttons
 * of any word processor: nobody has to know a sign.
 */

const LOOK: Record<Exclude<TextStyle, "ul" | "ol">, string> = {
  p: "min-h-[1.6em]",
  h1: "font-serif text-3xl leading-tight",
  h2: "font-serif text-2xl leading-tight",
  h3: "text-lg leading-snug font-semibold",
  quote: "border-l-4 border-line pl-3 text-muted",
};
const LIST = { ul: "list-disc pl-6", ol: "list-decimal pl-6" } as const;

const colorOf = (color: number | undefined): CSSProperties | undefined =>
  color ? { color: `var(--chart-${color})` } : undefined;

function piece(run: TextRun, index: number): ReactNode {
  let inside: ReactNode = linkPieces(run.text).map((part, at) =>
    part.href ? (
      <a
        key={at}
        href={part.href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-accent hover:underline"
      >
        {part.text}
      </a>
    ) : (
      part.text
    ),
  );
  if (run.strike) inside = <s>{inside}</s>;
  if (run.underline) inside = <u>{inside}</u>;
  if (run.italic) inside = <em>{inside}</em>;
  if (run.bold) inside = <strong>{inside}</strong>;
  return (
    <span key={index} style={colorOf(run.color)}>
      {inside}
    </span>
  );
}

export function RichText({ blocks }: { blocks: readonly TextBlock[] }) {
  const made: ReactNode[] = [];
  for (let at = 0; at < blocks.length; at += 1) {
    const block = blocks[at]!;
    const { style } = block;
    if (style === "ul" || style === "ol") {
      const lines: TextBlock[] = [];
      while (blocks[at]?.style === style) lines.push(blocks[at++]!);
      at -= 1;
      const Tag = style;
      made.push(
        <Tag key={at} className={LIST[style]}>
          {lines.map((line, index) => (
            <li key={index} style={{ textAlign: line.align }}>
              {line.runs.map(piece)}
            </li>
          ))}
        </Tag>,
      );
      continue;
    }
    // The page has the first two levels of headings.
    const Tag = ({ p: "p", h1: "h3", h2: "h4", h3: "h5", quote: "blockquote" } as const)[style];
    made.push(
      <Tag key={at} className={LOOK[style]} style={{ textAlign: block.align }}>
        {block.runs.map(piece)}
      </Tag>,
    );
  }
  return <>{made}</>;
}

// ---------------------------------------------------------------------------------------------
// Writing it. The browser edits; what it leaves is read into blocks, and nothing else is kept.

const TAG: Record<TextStyle, string> = {
  p: "p",
  h1: "h1",
  h2: "h2",
  h3: "h3",
  quote: "blockquote",
  ul: "ul",
  ol: "ol",
};
const STYLE_OF: Record<string, TextStyle> = {
  H1: "h1",
  H2: "h2",
  H3: "h3",
  BLOCKQUOTE: "quote",
};
/** The browser only paints with fixed colors: each stands for one of those of the charts. */
const PAINT = [
  "#2f86e6",
  "#ee6b2a",
  "#00ae8e",
  "#d99a03",
  "#e86699",
  "#059a1e",
  "#8169e8",
  "#ec5656",
];
const COLOR_NAMES = [
  "Azul",
  "Naranja",
  "Verde azulado",
  "Amarillo",
  "Rosa",
  "Verde",
  "Violeta",
  "Rojo",
];
const rgb = (hex: string) =>
  `rgb(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;
const PAINTED = new Map(
  PAINT.flatMap((hex, index) => [
    [hex, index + 1],
    [rgb(hex), index + 1],
  ]),
);

function fillEditor(root: HTMLElement, blocks: readonly TextBlock[]) {
  root.replaceChildren();
  let list: HTMLElement | null = null;
  for (const block of blocks.length ? blocks : [{ style: "p", runs: [] } as TextBlock]) {
    const isList = block.style === "ul" || block.style === "ol";
    if (isList && list?.tagName !== block.style.toUpperCase()) {
      list = document.createElement(block.style);
      root.append(list);
    }
    const line = document.createElement(isList ? "li" : TAG[block.style]);
    if (block.align) line.style.textAlign = block.align;
    for (const run of block.runs) {
      let node: Node = document.createTextNode(run.text);
      const wrap = (tag: string) => {
        const outside = document.createElement(tag);
        outside.append(node);
        node = outside;
        return outside;
      };
      if (run.strike) wrap("s");
      if (run.underline) wrap("u");
      if (run.italic) wrap("i");
      if (run.bold) wrap("b");
      if (run.color) wrap("span").style.color = PAINT[run.color - 1]!;
      line.append(node);
    }
    if (!line.childNodes.length) line.append(document.createElement("br"));
    if (isList) list!.append(line);
    else {
      list = null;
      root.append(line);
    }
  }
}

const BLOCKS = new Set(["P", "DIV", "H1", "H2", "H3", "BLOCKQUOTE", "UL", "OL", "LI"]);

function readEditor(root: HTMLElement): TextBlock[] {
  const blocks: TextBlock[] = [];
  let open: TextBlock | null = null;
  type Look = Omit<TextRun, "text">;
  type At = { style: TextStyle; align?: TextBlock["align"] };
  const line = (at: At) => {
    open = { style: at.style, ...(at.align ? { align: at.align } : {}), runs: [] };
    blocks.push(open);
  };
  const walk = (node: Node, look: Look, at: At) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? "").replaceAll("\u00a0", " ").replace(/[\r\n]+/g, " ");
      if (!text || (!open && !text.trim())) return;
      if (!open) line(at);
      open!.runs.push({ ...look, text });
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    const tag = node.tagName;
    if (tag === "BR") {
      // The last of a line only holds it open.
      if (node.nextSibling) line(at);
      return;
    }
    const next: Look = { ...look };
    if (tag === "B" || tag === "STRONG" || /^(bold|[6-9]00)$/.test(node.style.fontWeight))
      next.bold = true;
    if (tag === "I" || tag === "EM" || node.style.fontStyle === "italic") next.italic = true;
    const drawn = node.style.textDecorationLine || node.style.textDecoration;
    if (tag === "U" || drawn.includes("underline")) next.underline = true;
    if (/^(S|STRIKE|DEL)$/.test(tag) || drawn.includes("line-through")) next.strike = true;
    const paint = node.style.color || node.getAttribute("color");
    if (paint) {
      const color = PAINTED.get(paint);
      if (color) next.color = color;
      else delete next.color;
    }
    if (!BLOCKS.has(tag)) {
      for (const child of node.childNodes) walk(child, next, at);
      return;
    }
    const align = node.style.textAlign || node.getAttribute("align");
    const inside: At = {
      style: tag === "UL" ? "ul" : tag === "OL" ? "ol" : (STYLE_OF[tag] ?? at.style),
      align: align === "center" || align === "right" ? align : align ? undefined : at.align,
    };
    const holds = [...node.children].some((child) => BLOCKS.has(child.tagName));
    if (holds) open = null;
    else line(inside);
    for (const child of node.childNodes) walk(child, next, inside);
    open = null;
  };
  for (const child of root.childNodes) walk(child, {}, { style: "p" });
  return blocks.map((block) => ({ ...block, runs: joined(block.runs) }));
}

type State = { style: TextStyle; align: string; on: Record<string, boolean> };
const NOTHING: State = { style: "p", align: "left", on: {} };
const COMMANDS = ["bold", "italic", "underline", "strikeThrough"] as const;

function stateAt(root: HTMLElement): State | null {
  const chosen = document.getSelection();
  if (!chosen?.anchorNode || !root.contains(chosen.anchorNode)) return null;
  const from =
    chosen.anchorNode instanceof Element ? chosen.anchorNode : chosen.anchorNode.parentElement;
  const holder = from?.closest("h1,h2,h3,blockquote,ul,ol");
  const inside = holder && root.contains(holder) && holder !== root ? holder.tagName : "";
  return {
    style: inside === "UL" ? "ul" : inside === "OL" ? "ol" : (STYLE_OF[inside] ?? "p"),
    align: document.queryCommandState("justifyCenter")
      ? "center"
      : document.queryCommandState("justifyRight")
        ? "right"
        : "left",
    on: Object.fromEntries(COMMANDS.map((name) => [name, document.queryCommandState(name)])),
  };
}

export function RichTextEditor({
  start,
  onChange,
}: {
  start: readonly TextBlock[];
  onChange: (blocks: TextBlock[]) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const first = useRef(start);
  /** What was chosen last, to go back to it from the list of styles. */
  const chosen = useRef<Range | null>(null);
  const [state, setState] = useState<State>(NOTHING);
  const [length, setLength] = useState(() => plainText(start).length);

  useEffect(() => {
    const box = root.current!;
    fillEditor(box, first.current);
    document.execCommand("defaultParagraphSeparator", false, "p");
    box.focus();
    document.getSelection()?.selectAllChildren(box);
    document.getSelection()?.collapseToEnd();
    const look = () => {
      const now = stateAt(box);
      if (!now) return;
      setState(now);
      chosen.current = document.getSelection()!.getRangeAt(0).cloneRange();
    };
    document.addEventListener("selectionchange", look);
    return () => document.removeEventListener("selectionchange", look);
  }, []);

  const read = () => {
    const blocks = readEditor(root.current!);
    setLength(plainText(blocks).length);
    onChange(blocks);
  };
  const back = () => {
    const box = root.current!;
    if (document.activeElement === box) return;
    const range = chosen.current;
    box.focus();
    if (!range || !box.contains(range.startContainer)) return;
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
  };
  const run = (command: string, value?: string) => {
    back();
    document.execCommand("styleWithCSS", false, command === "foreColor" ? "true" : "false");
    document.execCommand(command, false, value);
    read();
    setState(stateAt(root.current!) ?? NOTHING);
  };
  const restyle = (style: TextStyle) => {
    back();
    // Out of a list first: a heading inside one is neither.
    const now = stateAt(root.current!)?.style;
    if (now === "ul") run("insertUnorderedList");
    if (now === "ol") run("insertOrderedList");
    run("formatBlock", `<${TAG[style]}>`);
  };

  const button = (label: string, Icon: LucideIcon, press: () => void, pressed?: boolean) => (
    <button
      key={label}
      type="button"
      aria-label={t(label)}
      title={t(label)}
      aria-pressed={pressed}
      // What is chosen in the text stays chosen.
      onMouseDown={(event) => event.preventDefault()}
      onClick={press}
      className={`grid size-9 shrink-0 place-items-center rounded-md hover:bg-elevated hover:text-fg ${pressed ? "bg-accent/15 text-fg" : "text-muted"}`}
    >
      <Icon className="size-4" />
    </button>
  );
  const between = <span aria-hidden className="mx-0.5 h-6 w-px shrink-0 bg-line" />;
  const { on } = state;
  return (
    <div className="overflow-hidden rounded-md border border-line focus-within:border-accent">
      <div
        role="toolbar"
        aria-label={t("Formato del texto")}
        className="flex flex-wrap items-center gap-0.5 border-b border-line bg-elevated/40 p-1"
      >
        <select
          aria-label={t("Estilo")}
          value={state.style === "ul" || state.style === "ol" ? "p" : state.style}
          onChange={(event) => restyle(event.target.value as TextStyle)}
          className="h-9 rounded-md border border-line bg-inset px-2 text-sm"
        >
          <option value="p">{t("Texto normal")}</option>
          <option value="h1">{t("Título grande")}</option>
          <option value="h2">{t("Título mediano")}</option>
          <option value="h3">{t("Título pequeño")}</option>
          <option value="quote">{t("Cita")}</option>
        </select>
        {between}
        {button("Negrita", Bold, () => run("bold"), Boolean(on.bold))}
        {button("Cursiva", Italic, () => run("italic"), Boolean(on.italic))}
        {button("Subrayado", Underline, () => run("underline"), Boolean(on.underline))}
        {button("Tachado", Strikethrough, () => run("strikeThrough"), Boolean(on.strikeThrough))}
        <Colors
          onPick={(color) =>
            // Without one it is the color of the text of the theme.
            run("foreColor", color ? PAINT[color - 1]! : getComputedStyle(root.current!).color)
          }
        />
        {between}
        {button("Lista con puntos", List, () => run("insertUnorderedList"), state.style === "ul")}
        {button(
          "Lista numerada",
          ListOrdered,
          () => run("insertOrderedList"),
          state.style === "ol",
        )}
        {button(
          "Cita",
          Quote,
          () => restyle(state.style === "quote" ? "p" : "quote"),
          state.style === "quote",
        )}
        {between}
        {button("A la izquierda", AlignLeft, () => run("justifyLeft"), state.align === "left")}
        {button("Centrado", AlignCenter, () => run("justifyCenter"), state.align === "center")}
        {button("A la derecha", AlignRight, () => run("justifyRight"), state.align === "right")}
        {between}
        {button("Quitar el formato", RemoveFormatting, () => run("removeFormat"))}
        {button("Deshacer", Undo2, () => run("undo"))}
        {button("Rehacer", Redo2, () => run("redo"))}
      </div>
      <div
        ref={root}
        role="textbox"
        aria-multiline
        aria-label={t("Texto")}
        data-ui="rich-text"
        contentEditable
        suppressContentEditableWarning
        onInput={read}
        onPaste={(event) => {
          // Only what it says: the format of another page is not of this one.
          event.preventDefault();
          document.execCommand("insertText", false, event.clipboardData.getData("text/plain"));
        }}
        onDrop={(event) => event.preventDefault()}
        className="max-h-[45vh] min-h-52 space-y-1 overflow-y-auto bg-inset p-3 leading-relaxed break-words outline-none [&_blockquote]:border-l-4 [&_blockquote]:border-line [&_blockquote]:pl-3 [&_blockquote]:text-muted [&_h1]:font-serif [&_h1]:text-3xl [&_h2]:font-serif [&_h2]:text-2xl [&_h3]:text-lg [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:pl-6 [&_ul]:list-disc [&_ul]:pl-6"
      />
      {length > MAX_TEXT * 0.9 ? (
        <p
          role="status"
          className={`border-t border-line px-3 py-1 text-xs ${length > MAX_TEXT ? "text-danger" : "text-faint"}`}
        >
          {t("{0} de {1} letras", { 0: length, 1: MAX_TEXT })}
        </p>
      ) : null}
    </div>
  );
}

function Colors({ onPick }: { onPick: (color: number) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);
  const pick = (color: number) => {
    setOpen(false);
    onPick(color);
  };
  return (
    <span ref={box} className="flex items-center">
      <button
        type="button"
        aria-label={t("Color del texto")}
        title={t("Color del texto")}
        aria-expanded={open}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen((now) => !now)}
        className="grid size-9 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
      >
        <span className="border-b-4 border-(--chart-1) px-0.5 text-sm leading-4 font-semibold">
          A
        </span>
      </button>
      {open ? (
        <span role="group" aria-label={t("Color del texto")} className="flex items-center">
          {Array.from({ length: TEXT_COLORS + 1 }, (_, color) => {
            const label = color ? t(COLOR_NAMES[color - 1]!) : t("Color normal");
            return (
              <button
                key={color}
                type="button"
                aria-label={label}
                title={label}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(color)}
                className="grid h-9 w-7 place-items-center rounded-md hover:bg-elevated"
              >
                <span
                  className="size-4 rounded-full border border-line"
                  style={{ background: color ? `var(--chart-${color})` : "var(--color-fg)" }}
                />
              </button>
            );
          })}
        </span>
      ) : null}
    </span>
  );
}
