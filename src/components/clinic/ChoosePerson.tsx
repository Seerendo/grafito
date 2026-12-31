import { useCallback, useState } from "react";
import { t } from "@/app/i18n";
import { FormPage } from "@/components/modules/FormPage";
import type { Patient, PatientData, Relative } from "@/domain/clinic";
import { clinicPatient } from "@/server/clinic.functions";
import { Finder } from "./Finder";
import { NewPatient } from "./PatientForm";

export type Found = { patient: Patient; kin: Relative[] };

/**
 * Somebody of Personas, or a new one, chosen from the middle of a form: it takes its place, and on
 * the way back what was being written is as it was.
 */
export function ChoosePerson({
  orgId,
  title,
  except,
  start,
  makes = true,
  onBack,
  onChosen,
  onTell,
}: {
  orgId: string;
  title: string;
  except?: string;
  /** What is known of the new one. */
  start?: Partial<PatientData>;
  /** Whether one may be registered here. */
  makes?: boolean;
  onBack: () => void;
  onChosen: (found: Found) => void;
  onTell: (change: { dirty: boolean }) => void;
}) {
  const [query, setQuery] = useState("");
  const [making, setMaking] = useState(false);
  const [error, setError] = useState("");
  const choose = useCallback(
    async (id: string) => {
      const answer = await clinicPatient({ data: { id } }).catch(() => null);
      if (answer?.ok) return onChosen(answer);
      setMaking(false);
      setError(t(answer?.error ?? "No se pudo completar."));
    },
    [onChosen],
  );
  if (making)
    return (
      <NewPatient
        orgId={orgId}
        person
        start={start}
        onBack={() => setMaking(false)}
        onSaved={(id) => void choose(id)}
        onTell={onTell}
      />
    );
  return (
    <FormPage name="clinic-choose-person" title={title} onBack={onBack} error={error}>
      <Finder
        orgId={orgId}
        seen={0}
        people
        except={except}
        query={query}
        onQuery={setQuery}
        onChoose={(one) => void choose(one.id)}
        onNew={makes ? () => setMaking(true) : undefined}
      />
    </FormPage>
  );
}
