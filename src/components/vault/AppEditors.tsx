import { useState, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import { MAX_LIST_COLUMNS, type AppItem, type AppPage } from "@/domain/vault/app";
import type { TableField } from "@/domain/vault/table";
import { Choice } from "./TableDashboard";

/** What each card of an application is made of, except charts, which have the dashboard's own. */

type Of<T extends AppItem["type"]> = Extract<AppItem, { type: T }>;

export function CardForm({
  title,
  ready,
  onClose,
  onSave,
  onRemove,
  children,
}: {
  title: string;
  ready: boolean;
  onClose: () => void;
  onSave: () => void;
  onRemove?: () => void;
  children: ReactNode;
}) {
  return (
    <Modal title={title} onClose={onClose}>
      <form
        className="space-y-3 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) onSave();
        }}
      >
        {children}
        <div className="flex justify-end gap-2">
          {onRemove ? (
            <button
              type="button"
              onClick={onRemove}
              className="mr-auto h-11 rounded-md px-3 text-sm text-danger hover:bg-elevated"
            >
              {t("Quitar")}
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            className="h-11 rounded-md px-3 text-sm text-muted hover:bg-elevated"
          >
            {t("Cancelar")}
          </button>
          <button
            type="submit"
            disabled={!ready}
            className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50"
          >
            {t("Guardar")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

type Editor<T extends AppItem["type"]> = {
  start: Of<T>;
  onClose: () => void;
  onSave: (item: Of<T>) => void;
  onRemove?: () => void;
};

function TitleField({
  value,
  placeholder,
  onChange,
}: {
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="block">
      <span className="text-xs text-faint">{t("Título")}</span>
      <input
        value={value}
        maxLength={120}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        className="mt-1 h-10 w-full rounded-md border border-line bg-inset px-2 outline-none placeholder:text-faint"
      />
    </label>
  );
}

export function ListEditor({
  start,
  fields,
  tableTitle,
  onSave,
  ...rest
}: Editor<"list"> & { fields: TableField[]; tableTitle: string }) {
  const [draft, setDraft] = useState(start);
  const full = draft.fieldIds.length >= MAX_LIST_COLUMNS;
  return (
    <CardForm
      title={t("Lista de filas")}
      ready={draft.fieldIds.length > 0}
      onSave={() => onSave(draft)}
      {...rest}
    >
      <TitleField
        value={draft.title}
        placeholder={tableTitle}
        onChange={(title) => setDraft({ ...draft, title })}
      />
      <fieldset className="min-w-0 rounded-md border border-line p-3">
        <legend className="px-1 font-medium">{t("Columnas de la tabla")}</legend>
        <div className="grid max-h-64 gap-x-3 overflow-y-auto sm:grid-cols-2">
          {fields.map((field) => {
            const on = draft.fieldIds.includes(field.id);
            return (
              <label key={field.id} className="flex min-h-9 min-w-0 items-center gap-2">
                <input
                  type="checkbox"
                  checked={on}
                  disabled={!on && full}
                  onChange={() =>
                    setDraft({
                      ...draft,
                      // In the order of the table, whichever is ticked first.
                      fieldIds: fields
                        .map((item) => item.id)
                        .filter((id) => (id === field.id ? !on : draft.fieldIds.includes(id))),
                    })
                  }
                  className="size-4 shrink-0 accent-[var(--color-accent)]"
                />
                <span className="truncate" title={field.name}>
                  {field.name}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
    </CardForm>
  );
}

export function TextEditor({ start, onSave, ...rest }: Editor<"text">) {
  const [text, setText] = useState(start.text);
  return (
    <CardForm
      title={t("Texto")}
      ready={Boolean(text.trim())}
      onSave={() => onSave({ ...start, text })}
      {...rest}
    >
      <label className="block">
        <span className="text-xs text-faint">
          {t("Una línea que empieza por # es un título; **negrita**, *cursiva*.")}
        </span>
        <textarea
          value={text}
          maxLength={4000}
          rows={8}
          onChange={(event) => setText(event.target.value)}
          className="mt-1 w-full rounded-md border border-line bg-inset p-2 outline-none"
        />
      </label>
    </CardForm>
  );
}

export function LinkEditor({
  start,
  pages,
  onSave,
  ...rest
}: Editor<"link"> & { pages: AppPage[] }) {
  const [draft, setDraft] = useState(start);
  const page = pages.find((item) => item.id === draft.pageId);
  return (
    <CardForm
      title={t("Botón a otra página")}
      ready={Boolean(page)}
      onSave={() => onSave(draft)}
      {...rest}
    >
      <Choice
        label={t("Página")}
        value={draft.pageId}
        onChange={(pageId) => setDraft({ ...draft, pageId })}
      >
        <option value="">—</option>
        {pages.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name || t("Sin nombre")}
          </option>
        ))}
      </Choice>
      <TitleField
        value={draft.title}
        placeholder={page?.name ?? ""}
        onChange={(title) => setDraft({ ...draft, title })}
      />
    </CardForm>
  );
}
