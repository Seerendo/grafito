import { create } from "zustand";
import { t } from "@/app/i18n";
import { toast } from "@/app/toast";
import { pasteItems } from "@/server/transfer.functions";
import { useVault } from "./store";
import { syncVault } from "./sync";

/**
 * Copy and paste of documents and folders of one's own vault: `keys` are doc:<id> and
 * port:<id>. The server makes the copies, files included, and the vault brings them.
 */
export const useVaultClipboard = create<{ keys: string[]; busy: boolean }>(() => ({
  keys: [],
  busy: false,
}));

/** What selection keys name. */
export function itemsOf(keys: readonly string[]) {
  const of = (prefix: string) =>
    keys.filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
  return { documents: of("doc:"), portfolios: of("port:") };
}

export function copyKeys(keys: readonly string[]): void {
  useVaultClipboard.setState({ keys: [...keys] });
  toast(keys.length === 1 ? t("Copiado.") : t("{n} elementos copiados.", { n: keys.length }));
}

export async function pasteInto(portfolioId: string | null): Promise<void> {
  const { keys, busy } = useVaultClipboard.getState();
  const { owner } = useVault.getState();
  if (busy || !keys.length || !owner) return;
  useVaultClipboard.setState({ busy: true });
  try {
    // The server copies what it has: first, what was just written here.
    await syncVault(owner);
    const result = await pasteItems({ data: { items: itemsOf(keys), to: portfolioId } });
    if (!result.ok) return toast(t(result.error), "danger");
    await syncVault(owner);
    toast(t("Pegado."));
  } catch {
    toast(t("No se pudo pegar."), "danger");
  } finally {
    useVaultClipboard.setState({ busy: false });
  }
}
