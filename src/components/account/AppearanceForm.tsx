import { useState } from "react";
import { t } from "@/app/i18n";
import {
  applyDesign,
  applyTheme,
  currentDesign,
  currentTheme,
  THEMES,
  type ThemeId,
} from "@/app/theme";
import { DESIGNS, type Design } from "@/domain/design";
import { saveAppearance } from "@/server/session.functions";

/**
 * The person's own appearance: the theme (colors and fonts) and the design (layout). Applied at
 * once and kept with the account, so it follows them to other browsers.
 */
export function AppearanceForm() {
  const [theme, setTheme] = useState(currentTheme);
  const [design, setDesign] = useState(currentDesign);
  const [error, setError] = useState("");

  const keep = async (
    change: { theme?: ThemeId; design?: Design },
    undo: () => void,
  ): Promise<void> => {
    setError("");
    try {
      await saveAppearance({ data: change });
    } catch {
      undo();
      setError(t("No se pudo guardar."));
    }
  };

  return (
    <div className="space-y-8">
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      <section data-ui="themes">
        <h2 className="mb-3 text-sm font-medium text-muted">{t("Temas")}</h2>
        <div className="grid gap-3 @2xl:grid-cols-2 @6xl:grid-cols-3">
          {THEMES.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={theme === item.id}
              onClick={() => {
                const previous = theme;
                applyTheme(item.id);
                setTheme(item.id);
                void keep({ theme: item.id }, () => {
                  applyTheme(previous);
                  setTheme(previous);
                });
              }}
              className="theme-card"
            >
              <span className="theme-stage" data-preview={item.id}>
                <b>{t(item.name)}</b>
                <span>{t("Aa — nota, vínculo, archivo")}</span>
              </span>
              <span className="theme-card-copy">
                <strong className="text-sm">{t(item.name)}</strong>
                {theme === item.id ? (
                  <em className="ml-2 text-xs text-accent not-italic">{t("En uso")}</em>
                ) : null}
                <small>{t(item.blurb)}</small>
              </span>
            </button>
          ))}
        </div>
      </section>
      <section data-ui="designs">
        <h2 className="mb-3 text-sm font-medium text-muted">{t("Diseño")}</h2>
        <div className="grid gap-3 @2xl:grid-cols-2">
          {DESIGNS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={design === item.id}
              onClick={() => {
                const previous = design;
                applyDesign(item.id);
                setDesign(item.id);
                void keep({ design: item.id }, () => {
                  applyDesign(previous);
                  setDesign(previous);
                });
              }}
              className="theme-card"
            >
              <span className="design-preview" data-preview={item.id} aria-hidden="true">
                <i data-part="top" />
                <i data-part="side" />
                <i data-part="main">
                  <i data-part="title" />
                  <i data-part="line" />
                  <i data-part="line" />
                  <i data-part="button" />
                </i>
              </span>
              <span className="theme-card-copy">
                <strong className="text-sm">{t(item.label)}</strong>
                {design === item.id ? (
                  <em className="ml-2 text-xs text-accent not-italic">{t("En uso")}</em>
                ) : null}
                <small>{t(item.description)}</small>
              </span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
