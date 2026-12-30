import { useState } from "react";
import { t } from "@/app/i18n";
import {
  applyDesign,
  applyTheme,
  currentDesign,
  currentMode,
  currentTheme,
  themeChoice,
  THEMES,
  type ThemeId,
  type ThemeMode,
  type ThemeTone,
  toneOf,
} from "@/app/theme";
import { DESIGNS, type Design } from "@/domain/design";
import { saveAppearance } from "@/server/session.functions";

const MODES: { id: ThemeMode; label: string }[] = [
  { id: "own", label: "Propio del tema" },
  { id: "light", label: "Claro" },
  { id: "dark", label: "Oscuro" },
  { id: "system", label: "Como el sistema" },
];

/** The tone each card shows: the one the theme would have if chosen. */
const previewTone = (own: ThemeTone, mode: ThemeMode) =>
  toneOf(own, mode, window.matchMedia("(prefers-color-scheme: dark)").matches);

/**
 * The person's own appearance: the theme (colors and fonts) and the design (layout). Applied at
 * once and kept with the account, so it follows them to other browsers.
 */
export function AppearanceForm() {
  const [theme, setTheme] = useState(currentTheme);
  const [mode, setMode] = useState(currentMode);
  const [design, setDesign] = useState(currentDesign);
  const [error, setError] = useState("");

  const keep = async (
    change: { theme?: string; design?: Design },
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

  const choose = (id: ThemeId, next: ThemeMode) => {
    applyTheme(id, next);
    setTheme(id);
    setMode(next);
    void keep({ theme: themeChoice(id, next) }, () => {
      applyTheme(theme, mode);
      setTheme(theme);
      setMode(mode);
    });
  };

  return (
    <div className="space-y-8">
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      <section data-ui="themes">
        <h2 className="mb-3 text-sm font-medium text-muted">{t("Temas")}</h2>
        <div
          role="group"
          aria-label={t("Tono")}
          data-ui="theme-modes"
          className="mb-4 flex w-fit max-w-full flex-wrap gap-1 rounded-md bg-inset p-1"
        >
          {MODES.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={mode === item.id}
              onClick={() => choose(theme, item.id)}
              className="h-9 rounded-md px-3 text-sm text-muted hover:text-fg aria-pressed:bg-accent aria-pressed:text-accent-fg"
            >
              {t(item.label)}
            </button>
          ))}
        </div>
        <div className="grid gap-3 @2xl:grid-cols-2 @6xl:grid-cols-3">
          {THEMES.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={theme === item.id}
              onClick={() => choose(item.id, mode)}
              className="theme-card"
            >
              <span
                className="theme-stage"
                data-preview={item.id}
                data-tone={previewTone(item.tone, mode)}
              >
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
