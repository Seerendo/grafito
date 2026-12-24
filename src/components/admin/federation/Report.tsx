import type { ReactNode } from "react";
import { t } from "@/app/i18n";
import {
  type Report,
  SECTION_CAPABILITY,
  SECTIONS,
  type ReportSection,
  type ServiceState,
} from "@/domain/federation/report";
import { formatBytes } from "@/domain/space";
import { CAPABILITY_LABEL, SERVICE_LABEL, when } from "./board";

/**
 * What a node reports, on both sides. What is not delegated says so, and what the node could not
 * tell is "Sin datos": neither is ever shown as a zero.
 */

const UNKNOWN = "Sin datos";

const STATE: Record<ServiceState, string> = {
  on: "Funcionando",
  off: "Apagado",
  down: "No responde",
};

const percent = (value: number) => `${Math.round(value)} %`;
const space = (value: { total: number; used: number } | null) =>
  value &&
  t("{0} de {1} ({2})", {
    0: formatBytes(value.used),
    1: formatBytes(value.total),
    2: percent((value.used / value.total) * 100),
  });

function uptime(seconds: number | null) {
  if (seconds === null) return null;
  const hours = Math.floor(seconds / 3600);
  if (hours < 1) return "< 1 h";
  return hours < 48 ? t("{0} h", { 0: hours }) : t("{0} días", { 0: Math.floor(hours / 24) });
}

function Row({ label, value, bad }: { label: string; value: string | null; bad?: boolean }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-4 py-1">
      <dt className="text-muted">{label}</dt>
      <dd className={value === null ? "text-faint" : bad ? "text-danger" : "tabular-nums"}>
        {value ?? t(UNKNOWN)}
      </dd>
    </div>
  );
}

type Copy = NonNullable<Report["backups"]>["database"];
function CopyRow({ label, copy }: { label: string; copy: Copy }) {
  if (!copy) return <Row label={label} value={null} />;
  return (
    <Row
      label={label}
      bad={!copy.ok}
      value={
        copy.ok
          ? when(copy.at)
          : copy.okAt
            ? t("Falló. La última buena: {0}", { 0: when(copy.okAt) })
            : t("Falló")
      }
    />
  );
}

const VIEWS: { [K in ReportSection]: (part: NonNullable<Report[K]>) => ReactNode } = {
  monitoring: (part) => (
    <>
      <Row
        label="CPU"
        value={
          part.cpu === null
            ? null
            : part.cores === null
              ? percent(part.cpu)
              : t("{0} de {1} núcleos", { 0: percent(part.cpu), 1: part.cores })
        }
      />
      <Row label={t("Memoria")} value={space(part.memory)} />
      <Row label={t("Servidor en marcha")} value={uptime(part.uptime)} />
    </>
  ),
  storage: (part) => (
    <>
      <Row label={t("Disco de los archivos")} value={space(part.files)} />
      <Row
        label={t("Base de datos")}
        value={part.database === null ? null : formatBytes(part.database)}
      />
    </>
  ),
  services: (part) =>
    part.map((item) => (
      <Row
        key={item.id}
        label={t(SERVICE_LABEL[item.id] ?? item.id)}
        value={t(STATE[item.state])}
        bad={item.state === "down"}
      />
    )),
  backups: (part) => (
    <>
      <CopyRow label={t("Base de datos")} copy={part.database} />
      <CopyRow label={t("Archivos")} copy={part.files} />
      <CopyRow label={t("Comprobación")} copy={part.check} />
      <Row
        label={t("Cifradas")}
        value={part.database && (part.database.encrypted ? t("Sí") : t("No"))}
      />
    </>
  ),
  security: (part) => (
    <>
      <Row
        label={t("Con segundo factor")}
        value={
          part.people === null || part.secondFactor === null
            ? null
            : t("{0} de {1} personas", { 0: part.secondFactor, 1: part.people })
        }
      />
      <Row
        label={t("Cifrado de archivos")}
        bad={part.fileEncryption === "missing"}
        value={
          part.fileEncryption &&
          t({ on: "Activado", off: "Apagado", missing: "Falta la clave" }[part.fileEncryption])
        }
      />
      <Row
        label={t("Antivirus")}
        bad={part.antivirus === "down"}
        value={part.antivirus && t(STATE[part.antivirus])}
      />
    </>
  ),
};

function Section<K extends ReportSection>({ name, report }: { name: K; report: Report }) {
  const part = report[name] as NonNullable<Report[K]> | undefined;
  return part ? VIEWS[name](part) : <Row label={t("Estado")} value={null} />;
}

export function ReportView({
  report,
  delegated,
}: {
  report: Report;
  delegated: readonly { capability: string }[];
}) {
  return (
    <div data-ui="federation-report" className="grid gap-x-8 gap-y-4 @2xl:grid-cols-2">
      {SECTIONS.map((name) => {
        const capability = SECTION_CAPABILITY[name];
        return (
          <section key={name} data-section={name} className="min-w-0 text-sm">
            <h4 className="border-b border-line pb-1 text-xs text-faint">
              {t(CAPABILITY_LABEL[capability])}
            </h4>
            {delegated.some((item) => item.capability === capability) ? (
              <dl className="mt-1">
                <Section name={name} report={report} />
              </dl>
            ) : (
              <p className="py-1 text-faint">{t("No delegado")}</p>
            )}
          </section>
        );
      })}
    </div>
  );
}
