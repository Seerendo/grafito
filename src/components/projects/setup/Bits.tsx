import type { ReactNode } from "react";
import { t } from "@/app/i18n";
import { DOT } from "@/app/projects/look";
import { COLORS, colorName, type Color } from "@/app/projects/setup";

/** A box to tick, with room for a finger. */
export function Check({
  label,
  checked,
  onChange,
  disabled = false,
  hint,
}: {
  label: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  hint?: string;
}) {
  return (
    <label
      className={`flex min-h-11 items-center gap-3 rounded-md px-1 text-sm ${disabled ? "opacity-60" : "cursor-pointer"}`}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="size-4 shrink-0"
      />
      <span className="min-w-0 flex-1">
        {label}
        {hint ? <span className="block text-xs text-faint">{hint}</span> : null}
      </span>
    </label>
  );
}

/** Several boxes under one name. */
export function Checks({
  legend,
  options,
  chosen,
  onChange,
  disabled = false,
}: {
  legend: string;
  options: { id: string; label: string }[];
  chosen: readonly string[];
  onChange: (chosen: string[]) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className="grid content-start gap-0.5 text-sm" disabled={disabled}>
      <legend className="mb-1 text-muted">{legend}</legend>
      <div className="grid @xl:grid-cols-2">
        {options.map((option) => (
          <Check
            key={option.id}
            label={option.label}
            checked={chosen.includes(option.id)}
            disabled={disabled}
            onChange={(on) =>
              onChange(on ? [...chosen, option.id] : chosen.filter((one) => one !== option.id))
            }
          />
        ))}
      </div>
    </fieldset>
  );
}

/** What the server says is wrong in one field, under it. */
export function Faults({ faults }: { faults: string[] }) {
  if (!faults.length) return null;
  return (
    <ul role="alert" className="grid gap-0.5 text-xs text-danger">
      {faults.map((fault) => (
        <li key={fault}>{fault}</li>
      ))}
    </ul>
  );
}

export function Alert({ text }: { text: string }) {
  return text ? (
    <p role="alert" className="text-sm text-danger">
      {t(text)}
    </p>
  ) : null;
}

export function ColorPick({ value, onChange }: { value: Color; onChange: (color: Color) => void }) {
  return (
    <fieldset className="grid gap-1 text-sm">
      <legend className="mb-1 text-muted">{t("Color")}</legend>
      <div className="flex flex-wrap gap-1">
        {COLORS.map((color) => (
          <label
            key={color}
            title={colorName(color)}
            className={`grid size-11 cursor-pointer place-items-center rounded-md border has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent ${
              value === color ? "border-fg" : "border-transparent"
            }`}
          >
            <input
              type="radio"
              name="color"
              value={color}
              checked={value === color}
              onChange={() => onChange(color)}
              aria-label={colorName(color)}
              className="sr-only"
            />
            <span aria-hidden="true" className={`size-5 rounded-full ${DOT[color]}`} />
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** The buttons at the end of a dialog. */
export function Actions({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap justify-end gap-2">{children}</div>;
}
