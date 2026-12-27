import {
  CircleDot,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Rocket,
  Tag,
  Workflow,
} from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "@/app/i18n";
import { CODE_KIND, codeName, codeState } from "@/app/projects/code-look";
import { PLAIN, showTime } from "@/app/projects/look";
import { packageCode } from "@/server/code.functions";
import type { CodeListed } from "@/server/projects/code-hook";
import { Section } from "./PackageParts";

const ICON = {
  branch: GitBranch,
  commit: GitCommitHorizontal,
  change: GitPullRequest,
  issue: CircleDot,
  pipeline: Workflow,
  release: Tag,
  deploy: Rocket,
};
/** Shown before asking for the rest. */
const FEW = 8;

/** What the repositories of the project say of this package. Nothing, when they say nothing. */
export function PackageCode({ packageId, stamp }: { packageId: string; stamp: number }) {
  const [code, setCode] = useState<CodeListed[]>([]);
  const [all, setAll] = useState(false);
  useEffect(() => {
    let live = true;
    void packageCode({ data: { packageId } })
      .catch(() => null)
      .then((answer) => live && answer?.ok && setCode(answer.code));
    return () => {
      live = false;
    };
  }, [packageId, stamp]);
  if (!code.length) return null;
  return (
    <Section title={t("Código")}>
      <ul
        data-ui="work-code"
        className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface text-sm"
      >
        {(all ? code : code.slice(0, FEW)).map((one) => {
          const Icon = ICON[one.kind];
          const state = codeState(one.kind, one.state);
          const name = codeName(one.kind, one.key, one.provider);
          return (
            <li
              key={one.id}
              data-code={one.kind}
              className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2"
            >
              <span role="img" aria-label={t(CODE_KIND[one.kind])} title={t(CODE_KIND[one.kind])}>
                <Icon aria-hidden="true" className="size-4 text-muted" />
              </span>
              <span className="min-w-40 flex-1 [overflow-wrap:anywhere]">
                {name ? <span className="mr-2 font-mono text-xs text-muted">{name}</span> : null}
                {one.url ? (
                  <a
                    href={one.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="underline-offset-4 hover:underline"
                  >
                    {one.title || one.key}
                  </a>
                ) : (
                  one.title || one.key
                )}
                <span className="block text-xs text-faint">
                  {one.repo} · {showTime(one.at)}
                </span>
              </span>
              {state ? (
                <span className={one.state === "failed" ? "text-danger" : "text-muted"}>
                  {t(state)}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
      {!all && code.length > FEW ? (
        <button
          type="button"
          onClick={() => setAll(true)}
          className={`${PLAIN} justify-self-start`}
        >
          {t("Ver todo ({0})", { 0: code.length })}
        </button>
      ) : null}
    </Section>
  );
}
