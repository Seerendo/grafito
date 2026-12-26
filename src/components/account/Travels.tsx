import { useCallback, useEffect, useState } from "react";
import { intl, t } from "@/app/i18n";
import { useOutside } from "@/app/outside";
import { SharesByInstance } from "@/components/share/RemoteShares";
import { hearAgain } from "@/app/news-elsewhere";
import { endMyTravel, hearFrom, myTravels, placesToHear } from "@/server/visits.functions";

type Travel = Awaited<ReturnType<typeof myTravels>>[number];
type Place = Awaited<ReturnType<typeof placesToHear>>[number];

/** On a light Hub, that has no «Compartidos conmigo» (share/RemoteShares.tsx). */
export function SharedOutside() {
  const outside = useOutside();
  if (!outside.places?.length) return null;
  return (
    <section className="mt-8 max-w-lg border-t border-line pt-6">
      <h2 className="text-base font-semibold">{t("Compartidos conmigo")}</h2>
      <div className="mt-4 max-w-2xl">
        <SharesByInstance {...outside} />
      </div>
    </section>
  );
}

/** The other instances where the person went with this account. */
export function Travels() {
  const [travels, setTravels] = useState<Travel[] | null>(null);
  const [places, setPlaces] = useState<Place[]>([]);
  const [error, setError] = useState("");
  const load = useCallback(
    () =>
      Promise.all([myTravels(), placesToHear()])
        .then(([gone, heard]) => {
          setTravels(gone);
          setPlaces(heard);
        })
        .catch(() => setError("No se pudo leer la cuenta.")),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  if (!travels?.length && !error) return null;
  const hear = (place: Place, on: boolean) => {
    setError("");
    void hearFrom({ data: { instance: place.id, on } })
      .then((result) => {
        if (!result.ok) return setError(result.error);
        hearAgain();
        return load();
      })
      .catch(() => setError("No se pudo guardar."));
  };
  const day = (at: number) => new Date(at).toLocaleDateString(intl(), { dateStyle: "medium" });
  return (
    <section data-ui="travels" className="mt-8 max-w-lg border-t border-line pt-6">
      <h2 className="text-base font-semibold">{t("Otras instancias")}</h2>
      <p className="mt-1 text-sm text-muted">
        {t("Cerrar la sesión aquí no la cierra allí: dura ocho horas como mucho.")}
      </p>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {t(error)}
        </p>
      ) : null}
      <ul className="mt-2 divide-y divide-line text-sm">
        {travels?.map((item) => {
          const place = places.find((one) => one.id === item.id);
          return (
            <li
              key={item.id}
              data-travel={item.name}
              className="flex flex-wrap items-center gap-3 py-2"
            >
              <span className="min-w-0 flex-1 break-words">
                {item.name}
                <span className="ml-2 text-xs text-muted">
                  {t("Última vez: {0}", { 0: day(item.lastAt) })}
                </span>
              </span>
              {item.ended ? (
                <span className="text-xs text-muted">{t("Terminada")}</span>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setError("");
                    void endMyTravel({ data: { id: item.id } })
                      .then((result) => (result.ok ? load() : setError(result.error)))
                      .catch(() => setError("No se pudo guardar."));
                  }}
                  className="h-11 rounded-md border border-line px-4 text-sm hover:bg-elevated"
                >
                  {t("Dejar de entrar")}
                </button>
              )}
              {place && !item.ended ? (
                <label className="flex w-full items-start gap-3 pb-1">
                  <input
                    type="checkbox"
                    checked={place.on}
                    onChange={(event) => hear(place, event.target.checked)}
                    className="mt-0.5 size-5 shrink-0 accent-[var(--color-accent)]"
                  />
                  <span>
                    {t("Avisarme aquí de los mensajes y las llamadas que me lleguen allí")}
                    <span className="block text-xs text-muted">
                      {t(
                        "Con Grafito abierto. Esa instancia sabrá cuándo lo tienes abierto; esta no sabe qué te llega.",
                      )}
                    </span>
                  </span>
                </label>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
