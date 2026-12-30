import { Download, PenLine } from "lucide-react";
import { lazy, Suspense, useCallback, useContext, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { mayChangeFile } from "@/app/viewers";
import { reportViewer, useFileLinks, type FileLinks, type LinkState } from "@/app/files";
import { isOfficeFile, useOfficeEnabled, useOfficeReload } from "@/app/office";
import { printPicture, usePrinter } from "@/app/print";
import { useVault } from "@/app/vault/store";
import { syncVault } from "@/app/vault/sync";
import type { VaultFile } from "@/domain/vault/types";
import { Contained } from "@/components/ui/Failure";
import { OfficeEditor } from "./OfficeEditor";
import { PdfView } from "./PdfView";
import { PdfSignatures } from "./PdfSignatures";
import { DrawingView } from "./DrawingView";
import { isAppName } from "@/domain/vault/app";
import { isDrawingName } from "@/domain/vault/drawing";
import { isLatexName } from "@/domain/vault/latex";
import { isPicture } from "@/domain/vault/gallery";
import { EmlView } from "./EmlView";
import { FileToolsSlot } from "./file-tools";
import { PictureFrame } from "./PictureFrame";
import { useFolderPictures, type Pictures } from "./use-folder-pictures";
import { LatexView } from "./LatexView";
import { isTableName } from "@/domain/vault/table";
import { MediaPlayer } from "@/components/ui/MediaPlayer";
import { TableView } from "./TableView";
import { useCanLink } from "@/app/manual-links";
import { usePermissions } from "@/app/permissions";
import { isOn, usePlace } from "@/app/places";
import { usePluginEnabled } from "@/app/plugins";
import { mediaKind } from "@/domain/media";
import { PERMISSION } from "@/domain/permissions";
import type { SearchPlace } from "@/domain/search-text";
import type { TextAnchor } from "@/domain/vault/anchor";
import type { ManualLink } from "@/domain/vault/types";
import { getLocale, t } from "@/app/i18n";

const AppView = lazy(() => import("./AppView").then((module) => ({ default: module.AppView })));

type Kind = "image" | "pdf" | "drawing" | "latex" | "video" | "audio" | "email" | "other";

function kindOf(mime: string, name: string): Kind {
  if (isDrawingName(name)) return "drawing";
  if (isLatexName(name)) return "latex";
  if (isPicture(mime, name)) return "image";
  if (mime === "application/pdf" || /\.pdf$/i.test(name)) return "pdf";
  const media = mediaKind(mime, name);
  if (media) return media;
  if (mime === "message/rfc822" || /\.eml$/i.test(name)) return "email";
  return "other";
}

function formatSize(bytes: number | undefined): string {
  if (!bytes) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * File viewer uses signed links for owned files and supplied links for shares. Office files use
 * the enabled editor with own/shareId authorization. Owned PDFs support phrase links; all
 * signed-in PDF views support comments.
 */
export function FileView({
  title,
  file,
  docId,
  links,
  shareId,
  onOpenNote,
  canEdit = false,
  manual,
  pictures,
}: {
  title: string;
  file: VaultFile;
  docId: string;
  links?: FileLinks;
  shareId?: string;
  onOpenNote?: (id: string) => void;
  /** Whether the shared drawing is editable. */
  canEdit?: boolean;
  /** Shared PDF phrase links and optional link creation. */
  manual?: Omit<PdfLinking, "focus" | "onFocused" | "search" | "onSearched">;
  /** The other pictures of its shared folder; those of an owned one are in the vault. */
  pictures?: Pictures;
}) {
  const can = usePermissions();
  usePlace(shareId);
  const mayChange = mayChangeFile(file.name, shareId);
  // Table rows live on the server, not in the file object.
  if (isTableName(file.name)) {
    // Public links have no session; tables are available only inside Grafito.
    if (links && !shareId) {
      return (
        <p className="grid flex-1 place-items-center px-6 text-center text-sm text-muted">
          {t("Las tablas no se pueden ver por enlace público.")}
        </p>
      );
    }
    return (
      <TableView
        key={docId}
        docId={docId}
        title={title}
        shareId={links ? shareId : undefined}
        canEdit={mayChange && (links ? canEdit && Boolean(shareId) : can(PERMISSION.notesEdit))}
        canPrint={links ? Boolean(links.downloadUrl) : can(PERMISSION.filesDownload)}
        onOpenNote={onOpenNote}
      />
    );
  }
  if (isAppName(file.name)) {
    if (links && !shareId)
      return (
        <p className="grid flex-1 place-items-center px-6 text-center text-sm text-muted">
          {t(
            "Esta aplicación no se ve desde aquí. Quien la comparte puede publicarla con su propio enlace.",
          )}
        </p>
      );
    return (
      <Contained of={docId}>
        <Suspense
          fallback={
            <p className="grid flex-1 place-items-center px-6 text-sm text-muted">
              {t("Cargando…")}
            </p>
          }
        >
          <AppView
            key={docId}
            docId={docId}
            title={title}
            canPrint={links ? Boolean(links.downloadUrl) : can(PERMISSION.filesDownload)}
            shareId={links ? shareId : undefined}
            canEdit={mayChange && (links ? canEdit && Boolean(shareId) : can(PERMISSION.notesEdit))}
          />
        </Suspense>
      </Contained>
    );
  }
  return links ? (
    manual ? (
      <ManualFile
        title={title}
        file={file}
        docId={docId}
        fileLinks={links}
        shareId={shareId}
        canEdit={canEdit && mayChange}
        manual={manual}
        pictures={pictures}
      />
    ) : (
      <FileBody
        title={title}
        file={file}
        links={links}
        office={shareId ? { docId, shareId } : null}
        drawing={{ docId, shareId, canEdit: canEdit && mayChange && Boolean(shareId) }}
        pictures={pictures}
      />
    )
  ) : (
    <OwnFile title={title} file={file} docId={docId} onOpenNote={onOpenNote} />
  );
}

/** PDF viewer dependencies for phrase linking and target navigation. */
type PdfLinking = {
  links: ManualLink[];
  targetTitle: (id: string) => string | undefined;
  onLink?: (anchor: TextAnchor) => void;
  onOpen?: (id: string) => void;
  focus: TextAnchor | null;
  onFocused: () => void;
  /** Found from the search: the PDF opens its own search at it. */
  search: SearchPlace | null;
  onSearched: () => void;
};

/** The place the search opened this document at, and what forgets it. */
function useFoundPlace(docId: string): Pick<PdfLinking, "search" | "onSearched"> {
  const search = useVault((state) =>
    state.searchPlace?.docId === docId ? state.searchPlace : null,
  );
  const setSearchPlace = useVault((state) => state.setSearchPlace);
  const onSearched = useCallback(() => setSearchPlace(null), [setSearchPlace]);
  return { search, onSearched };
}

function OwnFile({
  title,
  file,
  docId,
  onOpenNote,
}: {
  title: string;
  file: VaultFile;
  docId: string;
  onOpenNote?: (id: string) => void;
}) {
  const own = useFileLinks(docId, file);
  const pictures = useFolderPictures(docId);
  const documents = useVault((state) => state.documents);
  const setDialog = useVault((state) => state.setDialog);
  const focus = useVault((state) =>
    state.focusAnchor?.docId === docId ? state.focusAnchor.anchor : null,
  );
  const setFocusAnchor = useVault((state) => state.setFocusAnchor);
  const found = useFoundPlace(docId);
  const can = usePermissions();
  const canLink = useCanLink();
  const linksOn = usePluginEnabled("vinculos") && isOn(PERMISSION.linksManage);
  const onFocused = useCallback(() => setFocusAnchor(null), [setFocusAnchor]);
  const pdf: PdfLinking = {
    links: (linksOn && documents.find((item) => item.id === docId)?.links) || [],
    targetTitle: (id) => documents.find((item) => item.id === id)?.title,
    onLink: canLink ? (anchor) => setDialog({ type: "link", sourceId: docId, anchor }) : undefined,
    onOpen: onOpenNote,
    focus,
    onFocused,
    ...found,
  };
  return (
    <FileBody
      title={title}
      file={file}
      links={own.links}
      status={own.status}
      onBroken={own.retry}
      office={{ docId }}
      pdf={pdf}
      drawing={{
        docId,
        canEdit: can(PERMISSION.notesEdit) && mayChangeFile(file.name),
        onOpenNote,
      }}
      pictures={pictures}
    />
  );
}

/** Shared/workspace PDFs support opening phrase links and creating them with permission. */
function ManualFile({
  title,
  file,
  docId,
  fileLinks,
  shareId,
  canEdit,
  manual,
  pictures,
}: {
  title: string;
  file: VaultFile;
  docId: string;
  fileLinks: FileLinks;
  shareId?: string;
  canEdit: boolean;
  manual: Omit<PdfLinking, "focus" | "onFocused" | "search" | "onSearched">;
  pictures?: Pictures;
}) {
  const focus = useVault((state) =>
    state.focusAnchor?.docId === docId ? state.focusAnchor.anchor : null,
  );
  const setFocusAnchor = useVault((state) => state.setFocusAnchor);
  const onFocused = useCallback(() => setFocusAnchor(null), [setFocusAnchor]);
  const found = useFoundPlace(docId);
  return (
    <FileBody
      title={title}
      file={file}
      links={fileLinks}
      office={shareId ? { docId, shareId } : null}
      pdf={{ ...manual, focus, onFocused, ...found }}
      drawing={{ docId, shareId, canEdit: canEdit && Boolean(shareId) }}
      pictures={pictures}
    />
  );
}

/** An expired link is asked for again this many times before the error is shown. */
const RETRIES = 4;

/** What the viewer says while an owned file has no link; see LinkState. */
const LINK_MESSAGE: Record<Exclude<LinkState["state"], "ready">, string> = {
  loading: "Cargando…",
  pending: "Este documento aún no está en el servidor; se abrirá en cuanto se sincronice.",
  missing: "El servidor no tiene este archivo. Puede que se haya eliminado en otra sesión.",
  forbidden: "Tu rol no puede abrir este archivo.",
  empty: "Este documento no tiene contenido guardado.",
  failed: "No se pudo pedir el archivo al servidor.",
};

function FileBody({
  title,
  file,
  links,
  status,
  onBroken,
  office,
  pdf,
  drawing,
  pictures,
}: {
  title: string;
  file: VaultFile;
  links: FileLinks | null;
  /** Why an owned file has no links yet. */
  status?: LinkState;
  onBroken?: () => void;
  office: { docId: string; shareId?: string } | null;
  pdf?: PdfLinking;
  drawing: { docId: string; shareId?: string; canEdit: boolean; onOpenNote?: (id: string) => void };
  pictures?: Pictures;
}) {
  const kind = kindOf(file.mime, file.name);
  const [failures, setFailures] = useState(0);
  const officeEnabled = useOfficeEnabled(office?.shareId);
  const signs = usePluginEnabled("firmas") && isOn(PERMISSION.signaturesUse, office?.shareId);
  const canOpen = Boolean(office) && officeEnabled && isOfficeFile(file.name);
  // Open selected Office documents directly in the editor. If closed within the editor, leave a reopen button.
  const [closed, setClosed] = useState(false);
  const editing = canOpen && !closed;
  const generation = useOfficeReload((state) =>
    office ? (state.generation[office.docId] ?? 0) : 0,
  );
  useEffect(() => setClosed(false), [office?.docId, generation]);
  // Editor saves update server files; pull them into the browser vault.
  const pull = () => {
    const owner = useVault.getState().owner;
    if (owner && !office?.shareId) void syncVault(owner);
  };
  // An image that fails asks for a fresh link (an expired one) a few times.
  const broken = () => {
    if (!onBroken || failures >= RETRIES) {
      if (failures === RETRIES) reportViewer("image", "load", 0);
      return;
    }
    setFailures((value) => value + 1);
    onBroken();
  };
  // The window goes from one picture to the next: each starts its own retries.
  useEffect(() => setFailures(0), [drawing.docId]);
  // Who may not take the file away does not print it either.
  const mayPrint = Boolean(links?.downloadUrl);
  const printAs = mayPrint ? drawing.docId : null;
  const picture = kind === "image" && links && mayPrint ? links.url : null;
  usePrinter(picture ? drawing.docId : "", picture ? () => printPicture(picture, title) : null);
  const slot = useContext(FileToolsSlot);
  const waiting = status && status.state !== "ready" ? status.state : "loading";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {slot
        ? createPortal(
            <>
              {file.size ? (
                <span title={file.name} className="px-1 text-xs text-faint compact:hidden">
                  {formatSize(file.size)}
                </span>
              ) : null}
              {canOpen && !editing ? (
                <button
                  type="button"
                  aria-label={t("Abrir en el editor")}
                  title={t("Abrir en el editor")}
                  onClick={() => setClosed(false)}
                  className="grid size-10 place-items-center rounded-md text-muted hover:text-fg"
                >
                  <PenLine className="size-4" />
                </button>
              ) : null}
              {links?.downloadUrl ? (
                <a
                  href={links.downloadUrl}
                  download={file.name}
                  aria-label={t("Descargar")}
                  title={t("Descargar")}
                  className="grid size-10 place-items-center rounded-md text-muted hover:text-fg"
                >
                  <Download className="size-4" />
                </a>
              ) : null}
            </>,
            slot,
          )
        : null}
      {editing && office ? (
        <OfficeEditor
          key={generation}
          docId={office.docId}
          shareId={office.shareId}
          lang={getLocale()}
          printAs={printAs}
          onSaved={pull}
          onClose={() => {
            pull();
            setClosed(true);
          }}
        />
      ) : (
        <PictureFrame
          docId={drawing.docId}
          pictures={kind === "image" ? pictures : undefined}
          flush={(kind === "pdf" || kind === "drawing") && Boolean(links)}
        >
          {!links ? (
            <p
              data-ui="file-status"
              data-state={waiting}
              className={`text-sm ${waiting === "loading" || waiting === "pending" ? "text-faint" : "text-danger"}`}
            >
              {t(LINK_MESSAGE[waiting])}
              {(waiting === "missing" || waiting === "failed") && onBroken ? (
                <button
                  type="button"
                  onClick={onBroken}
                  className="ml-3 inline-flex h-9 items-center rounded-md border border-line px-3 text-fg hover:bg-elevated"
                >
                  {t("Reintentar")}
                </button>
              ) : null}
            </p>
          ) : kind === "image" ? (
            <img
              key={links.url}
              src={links.url}
              alt={title}
              onError={broken}
              className="mx-auto max-h-full max-w-full rounded-md border border-line"
            />
          ) : kind === "latex" ? (
            <LatexView
              docId={drawing.docId}
              shareId={drawing.shareId}
              canEdit={drawing.canEdit}
              printAs={printAs}
              title={title}
              onSaved={pull}
            />
          ) : kind === "drawing" ? (
            <DrawingView
              // A restored version bumps the generation: remount to read the restored scene.
              key={generation}
              docId={drawing.docId}
              shareId={drawing.shareId}
              canEdit={drawing.canEdit}
              title={title}
              printAs={printAs}
              onSaved={pull}
              onOpenNote={drawing.onOpenNote}
            />
          ) : kind === "pdf" ? (
            office && signs ? (
              <PdfSignatures
                // A stamped signature makes a new version with a new link: keep the viewer, which
                // swaps the pages in place, instead of mounting a new one.
                key={office.docId}
                url={links.url}
                title={title}
                {...pdf}
                printAs={printAs}
                notes={{ docId: office.docId, shareId: office.shareId }}
              />
            ) : (
              <PdfView
                key={office ? office.docId : links.url}
                url={links.url}
                title={title}
                {...pdf}
                flush
                printAs={printAs}
                notes={office ? { docId: office.docId, shareId: office.shareId } : undefined}
              />
            )
          ) : kind === "video" || kind === "audio" ? (
            <MediaPlayer
              key={`${drawing.docId}:${file.key ?? ""}`}
              kind={kind}
              url={links.url}
              name={file.name}
              downloadUrl={links.downloadUrl}
              onRenew={onBroken}
              onFail={() => reportViewer("media", "load", 0)}
              className={kind === "video" ? "mx-auto max-h-[70vh] max-w-full rounded-md" : "w-full"}
            />
          ) : kind === "email" ? (
            <EmlView key={links.url} url={links.url} title={title} printAs={printAs} />
          ) : (
            <p className="text-sm text-faint">{file.name}</p>
          )}
        </PictureFrame>
      )}
    </div>
  );
}
