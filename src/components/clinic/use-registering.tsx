import { useCallback, useState, type ReactNode } from "react";
import { t } from "@/app/i18n";
import type { Patient } from "@/domain/clinic";
import { clinicPatient } from "@/server/clinic.functions";
import { NewPatient } from "./PatientForm";
import { startOf } from "./text";

/**
 * Registering whoever is not there from the middle of something else: it takes its place, and on
 * the way back what was being written is as it was, with the new one chosen.
 */
export function useRegistering(
  orgId: string,
  {
    onChosen,
    onError,
    onChanged,
  }: {
    onChosen: (patient: Patient) => void;
    onError: (error: string) => void;
    onChanged: () => void;
  },
) {
  const [query, setQuery] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const tell = useCallback((change: { dirty: boolean }) => setDirty(change.dirty), []);
  const page: ReactNode =
    query === null ? null : (
      <NewPatient
        orgId={orgId}
        start={startOf(query)}
        onBack={() => setQuery(null)}
        onTell={tell}
        onSaved={(id) => {
          setQuery(null);
          onChanged();
          void clinicPatient({ data: { id } })
            .catch(() => null)
            .then((answer) => {
              if (answer?.ok) onChosen(answer.patient);
              onError(answer?.ok ? "" : t(answer?.error ?? "No se pudo completar."));
            });
        }}
      />
    );
  return { page, dirty, begin: setQuery };
}
