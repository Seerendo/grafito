import { Building2, User } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { uploadVaultFile } from "@/app/files";
import { intl, t } from "@/app/i18n";
import { useSharedView } from "@/app/shared-view";
import { useVault } from "@/app/vault/store";
import { Mark } from "@/components/brand/Mark";
import { AccessTrail, ExpiryField } from "@/components/vault/AccessWindow";
import { chosenExpiry, utcDay, type ExpiryChoice } from "@/domain/access-window";
import { Modal } from "@/components/ui/Modal";
import { SearchField } from "@/components/ui/SearchField";
import type {
  CellValue,
  FormFieldView,
  RefType,
  TableField,
  TableForm,
  TableRow,
} from "@/domain/vault/table";
import { shownOf, usePeople } from "@/app/people";
import { withPaths } from "@/domain/orgs";
import {
  chosenOptions,
  isMultiple,
  isPublicField,
  isRefType,
  isVaultRef,
  pickerValue,
} from "@/domain/vault/table";
import type { CellLabels } from "@/server/table-refs";
import { refText, withChoices } from "@/app/table-refs";
import { RefChooser } from "./RefChooser";
import {
  invitedFormFile,
  invitedFormOpen,
  invitedFormSubmit,
  publicFormFile,
  publicFormOpen,
  publicFormSubmit,
  tableAddRows,
  tableAttach,
  tableFormActivity,
  tableFormPeople,
  tableRevokeForm,
  tableSaveForm,
} from "@/server/table.functions";
import { copyText } from "@/lib/clipboard";

type Where = { docId: string; shareId?: string };

/** Whether the form itself asks for the column; the rest are completed in the table. */
const fillable = (field: Pick<TableField, "type" | "relatedTableId">) =>
  field.type !== "link" &&
  field.type !== "formula" &&
  (field.type !== "relation" || Boolean(field.relatedTableId));

/** Public form link. */
function formHref(token: string): string {
  return `${window.location.origin}/f/${token}`;
}

function when(ms: number): string {
  return new Intl.DateTimeFormat(intl(), { dateStyle: "long", timeStyle: "short" }).format(ms);
}

