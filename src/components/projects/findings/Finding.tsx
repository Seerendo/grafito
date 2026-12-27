import type { ReactNode } from "react";
import { t } from "@/app/i18n";
import { goneName, SEVERITY } from "@/app/projects/findings-look";
import { showTime } from "@/app/projects/look";
import type { FindingListed } from "@/server/projects/findings";
import { Dot } from "../parts";

/** One finding, with what the tool says of it. */
export function Finding({ one, children }: { one: FindingListed; children?: ReactNode }) {
  const { detail } = one;
  const facts = [
    [t("Componente"), [detail.component, detail.version].filter(Boolean).join(" ")],
    [t("Corregido en"), detail.fixed],
    [t("Dónde"), detail.places?.join(", ")],
    [t("Visto por primera vez"), showTime(one.firstAt)],
  ].filter(([, value]) => value);
  return (
    <li data-finding={one.detail.id} className="grid gap-1 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="w-20 shrink-0 text-xs">
          <Dot tag={SEVERITY[one.severity]} />
        </span>
        <div className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
          {one.url ? (
            <a
              href={one.url}
              target="_blank"
              rel="noreferrer noopener"
              className="font-medium underline-offset-4 hover:underline"
            >
              {one.title}
            </a>
          ) : (
            <span className="font-medium">{one.title}</span>
          )}
          <p className="text-xs text-muted">
            {one.tool} · {one.target} ·{" "}
            {one.goneAt === null
              ? t("Visto el {0}", { 0: showTime(one.lastAt) })
              : `${t(goneName(one.goneWhy))}: ${showTime(one.goneAt)}`}
          </p>
        </div>
        {children}
      </div>
      <details>
        <summary className="min-h-8 cursor-pointer content-center text-xs text-muted">
          {t("Detalles")}
        </summary>
        <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs [overflow-wrap:anywhere]">
          {facts.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-muted">{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        {detail.text ? (
          <p className="mt-2 max-w-prose whitespace-pre-line text-xs text-muted [overflow-wrap:anywhere]">
            {detail.text}
          </p>
        ) : null}
      </details>
    </li>
  );
}
