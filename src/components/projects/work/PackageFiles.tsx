import { Download, Loader2, Paperclip, Upload, X } from "lucide-react";
import { useRef, useState, type DragEvent } from "react";
import { uploadVaultFile, useUploads } from "@/app/files";
import { t } from "@/app/i18n";
import { PLAIN, showTime } from "@/app/projects/look";
import { tried, useSecretCheck } from "@/app/projects/work";
import { Sure } from "@/components/chat/Sure";
import { isSmallText } from "@/domain/projects/secrets";
import { formatBytes } from "@/domain/space";
import { uuid } from "@/lib/uuid";
import { packageFileRemove } from "@/server/packages.functions";
import type { PackageFile } from "@/server/projects/files";
import type { ReadPackage } from "@/server/projects/package-parts";
import { Section } from "./PackageParts";

/** A picture is shown small; a bigger one, or an SVG, only by its name. */
const PICTURE = /^image\/(?!svg)/i;
const MAX_PICTURE = 8 * 1024 * 1024;
const ICON_BUTTON =
  "grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg";

type Going = { key: string; name: string; size: number; stop: AbortController; error: string };

/** Files put in the package: screenshots, logs, proofs. Whoever sees the package opens them. */
export function PackageFiles({
  pkg,
  me,
  pass,
  onChange,
}: {
  pkg: ReadPackage;
  me: string;
  /** Opens the files of the packages this person sees (`packageState`). */
  pass: string;
  onChange: () => void;
}) {
  const [going, setGoing] = useState<Going[]>([]);
  const [evidence, setEvidence] = useState(false);
  const [over, setOver] = useState(false);
  const [removing, setRemoving] = useState<PackageFile | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const uploads = useUploads((state) => state.uploads);
  const secret = useSecretCheck();
  const set = (key: string, change: Partial<Going> | null) =>
    setGoing((all) =>
      change
        ? all.map((one) => (one.key === key ? { ...one, ...change } : one))
        : all.filter((one) => one.key !== key),
    );

  const send = async (files: readonly File[]) => {
    for (const file of files) {
      const text = isSmallText(file) ? await file.text().catch(() => "") : "";
      if (text && !(await secret.check([text], "upload"))) continue;
      const key = uuid();
      const stop = new AbortController();
      setGoing((all) => [...all, { key, name: file.name, size: file.size, stop, error: "" }]);
      void uploadVaultFile(
        file,
        {},
        { signal: stop.signal, work: { packageId: pkg.id, evidence } },
      ).then(
        () => {
          set(key, null);
          onChange();
        },
        (error: unknown) => {
          if (!stop.signal.aborted)
            set(key, { error: error instanceof Error ? error.message : t("No se pudo subir.") });
        },
      );
    }
  };
  const drop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    if (pkg.may.change) void send([...event.dataTransfer.files]);
  };
  const link = (file: PackageFile) =>
    `/api/projects/files/${encodeURIComponent(file.id)}?t=${encodeURIComponent(pass)}`;
  /** How much of one has gone up, from what the uploads tell (by name and size). */
  const sentOf = (one: Going) => {
    const upload = uploads.find((item) => item.name === one.name && item.total === one.size);
    return upload?.total ? upload.sent / upload.total : 0;
  };

  return (
    <Section title={t("Archivos")}>
      <div data-ui="work-files" className="grid gap-3">
        {pkg.files.length ? (
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
            {pkg.files.map((file) => (
              <li key={file.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                {PICTURE.test(file.mime) && file.size <= MAX_PICTURE && pass ? (
                  <a
                    href={link(file)}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={t("Abrir {0}", { 0: file.name })}
                    className="block size-12 shrink-0 overflow-hidden rounded-md bg-inset"
                  >
                    <img
                      src={link(file)}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      className="size-full object-cover"
                    />
                  </a>
                ) : (
                  <Paperclip aria-hidden="true" className="size-4 shrink-0 text-muted" />
                )}
                <span className="grid min-w-40 flex-1 gap-0.5 text-sm">
                  <a
                    href={link(file)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex min-h-11 items-center [overflow-wrap:anywhere] hover:underline"
                  >
                    {file.name}
                  </a>
                  <span className="text-xs text-muted">
                    {t("{0} · {1} · {2}", {
                      0: formatBytes(file.size),
                      1: file.uploaderName || t("Alguien"),
                      2: showTime(file.at),
                    })}
                  </span>
                </span>
                {file.evidence ? (
                  <span className="rounded-full bg-elevated px-3 py-1 text-xs">
                    {t("Evidencia")}
                  </span>
                ) : null}
                <a
                  href={`${link(file)}&download`}
                  download={file.name}
                  aria-label={t("Descargar {0}", { 0: file.name })}
                  title={t("Descargar")}
                  className={ICON_BUTTON}
                >
                  <Download className="size-4" />
                </a>
                {pkg.may.change && (file.uploaderId === me || pkg.may.manage) ? (
                  <button
                    type="button"
                    onClick={() => setRemoving(file)}
                    aria-label={t("Quitar {0}", { 0: file.name })}
                    title={t("Quitar")}
                    className={`${ICON_BUTTON} hover:text-danger`}
                  >
                    <X className="size-4" />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : going.length ? null : (
          <p className="text-sm text-muted">{t("Ninguno.")}</p>
        )}
        {going.length ? (
          <ul aria-live="polite" className="grid gap-2">
            {going.map((one) => (
              <li
                key={one.key}
                className={`relative flex items-center gap-2 overflow-hidden rounded-md border bg-inset py-1 pr-1 pl-3 text-sm ${one.error ? "border-danger/60" : "border-line"}`}
              >
                {one.error ? (
                  <Paperclip aria-hidden="true" className="size-4 shrink-0 text-faint" />
                ) : (
                  <Loader2 aria-hidden="true" className="size-4 shrink-0 animate-spin text-faint" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{one.name}</span>
                  {one.error ? (
                    <span role="alert" className="block text-xs text-danger">
                      {t(one.error)}
                    </span>
                  ) : null}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    one.stop.abort();
                    set(one.key, null);
                  }}
                  aria-label={
                    one.error
                      ? t("Quitar {0}", { 0: one.name })
                      : t("Cancelar la subida de {0}", { 0: one.name })
                  }
                  title={one.error ? t("Quitar") : t("Cancelar")}
                  className={ICON_BUTTON}
                >
                  <X className="size-4" />
                </button>
                {one.error ? null : (
                  <span
                    role="progressbar"
                    aria-label={t("Subiendo {0}", { 0: one.name })}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(sentOf(one) * 100)}
                    className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-accent"
                    style={{ transform: `scaleX(${sentOf(one)})` }}
                  />
                )}
              </li>
            ))}
          </ul>
        ) : null}
        {pkg.may.change ? (
          <div
            role="group"
            aria-label={t("Subir archivos al paquete")}
            tabIndex={0}
            onPaste={(event) => {
              const files = [...event.clipboardData.files];
              if (!files.length) return;
              event.preventDefault();
              void send(files);
            }}
            onDragOver={(event) => {
              event.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={drop}
            className={`grid gap-3 rounded-xl border border-dashed p-3 text-sm ${over ? "border-accent bg-accent/10" : "border-line"}`}
          >
            <p className="text-muted">
              {t(
                "Suelta aquí los archivos. Para pegar una captura, elige este recuadro y pulsa Ctrl+V.",
              )}
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" onClick={() => picker.current?.click()} className={PLAIN}>
                <Upload className="size-4" />
                {t("Subir archivos")}
              </button>
              <label className="flex min-h-11 items-center gap-2">
                <input
                  type="checkbox"
                  checked={evidence}
                  onChange={(event) => setEvidence(event.target.checked)}
                  className="size-5 accent-[var(--color-accent)]"
                />
                {t("Es una evidencia")}
              </label>
            </div>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                void send([...(event.target.files ?? [])]);
                event.target.value = "";
              }}
            />
          </div>
        ) : null}
      </div>
      {secret.element}
      {removing ? (
        <Sure
          title={t("Quitar {0}", { 0: removing.name })}
          text={t("Deja de estar en el paquete y se borra.")}
          action={t("Quitar")}
          onClose={() => setRemoving(null)}
          onYes={async () => {
            const data = { id: pkg.id, partId: removing.id };
            if (await tried(packageFileRemove({ data }))) onChange();
            setRemoving(null);
          }}
        />
      ) : null}
    </Section>
  );
}
