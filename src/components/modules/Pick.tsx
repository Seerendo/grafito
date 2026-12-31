import { Check, ChevronDown, Plus, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { t } from "@/app/i18n";
import { usePlacement } from "@/components/ui/use-placement";
import { foldText } from "@/domain/search-text";
import { INPUT, Labeled } from "./fields";

export type Choice = { id: string; name: string; hint?: string };

/**
 * One of a list, found by writing part of it. Whoever may make another does so right there, and it
 * is chosen: what was being written in the form stays. Escape closes only the list.
 */
export function Pick({
  label,
  choices,
  value,
  onChange,
  none,
  onMake,
  onSearch,
  empty,
  required,
  error,
  hint,
  disabled,
}: {
  label: string;
  /** Null while they come. */
  choices: readonly Choice[] | null;
  /** Its id, or "" for none. */
  value: string;
  onChange: (id: string) => void;
  /** What having none is called, where it may be. */
  none?: string;
  /** Makes one called that and gives its id, or says why not. */
  onMake?: (name: string) => Promise<{ id: string } | { error: string }>;
  /** Of a list too long to come whole: what is written, and `choices` are what was found with it. */
  onSearch?: (text: string) => void;
  /** Said when there is nothing to choose from. */
  empty?: string;
  required?: boolean;
  error?: string;
  hint?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  /** Enter was pressed before there was anything to choose from. */
  const [waits, setWaits] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const list = useId();
  const style = usePlacement(() => box.current, panel, open, 320);
  const chosen = choices?.find((one) => one.id === value);
  const wanted = foldText(text.trim());
  const shown = (choices ?? []).filter(
    (one) => onSearch || foldText(`${one.name} ${one.hint ?? ""}`).includes(wanted),
  );
  // Until they come nobody knows whether it is there already.
  const makes =
    onMake && choices && wanted && !choices.some((one) => foldText(one.name) === wanted)
      ? text.trim()
      : "";
  const count = shown.length + (makes ? 1 : 0);
  const active = Math.min(at, count - 1);
  useEffect(() => {
    panel.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active, open]);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !box.current?.contains(target)) shut();
    };
    window.addEventListener("mousedown", away);
    return () => window.removeEventListener("mousedown", away);
  }, [open]);

  const begin = () => {
    if (open || disabled) return;
    setText("");
    onSearch?.("");
    setFailed("");
    setAt(
      Math.max(
        0,
        (choices ?? []).findIndex((one) => one.id === value),
      ),
    );
    setOpen(true);
  };
  const shut = () => {
    setOpen(false);
    setWaits(false);
    setText("");
  };
  const choose = (id: string) => {
    onChange(id);
    shut();
    // Making one takes a while: whoever is already somewhere else stays there.
    const now = document.activeElement;
    if (!now || now === document.body || box.current?.contains(now)) input.current?.focus();
  };
  const take = async (index: number) => {
    const one = shown[index];
    if (one) return choose(one.id);
    if (!makes || !onMake || busy) return;
    setBusy(true);
    const made = await onMake(makes);
    setBusy(false);
    if ("id" in made) choose(made.id);
    else setFailed(made.error);
  };
  // What was asked for is taken as soon as it comes; making one is asked for again.
  const comes = waits && choices !== null;
  useEffect(() => {
    if (!comes) return;
    setWaits(false);
    if (wanted && shown[0]) choose(shown[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [comes]);
  const keys = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) begin();
      else setAt(Math.max(0, Math.min(count - 1, active + (event.key === "ArrowDown" ? 1 : -1))));
    } else if (event.key === "Enter") {
      // It never sends the form.
      event.preventDefault();
      if (open && !choices) setWaits(true);
      else if (open) void take(active);
      else begin();
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation();
      shut();
    } else if (event.key === "Tab") shut();
  };
  return (
    <Labeled label={label} required={required} error={error} hint={hint}>
      {(names) => (
        <div ref={box} className="relative">
          <input
            ref={input}
            {...names}
            role="combobox"
            aria-expanded={open}
            aria-controls={list}
            aria-activedescendant={open && count ? `${list}-${active}` : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            disabled={disabled}
            value={open ? text : (chosen?.name ?? "")}
            title={chosen?.name}
            placeholder={open ? (chosen?.name ?? t("Buscar…")) : (none ?? t("Elegir…"))}
            onChange={(event) => {
              if (!open) begin();
              setText(event.target.value);
              onSearch?.(event.target.value);
              setAt(0);
              setWaits(false);
              setFailed("");
            }}
            onClick={begin}
            onKeyDown={keys}
            className={`${INPUT} truncate pr-16`}
          />
          {value && none && !disabled ? (
            <button
              type="button"
              tabIndex={-1}
              aria-label={t("Quitar {0}", { 0: label })}
              title={t("Quitar")}
              onClick={() => choose("")}
              className="absolute top-1/2 right-9 grid size-7 -translate-y-1/2 place-items-center text-faint hover:text-fg"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
          <ChevronDown
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-faint"
          />
          {open
            ? createPortal(
                <div
                  ref={panel}
                  data-ui="pick"
                  style={{ ...style, width: box.current?.offsetWidth }}
                  className="fixed z-50 min-w-56 overflow-y-auto rounded-lg border border-line bg-surface p-1 text-sm shadow-2xl"
                >
                  <ul id={list} role="listbox" aria-label={label}>
                    {shown.map((one, index) => (
                      <li
                        key={one.id}
                        id={`${list}-${index}`}
                        role="option"
                        aria-selected={one.id === value}
                        data-active={index === active}
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseMove={() => setAt(index)}
                        onClick={() => void take(index)}
                        className="flex min-h-11 cursor-pointer items-center gap-2 rounded px-3 py-1.5 data-[active=true]:bg-elevated"
                      >
                        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                          {one.name}
                          {one.hint ? (
                            <span className="ml-2 text-xs text-muted">{one.hint}</span>
                          ) : null}
                        </span>
                        {one.id === value ? (
                          <Check className="size-4 shrink-0 text-accent" aria-hidden="true" />
                        ) : null}
                      </li>
                    ))}
                    {makes ? (
                      <li
                        id={`${list}-${shown.length}`}
                        role="option"
                        aria-selected={false}
                        data-active={active === shown.length}
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseMove={() => setAt(shown.length)}
                        onClick={() => void take(shown.length)}
                        className="flex min-h-11 cursor-pointer items-center gap-2 rounded px-3 py-1.5 text-accent data-[active=true]:bg-elevated"
                      >
                        <Plus className="size-4 shrink-0" aria-hidden="true" />
                        <span className="min-w-0 [overflow-wrap:anywhere]">
                          {t("Crear «{0}»", { 0: makes })}
                        </span>
                      </li>
                    ) : null}
                  </ul>
                  {failed ? (
                    <p role="alert" className="px-3 py-2 text-danger">
                      {failed}
                    </p>
                  ) : count ? null : (
                    <p className="px-3 py-2 text-muted">
                      {choices ? (empty ?? t("No hay ninguno.")) : t("Cargando…")}
                    </p>
                  )}
                </div>,
                document.body,
              )
            : null}
        </div>
      )}
    </Labeled>
  );
}
