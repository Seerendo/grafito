import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { t } from "@/app/i18n";
import { printElement, run } from "@/app/print";
import {
  allergiesOf,
  EVERY_NAMES,
  PRIORITY_NAMES,
  REFERRAL_NAMES,
  ROUTE_NAMES,
  STUDY_NAMES,
  type Background,
  type CareRecord,
} from "@/domain/clinic-care";
import type { Patient } from "@/domain/clinic";
import { aboutOf, nameOf, numberText } from "./text";
import { dayAt, longDay } from "./when";

/** What a patient takes with them: what they are prescribed, or what is asked for them. */
export type PaperKind = "prescription" | "orders";
type Paper = { kind: PaperKind; patient: Patient; background: Background; record: CareRecord };

function Sheet({ kind, patient, background, record: { data, centre, start, actor } }: Paper) {
  const allergies = allergiesOf(background).map((one) => one.text);
  const cell = "border-b border-line py-2 pr-4 align-top";
  return (
    <article className="space-y-4 text-sm">
      <header>
        <p>{centre}</p>
        <h1 className="font-serif text-2xl">
          {kind === "prescription" ? t("Receta") : t("Pedidos y solicitudes")}
        </h1>
        <p>{longDay(dayAt(start))}</p>
      </header>
      <section>
        <p className="font-medium">{nameOf(patient)}</p>
        <p>{[numberText(patient), aboutOf(patient)].join(" · ")}</p>
        {allergies.length ? <p>{t("Alergias: {0}", { 0: allergies.join(", ") })}</p> : null}
      </section>
      {kind === "prescription" ? (
        <>
          <table className="w-full text-left">
            <thead>
              <tr>
                {["Medicamento", "Cómo se toma", "Duración", "Cantidad"].map((name) => (
                  <th key={name} className={cell}>
                    {t(name)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.prescription.map((one) => (
                <tr key={one.id}>
                  <td className={cell}>{one.medicine}</td>
                  <td className={cell}>
                    {`${one.dose} ${one.unit} · ${t(ROUTE_NAMES[one.route])} · ${t(EVERY_NAMES[one.every])}`}
                    {one.note ? <p>{one.note}</p> : null}
                  </td>
                  <td className={cell}>
                    {one.days
                      ? one.days === 1
                        ? t("1 día")
                        : t("{0} días", { 0: one.days })
                      : "—"}
                  </td>
                  <td className={cell}>{one.quantity}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {(
            [
              ["Indicaciones", data.instructions],
              ["Volver de inmediato si", data.alarm],
            ] as const
          ).map(([name, text]) =>
            text ? (
              <section key={name}>
                <h2 className="font-medium">{t(name)}</h2>
                <p className="whitespace-pre-line">{text}</p>
              </section>
            ) : null,
          )}
        </>
      ) : (
        <table className="w-full text-left">
          <tbody>
            {data.orders.map((one) => (
              <tr key={one.id}>
                <td className={cell}>{t(STUDY_NAMES[one.study])}</td>
                <td className={cell}>
                  {one.name}
                  {one.note ? <p>{one.note}</p> : null}
                </td>
                <td className={cell}>{t(PRIORITY_NAMES[one.priority])}</td>
              </tr>
            ))}
            {data.referrals.map((one) => (
              <tr key={one.id}>
                <td className={cell}>{t(REFERRAL_NAMES[one.kind])}</td>
                <td className={cell}>
                  {one.to}
                  <p>{one.reason}</p>
                </td>
                <td className={cell} />
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <footer className="pt-16">
        <p className="w-64 border-t border-line pt-1">{actor}</p>
      </footer>
    </article>
  );
}

/** Drawn apart from the page only for as long as it takes to print it. */
export function printPaper(paper: Paper): void {
  const box = document.createElement("div");
  const root = createRoot(box);
  flushSync(() => root.render(<Sheet {...paper} />));
  const title = `${paper.kind === "prescription" ? t("Receta") : t("Pedidos y solicitudes")} ${nameOf(paper.patient)}`;
  void run(() => printElement(box, title)).finally(() => root.unmount());
}
