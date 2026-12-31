import { DEFAULT_DESIGN, DESIGN_IDS, isDesign, type Design } from "../domain/design.ts";

export type ThemeId =
  | "grafito"
  | "papel"
  | "terminal"
  | "taller"
  | "marea"
  | "cine"
  | "manuscrito"
  | "plano"
  | "invernadero"
  | "folleto"
  | "noche"
  | "bosque"
  | "menta"
  | "artico"
  | "violeta"
  | "contraste";

export type ThemeTone = "dark" | "light";

/** Which tone a theme shows: its own, always light, always dark, or the one of the system. */
export const THEME_MODES = ["own", "light", "dark", "system"] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

export const THEMES: {
  id: ThemeId;
  name: string;
  ink: string;
  /** The page color in the other tone. */
  otherInk: string;
  tone: ThemeTone;
  blurb: string;
}[] = [
  {
    id: "grafito",
    name: "Grafito",
    ink: "#12110e",
    otherInk: "#f6f2ea",
    tone: "dark",
    blurb: "Mesa de editorial: oscuro cálido, serif y un ámbar de lápiz.",
  },
  {
    id: "papel",
    name: "Papel",
    ink: "#f4efe4",
    otherInk: "#1a1410",
    tone: "light",
    blurb: "Cuaderno claro, esquinas rectas y tinta de imprenta.",
  },
  {
    id: "terminal",
    name: "Terminal",
    ink: "#070a07",
    otherInk: "#eef5ea",
    tone: "dark",
    blurb: "Fósforo verde, monoespaciada, sin un solo redondeo.",
  },
  {
    id: "taller",
    name: "Taller",
    ink: "#241910",
    otherInk: "#f8efe5",
    tone: "dark",
    blurb: "Madera y cobre, esquinas blandas de banco de trabajo.",
  },
  {
    id: "marea",
    name: "Marea",
    ink: "#07141c",
    otherInk: "#e8f4f5",
    tone: "dark",
    blurb: "Agua profunda, teal y curvas amplias.",
  },
  {
    id: "cine",
    name: "Cine",
    ink: "#090909",
    otherInk: "#f5f5f4",
    tone: "dark",
    blurb: "Sala a oscuras, rótulo rojo y encuadre cuadrado.",
  },
  {
    id: "manuscrito",
    name: "Manuscrito",
    ink: "#fbf6ec",
    otherInk: "#1d1512",
    tone: "light",
    blurb: "Hoja rayada, lectura en serif y margen de vino.",
  },
  {
    id: "plano",
    name: "Plano",
    ink: "#e7f0f6",
    otherInk: "#0c1a2a",
    tone: "light",
    blurb: "Mesa de dibujo: cuadrícula, cian técnico y mono.",
  },
  {
    id: "invernadero",
    name: "Invernadero",
    ink: "#101c16",
    otherInk: "#eef5e8",
    tone: "dark",
    blurb: "Noche vegetal, cal viva y vidrio redondeado.",
  },
  {
    id: "folleto",
    name: "Folleto",
    ink: "#f3ecdf",
    otherInk: "#1b1820",
    tone: "light",
    blurb: "Risografía: crema, magenta y un azul de impresión.",
  },
  {
    id: "noche",
    name: "Noche",
    ink: "#0d1117",
    otherInk: "#f6f8fa",
    tone: "dark",
    blurb: "Oscuro neutro: gris frío y un azul sereno, sin adornos.",
  },
  {
    id: "bosque",
    name: "Bosque",
    ink: "#141a16",
    otherInk: "#eff3ec",
    tone: "dark",
    blurb: "Verde oscuro y sobrio: pino, musgo y luz baja.",
  },
  {
    id: "menta",
    name: "Menta",
    ink: "#eaf5ee",
    otherInk: "#0e1f18",
    tone: "light",
    blurb: "Verde claro y fresco, con tinta de hoja.",
  },
  {
    id: "artico",
    name: "Ártico",
    ink: "#2e3440",
    otherInk: "#eceff4",
    tone: "dark",
    blurb: "Azul grisáceo y suave, como hielo con poca luz.",
  },
  {
    id: "violeta",
    name: "Violeta",
    ink: "#1e1a2b",
    otherInk: "#f5f1fc",
    tone: "dark",
    blurb: "Morado profundo con acento lila.",
  },
  {
    id: "contraste",
    name: "Contraste",
    ink: "#000000",
    otherInk: "#ffffff",
    tone: "dark",
    blurb: "Alto contraste: negro, blanco y amarillo, con bordes marcados.",
  },
];

const THEME_STORAGE_KEY = "grafito.theme";
const DESIGN_STORAGE_KEY = "grafito.design";
/** Whose appearance this browser keeps: another person starts from their own. */
const OWNER_STORAGE_KEY = "grafito.appearance.owner";
const KNOWN = new Set<string>(THEMES.map((theme) => theme.id));

