import { CopyCheck, FolderInput } from "lucide-react";
import { useMemo, useState } from "react";
import { t } from "@/app/i18n";
import { usePermissions } from "@/app/permissions";
import { useVault } from "@/app/vault/store";
import { PERMISSION } from "@/domain/permissions";
import { trailTo } from "@/domain/vault/desktop";
import type { Document } from "@/domain/vault/types";
import { findCopies, recommendFolder } from "@/server/organize.functions";
import type { Copies, Suggestion } from "@/server/index/organize";

type Answer =
  | { kind: "loading" | "failed" }
  | { kind: "copies"; value: Copies | null }
  | { kind: "folder"; value: Suggestion | null };

const action =
  "inline-flex min-h-9 items-center justify-center gap-1 rounded-md border border-line px-2 text-xs hover:bg-elevated disabled:opacity-50";

/** Personal details only. Analysis is read-only. An explicit move uses the normal conflict dialog. */
export function Organize({ item, onOpen }: { item: Document; onOpen: (id: string) => void }) {
  const can = usePermissions();
  const documents = useVault((state) => state.documents);
  const portfolios = useVault((state) => state.portfolios);
  const owner = useVault((state) => state.owner);
  const snapshot = useMemo(
    () => ({ owner, documents, portfolios }),
    [owner, documents, portfolios],
  );
  const [last, setLast] = useState<{ snapshot: typeof snapshot; answer: Answer } | null>(null);
  const answer = last?.snapshot === snapshot ? last.answer : null;
  const busy = answer?.kind === "loading";
  const mayMove = can(PERMISSION.portfoliosManage) && can(PERMISSION.discoveryUse);
  const mayCompare = item.kind === "file" && can(PERMISSION.filesDownload);
  if (!mayMove && !mayCompare) return null;
  const path = (id: string | null) =>
    [t("Carpeta Personal"), ...trailTo(portfolios, id).map((folder) => folder.name)].join(" / ");
  const data = { source: item.id };
  const show = (answer: Answer) => setLast({ snapshot, answer });
  const run = async (kind: "folder" | "copies", confirm?: string) => {
    show({ kind: "loading" });
    try {
      if (kind === "copies") {
        show({ kind, value: await findCopies({ data }) });
        return;
      }
      const suggestion = await recommendFolder({ data });
      if (confirm && suggestion?.folder === confirm) {
        const current = useVault.getState();
        if (
          current.owner === owner &&
          current.documents === documents &&
          current.portfolios === portfolios
        ) {
          current.moveDocument(item.id, confirm);
          setLast(null);
          return;
        }
      }
      show({ kind, value: suggestion });
    } catch {
      show({ kind: "failed" });
    }
  };
  const proposal = mayMove && answer?.kind === "folder" ? answer.value : null;
  const folder = proposal && portfolios.find((p) => p.id === proposal.folder);
  const copies = mayCompare && answer?.kind === "copies" ? answer.value : null;
  const group =
    copies?.state === "ok" ? documents.filter((doc) => copies.ids.includes(doc.id)) : [];
  return (
    <section className="mt-3 space-y-2 text-xs" data-ui="organize">
      <div className="flex flex-wrap gap-2">
        {mayMove ? (
          <button
            type="button"
            data-ui="suggest-folder"
            disabled={busy}
            className={action}
            onClick={() => void run("folder")}
          >
            <FolderInput className="size-3.5" />
            {t("Sugerir carpeta")}
          </button>
        ) : null}
        {mayCompare ? (
          <button
            type="button"
            data-ui="find-copies"
            disabled={busy}
            className={action}
            onClick={() => void run("copies")}
          >
            <CopyCheck className="size-3.5" />
            {t("Buscar copias")}
          </button>
        ) : null}
      </div>
      <div aria-live="polite" className="space-y-2 text-muted [overflow-wrap:anywhere]">
        {busy ? t("Comparando contenidos…") : null}
        {answer?.kind === "failed" ? t("No se pudo completar.") : null}
        {answer?.kind === "folder" && mayMove ? (
          proposal && folder ? (
            <>
              <p className="font-medium text-fg">{path(folder.id)}</p>
              <p>
                {t("Según archivos similares como {0}.", {
                  0: documents
                    .filter((doc) => proposal.examples.includes(doc.id))
                    .slice(0, 2)
                    .map((doc) => doc.title)
                    .join(", "),
                })}
              </p>
              <button
                type="button"
                className={action + " text-accent"}
                data-ui="confirm-folder"
                onClick={() => void run("folder", folder.id)}
              >
                {t("Mover a esta carpeta")}
              </button>
            </>
          ) : (
            t("Sin sugerencia. Se necesitan al menos dos ejemplos indexados en una misma carpeta.")
          )
        ) : null}
        {answer?.kind === "copies" && mayCompare ? (
          copies?.state === "large" ? (
            t("Se comparan archivos de hasta 32 MiB.")
          ) : copies?.state !== "ok" ? (
            t("No se pudo comparar este archivo.")
          ) : (
            <>
              <p>
                {group.length
                  ? t("Copias exactas · {0}", { 0: String(group.length) })
                  : t("No se hallaron copias entre los archivos comparados.")}
              </p>
              {copies.partial ? (
                <p>{t("Comparación parcial. Quedaron archivos sin comprobar.")}</p>
              ) : null}
              {group.map((doc) => (
                <button
                  key={doc.id}
                  type="button"
                  className="block w-full rounded-md p-1.5 text-left hover:bg-elevated"
                  data-ui="exact-copy"
                  onClick={() => onOpen(doc.id)}
                >
                  <span className="block truncate font-medium text-accent">{doc.title}</span>
                  <span>{path(doc.portfolioId)}</span>
                </button>
              ))}
            </>
          )
        ) : null}
      </div>
    </section>
  );
}
