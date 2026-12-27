import { useEffect, useState } from "react";
import { FolderSearch, Pencil, Trash2 } from "lucide-react";
import { t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import { smartSpaces, type SmartSpace, type SpaceRequest } from "@/server/smart-spaces.functions";
import { parseFileQuery } from "@/domain/vault/quick-search";

const control =
  "inline-flex min-h-9 items-center justify-center rounded-md border border-line px-2 text-xs hover:bg-elevated disabled:opacity-50";
const field = "mt-1 h-9 w-full rounded-md border border-line bg-inset p-2 text-sm";
export function SmartSpaces({
  query,
  topic,
  close,
  open,
  removed,
}: {
  query: string;
  topic: boolean;
  close: () => void;
  removed: (id: string) => void;
  open: (rule: SmartSpace) => void;
}) {
  const [list, setList] = useState<SmartSpace[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<SmartSpace | null>(null);
  const [removing, setRemoving] = useState("");
  const [name, setName] = useState("");
  const [criteria, setCriteria] = useState(query);
  const [byTopic, setByTopic] = useState(topic);
  const parsed = parseFileQuery(criteria);
  const valid =
    name.trim() &&
    criteria.trim() &&
    criteria.length <= 512 &&
    parsed.formats.size <= 32 &&
    [...parsed.formats].every((x) => x.length <= 64) &&
    (byTopic
      ? parsed.phrase.length >= 3 && parsed.phrase.length <= 160
      : parsed.phrase.length <= 80);
  const form = (item: SmartSpace | null) => {
    setName(item?.name ?? "");
    setCriteria(item?.query ?? query);
    setByTopic(item?.topic ?? topic);
    setEditing(item);
    setRemoving("");
    setError("");
  };
  useEffect(() => {
    let live = true;
    void smartSpaces({ data: { action: "list" } })
      .then((value) => {
        if (live) setList(value);
      })
      .catch(() => {
        if (live) setError(t("No se pudieron cargar los espacios."));
      });
    return () => {
      live = false;
    };
  }, []);
  const submit = async (data: SpaceRequest) => {
    setBusy(true);
    setError("");
    try {
      const next = await smartSpaces({ data });
      setList(next);
      form(null);
      if (data.action === "remove") removed(data.id);
      if ("name" in data) {
        const updated = next.find((item) => item.name === data.name.trim());
        if (updated) open(updated);
      }
    } catch {
      setError(
        t(
          "No se guardó el cambio. Revisa el nombre y los criterios o vuelve a abrir los espacios.",
        ),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={t("Espacios inteligentes")} onClose={close}>
      <div data-ui="smart-spaces" className="space-y-3 text-sm">
        <p className="text-xs text-muted">
          {t("Guarda una búsqueda personal. Los resultados cambian con tus documentos.")}
        </p>
        {list === null && !error ? <p role="status">{t("Cargando…")}</p> : null}
        <ul className="max-h-52 divide-y divide-line overflow-y-auto">
          {list?.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-1 py-1">
              <button
                type="button"
                data-ui="space-open"
                className="flex min-w-0 flex-1 items-center gap-2 rounded-md p-2 text-left hover:bg-elevated"
                disabled={busy}
                onClick={() => open(item)}
              >
                <FolderSearch className="size-4 shrink-0 text-accent" />
                <span className="min-w-0">
                  <strong className="block truncate font-medium">{item.name}</strong>
                  <span className="block truncate text-xs text-muted">
                    {item.topic ? t("Por tema") + " · " : ""}
                    {item.query}
                  </span>
                </span>
              </button>
              <button
                type="button"
                disabled={busy}
                className={control}
                aria-label={t("Editar {0}", { 0: item.name })}
                onClick={() => form(item)}
              >
                <Pencil className="size-4" />
              </button>
              <button
                type="button"
                disabled={busy}
                className={control}
                aria-label={t("Quitar {0}", { 0: item.name })}
                onClick={() => setRemoving(item.id)}
              >
                <Trash2 className="size-4" />
              </button>
              {removing === item.id ? (
                <div className="flex w-full flex-wrap items-center justify-end gap-1 text-xs">
                  <span className="mr-auto">{t("¿Quitar solo la búsqueda guardada?")}</span>
                  <button
                    type="button"
                    className={control}
                    disabled={busy}
                    onClick={() => setRemoving("")}
                  >
                    {t("Cancelar")}
                  </button>
                  <button
                    type="button"
                    className={control}
                    disabled={busy}
                    onClick={() =>
                      void submit({ action: "remove", id: item.id, revision: item.revision })
                    }
                  >
                    {t("Quitar")}
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
        <form
          className="space-y-2 border-t border-line pt-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid || busy || !list) return;
            const rule = { name, query: criteria, topic: byTopic };
            void submit(
              editing
                ? { action: "edit", id: editing.id, revision: editing.revision, ...rule }
                : { action: "create", ...rule },
            );
          }}
        >
          <label className="block text-xs">
            {editing ? t("Editar espacio") : t("Nuevo espacio")}
            <input
              autoFocus
              data-ui="space-name"
              className={field}
              value={name}
              maxLength={64}
              placeholder={t("Nombre")}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="block text-xs">
            {t("Criterios de búsqueda")}
            <input
              data-ui="space-rule"
              className={field}
              value={criteria}
              maxLength={512}
              placeholder="in:Loja ext:pdf"
              onChange={(e) => setCriteria(e.target.value)}
            />
          </label>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={byTopic}
              onChange={(e) => setByTopic(e.target.checked)}
            />
            {t("Por tema")}
          </label>
          {!valid && criteria.trim() && name.trim() ? (
            <p role="status" className="text-xs text-muted">
              {byTopic
                ? t("Introduce un tema de 3 a 160 caracteres.")
                : t("Usa hasta 80 caracteres de texto, sin contar filtros.")}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-xs text-fg">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className={control}
              onClick={() => (editing ? form(null) : close())}
            >
              {editing ? t("Cancelar") : t("Cerrar")}
            </button>
            <button
              type="submit"
              disabled={!list || !valid || busy}
              className="rounded-md bg-accent px-3 py-2 text-xs text-accent-fg disabled:opacity-50"
            >
              {t("Guardar y abrir")}
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
