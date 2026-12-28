import { Check, Search } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { t } from "@/app/i18n";
import { usePlacement } from "./use-placement";

export type Choosable = {
  id: string;
  name: string;
  /** Whole class name of the dot before it. */
  dot?: string;
  /** What choosing it does, under its name. */
  hint?: string;
  /** In a tree, how deep it is: drawn while nothing is looked for; then, its hint says where it is. */
  depth?: number;
};
/** From this many, they are looked for by their name. */
const MANY = 8;
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** One of a list, beside what it changes: open from the start, chosen with one press. */
export function Chooser({
  label,
  choices,
  value,
  anchor,
  empty,
  onPick,
  onClose,
}: {
  label: string;
  /** Null while they come. */
  choices: readonly Choosable[] | null;
  value: string;
  anchor: () => Element | null | undefined;
  /** What it says when there is nothing to choose. */
  empty?: string;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const style = usePlacement(anchor, panel, true, 360);
  const [text, setText] = useState("");
  const [at, setAt] = useState<number | null>(null);
  const prefix = useId();
  const latest = useRef(onClose);
  latest.current = onClose;
  const searches = (choices?.length ?? 0) > MANY;
  const shown = useMemo(
    () =>
      (choices ?? []).filter((one) =>
        // In a tree, what is inside is found by the name of what it is in too.
        plain(one.depth === undefined ? one.name : `${one.name} ${one.hint ?? ""}`).includes(
          plain(text.trim()),
        ),
      ),
    [choices, text],
  );
  const current = shown.findIndex((one) => one.id === value);
  const active = Math.min(at ?? Math.max(0, text ? 0 : current), shown.length - 1);

  // Once it knows whether there is a search, which takes the focus.
  const ready = choices !== null;
  useEffect(() => {
    const box = panel.current;
    (box?.querySelector<HTMLElement>("input") ?? list.current)?.focus({ preventScroll: true });
  }, [ready]);
  useEffect(() => {
    list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active, ready]);
  useEffect(() => {
    const away = (event: MouseEvent) => {
      if (!panel.current?.contains(event.target as Node)) latest.current();
    };
    window.addEventListener("mousedown", away);
    return () => window.removeEventListener("mousedown", away);
  }, []);
  const onKey = (event: KeyboardEvent) => {
    const move = { ArrowDown: active + 1, ArrowUp: active - 1, Home: 0, End: shown.length - 1 }[
      event.key
    ];
    if (move !== undefined && !(searches && (event.key === "Home" || event.key === "End"))) {
      event.preventDefault();
      setAt(Math.max(0, Math.min(shown.length - 1, move)));
    } else if (event.key === "Enter" || (event.key === " " && !searches)) {
      event.preventDefault();
      if (shown[active]) onPick(shown[active].id);
    } else if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      // Only this closes: not the dialog or the panel it is in.
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation();
      onClose();
    }
  };
  const names = {
    "aria-label": label,
    "aria-activedescendant": shown[active] ? `${prefix}-${active}` : undefined,
  };
  return createPortal(
    <div
      ref={panel}
      data-ui="chooser"
      onKeyDown={onKey}
      onClick={(event) => event.stopPropagation()}
      style={style}
      className="fixed z-50 flex w-max max-w-[min(22rem,calc(100vw-1rem))] min-w-56 flex-col overflow-y-auto rounded-lg border border-line bg-surface p-1 text-sm shadow-2xl"
    >
      {searches ? (
        <label className="sticky top-0 z-10 mb-1 flex h-11 shrink-0 items-center gap-2 rounded-md border border-line bg-surface px-3">
          <Search aria-hidden="true" className="size-4 shrink-0 text-muted" />
          <input
            {...names}
            role="combobox"
            aria-expanded
            aria-controls={`${prefix}-list`}
            value={text}
            placeholder={t("Buscar…")}
            onChange={(event) => {
              setText(event.target.value);
              setAt(null);
            }}
            className="w-full min-w-0 bg-transparent outline-none"
          />
        </label>
      ) : null}
      <div
        ref={list}
        id={`${prefix}-list`}
        role="listbox"
        tabIndex={searches ? -1 : 0}
        {...(searches ? { "aria-label": label } : names)}
        className="grid gap-[3px] outline-none"
      >
        {shown.map((one, index) => (
          <div
            key={one.id}
            id={`${prefix}-${index}`}
            role="option"
            aria-selected={one.id === value}
            data-active={index === active}
            onMouseMove={() => index !== active && setAt(index)}
            onClick={() => onPick(one.id)}
            style={
              one.depth && !text.trim()
                ? { paddingLeft: `${0.625 + Math.min(one.depth, 6) * 1.25}rem` }
                : undefined
            }
            className={`flex min-h-10 cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 ${
              index === active ? "bg-elevated" : ""
            }`}
          >
            {one.dot ? (
              <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-full ${one.dot}`} />
            ) : null}
            <span className="grid min-w-0 flex-1 [overflow-wrap:anywhere]">
              {one.name}
              {one.hint && (one.depth === undefined || text.trim()) ? (
                <span className="text-xs text-muted">{one.hint}</span>
              ) : null}
            </span>
            {one.id === value ? (
              <Check aria-hidden="true" className="size-4 shrink-0 text-accent" />
            ) : null}
          </div>
        ))}
      </div>
      {!choices ? (
        <p role="status" className="px-2.5 py-2 text-muted">
          {t("Cargando…")}
        </p>
      ) : !shown.length ? (
        <p role="status" className="px-2.5 py-2 text-muted">
          {choices.length ? t("Ninguno se llama así.") : (empty ?? t("No hay nada que elegir."))}
        </p>
      ) : null}
    </div>,
    document.body,
  );
}
