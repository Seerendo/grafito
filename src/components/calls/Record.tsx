import { useEffect, useMemo, useState } from "react";
import { did } from "@/app/calls/session";
import { intl, t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import type { Call } from "@/domain/calls";
import { callPlaces, callRecord } from "@/server/calls.functions";
import type { PickerFolder, PickerPlace } from "@/server/vault-choices";
import { PLAIN, PRIMARY } from "./Lobby";

/** The folders of a place in the order of a tree, each with how deep it is. */
function treeOf(folders: PickerFolder[]): { folder: PickerFolder; depth: number }[] {
  const known = new Set(folders.map((item) => item.id));
  const inside = new Map<string | null, PickerFolder[]>();
  for (const item of folders) {
    const parent = item.parentId !== null && known.has(item.parentId) ? item.parentId : null;
    inside.set(parent, [...(inside.get(parent) ?? []), item]);
  }
  const out: { folder: PickerFolder; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const folder of (inside.get(parent) ?? []).sort((a, b) =>
      a.name.localeCompare(b.name, intl()),
    )) {
      out.push({ folder, depth });
      walk(folder.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** Where the recording is kept: one's own vault or a workspace. */
export function RecordDialog({ call, onClose }: { call: Call; onClose: () => void }) {
  const [found, setFound] = useState<{ places: PickerPlace[]; folders: PickerFolder[] } | null>(
    null,
  );
  const [error, setError] = useState("");
  const [place, setPlace] = useState("");
  const [folder, setFolder] = useState("");
  const [title, setTitle] = useState(
    () =>
      `${call.name} ${new Date().toLocaleString("sv", { dateStyle: "short", timeStyle: "short" }).replace(":", ".")}`,
  );
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void callPlaces()
      .catch(() => null)
      .then((answer) =>
        answer?.ok ? setFound(answer) : setError(answer?.error ?? "No se pudo completar."),
      );
  }, []);
  const tree = useMemo(
    () => treeOf(found?.folders.filter((item) => (item.shareId ?? "") === place) ?? []),
    [found, place],
  );
  // What is shared starts in its own folder: only one's own vault has a place outside of them.
  const chosen = folder || (place ? (tree[0]?.folder.id ?? "") : "");
  return (
    <Modal title={t("Grabar la videollamada")} onClose={onClose}>
      <form
        data-ui="call-record"
        className="grid gap-4 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          void did(
            callRecord({
              data: {
                callId: call.id,
                shareId: place || null,
                portfolioId: chosen || null,
                title: title.trim(),
              },
            }),
          ).then((ok) => (ok ? onClose() : setBusy(false)));
        }}
      >
        <p className="text-muted">
          {t(
            "Se graba el sonido de todos y la imagen de quien habla o de la pantalla compartida. Todas las personas verán que se está grabando.",
          )}
        </p>
        <label className="grid gap-1">
          <span className="text-muted">{t("Nombre")}</span>
          <input
            value={title}
            maxLength={150}
            onChange={(event) => setTitle(event.target.value)}
            className="h-11 rounded-md border border-line bg-inset px-3 text-fg"
          />
        </label>
        {found ? (
          <>
            <label className="grid gap-1">
              <span className="text-muted">{t("Guardar en")}</span>
              <Select
                label={t("Guardar en")}
                value={place}
                onChange={(next) => {
                  setPlace(next);
                  setFolder("");
                }}
              >
                {found.places.map((item) => (
                  <option key={item.shareId ?? ""} value={item.shareId ?? ""}>
                    {t(item.label)}
                  </option>
                ))}
              </Select>
            </label>
            {tree.length ? (
              <label className="grid gap-1">
                <span className="text-muted">{t("Carpeta")}</span>
                <Select label={t("Carpeta")} value={chosen} onChange={setFolder}>
                  {place ? null : <option value="">{t("Ninguna")}</option>}
                  {tree.map(({ folder: item, depth }) => (
                    <option key={item.id} value={item.id}>
                      {"\u00a0\u00a0".repeat(depth) + item.name}
                    </option>
                  ))}
                </Select>
              </label>
            ) : null}
          </>
        ) : (
          <p className={error ? "text-danger" : "text-faint"}>{t(error || "Cargando…")}</p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={PLAIN}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={busy || !found || !title.trim()} className={PRIMARY}>
            {t("Empezar a grabar")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
