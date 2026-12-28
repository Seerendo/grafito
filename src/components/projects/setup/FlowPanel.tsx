import { useState } from "react";
import { t } from "@/app/i18n";
import { FIELD, PRIMARY } from "@/app/projects/look";
import { nameables, PERSON_NAME, QUIET } from "@/app/projects/setup";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import type { Field } from "@/domain/projects/fields";
import { MAX_VOTES, PEOPLE, type Person, type Transition } from "@/domain/projects/flow";
import { Labeled } from "../parts";
import { Actions, Check, Checks, Faults } from "./Bits";

type Named = { id: string; name: string };
const peopleOptions = () => PEOPLE.map((person) => ({ id: person, label: t(PERSON_NAME[person]) }));
const asPeople = (chosen: string[]) =>
  PEOPLE.filter((person): person is Person => chosen.includes(person));

/** One transition of a flow: from where, to where, who may, what it asks and who approves. */
export function TransitionPanel({
  transition,
  statuses,
  roles,
  fields,
  faults,
  onApply,
  onRemove,
  onClose,
}: {
  transition: Transition;
  statuses: Named[];
  roles: Named[];
  fields: Field[];
  faults: string[];
  onApply: (next: Transition) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const [next, setNext] = useState(transition);
  const set = <K extends keyof Transition>(key: K, value: Transition[K]) =>
    setNext((before) => ({ ...before, [key]: value }));
  const require = next.require;
  const people = peopleOptions();
  const roleOptions = roles.map((role) => ({ id: role.id, label: role.name }));
  const statusOptions = statuses.map((status) => ({ id: status.id, label: status.name }));
  const ready = next.name.trim() && next.from.length > 0 && next.to;
  return (
    <Modal title={transition.name || t("Nueva transición")} onClose={onClose} wide keepOpen>
      <form
        data-ui="flow-panel"
        className="grid gap-4 @container"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) onApply({ ...next, name: next.name.trim() });
        }}
      >
        <Faults faults={faults} />
        <Labeled label={t("Nombre")}>
          <input
            value={next.name}
            maxLength={80}
            autoFocus
            onChange={(event) => set("name", event.target.value)}
            className={FIELD}
          />
        </Labeled>
        <div className="grid gap-4 @2xl:grid-cols-2">
          <Checks
            legend={t("Desde")}
            options={statusOptions}
            chosen={next.from}
            onChange={(from) => set("from", from)}
          />
          <Labeled label={t("Hacia")}>
            <Select value={next.to} onChange={(to) => set("to", to)}>
              {statuses.map((status) => (
                <option key={status.id} value={status.id}>
                  {status.name}
                </option>
              ))}
            </Select>
          </Labeled>
        </div>
        <section className="grid gap-2">
          <h3 className="text-sm font-semibold">{t("Quién puede")}</h3>
          <p className="text-xs text-muted">
            {t("Si no eliges a nadie, cualquiera que trabaje en el proyecto.")}
          </p>
          <div className="grid gap-4 @2xl:grid-cols-2">
            <Checks
              legend={t("Papeles")}
              options={roleOptions}
              chosen={next.roles}
              onChange={(chosen) => set("roles", chosen)}
            />
            <Checks
              legend={t("Personas del paquete")}
              options={people}
              chosen={next.people}
              onChange={(chosen) => set("people", asPeople(chosen))}
            />
          </div>
          <Checks
            legend={t("Quién no puede, aunque sea otra cosa")}
            options={[...people, ...roleOptions]}
            chosen={next.notBy}
            onChange={(chosen) => set("notBy", chosen)}
          />
          <Check
            label={t("También las reglas automáticas")}
            hint={t("Con el acceso de quien responde de la regla y lo que pide la transición.")}
            checked={next.rules === true}
            onChange={(on) => set("rules", on || undefined)}
          />
        </section>
        <section className="grid gap-2">
          <h3 className="text-sm font-semibold">{t("Qué pide")}</h3>
          <Checks
            legend={t("Campos que tienen que tener valor")}
            options={nameables(fields).map((one) => ({ id: one.name, label: one.label }))}
            chosen={require.fields}
            onChange={(chosen) => set("require", { ...require, fields: chosen })}
          />
          <Check
            label={t("Un comentario")}
            checked={require.comment}
            onChange={(comment) => set("require", { ...require, comment })}
          />
          <Check
            label={t("Las subtareas cerradas")}
            checked={require.childrenClosed}
            onChange={(childrenClosed) => set("require", { ...require, childrenClosed })}
          />
          <Labeled label={t("Evidencias")}>
            <input
              type="number"
              min={0}
              max={20}
              value={require.evidence}
              onChange={(event) =>
                set("require", {
                  ...require,
                  evidence: Math.min(20, Math.max(0, Math.trunc(Number(event.target.value) || 0))),
                })
              }
              className={`${FIELD} max-w-32`}
            />
          </Labeled>
        </section>
        <section className="grid gap-2">
          <h3 className="text-sm font-semibold">{t("Aprobación")}</h3>
          <Check
            label={t("Pide aprobación antes de cambiar de estado")}
            checked={next.approval !== null}
            onChange={(on) => set("approval", on ? { votes: 1, roles: [], people: [] } : null)}
          />
          {next.approval ? (
            <>
              <Labeled label={t("Votos a favor que hacen falta")}>
                <input
                  type="number"
                  min={1}
                  max={MAX_VOTES}
                  value={next.approval.votes}
                  onChange={(event) =>
                    set("approval", {
                      ...next.approval!,
                      votes: Math.min(
                        MAX_VOTES,
                        Math.max(1, Math.trunc(Number(event.target.value) || 1)),
                      ),
                    })
                  }
                  className={`${FIELD} max-w-32`}
                />
              </Labeled>
              <div className="grid gap-4 @2xl:grid-cols-2">
                <Checks
                  legend={t("Papeles que aprueban")}
                  options={roleOptions}
                  chosen={next.approval.roles}
                  onChange={(chosen) => set("approval", { ...next.approval!, roles: chosen })}
                />
                <Checks
                  legend={t("Personas que aprueban")}
                  options={people}
                  chosen={next.approval.people}
                  onChange={(chosen) =>
                    set("approval", { ...next.approval!, people: asPeople(chosen) })
                  }
                />
              </div>
            </>
          ) : null}
        </section>
        <Actions>
          <button
            type="button"
            onClick={onRemove}
            className="mr-auto min-h-11 rounded-md px-3 text-sm text-danger hover:bg-elevated"
          >
            {t("Quitar transición")}
          </button>
          <button type="button" onClick={onClose} className={QUIET}>
            {t("Cancelar")}
          </button>
          <button type="submit" disabled={!ready} className={PRIMARY}>
            {t("Aplicar")}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}

/** The fields that cannot be edited while a package is in one state. */
export function StatusPanel({
  name,
  value,
  fields,
  faults,
  onApply,
  onClose,
}: {
  name: string;
  value: string[];
  fields: Field[];
  faults: string[];
  onApply: (next: string[]) => void;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState(value);
  return (
    <Modal title={t("Campos que no se editan en {0}", { 0: name })} onClose={onClose} keepOpen>
      <div className="grid gap-3 @container">
        <Faults faults={faults} />
        <Checks
          legend={t("Campos protegidos")}
          options={nameables(fields).map((one) => ({ id: one.name, label: one.label }))}
          chosen={chosen}
          onChange={setChosen}
        />
        <Actions>
          <button type="button" onClick={onClose} className={QUIET}>
            {t("Cancelar")}
          </button>
          <button type="button" onClick={() => onApply(chosen)} className={PRIMARY}>
            {t("Aplicar")}
          </button>
        </Actions>
      </div>
    </Modal>
  );
}