/** Configure and fill the form from its table. */
export function FormDialog({
  title,
  fields,
  form,
  where,
  editable,
  canRevoke,
  onClose,
  onSaved,
  onAdded,
}: {
  title: string;
  fields: TableField[];
  form: TableForm | null;
  where: Where;
  editable: boolean;
  canRevoke: boolean;
  onClose: () => void;
  onSaved: (form: TableForm) => void;
  onAdded: (rows: TableRow[]) => void;
}) {
  const [mode, setMode] = useState<"fill" | "setup">(form ? "fill" : "setup");
  const [name, setName] = useState(form?.title ?? title.replace(/\.tabla$/i, ""));
  const [description, setDescription] = useState(form?.description ?? "");
  const [picked, setPicked] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      (form?.fields ?? fields.map((field) => ({ id: field.id, required: false }))).map((field) => [
        field.id,
        field.required,
      ]),
    ),
  );
  const [publish, setPublish] = useState(Boolean(form?.enabled));
  const [current, setCurrent] = useState(form);
  const [message, setMessage] = useState("");
  const [copied, setCopied] = useState(false);
  const [values, setValues] = useState<Record<string, CellValue>>({});
  // Bumped on each sent row: remounting the fields also clears partly typed dates, which never
  // reached values and so are not cleared by resetting it.
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const [linkMode, setLinkMode] = useState<ExpiryChoice>("never");
  const [linkDate, setLinkDate] = useState("");
  const [linkTouched, setLinkTouched] = useState(false);
  const [trail, setTrail] = useState<Awaited<ReturnType<typeof tableFormActivity>> | null>(null);
  const [orgs, setOrgs] = useState<{ id: string; name: string; parentId: string | null }[]>([]);
  const [inviteUsers, setInviteUsers] = useState<Set<string>>(
    () =>
      new Set(
        (form?.invites ?? []).filter((item) => item.kind === "user").map((item) => item.subjectId),
      ),
  );
  const [inviteOrgs, setInviteOrgs] = useState<Set<string>>(
    () =>
      new Set(
        (form?.invites ?? []).filter((item) => item.kind === "org").map((item) => item.subjectId),
      ),
  );
  const [who, setWho] = useState("");
  // A formula is worked out by itself: nobody answers it.
  const askable = fields.filter((field) => field.type !== "formula");
  const selected = askable.filter((field) => field.id in picked);
  const link = current?.publicToken && current.enabled ? formHref(current.publicToken) : "";
  const linkExisting = current?.enabled && current.publicToken ? (current.expiresAt ?? null) : null;

  useEffect(() => {
    if (linkTouched) return;
    setLinkMode(linkExisting ? "date" : "never");
    setLinkDate(linkExisting ? utcDay(linkExisting) : "");
  }, [linkExisting, linkTouched]);

  const { docId, shareId } = where;
  const loadTrail = useCallback(() => {
    if (!editable) return;
    void tableFormActivity({ data: { docId, ...(shareId ? { shareId } : {}) } })
      .then(setTrail)
      .catch(() => setTrail({ periods: [], events: [] }));
  }, [docId, shareId, editable]);

  useEffect(() => {
    loadTrail();
  }, [loadTrail]);

  const people = usePeople(
    async (query, keep) => {
      if (!editable) return [];
      const result = await tableFormPeople({
        data: { docId, ...(shareId ? { shareId } : {}), query, keep },
      });
      if (!query) setOrgs(result.orgs);
      return result.users;
    },
    who,
    inviteUsers,
  );
  const paths = useMemo(() => withPaths(orgs), [orgs]);
  const filteredOrgs = useMemo(() => {
    const needle = who.trim().toLowerCase();
    return paths.filter((org) => !needle || org.path.toLowerCase().includes(needle));
  }, [paths, who]);

  const save = async () => {
    if (publish && linkTouched && linkMode === "date" && !linkDate) {
      setMessage(t("Elige una fecha."));
      return;
    }
    setBusy(true);
    const expiresAt = publish
      ? chosenExpiry(linkTouched, false, linkMode, linkDate, linkExisting)
      : undefined;
    const result = await tableSaveForm({
      data: {
        ...where,
        title: name,
        description,
        publish,
        ...(expiresAt !== undefined ? { expiresAt } : {}),
        fields: selected.map((field) => ({ id: field.id, required: picked[field.id] ?? false })),
        userIds: [...inviteUsers],
        orgIds: [...inviteOrgs],
      },
    }).catch(() => null);
    setBusy(false);
    if (!result?.ok) {
      setMessage(t(result?.error ?? "No se pudo guardar el formulario."));
      return;
    }
    setLinkTouched(false);
    setCurrent(result.form);
    onSaved(result.form);
    setInviteUsers(
      new Set(
        result.form.invites.filter((item) => item.kind === "user").map((item) => item.subjectId),
      ),
    );
    setInviteOrgs(
      new Set(
        result.form.invites.filter((item) => item.kind === "org").map((item) => item.subjectId),
      ),
    );
    const notes: string[] = [];
    const notice = "notice" in result ? result.notice : undefined;
    if (notice?.mailOff && (inviteUsers.size > 0 || inviteOrgs.size > 0))
      notes.push(t("El correo no está configurado: se guardó, pero no se envió el aviso."));
    for (const name of notice?.missing ?? [])
      notes.push(t("{0} no tiene correo: el aviso no se envió.", { 0: name }));
    if ((notice?.failed ?? 0) > 0) notes.push(t("No se pudo enviar el correo."));
    if ((notice?.mailed ?? 0) > 0 && notes.length === 0)
      notes.push(t("Se envió el aviso por correo."));
    setMessage(notes.join(" "));
    loadTrail();
  };

  const revoke = async () => {
    setBusy(true);
    const result = await tableRevokeForm({ data: where }).catch(() => null);
    setBusy(false);
    if (!result?.ok) {
      setMessage(t(result?.error ?? "No hay un enlace que revocar."));
      return;
    }
    setPublish(false);
    setLinkTouched(false);
    setCurrent(result.form);
    onSaved(result.form);
    setMessage(t("El enlace ya no sirve."));
    loadTrail();
  };

  const submit = async () => {
    // As the server does with those filled from a link; what is completed in the table is not here.
    const missing = selected.find((field) => {
      if (!picked[field.id] || !fillable(field)) return false;
      const value = values[field.id];
      return value === undefined || value === null || value === "" || value === false;
    });
    if (missing) {
      setMessage(t("Falta «{0}».", { 0: missing.name }));
      return;
    }
    setBusy(true);
    const cells: Record<string, unknown> = {};
    for (const field of selected) {
      const value = values[field.id];
      if (value !== undefined && value !== null && value !== "") cells[field.id] = value;
    }
    const result = await tableAddRows({ data: { ...where, rows: [{ cells }] } }).catch(() => null);
    setBusy(false);
    if (!result?.ok) {
      setMessage(t(result?.error ?? "No se pudo enviar."));
      return;
    }
    onAdded(result.rows);
    setValues({});
    setRound((current) => current + 1);
    setMessage(t("Enviado. Gracias."));
  };

  const attach = async (fieldId: string, file: File) => {
    const portfolioId = where.shareId
      ? (useSharedView.getState().tree?.documents.find((document) => document.id === where.docId)
          ?.portfolioId ?? null)
      : (useVault.getState().documents.find((document) => document.id === where.docId)
          ?.portfolioId ?? null);
    const stored = await uploadVaultFile(file, {
      portfolioId,
      ...(where.shareId ? { shareId: where.shareId } : {}),
    });
    const created = await tableAttach({
      data: {
        ...where,
        name: file.name,
        mime: file.type || "application/octet-stream",
        key: stored.key,
        size: stored.size,
      },
    });
    if (!created.ok) {
      setMessage(t(created.error));
      return;
    }
    const previous = values[fieldId];
    const refs = Array.isArray(previous) ? (previous as unknown[]).filter(isVaultRef) : [];
    setValues((currentValues) => ({
      ...currentValues,
      [fieldId]: [...refs, { id: created.id, kind: "document" as const }],
    }));
  };

  const toggleId = (set: Set<string>, value: string, apply: (next: Set<string>) => void) => {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    apply(next);
  };

  return (
    <Modal title={t("Formulario")} onClose={onClose}>
      {link ? (
        <div className="mb-3 rounded-md border border-accent/40 bg-accent/5 p-3">
          <p className="text-xs font-medium">{t("Enlace público")}</p>
          <p className="mt-1 text-xs text-muted">
            {t("Cualquiera con este enlace puede añadir una fila. No ve el resto de la tabla.")}
          </p>
          <p className="mt-1 text-xs text-muted">
            {current?.expiresAt
              ? t("Caduca el {0}.", { 0: when(current.expiresAt) })
              : t("No caduca")}
          </p>
          <div className="mt-2 flex items-center gap-2">
            <input
              readOnly
              value={link}
              aria-label={t("Enlace público")}
              onFocus={(event) => event.currentTarget.select()}
              className="h-9 min-w-0 flex-1 rounded-md border border-line bg-inset px-2 text-xs"
            />
            <button
              type="button"
              onClick={() => {
                void copyText(link).then(setCopied);
              }}
              className="h-9 shrink-0 rounded-md border border-line px-3 text-xs"
            >
              {copied ? t("Enlace copiado") : t("Copiar")}
            </button>
            {canRevoke ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void revoke()}
                className="h-9 shrink-0 text-xs text-danger hover:underline disabled:opacity-60"
              >
                {t("Revocar enlace")}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      <div className="mb-3 flex gap-1">
        <button
          type="button"
          onClick={() => setMode("fill")}
          className={`h-8 rounded-md px-3 text-xs ${mode === "fill" ? "bg-accent text-accent-fg" : "text-muted hover:bg-elevated"}`}
        >
          {t("Rellenar")}
        </button>
        {editable ? (
          <button
            type="button"
            onClick={() => setMode("setup")}
            className={`h-8 rounded-md px-3 text-xs ${mode === "setup" ? "bg-accent text-accent-fg" : "text-muted hover:bg-elevated"}`}
          >
            {t("Configurar")}
          </button>
        ) : null}
      </div>
      {mode === "setup" && editable ? (
        <div className="space-y-3">
          <label className="block text-sm">
            <span className="text-xs text-faint">{t("Nombre")}</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              className="mt-1 h-10 w-full rounded-md border border-line bg-inset px-2 outline-none"
            />
          </label>
          <label className="block text-sm">
            <span className="text-xs text-faint">{t("Descripción")}</span>
            <textarea
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              rows={3}
              className="mt-1 w-full rounded-md border border-line bg-inset px-2 py-1.5 outline-none"
            />
          </label>
          <ul className="max-h-48 space-y-1 overflow-y-auto">
            {askable.map((field) => (
              <li key={field.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={field.id in picked}
                  onChange={() =>
                    setPicked((currentPicked) => {
                      const next = { ...currentPicked };
                      if (field.id in next) delete next[field.id];
                      else next[field.id] = false;
                      return next;
                    })
                  }
                />
                <span className="min-w-0 flex-1 truncate">{field.name}</span>
                {field.id in picked && fillable(field) ? (
                  <label className="flex items-center gap-1 text-xs text-faint">
                    <input
                      type="checkbox"
                      checked={picked[field.id]}
                      onChange={() =>
                        setPicked((currentPicked) => ({
                          ...currentPicked,
                          [field.id]: !currentPicked[field.id],
                        }))
                      }
                    />
                    {t("Obligatoria")}
                  </label>
                ) : null}
              </li>
            ))}
          </ul>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={publish}
              onChange={(event) => setPublish(event.target.checked)}
            />
            {t("Enlace público")}
          </label>
          {publish ? (
            <ExpiryField
              mode={linkMode}
              date={linkDate}
              onChange={(mode, date) => {
                setLinkTouched(true);
                setLinkMode(mode);
                setLinkDate(date);
              }}
            />
          ) : null}
          <p className="text-xs text-muted">
            {t("El enlace público no pide cuenta: quien lo tenga añade una fila y no ve la tabla.")}
          </p>
          {publish && !link ? (
            <p className="text-xs text-faint">
              {t("Al guardar se crea el enlace, con la duración de arriba.")}
            </p>
          ) : null}
          {!link && current?.revokedAt ? (
            <p className="text-xs text-muted">{t("El enlace ya no sirve.")}</p>
          ) : null}
          <p className="text-xs text-faint">
            {t(
              "En el enlace público no salen los vínculos, las relaciones, los usuarios ni los eventos. Los adjuntos sí.",
            )}
          </p>
          <div className="space-y-2 border-t border-line pt-3">
            <p className="text-sm font-medium">{t("Enviar a usuarios u organizaciones")}</p>
            <p className="text-xs text-muted">
              {t(
                "Quien marques recibe el formulario por correo. Lo abre con su cuenta y solo ve las preguntas, no la tabla.",
              )}
            </p>
            <SearchField
              value={who}
              onChange={setWho}
              placeholder={t("Buscar usuario u organización")}
            />
            <ul className="max-h-48 overflow-y-auto rounded-md border border-line">
              {filteredOrgs.length > 0 ? (
                <li className="border-b border-line bg-surface px-3 py-1.5 text-[11px] font-semibold tracking-wider text-muted uppercase">
                  {t("Organizaciones")}
                </li>
              ) : null}
              {shownOf(filteredOrgs, inviteOrgs).map((org) => (
                <li key={org.id}>
                  <label className="flex min-h-10 w-full items-center gap-2 px-3 text-left text-sm hover:bg-elevated">
                    <input
                      type="checkbox"
                      checked={inviteOrgs.has(org.id)}
                      onChange={() => toggleId(inviteOrgs, org.id, setInviteOrgs)}
                    />
                    <Building2 className="size-3.5 shrink-0 text-faint" />
                    <span className="min-w-0 flex-1 truncate">{org.path}</span>
                  </label>
                </li>
              ))}
              <li className="border-b border-line bg-surface px-3 py-1.5 text-[11px] font-semibold tracking-wider text-muted uppercase">
                {t("Usuarios")}
              </li>
              {people === null ? (
                <li className="px-3 py-3 text-sm text-muted">{t("Cargando…")}</li>
              ) : null}
              {people?.length === 0 ? (
                <li className="px-3 py-3 text-sm text-muted">{t("Ningún usuario coincide.")}</li>
              ) : null}
              {people?.map((person) => (
                <li key={person.id}>
                  <label className="flex min-h-10 w-full items-center gap-2 px-3 text-left text-sm hover:bg-elevated">
                    <input
                      type="checkbox"
                      checked={inviteUsers.has(person.id)}
                      onChange={() => toggleId(inviteUsers, person.id, setInviteUsers)}
                    />
                    <User className="size-3.5 shrink-0 text-faint" />
                    <span className="min-w-0 flex-1 truncate">{person.name}</span>
                    {person.loginName ? (
                      <span className="text-xs text-faint">{person.loginName}</span>
                    ) : null}
                  </label>
                </li>
              ))}
            </ul>
          </div>
          {trail ? <AccessTrail periods={trail.periods} events={trail.events} /> : null}
          <button
            type="button"
            disabled={busy || selected.length === 0}
            onClick={() => void save()}
            className="h-10 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-50"
          >
            {busy
              ? t("Guardando…")
              : publish && !link
                ? current?.revokedAt
                  ? t("Nuevo enlace")
                  : t("Crear enlace")
                : t("Guardar")}
          </button>
        </div>
      ) : (
        <FillForm
          key={round}
          description={current?.description || description}
          fields={selected.map((field) => ({
            id: field.id,
            name: field.name,
            type: field.type,
            choices: field.choices,
            multiple: isMultiple(field),
            required: picked[field.id] ?? false,
            relatedTableId: field.relatedTableId,
            shownFieldId: field.shownFieldId,
          }))}
          values={values}
          where={where}
          busy={busy}
          onChange={(id, value) =>
            setValues((currentValues) => ({ ...currentValues, [id]: value }))
          }
          onFile={(id, file) => void attach(id, file)}
          onSubmit={() => void submit()}
        />
      )}
      {message ? <p className="mt-3 text-sm text-muted">{message}</p> : null}
    </Modal>
  );
}

function FillForm({
  description,
  fields,
  values,
  where,
  busy,
  onChange,
  onFile,
  onSubmit,
}: {
  description: string;
  fields: FormFieldView[];
  values: Record<string, CellValue>;
  where?: Where;
  busy: boolean;
  onChange: (id: string, value: CellValue) => void;
  onFile: (id: string, file: File) => void;
  onSubmit: () => void;
}) {
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {description ? <p className="text-sm text-muted">{description}</p> : null}
      {fields.map((field) => (
        <FieldInput
          key={field.id}
          field={field}
          value={values[field.id] ?? null}
          where={where}
          onChange={(value) => onChange(field.id, value)}
          onFile={(file) => onFile(field.id, file)}
        />
      ))}
      <button
        type="submit"
        disabled={busy || fields.length === 0}
        className="h-11 w-full rounded-md bg-accent text-sm font-medium text-accent-fg disabled:opacity-50"
      >
        {busy ? t("Enviando…") : t("Enviar")}
      </button>
    </form>
  );
}

function FieldInput({
  field,
  value,
  where,
  onChange,
  onFile,
}: {
  field: FormFieldView;
  value: CellValue;
  where?: Where;
  onChange: (value: CellValue) => void;
  onFile: (file: File) => void;
}) {
  const className = "mt-1 h-10 w-full rounded-md border border-line bg-inset px-2 outline-none";
  if (field.type === "checkbox") {
    return (
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={value === true}
          onChange={(event) => onChange(event.target.checked ? true : null)}
        />
        {field.name}
        {field.required ? <span className="text-faint">*</span> : null}
      </label>
    );
  }
  if (field.type === "select" && isMultiple(field)) {
    const chosen = chosenOptions(value);
    return (
      <fieldset className="block text-sm">
        <legend className="text-xs text-faint">
          {field.name}
          {field.required ? " *" : ""}
        </legend>
        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
          {(field.choices ?? []).map((choice) => (
            <label key={choice} className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={chosen.includes(choice)}
                onChange={(event) => {
                  const next = event.target.checked
                    ? [...chosen, choice]
                    : chosen.filter((item) => item !== choice);
                  onChange(next.length ? next : null);
                }}
              />
              {choice}
            </label>
          ))}
        </div>
      </fieldset>
    );
  }
  if (field.type === "select") {
    return (
      <label className="block text-sm">
        <span className="text-xs text-faint">
          {field.name}
          {field.required ? " *" : ""}
        </span>
        <select
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value || null)}
          className={className}
        >
          <option value="">—</option>
          {(field.choices ?? []).map((choice) => (
            <option key={choice} value={choice}>
              {choice}
            </option>
          ))}
        </select>
      </label>
    );
  }
  if (isRefType(field.type) && where && (field.type !== "relation" || field.relatedTableId)) {
    return (
      <RefInput
        field={{ ...field, type: field.type }}
        value={value}
        where={where}
        onChange={onChange}
      />
    );
  }
  if (field.type === "file") {
    const count = Array.isArray(value) ? value.length : 0;
    return (
      <label className="block text-sm">
        <span className="text-xs text-faint">
          {field.name}
          {field.required ? " *" : ""}
          {count ? ` (${count})` : ""}
        </span>
        <input
          type="file"
          className="mt-1 block w-full text-sm"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (!file) return;
            onFile(file);
          }}
        />
      </label>
    );
  }
  if (field.type === "link" || isRefType(field.type) || field.type === "formula") {
    return (
      <p className="text-xs text-faint">{t("«{0}» se completa en la tabla.", { 0: field.name })}</p>
    );
  }
  return (
    <label className="block text-sm">
      <span className="text-xs text-faint">
        {field.name}
        {field.required ? " *" : ""}
      </span>
      {field.type === "text" ? (
        <textarea
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value || null)}
          rows={3}
          className="mt-1 w-full rounded-md border border-line bg-inset px-2 py-1.5 outline-none"
        />
      ) : field.type === "date" || field.type === "time" ? (
        <PickerInput type={field.type} value={value} onChange={onChange} className={className} />
      ) : (
        <input
          type={field.type === "number" ? "number" : "text"}
          step="any"
          value={value === null || Array.isArray(value) ? "" : String(value)}
          onChange={(event) => onChange(event.target.value || null)}
          className={className}
        />
      )}
    </label>
  );
}

