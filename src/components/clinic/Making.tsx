import type { Patient } from "@/domain/clinic";
import { Booking } from "./Booking";
import type { InTab } from "./ClinicScreen";
import { NewPatient } from "./PatientForm";
import { appointmentPlace, personPlace } from "./sections";

export type Made = { what: "patient" | "person" } | { what: "appointment"; patient?: Patient };

/** What is being made takes the place of its list, which is as it was on the way back. */
export function Making({ made, tab, onBack }: { made: Made; tab: InTab; onBack: () => void }) {
  const done = (place: string) => {
    onBack();
    tab.onChanged();
    tab.onOpen(place);
  };
  if (made.what === "appointment")
    return (
      <Booking
        {...tab}
        patient={made.patient}
        onBack={onBack}
        onMade={(id) => done(appointmentPlace(id))}
      />
    );
  const person = made.what === "person";
  return (
    <NewPatient
      orgId={tab.orgId}
      person={person}
      onBack={onBack}
      onSaved={(id) => done(person ? personPlace(id) : id)}
      onTell={tab.onTell}
    />
  );
}
