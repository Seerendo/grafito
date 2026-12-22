import { User } from "lucide-react";
import { useState } from "react";
import { t } from "@/app/i18n";
import { usePeople } from "@/app/people";
import { toast } from "@/app/toast";
import { itemsOf } from "@/app/vault/clipboard";
import { useVault } from "@/app/vault/store";
import { syncVault } from "@/app/vault/sync";
import { Modal } from "@/components/ui/Modal";
import { SearchField } from "@/components/ui/SearchField";
import { shareUsers } from "@/server/share.functions";
import { transferVault } from "@/server/transfer.functions";

/** Give documents and folders (doc:<id>, port:<id>) to another person. */
export function TransferDialog({ keys, onClose }: { keys: string[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const people = usePeople(
    (text, keep) => shareUsers({ data: { query: text, keep } }),
    query,
    new Set(chosen ? [chosen.id] : []),
  );
  const items = itemsOf(keys);
  const name = useVault((state) => {
    if (keys.length !== 1) return "";
    return items.documents.length
      ? (state.documents.find((item) => item.id === items.documents[0])?.title ?? "")
      : (state.portfolios.find((item) => item.id === items.portfolios[0])?.name ?? "");
  });
  const send = async () => {
    const { owner } = useVault.getState();
    if (!chosen || !owner) return;
    setBusy(true);
    setError("");
    try {
      // The server gives what it has: first, what was just written here.
      await syncVault(owner);
      const result = await transferVault({ data: { items, userId: chosen.id } });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onClose();
      toast(t("Transferido a {0}.", { 0: chosen.name }));
      await syncVault(owner);
    } catch {
      setError("No se pudo transferir.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={
        name
          ? t("Transferir «{0}»", { 0: name })
          : t("Transferir {n} elementos", { n: keys.length })
      }
      onClose={onClose}
    >
      <p className="mb-3 text-sm text-muted">
        {t(
          "Pasa a ser de la persona que elijas: sale de tu Carpeta Personal y aparece en la suya, con su historial y sus comentarios. Quien ya lo tenía compartido lo conserva; tú dejas de verlo.",
        )}
      </p>
      <SearchField value={query} onChange={setQuery} placeholder={t("Buscar usuario")} />
      <ul
        role="radiogroup"
        aria-label={t("Usuarios")}
        className="mt-2 max-h-56 overflow-y-auto rounded-md border border-line"
      >
        {people === null ? (
          <li className="px-3 py-3 text-sm text-muted">{t("Cargando…")}</li>
        ) : null}
        {people?.length === 0 ? (
          <li className="px-3 py-3 text-sm text-muted">{t("Ningún usuario coincide.")}</li>
        ) : null}
        {people?.map((person) => (
          <li key={person.id}>
            <label className="flex min-h-10 w-full items-center gap-2 px-3 text-sm hover:bg-elevated">
              <input
                type="radio"
                name="transfer-to"
                checked={chosen?.id === person.id}
                onChange={() => setChosen(person)}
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
      {error ? <p className="mt-3 text-sm text-danger">{t(error)}</p> : null}
      <div className="mt-4 flex justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          className="h-11 rounded-md px-3 text-sm text-muted hover:bg-elevated hover:text-fg"
        >
          {t("Cancelar")}
        </button>
        <button
          type="button"
          disabled={busy || !chosen}
          onClick={() => void send()}
          className="h-11 rounded-md bg-accent px-4 text-sm font-medium text-accent-fg disabled:opacity-60"
        >
          {busy ? t("Transfiriendo…") : t("Transferir")}
        </button>
      </div>
    </Modal>
  );
}
