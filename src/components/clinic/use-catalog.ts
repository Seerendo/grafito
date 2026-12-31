import { useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { useCan } from "@/app/permissions";
import type { Choice } from "@/components/modules/Pick";
import {
  usualHours,
  WORK_CATALOGS,
  type CatalogItem,
  type CatalogKind,
} from "@/domain/clinic-agenda";
import { PERMISSION } from "@/domain/permissions";
import { clinicCatalog, saveClinicCatalog } from "@/server/clinic-catalog.functions";

/** Where this browser is: the times are said in it. */
export const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

type Read = { items: CatalogItem[]; required: string[]; kinds: readonly string[] };

/**
 * What is chosen from in a centre, and how one more is made from where it is needed. Only the
 * catalogues that are asked for come, and more of them may be asked for later.
 */
export function useCatalog(
  orgId: string,
  seen = 0,
  asks: readonly CatalogKind[] = WORK_CATALOGS,
  /** With these, only their parishes come, as they are chosen: there are more than a thousand. */
  cantons?: readonly string[],
) {
  const manages = useCan(PERMISSION.clinicManage);
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState("");
  const kinds = cantons ? asks.filter((kind) => kind !== "parish") : asks;
  const wanted = [...new Set(kinds)].sort().join();
  const inside = asks.includes("parish") ? [...new Set(cantons)].filter(Boolean).sort().join() : "";
  const [parishes, setParishes] = useState<{ of: string[]; items: CatalogItem[] }>({
    of: [],
    items: [],
  });
  useEffect(() => {
    if (!inside) return;
    let on = true;
    const of = inside.split(",");
    void clinicCatalog({ data: { orgId, kinds: ["parish"], cantons: of } })
      .catch(() => null)
      .then((answer) => {
        if (!on) return;
        if (answer?.ok) setParishes({ of, items: answer.items });
        else setError(t(answer?.error ?? "No se pudo completar."));
      });
    return () => {
      on = false;
    };
  }, [orgId, seen, inside]);
  useEffect(() => {
    let on = true;
    const asked = wanted.split(",") as CatalogKind[];
    void clinicCatalog({ data: { orgId, kinds: asked } })
      .catch(() => null)
      .then((answer) => {
        if (!on) return;
        setError(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
        if (answer?.ok) setRead({ items: answer.items, required: answer.required, kinds: asked });
      });
    return () => {
      on = false;
    };
  }, [orgId, seen, wanted]);
  const items = read && [...read.items, ...parishes.items];
  /** Those of a kind in use, and the one that was chosen although it is not; of a parent, or all. */
  const choices = (kind: CatalogKind, had?: string | null, parentId?: string): Choice[] | null =>
    (
      cantons && kind === "parish"
        ? !parentId || parishes.of.includes(parentId)
        : read?.kinds.includes(kind)
    )
      ? (items ?? [])
          .filter(
            (one) =>
              one.kind === kind &&
              (one.active || one.id === had) &&
              (parentId === undefined || one.details.parentId === parentId),
          )
          .map((one) => ({ id: one.id, name: t(one.name), hint: one.code }))
      : null;
  /** For whoever may: makes one with only its name, and gives it. */
  const make = (kind: CatalogKind, parentId?: string) =>
    manages
      ? async (name: string): Promise<CatalogItem | { error: string }> => {
          const details = {
            ...(kind === "professional" ? { hours: usualHours(), zone: ZONE } : {}),
            ...(parentId ? { parentId } : {}),
          };
          const answer = await saveClinicCatalog({ data: { orgId, kind, name, details } }).catch(
            () => null,
          );
          if (!answer?.ok) return { error: t(answer?.error ?? "No se pudo guardar.") };
          if (cantons && kind === "parish")
            setParishes((had) => ({ ...had, items: [...had.items, answer.item] }));
          else setRead((had) => had && { ...had, items: [...had.items, answer.item] });
          return answer.item;
        }
      : undefined;
  const find = (id: string | null | undefined) => items?.find((one) => one.id === id);
  return { items, required: read?.required ?? [], error, choices, make, find };
}
export type Catalog = ReturnType<typeof useCatalog>;
