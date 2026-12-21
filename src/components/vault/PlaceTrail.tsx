import { ChevronRight } from "lucide-react";
import { Fragment } from "react";
import { t } from "@/app/i18n";

/** One folder on the way to a document; null is where the way starts (the personal root). */
export type PlaceStep = { id: string | null; name: string };

/**
 * Where an open document is: each folder from the root to its own, every one a button that opens
 * that folder. It stays in the document's heading, so a document found by the search says where
 * it lives.
 */
export function PlaceTrail({
  steps,
  onOpen,
}: {
  steps: PlaceStep[];
  onOpen: (id: string | null) => void;
}) {
  return (
    <nav
      aria-label={t("Ubicación")}
      data-ui="document-place"
      title={steps.map((step) => step.name).join(" / ")}
      className="flex min-w-0 items-center gap-0.5 overflow-hidden text-xs text-faint"
    >
      {steps.map((step, index) => (
        <Fragment key={step.id ?? "root"}>
          {index > 0 ? <ChevronRight aria-hidden className="size-3 shrink-0" /> : null}
          <button
            type="button"
            onClick={() => onOpen(step.id)}
            className={`min-w-0 truncate rounded px-0.5 hover:text-fg hover:underline ${index === steps.length - 1 ? "shrink-0 max-w-[50%]" : ""}`}
          >
            {step.name}
          </button>
        </Fragment>
      ))}
    </nav>
  );
}
