import { Arrival } from "./Arrival";
import type { InTab } from "./ClinicScreen";
import { NewPatient } from "./PatientForm";
import { visitPlace } from "./sections";

export type Made = "patient" | "visit";

/** What is being made takes the place of its list, which is as it was on the way back. */
export function Making({ what, tab, onBack }: { what: Made; tab: InTab; onBack: () => void }) {
  const made = (place: string) => {
    onBack();
    tab.onChanged();
    tab.onOpen(place);
  };
  return what === "patient" ? (
    <NewPatient orgId={tab.orgId} onBack={onBack} onSaved={made} onTell={tab.onTell} />
  ) : (
    <Arrival {...tab} onBack={onBack} onMade={(id) => made(visitPlace(id))} />
  );
}
