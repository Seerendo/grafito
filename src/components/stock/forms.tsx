import { useState, type FormEvent } from "react";
import { t } from "@/app/i18n";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { TextField } from "@/components/ui/TextField";
import {
  MOVE_KINDS,
  MOVE_NAMES,
  readQuantity,
  type MoveKind,
  type StockItem,
  type StockPlace,
} from "@/domain/stock";
import { uuid } from "@/lib/uuid";
import { recordStockMove, saveStockItem, saveStockPlace } from "@/server/stock.functions";
import { Actions, Field, Problem } from "./parts";
import { amount } from "./text";

type Answer = { ok: true } | { ok: false; error: string };

/** Sends a form once, says what went wrong, and closes it when it is saved. */
function useSending(onSaved: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const send = async (event: FormEvent, run: () => Promise<Answer>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const answer = await run();
      if (answer.ok) onSaved();
      else setError(t(answer.error));
    } catch {
      setError(t("No se pudo guardar."));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, send };
}

type Props = { onClose: () => void; onSaved: () => void };

export function PlaceForm({
  orgId,
  place,
  onClose,
  onSaved,
}: Props & { orgId: string; place?: StockPlace }) {
  const [name, setName] = useState(place?.name ?? "");
  const [archived, setArchived] = useState(place?.archived ?? false);
  const { busy, error, send } = useSending(onSaved);
  return (
    <Modal title={place ? t("Editar almacén") : t("Nuevo almacén")} onClose={onClose} keepOpen>
      <form
        className="space-y-3"
        onSubmit={(event) =>
          void send(event, () =>
            saveStockPlace({ data: { ...(place ? { id: place.id } : {}), orgId, name, archived } }),
          )
        }
      >
        <TextField
          label={t("Nombre")}
          value={name}
          onChange={setName}
          autoComplete="off"
          autoFocus
        />
        {place ? (
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input
              type="checkbox"
              checked={archived}
              onChange={(event) => setArchived(event.target.checked)}
            />
            {t("Archivado")}
          </label>
        ) : null}
        <Problem>{error}</Problem>
        <Actions busy={busy} onCancel={onClose} save={t("Guardar")} cancel={t("Cancelar")} />
      </form>
    </Modal>
  );
}

export function ItemForm({
  orgId,
  item,
  onClose,
  onSaved,
}: Props & { orgId: string; item?: StockItem }) {
  const [code, setCode] = useState(item?.code ?? "");
  const [name, setName] = useState(item?.name ?? "");
  const [unit, setUnit] = useState(item?.unit ?? "");
  const [minimum, setMinimum] = useState(item?.minimum == null ? "" : String(item.minimum));
  const [archived, setArchived] = useState(item?.archived ?? false);
  const { busy, error, setError, send } = useSending(onSaved);
  return (
    <Modal title={item ? t("Editar artículo") : t("Nuevo artículo")} onClose={onClose} keepOpen>
      <form
        className="space-y-3"
        onSubmit={(event) => {
          if (minimum.trim() && readQuantity(minimum) === null) {
            event.preventDefault();
            setError(t("Escribe una cantidad, con tres decimales como mucho."));
            return;
          }
          void send(event, () =>
            saveStockItem({
              data: {
                ...(item ? { id: item.id, version: item.version } : {}),
                orgId,
                code,
                name,
                unit,
                minimum: minimum.trim() ? minimum : null,
                archived,
              },
            }),
          );
        }}
      >
        <TextField
          label={t("Código")}
          value={code}
          onChange={setCode}
          autoComplete="off"
          autoFocus
        />
        <TextField label={t("Nombre")} value={name} onChange={setName} autoComplete="off" />
        <TextField
          label={t("Unidad")}
          value={unit}
          onChange={setUnit}
          autoComplete="off"
          optional
        />
        <TextField
          label={t("Mínimo")}
          value={minimum}
          onChange={setMinimum}
          autoComplete="off"
          optional
        />
        {item ? (
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input
              type="checkbox"
              checked={archived}
              onChange={(event) => setArchived(event.target.checked)}
            />
            {t("Archivado")}
          </label>
        ) : null}
        <Problem>{error}</Problem>
        <Actions busy={busy} onCancel={onClose} save={t("Guardar")} cancel={t("Cancelar")} />
      </form>
    </Modal>
  );
}

export function MoveForm({
  item,
  places,
  onClose,
  onSaved,
}: Props & { item: StockItem; places: StockPlace[] }) {
  // The same one if it is sent again: it is written once.
  const [id] = useState(() => uuid());
  const inUse = places.filter((place) => !place.archived);
  const held = (placeId: string) =>
    item.levels.find((level) => level.placeId === placeId)?.quantity ?? 0;
  const [kind, setKind] = useState<MoveKind>("in");
  const [from, setFrom] = useState(item.levels[0]?.placeId ?? inUse[0]?.id ?? "");
  const [to, setTo] = useState(
    () => inUse.find((place) => place.id !== item.levels[0]?.placeId)?.id ?? inUse[0]?.id ?? "",
  );
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const { busy, error, setError, send } = useSending(onSaved);
  const pick = (label: string, value: string, change: (value: string) => void) => (
    <Field label={label}>
      <Select value={value} onChange={change} label={label}>
        {inUse.map((place) => (
          <option key={place.id} value={place.id}>
            {place.name} · {amount(held(place.id), item.unit)}
          </option>
        ))}
      </Select>
    </Field>
  );
  return (
    <Modal title={item.name} onClose={onClose} keepOpen>
      <form
        className="space-y-3"
        onSubmit={(event) => {
          if (readQuantity(quantity) === null) {
            event.preventDefault();
            setError(t("Escribe una cantidad, con tres decimales como mucho."));
            return;
          }
          void send(event, () =>
            recordStockMove({
              data: {
                id,
                itemId: item.id,
                kind,
                ...(kind === "out" || kind === "transfer" ? { fromId: from } : {}),
                ...(kind === "out" ? {} : { toId: to }),
                quantity,
                reason,
              },
            }),
          );
        }}
      >
        <Field label={t("Movimiento")}>
          <Select
            value={kind}
            onChange={(value) => setKind(value as MoveKind)}
            label={t("Movimiento")}
          >
            {MOVE_KINDS.map((one) => (
              <option key={one} value={one}>
                {t(MOVE_NAMES[one])}
              </option>
            ))}
          </Select>
        </Field>
        {kind === "out" || kind === "transfer" ? pick(t("Desde"), from, setFrom) : null}
        {kind === "out" ? null : pick(kind === "count" ? t("Almacén") : t("Hasta"), to, setTo)}
        <TextField
          label={kind === "count" ? t("Cantidad contada") : t("Cantidad")}
          value={quantity}
          onChange={setQuantity}
          autoComplete="off"
          autoFocus
        />
        <TextField
          label={t("Motivo")}
          value={reason}
          onChange={setReason}
          autoComplete="off"
          optional
        />
        <Problem>{error}</Problem>
        <Actions busy={busy} onCancel={onClose} save={t("Registrar")} cancel={t("Cancelar")} />
      </form>
    </Modal>
  );
}
