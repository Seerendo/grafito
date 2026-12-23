import { useState, type ReactNode } from "react";
import { t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import { smallPicture } from "@/app/small-picture";
import {
  filterKind,
  isPicture,
  MAX_LIST_COLUMNS,
  SHAPES,
  webAddress,
  type AppItem,
  type AppPage,
  type Shape,
  type SlicerLook,
} from "@/domain/vault/app";
import { MAX_TEXT, plainText, TEXT_COLORS } from "@/domain/vault/app-text";
import type { TableField } from "@/domain/vault/table";
import { RichTextEditor } from "./AppRichText";
import { COLOR_NAMES } from "./app-parts";
import { Choice } from "./TableDashboard";

/** What each card of an application is made of, except charts, which have the dashboard's own. */

const LOOK_NAME: Record<SlicerLook, string> = {
  list: "Lista con casillas",
  buttons: "Botones",
  menu: "Lista desplegable",
  one: "Selector de un valor",
  tabs: "Pestañas, un valor cada vez",
  period: "Hoy, semana, mes y año",
};
/** Of a column with dates, and of any other. */
const DATE_LOOKS: readonly SlicerLook[] = ["list", "period"];
const VALUE_LOOKS: readonly SlicerLook[] = ["list", "buttons", "menu", "one", "tabs"];
const SHAPE_NAME: Record<Shape, string> = {
  box: "Recuadro",
  circle: "Círculo",
  line: "Línea",
};

type Of<T extends AppItem["type"]> = Extract<AppItem, { type: T }>;

export function CardForm({
  title,
  ready,
  onClose,
  onSave,
  onRemove,
  wide,
  children,
}: {
  title: string;
  wide?: boolean;
  ready: boolean;
  onClose: () => void;
  onSave: () => void;
  onRemove?: () => void;
  children: ReactNode;
}) {
  return (
    <Modal title={title} wide={wide} onClose={onClose}>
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
  label,
}: {
  label?: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="block">
      <span className="text-xs text-faint">{label ?? t("Título")}</span>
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
  table,
  onSave,
  ...rest
}: Editor<"list"> & { fields: TableField[]; tableTitle: string; table: ReactNode }) {
  const [draft, setDraft] = useState(start);
  const full = draft.fieldIds.length >= MAX_LIST_COLUMNS;
  return (
    <CardForm
      title={t("Lista de filas")}
      ready={draft.fieldIds.length > 0}
      onSave={() => onSave(draft)}
      {...rest}
    >
      {table}
      <TitleField
        value={draft.title}
        placeholder={tableTitle}
        onChange={(title) => setDraft({ ...draft, title })}
      />
      <Choice
        label={t("Aspecto")}
        value={draft.look ?? "table"}
        onChange={(look) => setDraft({ ...draft, look: look === "cards" ? "cards" : undefined })}
      >
        <option value="table">{t("Tabla")}</option>
        <option value="cards">{t("Tarjetas")}</option>
      </Choice>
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
  const [blocks, setBlocks] = useState(start.blocks);
  const length = plainText(blocks).trim().length;
  return (
    <CardForm
      title={t("Texto")}
      wide
      ready={length > 0 && plainText(blocks).length <= MAX_TEXT}
      onSave={() => onSave({ ...start, blocks })}
      {...rest}
    >
      <RichTextEditor start={start.blocks} onChange={setBlocks} />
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

export function SlicerEditor({
  start,
  fields,
  table,
  onSave,
  ...rest
}: Editor<"slicer"> & { fields: TableField[]; table: ReactNode }) {
  const [draft, setDraft] = useState(start);
  const field = fields.find((one) => one.id === draft.fieldId);
  const looks =
    field?.type === "date"
      ? DATE_LOOKS
      : field && filterKind(field) === "range"
        ? null
        : VALUE_LOOKS;
  return (
    <CardForm
      title={t("Segmentación")}
      ready={Boolean(field)}
      onSave={() => onSave(draft)}
      {...rest}
    >
      <p className="text-muted">
        {t("Filtra toda la página, también las otras tablas con una columna igual.")}
      </p>
      {table}
      <Choice
        label={t("Columna")}
        value={draft.fieldId}
        onChange={(fieldId) => setDraft({ ...draft, fieldId })}
      >
        {field ? null : <option value="">—</option>}
        {fields.map((one) => (
          <option key={one.id} value={one.id}>
            {one.name}
          </option>
        ))}
      </Choice>
      {!looks ? null : (
        <Choice
          label={t("Aspecto")}
          value={looks.includes(draft.look) ? draft.look : looks[0]!}
          onChange={(look) => setDraft({ ...draft, look: look as SlicerLook })}
        >
          {looks.map((look) => (
            <option key={look} value={look}>
              {t(looks === DATE_LOOKS && look === "list" ? "Desde y hasta" : LOOK_NAME[look])}
            </option>
          ))}
        </Choice>
      )}
      <TitleField
        value={draft.title}
        placeholder={field?.name ?? ""}
        onChange={(title) => setDraft({ ...draft, title })}
      />
    </CardForm>
  );
}

/** Those that only have a name: a search and the button that clears the filters. */
export function NamedEditor({
  start,
  name,
  about,
  onSave,
  ...rest
}: Omit<Editor<"search" | "reset">, "start" | "onSave"> & {
  start: Of<"search"> | Of<"reset">;
  name: string;
  about: string;
  onSave: (item: AppItem) => void;
}) {
  const [title, setTitle] = useState(start.title);
  return (
    <CardForm title={name} ready onSave={() => onSave({ ...start, title })} {...rest}>
      <p className="text-muted">{about}</p>
      <TitleField value={title} placeholder={name} onChange={setTitle} />
    </CardForm>
  );
}

export function WebEditor({ start, onSave, ...rest }: Editor<"web">) {
  const [draft, setDraft] = useState(start);
  const url = webAddress(draft.url);
  return (
    <CardForm
      title={t("Enlace")}
      ready={Boolean(url)}
      onSave={() => url && onSave({ ...draft, url })}
      {...rest}
    >
      <label className="block">
        <span className="text-xs text-faint">{t("Dirección web")}</span>
        <input
          value={draft.url}
          inputMode="url"
          maxLength={2000}
          placeholder="https://"
          onChange={(event) => setDraft({ ...draft, url: event.target.value })}
          className="mt-1 h-10 w-full rounded-md border border-line bg-inset px-2 outline-none placeholder:text-faint"
        />
      </label>
      <TitleField
        value={draft.title}
        placeholder={url ?? ""}
        onChange={(title) => setDraft({ ...draft, title })}
      />
    </CardForm>
  );
}

export function ImageEditor({ start, onSave, ...rest }: Editor<"image">) {
  const [draft, setDraft] = useState(start);
  const [message, setMessage] = useState("");
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setMessage("");
    try {
      const src = await smallPicture(file);
      setDraft((now) => ({ ...now, src }));
    } catch {
      setMessage(t("No se pudo leer esa imagen."));
    }
  };
  return (
    <CardForm
      title={t("Imagen")}
      ready={isPicture(draft.src)}
      onSave={() => onSave(draft)}
      {...rest}
    >
      <label className="block">
        <span className="text-xs text-faint">{t("Archivo de imagen")}</span>
        <input
          type="file"
          accept="image/*"
          onChange={(event) => void pick(event.target.files?.[0])}
          className="mt-1 block w-full text-sm text-muted file:mr-3 file:h-10 file:rounded-md file:border file:border-line file:bg-inset file:px-3 file:text-fg"
        />
      </label>
      {message ? (
        <p role="alert" className="text-danger">
          {message}
        </p>
      ) : null}
      {draft.src ? (
        <img
          src={draft.src}
          alt={draft.alt}
          className="h-40 w-full rounded-md border border-line object-contain"
        />
      ) : null}
      <TitleField
        label={t("Qué se ve, para quien no la ve")}
        value={draft.alt}
        placeholder=""
        onChange={(alt) => setDraft({ ...draft, alt })}
      />
      <Choice
        label={t("Ajuste")}
        value={draft.fit}
        onChange={(fit) => setDraft({ ...draft, fit: fit === "cover" ? "cover" : "contain" })}
      >
        <option value="contain">{t("Entera")}</option>
        <option value="cover">{t("Llenar el hueco")}</option>
      </Choice>
    </CardForm>
  );
}

export function ShapeEditor({ start, onSave, ...rest }: Editor<"shape">) {
  const [draft, setDraft] = useState(start);
  return (
    <CardForm title={t("Forma")} ready onSave={() => onSave(draft)} {...rest}>
      <Choice
        label={t("Forma")}
        value={draft.shape}
        onChange={(shape) => setDraft({ ...draft, shape: shape as Shape })}
      >
        {SHAPES.map((shape) => (
          <option key={shape} value={shape}>
            {t(SHAPE_NAME[shape])}
          </option>
        ))}
      </Choice>
      <fieldset>
        <legend className="mb-1 text-xs text-faint">{t("Color")}</legend>
        <div className="flex flex-wrap gap-1.5">
          {Array.from({ length: TEXT_COLORS + 1 }, (_, color) => (
            <button
              key={color}
              type="button"
              aria-label={color ? t(COLOR_NAMES[color - 1]!) : t("Gris")}
              aria-pressed={draft.color === color}
              onClick={() => setDraft({ ...draft, color })}
              className="grid size-10 place-items-center rounded-md border border-line aria-pressed:border-accent aria-pressed:bg-elevated"
            >
              <span
                className="size-5 rounded"
                style={{ background: color ? `var(--chart-${color})` : "var(--color-faint)" }}
              />
            </button>
          ))}
        </div>
      </fieldset>
      {draft.shape === "line" ? null : (
        <TitleField
          label={t("Texto (opcional)")}
          value={draft.text}
          placeholder=""
          onChange={(text) => setDraft({ ...draft, text })}
        />
      )}
    </CardForm>
  );
}
