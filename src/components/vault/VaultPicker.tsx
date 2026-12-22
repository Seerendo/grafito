import { ChevronRight, FileText, Folder, Paperclip } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { intl, t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import type { VaultChoices } from "@/server/vault-choices";

/** Choosing documents of Grafito (Carpeta Personal, and what is shared) for an email or a message. */

export type Picked = {
  docId: string;
  shareId: string | null;
  title: string;
  kind: "markdown" | "file" | "portfolio";
};

type Found = VaultChoices & { ok: true };
type Choices = Found | { ok: false; error: string };

const PLACES = [
  { from: "own", title: "" },
  { from: "org", title: "Organizaciones" },
  { from: "shared", title: "Compartido conmigo" },
] as const;

const field = "h-10 w-full rounded-md border border-line bg-inset px-3 text-sm";

export function VaultPicker({
  ui,
  title,
  chosen,
  folders = false,
  start = "own",
  load,
  onClose,
  onPick,
}: {
  ui: string;
  title: string;
  chosen: Picked[];
  /** A folder can be picked too, not only opened. */
  folders?: boolean;
  /** Where it opens: the person's own folder, or the first of their organizations. */
  start?: "own" | "org";
  /** What there is to pick from; with a query, only the documents that match. */
  load: (query: string) => Promise<Choices>;
  onClose: () => void;
  onPick: (picked: Picked[]) => void;
}) {
  const [choices, setChoices] = useState<Found | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  // Not chosen yet: where it starts, once it is known what there is.
  const [chosenPlace, setPlace] = useState<string | null | undefined>(undefined);
  const [path, setPath] = useState<{ id: string; name: string }[]>([]);
  const [picked, setPicked] = useState<Picked[]>(chosen);

  useEffect(() => {
    let alive = true;
    const timer = setTimeout(
      () =>
        void load(query)
          .then((answer) => {
            if (!alive) return;
            if (answer.ok) setChoices(answer);
            else setError(answer.error);
          })
          .catch(() => alive && setError("No se pudo leer la bóveda.")),
      query ? 250 : 0,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const organizations = useMemo(
    () => choices?.places.filter((item) => item.from === "org") ?? [],
    [choices],
  );
  const nowhere = chosenPlace === undefined && start === "org" && !organizations.length;
  const place =
    chosenPlace !== undefined
      ? chosenPlace
      : start === "org"
        ? (organizations[0]?.shareId ?? null)
        : null;
  const folder = path.at(-1)?.id ?? null;
  const listing = useMemo(() => {
    if (!choices) return { folders: [], docs: [] };
    if (query.trim()) return { folders: [], docs: choices.docs };
    if (nowhere) return { folders: [], docs: [] };
    const here = choices.folders.filter((item) => item.shareId === place);
    const known = new Set(here.map((item) => item.id));
    // All of an organization is in one folder with its name: that folder is where it starts.
    const tops = here.filter((item) => item.parentId === null || !known.has(item.parentId));
    const root =
      organizations.some((item) => item.shareId === place) && tops.length === 1
        ? tops[0]!.id
        : null;
    const parentShown = folder ?? root;
    const inside = (parent: string | null) =>
      parentShown === null ? parent === null || !known.has(parent) : parent === parentShown;
    return {
      folders: here
        .filter((item) => inside(item.parentId))
        .sort((a, b) => a.name.localeCompare(b.name, intl())),
      docs: choices.docs
        .filter((item) => item.shareId === place && inside(item.portfolioId))
        .sort((a, b) => a.title.localeCompare(b.title, intl())),
    };
  }, [choices, query, place, folder, nowhere, organizations]);

  const key = (item: { docId?: string; id?: string; shareId: string | null }) =>
    `${item.shareId ?? ""}:${item.docId ?? item.id}`;
  const isPicked = (item: { id: string; shareId: string | null }) =>
    picked.some((entry) => key(entry) === key(item));
  const toggle = (item: Omit<Picked, "docId"> & { id: string }) =>
    setPicked(
      isPicked(item)
        ? picked.filter((entry) => key(entry) !== key(item))
        : [
            ...picked,
            { docId: item.id, shareId: item.shareId, title: item.title, kind: item.kind },
          ],
    );
  const placeLabel = (shareId: string | null) =>
    choices?.places.find((item) => item.shareId === shareId)?.label ?? "";

  return (
    <Modal title={title} onClose={onClose} wide>
      <div data-ui={ui} className="flex flex-col gap-3">
        <input
          type="search"
          aria-label={t("Buscar en Grafito")}
          placeholder={t("Buscar en Grafito")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className={field}
        />
        {!query.trim() && choices ? (
          <div className="flex max-h-32 flex-col gap-2 overflow-y-auto">
            {PLACES.map(({ from, title: heading }) => {
              const places = choices.places.filter((item) => item.from === from);
              return places.length ? (
                <div key={from} className="flex flex-wrap items-center gap-2">
                  {heading ? <span className="text-xs text-faint">{t(heading)}</span> : null}
                  {places.map((item) => (
                    <button
                      key={item.shareId ?? "own"}
                      type="button"
                      aria-pressed={item.shareId === place && !nowhere}
                      onClick={() => {
                        setPlace(item.shareId);
                        setPath([]);
                      }}
                      className={`h-8 rounded-md border px-2.5 text-sm ${item.shareId === place && !nowhere ? "border-accent bg-accent/15 text-fg" : "border-line text-muted hover:bg-elevated"}`}
                    >
                      {t(item.label)}
                    </button>
                  ))}
                </div>
              ) : null;
            })}
          </div>
        ) : null}
        {!query.trim() && path.length ? (
          <nav className="flex flex-wrap items-center gap-1 text-sm text-muted">
            <button type="button" onClick={() => setPath([])} className="hover:text-fg">
              {t(placeLabel(place))}
            </button>
            {path.map((step, index) => (
              <span key={step.id} className="inline-flex items-center gap-1">
                <ChevronRight className="size-3.5" />
                <button
                  type="button"
                  onClick={() => setPath(path.slice(0, index + 1))}
                  className="hover:text-fg"
                >
                  {step.name}
                </button>
              </span>
            ))}
          </nav>
        ) : null}
        <div className="max-h-[45vh] min-h-48 overflow-y-auto rounded-md border border-line">
          {error ? <p className="p-4 text-sm text-danger">{t(error)}</p> : null}
          {!choices && !error ? <p className="p-4 text-sm text-faint">{t("Cargando…")}</p> : null}
          {choices && !error && !listing.folders.length && !listing.docs.length ? (
            <p className="p-4 text-sm text-faint">
              {query.trim()
                ? t("Nada se llama así.")
                : nowhere
                  ? t("No hay documentos de ninguna organización a los que puedas llegar.")
                  : t("Aquí no hay nada.")}
            </p>
          ) : null}
          {listing.folders.map((item) => (
            <div
              key={item.id}
              className="flex h-10 items-center gap-2 border-b border-line px-3 text-sm hover:bg-elevated"
            >
              {folders ? (
                <input
                  type="checkbox"
                  aria-label={item.name}
                  checked={isPicked(item)}
                  onChange={() =>
                    toggle({
                      id: item.id,
                      shareId: item.shareId,
                      title: item.name,
                      kind: "portfolio",
                    })
                  }
                  className="size-4 shrink-0 accent-[var(--color-accent)]"
                />
              ) : null}
              <button
                type="button"
                onClick={() => setPath([...path, { id: item.id, name: item.name }])}
                className="flex h-full min-w-0 flex-1 items-center gap-2 text-left"
              >
                <Folder className="size-4 shrink-0 text-faint" />
                <span className="truncate">{item.name}</span>
              </button>
            </div>
          ))}
          {listing.docs.map((item) => (
            <label
              key={key(item)}
              data-doc={item.title}
              className="flex h-10 cursor-pointer items-center gap-2 border-b border-line px-3 text-sm hover:bg-elevated"
            >
              <input
                type="checkbox"
                checked={isPicked(item)}
                onChange={() => toggle(item)}
                className="size-4 accent-[var(--color-accent)]"
              />
              {item.kind === "file" ? (
                <Paperclip className="size-4 shrink-0 text-faint" />
              ) : (
                <FileText className="size-4 shrink-0 text-faint" />
              )}
              <span className="min-w-0 flex-1 truncate">{item.title}</span>
              {query.trim() ? (
                <span className="truncate text-xs text-faint">{t(placeLabel(item.shareId))}</span>
              ) : null}
            </label>
          ))}
        </div>
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-10 rounded-md border border-line px-3 text-sm hover:bg-elevated"
          >
            {t("Cancelar")}
          </button>
          <button
            type="button"
            onClick={() => onPick(picked)}
            className="h-10 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg"
          >
            {picked.length ? t("Adjuntar ({0})", { 0: picked.length }) : t("Listo")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
