import { useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import type { CommandName } from "@/domain/federation/operations";
import { commandNode } from "@/server/federation.functions";
import { DANGER, FIELD, OPERATION_LABEL, PLAIN, PRIMARY, type Result } from "./board";
import { useAsk } from "./asking";

export type Choice = { id: string; name: string };

export type Field = {
  /** Of the input of the command. */
  key: string;
  label: string;
  value?: string;
  /** Without it, whatever is written. */
  from?: "people" | "roles" | "organizations";
  type?: "text" | "email" | "gigabytes" | "permissions";
  /** What leaving it empty means. */
  empty?: string;
};

export type Order = {
  operation: CommandName;
  subject: string;
  /** What is not asked for. */
  input?: Record<string, unknown>;
  fields?: Field[];
  danger?: boolean;
};

const GIGABYTE = 1024 ** 3;

/** What a command takes, and sends it. */
export function OrderForm({
  id,
  order,
  permissions,
  roles,
  run,
  onClose,
}: {
  id: string;
  order: Order;
  permissions: { key: string; label: string }[];
  /** Those on screen, when the node does not delegate its list. */
  roles: Choice[] | null;
  run: (action: () => Promise<Result>) => Promise<unknown>;
  onClose: () => void;
}) {
  const fields = order.fields ?? [];
  const [values, setValues] = useState<Record<string, string>>(
    Object.fromEntries(fields.map((field) => [field.key, field.value ?? ""])),
  );
  const [sending, setSending] = useState(false);
  const send = async (event: FormEvent) => {
    event.preventDefault();
    const input: Record<string, unknown> = { ...order.input };
    for (const { key, type, empty, value = "" } of fields) {
      const given = values[key] ?? "";
      if (type === "permissions") {
        const [now, before] = [given, value].map((text) => text.split(" ").filter(Boolean));
        if (order.operation === "roles.create") input.permissions = now;
        else {
          input.give = now!.filter((item) => !before!.includes(item));
          input.take = before!.filter((item) => !now!.includes(item));
        }
      } else if (!given && empty !== undefined) input[key] = null;
      else input[key] = type === "gigabytes" ? Math.round(Number(given) * GIGABYTE) : given;
    }
    setSending(true);
    const { operation } = order;
    const subject = order.subject || values.name || "";
    const sent = await run(() => commandNode({ data: { id, operation, input, subject } }));
    setSending(false);
    if (sent) onClose();
  };
  return (
    <Modal title={t(OPERATION_LABEL[order.operation])} onClose={onClose}>
      <form data-ui="order" onSubmit={(event) => void send(event)} className="space-y-4">
        {order.subject ? <p className="text-sm break-words">{order.subject}</p> : null}
        {fields.map((field) => (
          <FieldInput
            key={field.key}
            id={id}
            field={field}
            value={values[field.key] ?? ""}
            permissions={permissions}
            roles={roles}
            onChange={(value) => setValues((before) => ({ ...before, [field.key]: value }))}
          />
        ))}
        {order.danger ? (
          <p className="text-sm text-danger">
            {t("No se puede deshacer. El administrador de la instancia tendrá que aprobarlo.")}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={PLAIN}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={sending} className={order.danger ? DANGER : PRIMARY}>
            {t("Pedir")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function FieldInput({
  id,
  field,
  value,
  permissions,
  roles,
  onChange,
}: {
  id: string;
  field: Field;
  value: string;
  permissions: { key: string; label: string }[];
  roles: Choice[] | null;
  onChange: (value: string) => void;
}) {
  if (field.type === "permissions") {
    const held = new Set(value.split(" ").filter(Boolean));
    return (
      <fieldset className="text-sm">
        <legend>{t(field.label)}</legend>
        <div className="mt-1 grid max-h-64 gap-x-4 overflow-y-auto sm:grid-cols-2">
          {permissions.map(({ key, label }) => (
            <label key={key} className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                name={key}
                checked={held.has(key)}
                onChange={(event) => {
                  if (event.target.checked) held.add(key);
                  else held.delete(key);
                  onChange([...held].join(" "));
                }}
                className="size-4"
              />
              {t(label)}
            </label>
          ))}
        </div>
      </fieldset>
    );
  }
  if (field.from === "roles" && roles)
    return <Select field={field} choices={roles} value={value} onChange={onChange} />;
  if (field.from) return <Asked id={id} field={field} value={value} onChange={onChange} />;
  return (
    <label className="flex flex-col gap-1 text-sm">
      {t(field.label)}
      <input
        name={field.key}
        type={field.type === "email" ? "email" : field.type === "gigabytes" ? "number" : "text"}
        min={field.type === "gigabytes" ? 0 : undefined}
        step={field.type === "gigabytes" ? "any" : undefined}
        maxLength={120}
        value={value}
        required={field.empty === undefined}
        placeholder={field.empty && t(field.empty)}
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
        className={FIELD}
      />
    </label>
  );
}

function Select({
  field,
  choices,
  value,
  onChange,
}: {
  field: Field;
  choices: Choice[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      {t(field.label)}
      <select
        name={field.key}
        value={value}
        required={field.empty === undefined}
        onChange={(event) => onChange(event.target.value)}
        className={FIELD}
      >
        <option value="">{field.empty ? t(field.empty) : ""}</option>
        {choices.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
    </label>
  );
}

const LIST = {
  people: "users.list",
  roles: "roles.list",
  organizations: "organizations.list",
} as const;

/** Something of the node, chosen from its list: the first ones, or those searched. */
function Asked({
  id,
  field,
  value,
  onChange,
}: {
  id: string;
  field: Field;
  value: string;
  onChange: (value: string) => void;
}) {
  const [query, setQuery] = useState("");
  const from = field.from!;
  const asked = useAsk(id, LIST[from], from === "roles" ? {} : { query });
  const rows = (asked.data?.rows ?? []) as {
    id: string;
    name?: string;
    path?: string;
    within?: boolean;
  }[];
  const choices = rows
    .filter((row) => row.within !== false)
    .map((row) => ({ id: row.id, name: row.path || row.name || row.id }));
  return (
    <div className="space-y-2">
      {asked.data?.more || query ? (
        <input
          type="search"
          aria-label={t("Buscar")}
          placeholder={t("Buscar")}
          defaultValue={query}
          onBlur={(event) => setQuery(event.target.value.trim())}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            setQuery(event.currentTarget.value.trim());
          }}
          className={FIELD}
        />
      ) : null}
      <Select field={field} choices={choices} value={value} onChange={onChange} />
      {asked.error ? <p className="text-sm text-danger">{t(asked.error)}</p> : null}
    </div>
  );
}
