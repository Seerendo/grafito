import { useMemo } from "react";
import { t } from "@/app/i18n";
import { useVault } from "@/app/vault/store";
import { tallyFolder } from "@/domain/vault/tally";

/**
 * Folders and files directly inside and everything below, as a file manager shows them, to
 * check that an upload arrived complete.
 */
export function FolderCount({ rootId }: { rootId: string | null }) {
  const documents = useVault((state) => state.documents);
  const portfolios = useVault((state) => state.portfolios);
  const tally = useMemo(
    () => tallyFolder(portfolios, documents, rootId),
    [portfolios, documents, rootId],
  );
  const part = (count: { folders: number; files: number }) =>
    `${t(count.folders === 1 ? "{0} carpeta" : "{0} carpetas", { 0: count.folders })} · ${t(
      count.files === 1 ? "{0} archivo" : "{0} archivos",
      { 0: count.files },
    )}`;
  const nested = tally.total.folders !== tally.direct.folders;
  return (
    <p data-ui="folder-count" className="mt-1 text-xs text-faint tabular-nums">
      {part(tally.direct)}
      {nested ? ` · ${t("en total: {0}", { 0: part(tally.total) })}` : ""}
    </p>
  );
}
