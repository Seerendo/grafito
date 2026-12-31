import type { Patient } from "@/domain/clinic";
import { Arrival } from "./Arrival";
import { Booking } from "./Booking";
import type { InTab } from "./ClinicScreen";
import { NewPatient } from "./PatientForm";
import { appointmentPlace, visitPlace } from "./sections";

export type Made = { what: "patient" } | { what: "visit" | "appointment"; patient?: Patient };

/** What is being made takes the place of its list, which is as it was on the way back. */
export function Making({ made, tab, onBack }: { made: Made; tab: InTab; onBack: () => void }) {
  const done = (place: string) => {
    onBack();
    tab.onChanged();
    tab.onOpen(place);
  };
  if (made.what === "patient")
    return <NewPatient orgId={tab.orgId} onBack={onBack} onSaved={done} onTell={tab.onTell} />;
  return made.what === "visit" ? (
    <Arrival
      {...tab}
      patient={made.patient}
      onBack={onBack}
      onMade={(id) => done(visitPlace(id))}
    />
  ) : (
    <Booking
      {...tab}
      patient={made.patient}
      onBack={onBack}
      onMade={(id) => done(appointmentPlace(id))}
    />
  );
}
