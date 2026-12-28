import { FileText, Folder, Lock, Paperclip, Plus, X } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from "react";
import { useDesktopWindows } from "@/app/desktop-windows";
import { t } from "@/app/i18n";
import { useWorkCodes } from "@/app/projects/codes";
import { openItem } from "@/app/projects/items";
import { PLAIN } from "@/app/projects/look";
import { PERSON_LABEL, PURPOSE_LABEL, RELATION_CHOICES, tried } from "@/app/projects/work";
import { SearchField } from "@/components/ui/SearchField";
import { Select } from "@/components/ui/Select";
import { VaultPicker } from "@/components/vault/VaultPicker";
import { PURPOSES, RELATIONS, type PersonRole, type Purpose } from "@/domain/projects/package";
import { withRefs } from "@/domain/projects/refs";
import {
  packageDocument,
  packageDocuments,
  packageDocumentRemove,
  packagePerson,
  packageRelate,
  packagesFind,
  packageUnrelate,
} from "@/server/packages.functions";
import type { ListedPackage } from "@/server/projects/packages";
import type { PackageRelation, ReadPackage } from "@/server/projects/package-parts";
import { Dot } from "../parts";

const MarkdownView = lazy(() =>
  import("@/components/vault/MarkdownView").then((part) => ({ default: part.MarkdownView })),
);

const ICON_BUTTON =
  "grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-danger disabled:opacity-50";
const LIST = "divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface";

/** A text of a package, written in Markdown. */
export function Prose({ source, title }: { source: string; title: string }) {
  const known = useWorkCodes();
  const linked = useMemo(() => withRefs(source, known), [source, known]);
  return (
    <Suspense fallback={<p className="text-sm whitespace-pre-wrap">{source}</p>}>
      <MarkdownView
        source={linked}
        title={title}
        onWiki={() => undefined}
        onTag={() => undefined}
        noteExists={() => false}
        externalImages={false}
        onLink={(href) => {
          const ref = /^\/projects\?work=([\w-]+)$/.exec(href)?.[1];
          if (ref) useDesktopWindows.getState().open({ kind: "projects", work: ref });
          return Boolean(ref);
        }}
      />
    </Suspense>
  );
}

