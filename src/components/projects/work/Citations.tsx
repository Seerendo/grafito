import { Building2, X } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import type { Elsewhere } from "@/app/elsewhere";
import { t } from "@/app/i18n";
import { askWork } from "@/app/projects/elsewhere";
import { FIELD, PLAIN, showDay } from "@/app/projects/look";
import { type CitedWork, readCitation } from "@/domain/federation/work";
import { citationAdd, citationRemove, citationsRead } from "@/server/elsewhere.functions";
import type { Citation } from "@/server/projects/elsewhere";
import { placesToCite } from "@/server/visits.functions";
import { Section } from "./PackageParts";

type Told = Record<string, CitedWork[] | null>;

/**
 * Packages of other instances. Each one is asked for there, from this browser and for this person:
 * who may not see it there sees here only that there is one.
 */
export function Citations({ packageId, stamp }: { packageId: string; stamp: number }) {
  const [found, setFound] = useState<{ may: boolean; citations: Citation[] } | null>(null);
  const [places, setPlaces] = useState<Elsewhere[]>([]);
  const [told, setTold] = useState<Told>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const answer = await citationsRead({ data: { id: packageId } }).catch(() => null);
    if (answer?.ok) setFound({ may: answer.may, citations: answer.citations });
  }, [packageId]);
  useEffect(() => void load(), [load, stamp]);
  useEffect(() => {
    let live = true;
    void placesToCite()
      .catch(() => [])
      .then((list) => live && setPlaces(list));
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    const stop = new AbortController();
    for (const place of places) {
      const ids = (found?.citations ?? [])
        .filter((one) => one.instanceId === place.id)
        .map((one) => one.packageId);
      if (!ids.length) continue;
      void askWork(place, ids, stop.signal).then((packages) => {
        if (!stop.signal.aborted) setTold((now) => ({ ...now, [place.id]: packages }));
      });
    }
    return () => stop.abort();
  }, [found, places]);

  if (!found || (!found.citations.length && !(found.may && places.length))) return null;
  const add = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const asked = readCitation(String(new FormData(form).get("address")), places);
    if (!asked)
      return setError("Esa dirección no es la de un paquete de una instancia donde entras.");
    setBusy(true);
    setError("");
    const said = await askWork(asked.place, [asked.name], new AbortController().signal);
    const one = said?.[0];
    const answer = one
      ? await citationAdd({
          data: {
            id: packageId,
            instanceId: asked.place.id,
            projectId: one.projectId,
            packageId: one.id,
          },
        }).catch(() => null)
      : null;
    setBusy(false);
    if (answer?.ok) {
      form.reset();
      return load();
    }
    setError(
      !said
        ? "Esa instancia no respondió."
        : !one
          ? "Ese paquete no está allí, o no puedes verlo."
          : (answer?.error ?? "No se pudo completar."),
    );
  };
  const remove = async (one: Citation) => {
    setError("");
    const answer = await citationRemove({
      data: { id: packageId, instanceId: one.instanceId, packageId: one.packageId },
    }).catch(() => null);
    if (!answer?.ok) setError(answer?.error ?? "No se pudo completar.");
    await load();
  };
  const describe = (one: Citation) => {
    const packages = told[one.instanceId];
    const it = packages?.find((other) => other.id === one.packageId);
    if (it)
      return (
        <>
          <span className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
            <span className="mr-2 font-mono text-xs text-muted">{it.ref}</span>
            {it.title}
          </span>
          <span className="text-muted">{it.state}</span>
          {it.due && !it.closed ? <span className="text-muted">{showDay(it.due)}</span> : null}
        </>
      );
    const asks = places.some((place) => place.id === one.instanceId);
    return (
      <span className="min-w-0 flex-1 text-muted">
        {asks && packages === undefined
          ? t("Cargando…")
          : asks && packages === null
            ? t("Esa instancia no respondió.")
            : t("Un paquete que no puedes ver desde aquí.")}
      </span>
    );
  };
  return (
    <Section title={t("En otras instancias")}>
      <div data-ui="work-citations" className="grid gap-2 text-sm">
        {found.citations.length ? (
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
            {found.citations.map((one) => (
              <li
                key={`${one.instanceId} ${one.packageId}`}
                className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2"
              >
                <Building2 aria-hidden="true" className="size-4 text-muted" />
                <span className="text-muted">{one.instance || t("Otra instancia")}</span>
                {describe(one)}
                {found.may ? (
                  <button
                    type="button"
                    onClick={() => void remove(one)}
                    aria-label={t("Quitar la cita")}
                    title={t("Quitar la cita")}
                    className="grid size-11 place-items-center rounded-md text-muted hover:bg-elevated hover:text-fg"
                  >
                    <X className="size-4" />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        {found.may && places.length ? (
          <form onSubmit={(event) => void add(event)} className="flex flex-wrap gap-2">
            <input
              name="address"
              type="url"
              required
              maxLength={500}
              aria-label={t("Dirección del paquete en la otra instancia")}
              placeholder={t("Dirección del paquete en la otra instancia")}
              className={`${FIELD} min-w-56 flex-1`}
            />
            <button type="submit" disabled={busy} className={PLAIN}>
              {t("Citar")}
            </button>
          </form>
        ) : null}
        {error ? (
          <p role="alert" className="text-danger">
            {t(error)}
          </p>
        ) : null}
      </div>
    </Section>
  );
}