/**
 * Date or time input with its own draft. A partly typed date reads as "" (validity.badInput);
 * bound straight to the saved value, React would put that value back after each keystroke and
 * wipe the part being typed. The draft follows the input, and only complete values (or a
 * clear) reach onChange.
 */
function PickerInput({
  type,
  value,
  onChange,
  className,
}: {
  type: "date" | "time";
  value: CellValue;
  onChange: (value: CellValue) => void;
  className: string;
}) {
  const saved = typeof value === "string" ? value : "";
  const [draft, setDraft] = useState(saved);
  const [seen, setSeen] = useState(saved);
  // Follow changes made elsewhere (form reset after sending).
  if (saved !== seen) {
    setSeen(saved);
    setDraft(saved);
  }
  return (
    <input
      type={type}
      value={draft}
      onChange={(event) => {
        setDraft(event.target.value);
        const next = pickerValue(type, event.target.value, event.target.validity.badInput);
        if (next === undefined) return;
        const text = next === null ? "" : String(next);
        // Keep the draft in step so the saved value is not mistaken for an outside change.
        setSeen(text);
        onChange(next);
      }}
      className={className}
    />
  );
}

/** Rows, people or events, chosen with the same search as in the table. */
function RefInput({
  field,
  value,
  where,
  onChange,
}: {
  field: FormFieldView & { type: RefType };
  value: CellValue;
  where: Where;
  onChange: (value: CellValue) => void;
}) {
  const [known, setKnown] = useState<CellLabels>({ labels: {}, events: {} });
  return (
    <div role="group" aria-label={field.name} className="text-sm">
      <span className="mb-1 block text-xs text-faint">
        {field.name}
        {field.required ? " *" : ""}
      </span>
      <RefChooser
        field={field}
        value={value}
        where={where}
        textOf={(ref) => refText(field.id, ref, known)}
        onChange={onChange}
        onFound={(choices) => setKnown((current) => withChoices(current, field.id, choices))}
      />
    </div>
  );
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? "");
      resolve(text.slice(text.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** Public form only adds a row. */
export function PublicFormScreen({ token }: { token: string }) {
  const [view, setView] = useState<Awaited<ReturnType<typeof publicFormOpen>> | null>(null);
  const [values, setValues] = useState<Record<string, CellValue>>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void publicFormOpen({ data: { token } })
      .then(setView)
      .catch(() => setView({ ok: false, error: "No se pudo abrir el formulario." }));
  }, [token]);
  const send = async () => {
    if (!view?.ok) return;
    setBusy(true);
    const cells: Record<string, unknown> = {};
    for (const field of view.fields) {
      const value = values[field.id];
      if (value !== undefined && value !== null && value !== "") cells[field.id] = value;
    }
    const result = await publicFormSubmit({ data: { token, cells } }).catch(() => null);
    setBusy(false);
    if (!result?.ok) {
      setError(t(result?.error ?? "No se pudo enviar."));
      return;
    }
    setDone(true);
  };
  const upload = async (id: string, file: File) => {
    const base64 = await fileToBase64(file);
    const result = await publicFormFile({
      data: { token, name: file.name, mime: file.type || "application/octet-stream", base64 },
    }).catch(() => null);
    if (!result?.ok) {
      setError(t(result?.error ?? "No se pudo subir."));
      return;
    }
    setValues((current) => {
      const previous = current[id];
      const refs = Array.isArray(previous) ? (previous as unknown[]).filter(isVaultRef) : [];
      return { ...current, [id]: [...refs, { id: result.id, kind: "document" as const }] };
    });
  };
  return (
    <div className="grid min-h-dvh place-items-center bg-bg px-4 py-10 text-fg">
      <div className="w-full max-w-md rounded-2xl border border-line bg-surface p-6 shadow-2xl">
        <div className="mb-4 flex items-center gap-2">
          <Mark />
          <span className="text-xs tracking-widest text-faint uppercase">Grafito</span>
        </div>
        {!view ? <p className="text-sm text-muted">{t("Cargando…")}</p> : null}
        {view && !view.ok ? <p className="text-sm text-danger">{t(view.error)}</p> : null}
        {view?.ok && done ? <p className="font-serif text-2xl">{t("Enviado. Gracias.")}</p> : null}
        {view?.ok && !done ? (
          <>
            <h1 className="font-serif text-3xl">{view.title}</h1>
            <div className="mt-4">
              <FillForm
                description={view.description}
                fields={view.fields.filter(
                  (field) => isPublicField(field.type) || field.type === "file",
                )}
                values={values}
                busy={busy}
                onChange={(id, value) => setValues((current) => ({ ...current, [id]: value }))}
                onFile={(id, file) => void upload(id, file)}
                onSubmit={() => void send()}
              />
            </div>
          </>
        ) : null}
        {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
      </div>
    </div>
  );
}

/** User/organization form invitation requires sign-in and does not expose the table. */
export function InvitedFormScreen({ token }: { token: string }) {
  const [view, setView] = useState<Awaited<ReturnType<typeof invitedFormOpen>> | null>(null);
  const [values, setValues] = useState<Record<string, CellValue>>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void invitedFormOpen({ data: { token } })
      .then(setView)
      .catch(() => setView({ ok: false, error: "No se pudo abrir el formulario." }));
  }, [token]);
  const send = async () => {
    if (!view?.ok) return;
    setBusy(true);
    const cells: Record<string, unknown> = {};
    for (const field of view.fields) {
      const value = values[field.id];
      if (value !== undefined && value !== null && value !== "") cells[field.id] = value;
    }
    const result = await invitedFormSubmit({ data: { token, cells } }).catch(() => null);
    setBusy(false);
    if (!result?.ok) {
      setError(t(result?.error ?? "No se pudo enviar."));
      return;
    }
    setDone(true);
  };
  const upload = async (id: string, file: File) => {
    const base64 = await fileToBase64(file);
    const result = await invitedFormFile({
      data: { token, name: file.name, mime: file.type || "application/octet-stream", base64 },
    }).catch(() => null);
    if (!result?.ok) {
      setError(t(result?.error ?? "No se pudo subir."));
      return;
    }
    setValues((current) => {
      const previous = current[id];
      const refs = Array.isArray(previous) ? (previous as unknown[]).filter(isVaultRef) : [];
      return { ...current, [id]: [...refs, { id: result.id, kind: "document" as const }] };
    });
  };
  return (
    <div className="grid min-h-dvh place-items-center bg-bg px-4 py-10 text-fg">
      <div className="w-full max-w-md rounded-2xl border border-line bg-surface p-6 shadow-2xl">
        <div className="mb-4 flex items-center gap-2">
          <Mark />
          <span className="text-xs tracking-widest text-faint uppercase">Grafito</span>
        </div>
        {!view ? <p className="text-sm text-muted">{t("Cargando…")}</p> : null}
        {view && !view.ok ? <p className="text-sm text-danger">{t(view.error)}</p> : null}
        {view?.ok && done ? <p className="font-serif text-2xl">{t("Enviado. Gracias.")}</p> : null}
        {view?.ok && !done ? (
          <>
            <h1 className="font-serif text-3xl">{view.title}</h1>
            <div className="mt-4">
              <FillForm
                description={view.description}
                fields={view.fields.filter(
                  (field) => isPublicField(field.type) || field.type === "file",
                )}
                values={values}
                busy={busy}
                onChange={(id, value) => setValues((current) => ({ ...current, [id]: value }))}
                onFile={(id, file) => void upload(id, file)}
                onSubmit={() => void send()}
              />
            </div>
          </>
        ) : null}
        {error ? <p className="mt-3 text-sm text-danger">{error}</p> : null}
      </div>
    </div>
  );
}