export function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Choosing a package by part of its title or its reference. */
export function FindPackage({
  label,
  projectId,
  not,
  onPick,
}: {
  label: string;
  /** Only of this project. */
  projectId?: string;
  not?: string;
  onPick: (found: ListedPackage) => void;
}) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ query: string; packages: ListedPackage[] } | null>(null);
  useEffect(() => {
    if (!query.trim()) return;
    let live = true;
    const timer = setTimeout(() => {
      void packagesFind({ data: { query, projectId, not } })
        .catch(() => null)
        .then((answer) => live && answer?.ok && setFound({ query, packages: answer.packages }));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, projectId, not]);
  const shown = query.trim() && found?.query === query ? found.packages : null;
  return (
    <div className="grid gap-2">
      <SearchField value={query} onChange={setQuery} placeholder={label} className="h-11" />
      {shown ? (
        shown.length ? (
          <ul className={`${LIST} max-h-72 overflow-y-auto`}>
            {shown.map((one) => (
              <li key={one.id}>
                <button
                  type="button"
                  onClick={() => onPick(one)}
                  className="flex min-h-11 w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-left text-sm hover:bg-elevated"
                >
                  <span className="font-mono text-xs text-muted">{one.ref}</span>
                  <span className="min-w-32 flex-1 [overflow-wrap:anywhere]">{one.title}</span>
                  <Dot tag={one.status} />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">{t("No hay ninguno con ese título o referencia.")}</p>
        )
      ) : null}
    </div>
  );
}

/** How this one is tied to others, by the name of each tie. */
export function Relations({
  pkg,
  onOpen,
  onChange,
}: {
  pkg: ReadPackage;
  onOpen: (ref: string) => void;
  onChange: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [chosen, setChosen] = useState(RELATION_CHOICES[0]!.value);
  const [busy, setBusy] = useState(false);
  const groups = new Map<string, PackageRelation[]>();
  for (const relation of pkg.relations) {
    const name = RELATIONS[relation.kind][relation.back ? 1 : 0];
    groups.set(name, [...(groups.get(name) ?? []), relation]);
  }
  const act = async (call: Promise<{ ok: boolean }>) => {
    setBusy(true);
    const done = await tried(call);
    setBusy(false);
    if (done) onChange();
    return done;
  };
  const relate = async (other: ListedPackage) => {
    const choice = RELATION_CHOICES.find((one) => one.value === chosen)!;
    const data = { id: pkg.id, kind: choice.kind, back: choice.back, otherId: other.id };
    if (await act(packageRelate({ data }))) setAdding(false);
  };
  return (
    <Section
      title={t("Relaciones")}
      action={
        pkg.may.change && !adding ? (
          <button type="button" onClick={() => setAdding(true)} className={PLAIN}>
            <Plus className="size-4" />
            {t("Añadir")}
          </button>
        ) : null
      }
    >
      {groups.size ? (
        <div className="grid gap-3">
          {[...groups].map(([name, relations]) => (
            <div key={name} className="grid gap-1">
              <h3 className="text-sm text-muted">{t(name)}</h3>
              <ul className={LIST}>
                {relations.map(({ id, other }) => (
                  <li key={id} className="flex flex-wrap items-center gap-x-3 pr-2 pl-3 text-sm">
                    <button
                      type="button"
                      onClick={() => onOpen(other.ref)}
                      className="flex min-h-11 min-w-40 flex-1 flex-wrap items-center gap-x-3 gap-y-1 py-2 text-left hover:underline"
                    >
                      <span className="font-mono text-xs text-muted">{other.ref}</span>
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{other.title}</span>
                    </button>
                    <Dot tag={other.status} />
                    {pkg.may.change ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void act(packageUnrelate({ data: { id: pkg.id, partId: id } }))
                        }
                        aria-label={t("Quitar {0}", { 0: other.ref })}
                        title={t("Quitar {0}", { 0: other.ref })}
                        className={ICON_BUTTON}
                      >
                        <X className="size-4" />
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : adding ? null : (
        <p className="text-sm text-muted">{t("Ninguna.")}</p>
      )}
      {adding ? (
        <div aria-busy={busy} className="grid gap-2 rounded-xl border border-line p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              label={t("Qué relación")}
              value={chosen}
              onChange={setChosen}
              className="min-w-48 flex-1 text-sm"
            >
              {RELATION_CHOICES.map((one) => (
                <option key={one.value} value={one.value}>
                  {t(one.label)}
                </option>
              ))}
            </Select>
            <button type="button" onClick={() => setAdding(false)} className={PLAIN}>
              {t("Cancelar")}
            </button>
          </div>
          <FindPackage
            label={t("Buscar el paquete por título o referencia")}
            not={pkg.id}
            onPick={(other) => void relate(other)}
          />
        </div>
      ) : null}
    </Section>
  );
}

/** Documents and folders of Grafito cited in it; each reader sees only those they could open. */
export function Documents({ pkg, onChange }: { pkg: ReadPackage; onChange: () => void }) {
  const [purpose, setPurpose] = useState<Purpose>("reference");
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const add = async (picked: { docId: string; shareId: string | null; kind: string }[]) => {
    setPicking(false);
    setBusy(true);
    for (const item of picked) {
      const pick = {
        kind: item.kind === "portfolio" ? "portfolio" : "document",
        id: item.docId,
        shareId: item.shareId,
      };
      await tried(packageDocument({ data: { id: pkg.id, pick, purpose } }));
    }
    setBusy(false);
    onChange();
  };
  const remove = async (partId: string) => {
    setBusy(true);
    if (await tried(packageDocumentRemove({ data: { id: pkg.id, partId } }))) onChange();
    setBusy(false);
  };
  return (
    <Section title={t("Documentos")}>
      {pkg.documents.length ? (
        <ul className={LIST}>
          {pkg.documents.map((document) => {
            const view = document.view;
            const Icon = !view
              ? Lock
              : view.type === "folder"
                ? Folder
                : view.type === "file"
                  ? Paperclip
                  : FileText;
            return (
              <li key={document.id} className="flex flex-wrap items-center gap-x-3 pl-3 text-sm">
                <Icon aria-hidden="true" className="size-4 shrink-0 text-muted" />
                {view ? (
                  <button
                    type="button"
                    onClick={() => openItem(view)}
                    className="min-h-11 min-w-32 flex-1 py-2 text-left [overflow-wrap:anywhere] hover:underline"
                  >
                    {view.title}
                  </button>
                ) : (
                  <span className="min-w-32 flex-1 py-3 text-muted">
                    {t("Documento sin acceso")}
                  </span>
                )}
                <span className="text-xs text-muted">{t(PURPOSE_LABEL[document.purpose])}</span>
                {pkg.may.change ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void remove(document.id)}
                    aria-label={
                      view ? t("Quitar {0}", { 0: view.title }) : t("Quitar el documento")
                    }
                    title={t("Quitar")}
                    className={ICON_BUTTON}
                  >
                    <X className="size-4" />
                  </button>
                ) : null}
                {document.changed ? (
                  <span className="basis-full pb-2 text-xs text-danger">
                    {t("Ha cambiado desde que se dio como evidencia")}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-muted">{t("Ninguno.")}</p>
      )}
      {pkg.may.change ? (
        <div aria-busy={busy} className="flex flex-wrap items-center gap-2">
          <Select
            label={t("Para qué")}
            value={purpose}
            onChange={(value) => setPurpose(value as Purpose)}
            className="w-44 text-sm"
          >
            {PURPOSES.map((one) => (
              <option key={one} value={one}>
                {t(PURPOSE_LABEL[one])}
              </option>
            ))}
          </Select>
          <button type="button" disabled={busy} onClick={() => setPicking(true)} className={PLAIN}>
            <Plus className="size-4" />
            {t("Añadir documento")}
          </button>
        </div>
      ) : null}
      {picking ? (
        <VaultPicker
          ui="work-vault-picker"
          title={t("Añadir documento")}
          folders
          load={(query) => packageDocuments({ data: { query } })}
          chosen={[]}
          onClose={() => setPicking(false)}
          onPick={(items) => void add(items)}
        />
      ) : null}
    </Section>
  );
}

const ROLES = ["collaborator", "reviewer", "approver"] as const satisfies PersonRole[];
const ADD_LABEL: Record<(typeof ROLES)[number], string> = {
  collaborator: "Añadir colaborador",
  reviewer: "Añadir revisor",
  approver: "Añadir aprobador",
};

/** Who else works in it besides who is assigned: each role, with whom it has. */
export function People({
  pkg,
  people,
  onChange,
}: {
  pkg: ReadPackage;
  people: { id: string; name: string }[];
  onChange: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const set = async (userId: string, role: PersonRole, on: boolean) => {
    setBusy(true);
    if (await tried(packagePerson({ data: { id: pkg.id, userId, role, on } }))) onChange();
    setBusy(false);
  };
  return (
    <div aria-busy={busy} className="grid gap-4">
      {ROLES.map((role) => {
        const these = pkg.people.filter((one) => one.role === role);
        const others = people.filter((one) => !these.some((that) => that.userId === one.id));
        if (!these.length && !pkg.may.change) return null;
        return (
          <div key={role} className="grid gap-1.5 text-sm">
            <span className="text-muted">{t(PERSON_LABEL[role])}</span>
            {these.length ? (
              <ul className="flex flex-wrap gap-1.5">
                {these.map((one) => (
                  <li
                    key={one.userId}
                    className="flex min-h-9 items-center gap-1 rounded-full bg-elevated py-0.5 pr-0.5 pl-3"
                  >
                    <span className="[overflow-wrap:anywhere]">{one.name}</span>
                    {pkg.may.change ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void set(one.userId, role, false)}
                        aria-label={t("Quitar {0}", { 0: one.name })}
                        title={t("Quitar {0}", { 0: one.name })}
                        className="grid size-11 place-items-center rounded-full text-muted hover:text-danger disabled:opacity-50"
                      >
                        <X className="size-3.5" />
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
            {pkg.may.change && others.length ? (
              <Select
                label={t(ADD_LABEL[role])}
                value=""
                onChange={(userId) => userId && void set(userId, role, true)}
                className="text-sm"
              >
                <option value="">{t(ADD_LABEL[role])}</option>
                {others.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.name}
                  </option>
                ))}
              </Select>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
