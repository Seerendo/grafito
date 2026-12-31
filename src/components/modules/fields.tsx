import { useId, useState, type ReactNode } from "react";
import { intl, t } from "@/app/i18n";
import { readDay, writeDay } from "./day";

/** The fields of the forms of the modules: named in sight, and with what is wrong next to them. */
export const INPUT =
  "h-11 w-full rounded-md border border-line bg-inset px-3 text-fg caret-accent outline-none aria-invalid:border-danger disabled:opacity-70";

/**
 * The fields of a part, side by side: as many as there is room for, and the last ones take what
 * would be left over. A form goes from side to side of its window.
 */
export const ROW =
  "flex flex-wrap items-start gap-x-4 gap-y-3 [&>*]:min-w-0 [&>*]:grow [&>*]:basis-72";

export type FieldNames = {
  id: string;
  "aria-invalid"?: true;
  "aria-required"?: true;
  "aria-describedby"?: string;
};

export function Labeled({
  label,
  required = false,
  error,
  hint,
  children,
}: {
  label: string;
  required?: boolean;
  error?: string;
  hint?: string;
  children: (names: FieldNames) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="min-w-0 text-sm">
      <label htmlFor={id} className="text-muted">
        {label}
        {required ? (
          <span aria-hidden="true" title={t("Obligatorio")} className="ml-0.5 text-danger">
            *
          </span>
        ) : null}
      </label>
      <div className="mt-1">
        {children({
          id,
          ...(error ? { "aria-invalid": true as const } : {}),
          ...(required ? { "aria-required": true as const } : {}),
          ...(error || hint ? { "aria-describedby": `${id}-said` } : {}),
        })}
      </div>
      {error || hint ? (
        <p
          id={`${id}-said`}
          className={`mt-1 text-xs [overflow-wrap:anywhere] ${error ? "text-danger" : "text-muted"}`}
        >
          {error || hint}
        </p>
      ) : null}
    </div>
  );
}

type Common = { label: string; required?: boolean; error?: string; hint?: string };

export function TextInput({
  value,
  onChange,
  most = 300,
  autoFocus,
  inputMode,
  ...rest
}: Common & {
  value: string;
  onChange: (value: string) => void;
  most?: number;
  autoFocus?: boolean;
  inputMode?: "numeric" | "tel" | "email";
}) {
  return (
    <Labeled {...rest}>
      {(names) => (
        <input
          {...names}
          value={value}
          maxLength={most}
          autoFocus={autoFocus}
          inputMode={inputMode}
          autoComplete="off"
          onChange={(event) => onChange(event.target.value)}
          className={INPUT}
        />
      )}
    </Labeled>
  );
}

export function TextArea({
  value,
  onChange,
  most,
  rows = 3,
  ...rest
}: Common & {
  value: string;
  onChange: (value: string) => void;
  most: number;
  rows?: number;
}) {
  return (
    <Labeled {...rest}>
      {(names) => (
        <textarea
          {...names}
          value={value}
          maxLength={most}
          rows={rows}
          onChange={(event) => onChange(event.target.value)}
          className={`${INPUT} h-auto py-2`}
        />
      )}
    </Labeled>
  );
}

const long = (day: string) =>
  new Date(`${day}T12:00:00`).toLocaleDateString(intl(), {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });

/**
 * A day, always day, month and year whatever the browser is in, and said with its month below. What
 * is not a day is told as `null`, and `""` is none.
 */
export function DayInput({
  value,
  onChange,
  about,
  ...rest
}: Common & {
  /** YYYY-MM-DD, or "" for none; null while what is written is not a day. */
  value: string | null;
  onChange: (value: string | null) => void;
  /** Said after the date. */
  about?: string;
}) {
  const [text, setText] = useState(() => writeDay(value ?? ""));
  // Changed from outside: what is written is that.
  const [last, setLast] = useState(value);
  if (last !== value) {
    setLast(value);
    if (value !== null && readDay(text) !== value) setText(writeDay(value));
  }
  return (
    <Labeled
      {...rest}
      error={rest.error}
      hint={value ? [long(value), about].filter(Boolean).join(" · ") : rest.hint}
    >
      {(names) => (
        <input
          {...names}
          value={text}
          inputMode="numeric"
          placeholder={t("dd/mm/aaaa")}
          maxLength={10}
          autoComplete="off"
          onChange={(event) => {
            setText(event.target.value);
            onChange(readDay(event.target.value));
          }}
          onBlur={() => {
            if (value) setText(writeDay(value));
          }}
          className={INPUT}
        />
      )}
    </Labeled>
  );
}
