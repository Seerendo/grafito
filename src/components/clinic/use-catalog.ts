import { useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { useCan } from "@/app/permissions";
import type { Choice } from "@/components/modules/Pick";
import { usualHours, type CatalogItem, type CatalogKind } from "@/domain/clinic-agenda";
import { PERMISSION } from "@/domain/permissions";
import { clinicCatalog, saveClinicCatalog } from "@/server/clinic-catalog.functions";

/** Where this browser is: the times are said in it. */
export const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** What is chosen from in a centre, and how one more is made from where it is needed. */
export function useCatalog(orgId: string, seen = 0) {
  const manages = useCan(PERMISSION.clinicManage);
  const [items, setItems] = useState<CatalogItem[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let on = true;
    void clinicCatalog({ data: { orgId } })
      .catch(() => null)
      .then((answer) => {
        if (!on) return;
        setError(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
        if (answer?.ok) setItems(answer.items);
      });
    return () => {
      on = false;
    };
  }, [orgId, seen]);
  /** Those of a kind in use, and the one that was chosen although it is not. */
  const choices = (kind: CatalogKind, had?: string | null): Choice[] | null =>
    items &&
    items
      .filter((one) => one.kind === kind && (one.active || one.id === had))
      .map((one) => ({ id: one.id, name: t(one.name), hint: one.code }));
  /** For whoever may: makes one with only its name, and gives it. */
  const make = (kind: CatalogKind) =>
    manages
      ? async (name: string): Promise<CatalogItem | { error: string }> => {
          const details = kind === "professional" ? { hours: usualHours(), zone: ZONE } : {};
          const answer = await saveClinicCatalog({ data: { orgId, kind, name, details } }).catch(
            () => null,
          );
          if (!answer?.ok) return { error: t(answer?.error ?? "No se pudo guardar.") };
          setItems((had) => [...(had ?? []), answer.item]);
          return answer.item;
        }
      : undefined;
  const find = (id: string | null | undefined) => items?.find((one) => one.id === id);
  return { items, error, choices, make, find };
}
export type Catalog = ReturnType<typeof useCatalog>;
