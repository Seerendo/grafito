import { useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { Actions, Field, Problem } from "@/components/modules/parts";
import { useSending } from "@/components/modules/sending";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { TextField } from "@/components/ui/TextField";
import {
  ENCOUNTER_KINDS,
  KIND_NAMES,
  type ClinicService,
  type EncounterKind,
  type Patient,
} from "@/domain/clinic";
import { uuid } from "@/lib/uuid";
import { clinicServices, saveClinicService } from "@/server/clinic.functions";
import { recordClinicArrival } from "@/server/clinic-admission.functions";
import { nameOf } from "./text";

type Props = { orgId: string; onClose: () => void; onSaved: () => void };

export function ArrivalForm({ orgId, patient, onClose, onSaved }: Props & { patient: Patient }) {
  const [id] = useState(uuid);
  const [services, setServices] = useState<ClinicService[] | null>(null);
  const [serviceId, setServiceId] = useState("");
  const [kind, setKind] = useState<EncounterKind>("ambulatory");
  const [reason, setReason] = useState("");
  const { busy, error, setError, send } = useSending(onSaved);
  useEffect(() => {
    let on = true;
    void clinicServices({ data: { orgId } })
      .catch(() => null)
      .then((answer) => {
        if (!on) return;
        if (!answer?.ok) return setError(t(answer?.error ?? "No se pudo completar."));
        const used = answer.services.filter((one) => !one.archived);
        setServices(used);
        setServiceId(used[0]?.id ?? "");
      });
    return () => {
      on = false;
    };
  }, [orgId, setError]);
  return (
    <Modal title={t("Registrar llegada")} onClose={onClose} keepOpen>
      <form
        className="space-y-3"
        onSubmit={(event) =>
          void send(event, () =>
            recordClinicArrival({
              data: { id, orgId, patientId: patient.id, serviceId, kind, reason },
            }),
          )
        }
      >
        <p className="text-sm font-medium [overflow-wrap:anywhere]">
          {nameOf(patient)}{" "}
          <span className="font-normal text-muted">{t("N.º {0}", { 0: patient.number })}</span>
        </p>
        {services && !services.length ? (
          <p className="text-sm text-muted">{t("Todavía no hay servicios.")}</p>
        ) : (
          <>
            <Field label={t("Servicio")}>
              <Select value={serviceId} onChange={setServiceId}>
                {(services ?? []).map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t("Tipo de atención")}>
              <Select value={kind} onChange={(value) => setKind(value as EncounterKind)}>
                {ENCOUNTER_KINDS.map((one) => (
                  <option key={one} value={one}>
                    {t(KIND_NAMES[one])}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t("Motivo")}>
              <textarea
                value={reason}
                maxLength={500}
                rows={3}
                onChange={(event) => setReason(event.target.value)}
                className="w-full rounded-md border border-line bg-inset px-3 py-2 text-fg"
              />
            </Field>
          </>
        )}
        <Problem>{error}</Problem>
        <Actions
          busy={busy || !serviceId}
          onCancel={onClose}
          save={t("Registrar")}
          cancel={t("Cancelar")}
        />
      </form>
    </Modal>
  );
}

export function ServiceForm({
  orgId,
  service,
  onClose,
  onSaved,
}: Props & { service?: ClinicService }) {
  const [name, setName] = useState(service?.name ?? "");
  const [archived, setArchived] = useState(service?.archived ?? false);
  const { busy, error, send } = useSending(onSaved);
  return (
    <Modal title={service ? t("Editar servicio") : t("Nuevo servicio")} onClose={onClose} keepOpen>
      <form
        className="space-y-3"
        onSubmit={(event) =>
          void send(event, () =>
            saveClinicService({
              data: { ...(service ? { id: service.id } : {}), orgId, name, archived },
            }),
          )
        }
      >
        <TextField
          label={t("Nombre")}
          value={name}
          onChange={setName}
          autoComplete="off"
          autoFocus
        />
        {service ? (
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input
              type="checkbox"
              checked={archived}
              onChange={(event) => setArchived(event.target.checked)}
            />
            {t("Archivado")}
          </label>
        ) : null}
        <Problem>{error}</Problem>
        <Actions busy={busy} onCancel={onClose} save={t("Guardar")} cancel={t("Cancelar")} />
      </form>
    </Modal>
  );
}
