import { useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { packageFindings } from "@/server/findings.functions";
import type { FindingListed } from "@/server/projects/findings";
import { Finding } from "../findings/Finding";
import { Section } from "./PackageParts";

/** What the tools found that this package is of. Nothing, when it is of none. */
export function PackageFindings({ packageId, stamp }: { packageId: string; stamp: number }) {
  const [findings, setFindings] = useState<FindingListed[]>([]);
  useEffect(() => {
    let live = true;
    void packageFindings({ data: { packageId } })
      .catch(() => null)
      .then((answer) => live && answer?.ok && setFindings(answer.findings));
    return () => {
      live = false;
    };
  }, [packageId, stamp]);
  if (!findings.length) return null;
  return (
    <Section title={t("Hallazgo")}>
      <ul
        data-ui="work-findings"
        className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface"
      >
        {findings.map((one) => (
          <Finding key={one.id} one={one} />
        ))}
      </ul>
      {findings.every((one) => one.goneAt !== null) ? (
        <p className="text-sm text-muted">
          {t("Ya no aparece, pero eso no lo cierra: compruébalo y ciérralo tú.")}
        </p>
      ) : null}
    </Section>
  );
}
