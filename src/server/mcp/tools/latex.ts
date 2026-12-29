import { PERMISSION } from "@/domain/permissions";
import { text } from "./args.ts";
import type { Tool } from "./tool.ts";

/**
 * LaTeX documents from an assistant: a .tex file and not a note, which Grafito shows beside its
 * PDF. Each one is compiled when it is saved, so what does not come out is known at once.
 */
export const latexTools: Tool[] = [
  {
    permission: PERMISSION.filesUpload,
    extension: "latex",
    writes: true,
    spec: {
      name: "create_latex",
      description:
        "Crea un documento LaTeX (.tex) con su contenido, que Grafito edita y muestra con su PDF al lado. Úsala siempre que pidan LaTeX o un .tex, también al convertir una nota Markdown: no lo guardes dentro de una nota. Lo compila al guardarlo: si compiles es false, queda guardado; corrígelo con update_latex según compile_error y log. Es un solo archivo completo, de \\documentclass a \\end{document}, sin \\input ni imágenes de fuera ni --shell-escape (minted no funciona; usa listings). Los diagramas (C4, flujo, secuencia, Gantt) se hacen con TikZ, pgfplots o pgfgantt; las tablas con longtable, tabularx o booktabs. Usa pdfLaTeX; para XeLaTeX, la primera línea es % !TEX program = xelatex.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Nombre del documento, sin extensión" },
          content: { type: "string", description: "Código LaTeX completo" },
          portfolio_id: {
            type: "string",
            description: "Id, nombre o ruta del portafolio; vacío para la Carpeta Personal",
          },
        },
        required: ["title", "content"],
      },
    },
    run: (vault, args) =>
      vault.createLatex({
        title: text(args, "title"),
        content: text(args, "content"),
        portfolio: text(args, "portfolio_id") || text(args, "portfolio"),
      }),
  },
  {
    permission: PERMISSION.notesEdit,
    extension: "latex",
    writes: true,
    spec: {
      name: "update_latex",
      description:
        "Cambia un documento LaTeX (.tex) que esta persona puede editar y lo vuelve a compilar: con find y replace cambia solo un fragmento, que tiene que estar una vez; con content reemplaza el documento entero. Queda como una versión nueva. Para leerlo, read_note. Devuelve compiles y, si falla, compile_error y log.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "Id del documento LaTeX, o su título" },
          find: {
            type: "string",
            description: "Fragmento que se cambia, igual que está en el documento",
          },
          replace: {
            type: "string",
            description: "Lo que va en lugar de find; vacío para quitarlo",
          },
          content: { type: "string", description: "Código LaTeX completo, si no se usa find" },
        },
        required: ["id"],
      },
    },
    run: (vault, args) =>
      vault.updateLatex({
        ref: text(args, "id"),
        content: text(args, "content"),
        find: text(args, "find"),
        replace: text(args, "replace"),
      }),
  },
  {
    permission: PERMISSION.filesUpload,
    extension: "latex",
    writes: true,
    spec: {
      name: "save_latex_pdf",
      description:
        "Compila un documento LaTeX (.tex) y guarda su PDF como archivo, junto a él o en otro portafolio. Solo hace falta si piden el PDF como archivo aparte: en Grafito el documento ya se ve con su PDF al lado.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "Id del documento LaTeX, o su título" },
          portfolio_id: {
            type: "string",
            description: "Id, nombre o ruta del portafolio; vacío para dejarlo junto al documento",
          },
          replace: {
            type: "boolean",
            description:
              "true para guardarlo como versión nueva del PDF que ya hay ahí con ese nombre",
          },
        },
        required: ["id"],
      },
    },
    run: (vault, args) =>
      vault.saveLatexPdf({
        ref: text(args, "id"),
        portfolio: text(args, "portfolio_id") || text(args, "portfolio"),
        replace: args.replace === true || args.replace === "true",
      }),
  },
];
