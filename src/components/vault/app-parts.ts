import type { AppItem } from "@/domain/vault/app";

/** What a page can be made of. */
export type Part = AppItem["type"] | "filter" | "canvas";

export const PARTS: readonly { part: Part; name: string; use: string }[] = [
  { part: "canvas", name: "Lienzo", use: "El fondo de la página" },
  { part: "chart", name: "Gráfico", use: "Barras, líneas, anillo…" },
  { part: "list", name: "Lista", use: "Filas de una tabla" },
  { part: "filter", name: "Filtro", use: "Elegir qué se ve" },
  { part: "text", name: "Texto", use: "Títulos y párrafos" },
  { part: "slicer", name: "Segmentación", use: "Un filtro a la vista" },
  { part: "image", name: "Imagen", use: "Un logotipo o una foto" },
  { part: "shape", name: "Forma", use: "Recuadros y líneas" },
  { part: "link", name: "Botón", use: "Ir a otra página" },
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
