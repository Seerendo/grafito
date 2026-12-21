import { PERMISSION } from "@/domain/permissions";
import { namedCells, text } from "./args.ts";
import type { Tool } from "./tool.ts";

/** Table tools read rows and add/update cells when the document is editable. */
export const tableTools: Tool[] = [
  {
    permission: PERMISSION.filesUpload,
    writes: true,
    spec: {
      name: "create_table",
      description:
        "Crea una tabla (.tabla) vacía donde esta persona puede añadir archivos. columns son nombres de columnas de texto separados por comas; vacío deja la tabla sin columnas. Si el sitio es de solo lectura, no la crea.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Título de la tabla" },
          portfolio_id: {
            type: "string",
            description: "Id, nombre o ruta del portafolio; vacío para la Carpeta Personal",
          },
          columns: {
            type: "string",
            description: 'Nombres separados por comas, por ejemplo "Estado, Importe, Fecha"',
          },
        },
        required: ["title"],
      },
    },
    run: (vault, args) =>
      vault.createDataTable({
        title: text(args, "title"),
        portfolio: text(args, "portfolio_id") || text(args, "portfolio"),
        columns: text(args, "columns"),
      }),
  },
  {
    permission: PERMISSION.filesUpload,
    writes: true,
    spec: {
      name: "create_office_file",
      description:
        "Crea un archivo de Office en blanco (documento .docx, hoja de cálculo .xlsx o presentación .pptx) donde esta persona puede añadir archivos, para abrirlo y editarlo en el editor de Office de Grafito. Sale vacío: el contenido se escribe en el editor. Si el sitio es de solo lectura, no lo crea.",
      parameters: {
        type: "object",
        properties: {
          kind: {
            type: "string",
            description: "document (.docx), spreadsheet (.xlsx) o presentation (.pptx)",
          },
          title: {
            type: "string",
            description:
              "Nombre del archivo sin extensión; vacío usa Documento, Hoja de cálculo o Presentación",
          },
          portfolio_id: {
            type: "string",
            description: "Id, nombre o ruta del portafolio; vacío para la Carpeta Personal",
          },
          language: {
            type: "string",
            description:
              "es: A4, texto en español y hoja Hoja1; en: carta, inglés y Sheet1. Vacío usa el idioma de la cuenta",
          },
        },
        required: ["kind"],
      },
    },
    run: (vault, args) =>
      vault.createOfficeFile({
        kind: text(args, "kind"),
        title: text(args, "title"),
        portfolio: text(args, "portfolio_id") || text(args, "portfolio"),
        language: text(args, "language"),
      }),
  },
  {
    permission: PERMISSION.notesRead,
    spec: {
      name: "query_table",
      description:
        "Lee filas de una tabla (.tabla) que esta persona puede abrir. Filtra por texto opcional. Devuelve como mucho 40 filas, con las columnas por su nombre. Las fórmulas llegan ya calculadas.",
      parameters: {
        type: "object",
        properties: {
          table: { type: "string", description: "Id o título de la tabla" },
          query: {
            type: "string",
            description: "Texto que debe aparecer en la fila; vacío para las primeras",
          },
          limit: { type: "number", description: "Máximo de filas (1 a 40)" },
        },
        required: ["table"],
      },
    },
    run: (vault, args) =>
      vault.queryTable({
        ref: text(args, "table"),
        query: text(args, "query"),
        limit: Number(args.limit) || undefined,
      }),
  },
  {
    permission: PERMISSION.notesEdit,
    writes: true,
    spec: {
      name: "add_table_row",
      description:
        "Añade una fila a una tabla que esta persona puede editar. cells es un objeto JSON en texto: las claves son los nombres de las columnas. Una relación o un usuario se escriben por su nombre exacto, y un evento por su id. Si la tabla es de solo lectura, no añade nada.",
      parameters: {
        type: "object",
        properties: {
          table: { type: "string", description: "Id o título de la tabla" },
          cells: {
            type: "string",
            description:
              'Objeto JSON en texto. Las claves son los nombres de las columnas. Ejemplo: {"Estado":"pendiente","Importe":12}',
          },
        },
        required: ["table", "cells"],
      },
    },
    run: async (vault, args) => {
      const cells = namedCells(args);
      if (!cells) {
        return {
          result: {
            error: 'cells tiene que ser un objeto JSON, por ejemplo {"Estado":"pendiente"}.',
          },
          event: { label: "La fila no se pudo leer", ok: false },
        };
      }
      return vault.addTableRow({ ref: text(args, "table"), cells });
    },
  },
  {
    permission: PERMISSION.notesEdit,
    writes: true,
    spec: {
      name: "set_table_cell",
      description:
        "Cambia una celda de una tabla que esta persona puede editar. La fila se indica por su id (el de query_table) y la columna por su nombre. Si solo puede ver la tabla, no cambia nada.",
      parameters: {
        type: "object",
        properties: {
          table: { type: "string", description: "Id o título de la tabla" },
          row_id: { type: "string", description: "Id de la fila" },
          column: { type: "string", description: "Nombre de la columna" },
          value: {
            type: "string",
            description:
              "Valor nuevo como texto (número, fecha AAAA-MM-DD, sí/no, el nombre exacto de la fila relacionada o del usuario, el id del evento). En una columna de varios valores, sepáralos con comas. Vacío para borrar la celda.",
          },
        },
        required: ["table", "row_id", "column"],
      },
    },
    run: (vault, args) =>
      vault.setTableCell({
        ref: text(args, "table"),
        rowId: text(args, "row_id"),
        column: text(args, "column"),
        value: args.value ?? null,
      }),
  },
  {
    permission: PERMISSION.notesEdit,
    writes: true,
    destructive: true,
    spec: {
      name: "delete_table_row",
      description:
        "Elimina una fila de una tabla que esta persona puede editar; queda en el historial de la fila. Antes dile a la persona qué fila es y espera a que confirme; luego repite su row_id en confirm.",
      parameters: {
        type: "object",
        properties: {
          table: { type: "string", description: "Id o título de la tabla" },
          row_id: { type: "string", description: "Id de la fila (el de query_table)" },
          confirm: {
            type: "string",
            description: "El mismo row_id, una vez que la persona lo confirmó",
          },
        },
        required: ["table", "row_id", "confirm"],
      },
    },
    run: (vault, args) =>
      vault.deleteTableRow(text(args, "table"), text(args, "row_id"), text(args, "confirm")),
  },
];
