import { useState, type FormEvent, type ReactNode } from "react";
import { t } from "@/app/i18n";
import type { Capability } from "@/domain/federation/capabilities";
import type { OutputOf } from "@/domain/federation/operations";
import { formatBytes } from "@/domain/space";
import { FIELD, OPERATION_LABEL, PLAIN, projectFacts, type Result, when } from "./board";
import { type ListName, type Tab, TABS, useAsk } from "./asking";
import { type Choice, type Order, OrderForm } from "./OrderForm";

/**
 * What a node lets this Hub see and change, asked when it is opened and page by page. It stays on
 * the screen: the Hub keeps none of it. What changes something is an order (OrderForm), and how it
 * went is in Operations.
 */

type Row<N extends ListName> = OutputOf<N>["rows"][number];
type Props = {
  node: { id: string; name: string; askable: Capability[] };
  permissions: { key: string; label: string }[];
  run: (action: () => Promise<Result>) => Promise<unknown>;
};

export function Remote({ node, permissions, run }: Props) {
  const tabs = TABS.filter((tab) => node.askable.includes(tab.read));
  const [name, setName] = useState<ListName>(tabs[0]?.name ?? "users.list");
  const [order, setOrder] = useState<Order | null>(null);
  const [roles, setRoles] = useState<Choice[]>([]);
  const tab = tabs.find((item) => item.name === name) ?? tabs[0];
  if (!tab) return null;
  return (
    <div data-ui="remote" className="w-full space-y-4 rounded-md border border-line p-4">
      <div role="group" aria-label={node.name} className="flex flex-wrap gap-2">
        {tabs.map((item) => (
          <button
            key={item.name}
            type="button"
            aria-pressed={item === tab}
            onClick={() => setName(item.name)}
            className={`${PLAIN} ${item === tab ? "bg-elevated font-medium" : ""}`}
          >
            {t(item.label)}
          </button>
        ))}
      </div>
      <List
        key={`${node.id} ${tab.name}`}
        node={node}
        tab={tab}
        onOrder={(next, shown) => {
          setRoles(shown);
          setOrder(next);
        }}
      />
      {order ? (
        <OrderForm
          id={node.id}
          order={order}
          permissions={permissions}
          roles={node.askable.includes("federation.roles.read") ? null : roles}
          run={run}
          onClose={() => setOrder(null)}
        />
      ) : null}
    </div>
  );
}