/** What is stored and sent: the theme, and its mode when it is not its own ("papel:dark"). */
export const THEME_CHOICES = THEMES.flatMap((theme) =>
  THEME_MODES.map((mode) => themeChoice(theme.id, mode)),
);

export function themeChoice(id: ThemeId, mode: ThemeMode): string {
  return mode === "own" ? id : `${id}:${mode}`;
}

/** Reads a stored choice; the first versions stored only "dark" or "light". */
export function readChoice(value: string | null | undefined): { id: ThemeId; mode: ThemeMode } {
  const [id = "", mode = ""] = (value ?? "").split(":");
  return {
    id: id === "light" ? "papel" : KNOWN.has(id) ? (id as ThemeId) : "grafito",
    mode: (THEME_MODES as readonly string[]).includes(mode) ? (mode as ThemeMode) : "own",
  };
}

export function toneOf(own: ThemeTone, mode: ThemeMode, systemDark: boolean): ThemeTone {
  if (mode === "own") return own;
  if (mode === "system") return systemDark ? "dark" : "light";
  return mode;
}

/**
 * Inline head script applies the saved theme and design before first paint, and follows the system
 * when it changes. Generated from THEMES to avoid duplicating the catalog.
 */
export function themeBootScript(): string {
  const catalog = Object.fromEntries(
    THEMES.map((theme) => [theme.id, [theme.tone, theme.ink, theme.otherInk]]),
  );
  return `(function(){try{var all=${JSON.stringify(catalog)};var d=document.documentElement;var q=window.matchMedia("(prefers-color-scheme: dark)");var a=function(v){var p=(v||"").split(":");var t=p[0]==="light"?"papel":all[p[0]]?p[0]:"grafito";var m=${JSON.stringify(THEME_MODES)}.indexOf(p[1])>0?p[1]:"own";var o=all[t];var n=m==="own"?o[0]:m==="system"?(q.matches?"dark":"light"):m;d.dataset.theme=t;d.dataset.mode=m;d.dataset.tone=n;var e=document.querySelector('meta[name="theme-color"]');if(e)e.setAttribute("content",n===o[0]?o[1]:o[2]);};a(localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)}));q.addEventListener("change",function(){if(d.dataset.mode==="system")a(d.dataset.theme+":system");});var s=localStorage.getItem(${JSON.stringify(DESIGN_STORAGE_KEY)});if(${JSON.stringify(DESIGN_IDS)}.indexOf(s)>=0)d.dataset.design=s;}catch(e){}})();`;
}

export function currentTheme(): ThemeId {
  if (typeof document === "undefined") return "grafito";
  return readChoice(document.documentElement.dataset.theme).id;
}

export function currentMode(): ThemeMode {
  if (typeof document === "undefined") return "own";
  return readChoice(`:${document.documentElement.dataset.mode ?? ""}`).mode;
}

/** Whether the page is light now. */
export function isLightTheme(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.dataset.tone === "light";
}

export function applyTheme(id: ThemeId, mode: ThemeMode) {
  const theme = THEMES.find((item) => item.id === id) ?? THEMES[0]!;
  const systemDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const tone = toneOf(theme.tone, mode, systemDark);
  Object.assign(document.documentElement.dataset, { theme: theme.id, mode, tone });
  localStorage.setItem(THEME_STORAGE_KEY, themeChoice(theme.id, mode));
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", tone === theme.tone ? theme.ink : theme.otherInk);
}

export function currentDesign(): Design {
  if (typeof document === "undefined") return DEFAULT_DESIGN;
  const value = document.documentElement.dataset.design;
  return isDesign(value) ? value : DEFAULT_DESIGN;
}

export function applyDesign(design: Design) {
  document.documentElement.dataset.design = design;
  localStorage.setItem(DESIGN_STORAGE_KEY, design);
}

/**
 * Show the appearance kept with the account that signed in. Without one, this browser's stays,
 * unless it was somebody else's: then the default.
 */
export function followAppearance(userId: string, saved: { theme: string; design: string }) {
  try {
    const before = localStorage.getItem(OWNER_STORAGE_KEY);
    const foreign = before !== null && before !== userId;
    localStorage.setItem(OWNER_STORAGE_KEY, userId);
    if (saved.theme) {
      const { id, mode } = readChoice(saved.theme);
      applyTheme(id, mode);
    } else if (foreign) applyTheme("grafito", "own");
    if (isDesign(saved.design)) applyDesign(saved.design);
    else if (foreign) applyDesign(DEFAULT_DESIGN);
  } catch {
    // Without storage the appearance applies to this page only.
  }
}
