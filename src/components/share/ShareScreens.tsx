import { Link } from "@tanstack/react-router";
import { FileText, FolderOpen } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Mark } from "@/components/brand/Mark";
import { AppFrame } from "@/components/chrome/AppFrame";
import { sharedWithMe } from "@/server/share.functions";
import { fetchPublicTree, fetchSharedTree } from "@/app/shared-open";
import { useOutside } from "@/app/outside";
import { useSharedView } from "@/app/shared-view";
import type { SharedTree } from "@/server/share";
import { OrgSharesSection } from "./OrgShares";
import { SharesByInstance } from "./RemoteShares";
import { SharedViewer } from "./SharedViewer";
import { NotePdfHost } from "@/components/vault/NotePdf";
import { PrintNotice } from "@/components/vault/PrintButton";
import { t } from "@/app/i18n";

type Inbox = Awaited<ReturnType<typeof sharedWithMe>>;

/** /shared lists items shared with the current user. */
export function SharedWithMeScreen() {
  const [items, setItems] = useState<Inbox | null>(null);
  const [error, setError] = useState("");
  const outside = useOutside();

  useEffect(() => {
    void sharedWithMe()
      .then(setItems)
      .catch(() => setError(t("No se pudo leer lo compartido.")));
  }, []);

  return (
    <AppFrame>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-2xl px-4 py-8">
          <h1 className="font-serif text-3xl tracking-tight">{t("Compartidos conmigo")}</h1>
          <div className="mt-6">
            <SharesByInstance {...outside} none={items?.length === 0}>
              <div>
                {error ? <p className="text-sm text-danger">{t(error)}</p> : null}
                {!items && !error ? <p className="text-sm text-muted">{t("Cargando…")}</p> : null}
                {items && items.length === 0 && outside.places ? (
                  <p className="text-sm text-muted">
                    {t("Nadie ha compartido nada contigo todavía.")}
                  </p>
                ) : null}
                {items && items.length > 0 ? (
                  <ul className="overflow-hidden rounded-lg border border-line bg-surface">
                    {items.map((item) => {
                      const Icon = item.kind === "portfolio" ? FolderOpen : FileText;
                      return (
                        <li key={item.id} className="border-b border-line last:border-b-0">
                          <Link
                            to="/shared/$shareId"
                            params={{ shareId: item.id }}
                            className="flex min-h-14 items-center gap-3 px-4 py-3 hover:bg-elevated"
                          >
                            <Icon className="size-4 shrink-0 text-faint" />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm">
                                {item.title || t("Sin título")}
                              </span>
                              <span className="block text-xs text-muted">
                                {item.kind === "portfolio" ? t("Portafolio") : t("Nota")}{" "}
                                {t("· de")} {item.ownerName}
                              </span>
                            </span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
                <OrgSharesSection />
              </div>
            </SharesByInstance>
          </div>
        </div>
      </div>
    </AppFrame>
  );
}

/** /shared/$shareId displays a shared item. */
export function SharedItemScreen({ shareId, docId }: { shareId: string; docId?: string }) {
  const [tree, setTree] = useTree(() => fetchSharedTree(shareId), shareId);
  // Tables read here what their links and relations point to.
  useEffect(() => {
    if (tree && typeof tree === "object") useSharedView.setState({ tree });
    return () => useSharedView.setState({ tree: null });
  }, [tree]);
  return (
    <AppFrame>
      <TreeState
        tree={tree}
        docId={docId}
        missing={t("No existe o ya no está compartido contigo.")}
        onChange={setTree}
      />
    </AppFrame>
  );
}

/** /p/$token is a public view without a session. */
export function PublicShareScreen({ token }: { token: string }) {
  const [tree] = useTree(() => fetchPublicTree(token), token);
  const title = tree && tree !== "loading" && tree !== "error" ? tree.share.title : "";
  useEffect(() => {
    if (title) document.title = t("{0} · Grafito", { 0: title });
  }, [title]);
  return (
    <div data-ui="shell" className="flex h-dvh flex-col overflow-hidden bg-bg text-fg">
      <header
        data-ui="topbar"
        className="flex h-14 shrink-0 items-center gap-2 border-b border-line bg-surface px-3"
      >
        <span className="flex items-center gap-0.5">
          <Mark />
          <span className="select-none font-semibold tracking-tight">{t("Grafito")}</span>
        </span>
        {title ? <span className="min-w-0 truncate text-sm text-muted">· {title}</span> : null}
        <Link
          to="/"
          className="ml-auto text-sm text-muted underline-offset-4 hover:text-fg hover:underline"
        >
          {t("Entrar")}
        </Link>
      </header>
      <TreeState tree={tree} missing={t("Este enlace no existe o dejó de ser público.")} />
    </div>
  );
}

type TreeLoad = SharedTree | null | "loading" | "error";

function useTree(
  load: () => Promise<SharedTree | null>,
  key: string,
): [TreeLoad, (tree: SharedTree) => void] {
  const [tree, setTree] = useState<TreeLoad>("loading");
  useEffect(() => {
    let cancelled = false;
    setTree("loading");
    void load()
      .then((next) => {
        if (!cancelled) setTree(next);
      })
      .catch(() => {
        if (!cancelled) setTree("error");
      });
    return () => {
      cancelled = true;
    };
    // load changes every render; the key identifies the item to open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return [tree, setTree];
}

function TreeState({
  tree,
  docId,
  missing,
  onChange,
}: {
  tree: TreeLoad;
  docId?: string;
  missing: string;
  /** With a session: what the person may edit here is edited here. */
  onChange?: (tree: SharedTree) => void;
}) {
  if (tree === "loading") return <Centered>{t("Cargando…")}</Centered>;
  if (tree === "error") return <Centered>{t("No se pudo abrir.")}</Centered>;
  if (!tree) return <Centered>{missing}</Centered>;
  return (
    <>
      <SharedViewer tree={tree} startId={docId} onChange={onChange} />
      <NotePdfHost />
      <PrintNotice />
    </>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <p className="grid flex-1 place-items-center px-6 text-center text-sm text-muted">{children}</p>
  );
}