function List({
  node,
  tab,
  onOrder,
}: {
  node: Props["node"];
  tab: Tab;
  onOrder: (order: Order, roles: Choice[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const paged = tab.name !== "roles.list";
  const input = { ...(tab.search ? { query } : {}), ...(paged ? { page } : {}) };
  const { data, at, error, again } = useAsk(node.id, tab.name, input);
  const search = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setQuery(String(new FormData(event.currentTarget).get("query") ?? "").trim());
    setPage(0);
  };
  const rows = data?.rows ?? [];
  const may = (capability: Capability) => node.askable.includes(capability);
  // From what is on screen: enough when the node does not delegate its roles.
  const roles: Choice[] =
    tab.name === "users.list"
      ? [
          ...new Map(
            (rows as Row<"users.list">[])
              .filter((row) => row.within && row.roleId)
              .map((row) => [row.roleId, { id: row.roleId, name: row.roleName }]),
          ).values(),
        ]
      : [];
  const ask = (order: Order) => onOrder(order, roles);
  return (
    <div className="space-y-3" aria-busy={!data && !error}>
      <div className="flex flex-wrap items-end gap-2">
        {tab.search ? (
          <form onSubmit={search} role="search" className="flex min-w-56 flex-1 gap-2">
            <input
              name="query"
              type="search"
              aria-label={t("Buscar")}
              placeholder={t("Buscar")}
              maxLength={120}
              className={FIELD}
            />
            <button type="submit" className={PLAIN}>
              {t("Buscar")}
            </button>
          </form>
        ) : null}
        <New tab={tab.name} may={may} ask={ask} />
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {t(error)}
        </p>
      ) : !data ? (
        <p className="text-sm text-muted">{t("Preguntando a la instancia…")}</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted">{t("Nada que mostrar.")}</p>
      ) : (
        <ul className="divide-y divide-line text-sm">
          {rows.map((row) => (
            <Item key={row.id} tab={tab.name} row={row} may={may} ask={ask} />
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {at ? (
          <p className="flex-1 text-xs text-faint">
            {t("Según «{0}», {1}. No se guarda aquí.", { 0: node.name, 1: when(at) })}
          </p>
        ) : null}
        {page > 0 ? (
          <button type="button" onClick={() => setPage(page - 1)} className={PLAIN}>
            {t("Anterior")}
          </button>
        ) : null}
        {data?.more && paged ? (
          <button type="button" onClick={() => setPage(page + 1)} className={PLAIN}>
            {t("Siguiente")}
          </button>
        ) : null}
        <button type="button" onClick={again} className={PLAIN}>
          {t("Actualizar")}
        </button>
      </div>
    </div>
  );
}

type Asks = { may: (capability: Capability) => boolean; ask: (order: Order) => void };

const Button = ({
  order,
  ask,
  label,
}: {
  order: Order;
  ask: Asks["ask"];
  label?: string;
}): ReactNode => (
  <button
    type="button"
    onClick={() => ask(order)}
    className={`${PLAIN} ${order.danger ? "text-danger" : ""}`}
  >
    {t(label ?? OPERATION_LABEL[order.operation])}
  </button>
);

/** What can be made in each list. */
function New({ tab, may, ask }: { tab: ListName } & Asks) {
  const orgs = may("federation.organizations.read");
  if (tab === "users.list" && may("federation.users.manage"))
    return (
      <Button
        ask={ask}
        order={{
          operation: "users.create",
          subject: "",
          input: orgs ? {} : { organizationId: null },
          fields: [
            { key: "name", label: "Nombre" },
            { key: "username", label: "Usuario" },
            { key: "email", label: "Correo", type: "email" },
            { key: "roleId", label: "Rol", from: "roles" },
            ...(orgs
              ? [
                  {
                    key: "organizationId",
                    label: "Organización",
                    from: "organizations" as const,
                    empty: "Ninguna",
                  },
                ]
              : []),
          ],
        }}
      />
    );
  if (tab === "roles.list" && may("federation.roles.manage"))
    return (
      <Button
        ask={ask}
        order={{
          operation: "roles.create",
          subject: "",
          fields: [
            { key: "name", label: "Nombre" },
            { key: "permissions", label: "Permisos", type: "permissions", value: "notes.read" },
          ],
        }}
      />
    );
  if (tab === "organizations.list" && may("federation.organizations.manage"))
    return (
      <Button
        ask={ask}
        order={{
          operation: "organizations.create",
          subject: "",
          fields: [
            { key: "name", label: "Nombre" },
            { key: "parentId", label: "Dentro de", from: "organizations", empty: "Ninguna" },
          ],
        }}
      />
    );
  return null;
}

function Item({ tab, row, may, ask }: { tab: ListName; row: Row<ListName> } & Asks) {
  const { title, detail, orders } = shown(tab, row, may);
  return (
    <li data-row={title} className="flex flex-wrap items-center gap-2 py-2">
      <div className="min-w-48 flex-1">
        <p className="break-words">{title}</p>
        <p className="text-xs break-words text-muted">{detail.filter(Boolean).join(" · ")}</p>
      </div>
      {orders.map(({ label, ...order }) => (
        <Button key={label} label={label} order={order} ask={ask} />
      ))}
    </li>
  );
}

type Shown = { title: string; detail: (string | false)[]; orders: (Order & { label: string })[] };

const people = (count: number | null) => t("{0} personas", { 0: count ?? 0 });

function shown(tab: ListName, item: unknown, may: Asks["may"]): Shown {
  if (tab === "users.list") {
    const row = item as Row<"users.list">;
    const manage = row.within && may("federation.users.manage");
    const place =
      row.within && may("federation.organizations.manage") && may("federation.organizations.read");
    const subject = `${row.name} (${row.loginName})`;
    const place_ = (member: boolean, label: string) => ({
      label,
      operation: "organizations.member" as const,
      subject,
      input: { userId: row.id, member },
      fields: [{ key: "organizationId", label: "Organización", from: "organizations" as const }],
    });
    return {
      title: row.name,
      detail: [
        row.loginName,
        row.email,
        row.roleName || t("Sin rol"),
        !row.within && t("solo se cambia en su instancia"),
      ],
      orders: [
        ...(manage
          ? [
              {
                label: "Cambiar",
                operation: "users.update" as const,
                subject,
                input: { userId: row.id },
                fields: [
                  { key: "name", label: "Nombre", value: row.name },
                  { key: "roleId", label: "Rol", from: "roles" as const, value: row.roleId },
                ],
              },
            ]
          : []),
        ...(place
          ? [place_(true, "Poner en una organización"), place_(false, "Quitar de una organización")]
          : []),
        ...(manage
          ? [
              {
                label: "Eliminar",
                operation: "users.delete" as const,
                subject,
                input: { userId: row.id, expected: { name: row.name } },
                danger: true,
              },
            ]
          : []),
      ],
    };
  }
  if (tab === "roles.list") {
    const row = item as Row<"roles.list">;
    const manage = row.within && may("federation.roles.manage");
    const base = { subject: row.name, input: { roleId: row.id } };
    return {
      title: row.name,
      detail: [
        people(row.people),
        t("{0} permisos", { 0: row.permissions.length }),
        !row.within && t("solo se cambia en su instancia"),
      ],
      orders: manage
        ? [
            {
              ...base,
              label: "Permisos",
              operation: "roles.permissions",
              fields: [
                {
                  key: "permissions",
                  label: "Permisos",
                  type: "permissions",
                  value: row.permissions.join(" "),
                },
              ],
            },
            ...(row.fixed
              ? []
              : [
                  {
                    ...base,
                    label: "Renombrar",
                    operation: "roles.rename" as const,
                    fields: [{ key: "name", label: "Nombre", value: row.name }],
                  },
                  {
                    label: "Eliminar",
                    operation: "roles.delete" as const,
                    subject: row.name,
                    input: { roleId: row.id, expected: { name: row.name } },
                    danger: true,
                  },
                ]),
          ]
        : [],
    };
  }
  if (tab === "organizations.list") {
    const row = item as Row<"organizations.list">;
    const base = { subject: row.path, input: { organizationId: row.id } };
    return {
      title: row.path,
      detail: [people(row.people)],
      orders: [
        ...(may("federation.organizations.manage")
          ? [
              {
                ...base,
                label: "Renombrar",
                operation: "organizations.rename" as const,
                fields: [{ key: "name", label: "Nombre", value: row.name }],
              },
              {
                ...base,
                label: "Mover",
                operation: "organizations.move" as const,
                fields: [
                  {
                    key: "parentId",
                    label: "Dentro de",
                    from: "organizations" as const,
                    value: row.parentId ?? "",
                    empty: "Ninguna",
                  },
                ],
              },
            ]
          : []),
        ...(may("federation.workspaces.manage")
          ? [
              {
                ...base,
                label: "Crear espacio de trabajo",
                operation: "workspaces.create" as const,
              },
            ]
          : []),
        ...(may("federation.organizations.manage")
          ? [
              {
                label: "Eliminar",
                operation: "organizations.delete" as const,
                subject: row.path,
                input: {
                  organizationId: row.id,
                  expected: { name: row.name, people: row.reach ?? 0 },
                },
                danger: true,
              },
            ]
          : []),
      ],
    };
  }
  if (tab === "workspaces.list") {
    const row = item as Row<"workspaces.list">;
    return {
      title: row.path,
      detail: [
        people(row.people),
        row.limit === null
          ? t("{0} usados, sin límite", { 0: formatBytes(row.used ?? 0) })
          : t("{0} usados de {1}", { 0: formatBytes(row.used ?? 0), 1: formatBytes(row.limit) }),
      ],
      orders: may("federation.workspaces.manage")
        ? [
            {
              label: "Límite",
              operation: "workspaces.limit",
              subject: row.path,
              input: { organizationId: row.id },
              fields: [
                {
                  key: "bytes",
                  label: "Espacio en GB",
                  type: "gigabytes",
                  value: row.limit === null ? "" : String(row.limit / 1024 ** 3),
                  empty: "Sin límite",
                },
              ],
            },
          ]
        : [],
    };
  }
  if (tab === "projects.list") {
    const row = item as Row<"projects.list">;
    return {
      title: [row.code, row.name].filter(Boolean).join(" · "),
      detail: [row.program, ...projectFacts(row)],
      orders: [],
    };
  }
  const row = item as Row<"audit.list">;
  return {
    title: t((OPERATION_LABEL as Record<string, string>)[row.operation] ?? row.operation),
    detail: [when(row.at), row.outcome, row.reason],
    orders: [],
  };
}
