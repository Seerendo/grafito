import type { AppItem } from "@/domain/vault/app";

/** What a page can be made of. */
export type Part = AppItem["type"] | "filter" | "canvas" | "cards" | "selector" | "period";

/** Those that take their data from a table. */
export const FROM_TABLE: readonly Part[] = [
  "chart",
  "list",
  "cards",
  "filter",
  "slicer",
  "selector",
  "period",
];

export const PARTS: readonly { part: Part; name: string; use: string }[] = [
  { part: "canvas", name: "Lienzo", use: "El fondo de la página" },
  { part: "chart", name: "Gráfico", use: "Barras, líneas, anillo…" },
  { part: "list", name: "Lista", use: "Filas de una tabla" },
  { part: "cards", name: "Tarjetas", use: "Cada fila, una ficha" },
  { part: "search", name: "Buscador", use: "Encontrar filas al escribir" },
  { part: "selector", name: "Selector", use: "Elegir un solo valor" },
  { part: "period", name: "Período", use: "Hoy, semana, mes o año" },
  { part: "filter", name: "Filtro", use: "Elegir qué se ve" },
  { part: "text", name: "Texto", use: "Títulos y párrafos" },
  { part: "slicer", name: "Segmentación", use: "Un filtro a la vista" },
  { part: "image", name: "Imagen", use: "Un logotipo o una foto" },
  { part: "shape", name: "Forma", use: "Recuadros y líneas" },
  { part: "link", name: "Botón", use: "Ir a otra página" },
  { part: "web", name: "Enlace", use: "Abrir una dirección web" },
  { part: "reset", name: "Limpiar filtros", use: "Volver a verlo todo" },
];

/** The colors of texts and shapes, in the order of the theme. */
export const COLOR_NAMES = [
  "Azul",
  "Naranja",
  "Verde azulado",
  "Amarillo",
  "Rosa",
  "Verde",
  "Violeta",
  "Rojo",
];
