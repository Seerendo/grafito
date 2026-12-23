import { PERMISSION } from "@/domain/permissions";
import { WIDGET_KINDS } from "@/domain/vault/pivot";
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
    permission: PERMISSION.notesRead,
    spec: {
      name: "list_table_columns",
      description:
        "Columnas de una tabla (.tabla) que esta persona puede abrir: nombre, tipo, si una celda lleva varios valores, las opciones de una selección, la fórmula, el ancho y, en una relación, la tabla a la que apunta y la columna de ella que se muestra.",
      parameters: {
        type: "object",
        properties: { table: { type: "string", description: "Id o título de la tabla" } },
        required: ["table"],
      },
    },
    run: (vault, args) => vault.tableColumns(text(args, "table")),
  },
  {
    permission: PERMISSION.notesEdit,
    writes: true,
    spec: {
      name: "add_table_column",
      description:
        "Añade una columna a una tabla que esta persona puede editar. Tipos: text (texto), identifier (único en la tabla), number, date (fecha, la del calendario), time (hora), select (selección; con multiple = sí, selección múltiple), checkbox (casilla), link (vínculo a notas, archivos o portafolios), relation (filas de otra tabla: mejor con link_tables), user (usuarios de Grafito), event (eventos del calendario), file (adjuntos) y formula. Si la tabla es de solo lectura, no la añade.",
      parameters: {
        type: "object",
        properties: {
          table: { type: "string", description: "Id o título de la tabla" },
          name: { type: "string", description: "Nombre de la columna, distinto de las otras" },
          type: {
            type: "string",
            description:
              "Tipo de la columna (text, number, date, select, user…, o su nombre en español); vacío para texto",
          },
          choices: {
            type: "string",
            description: "Opciones de una selección, separadas por comas",
          },
          multiple: {
            type: "string",
            description:
              "sí: cada celda lleva varios valores (select, user, relation, event); no: uno solo. Vacío: una selección lleva uno y lo demás varios",
          },
          formula: {
            type: "string",
            description:
              "Fórmula de una columna formula; cita otras columnas entre llaves, como {Precio} * 2",
          },
          related_table: {
            type: "string",
            description: "En una relación, id o título de la otra tabla (de la misma bóveda)",
          },
          shown_column: {
            type: "string",
            description:
              "En una relación, la columna de la otra tabla que se muestra; vacío para su primera de texto",
          },
          width: {
            type: "number",
            description: "Ancho en píxeles (60 a 1200); vacío para el de siempre",
          },
        },
        required: ["table", "name"],
      },
    },
    run: (vault, args) =>
      vault.saveTableColumn({
        ref: text(args, "table"),
        name: text(args, "name"),
        type: text(args, "type"),
        choices: text(args, "choices"),
        multiple: args.multiple,
        formula: text(args, "formula"),
        relatedRef: text(args, "related_table"),
        shownColumn: text(args, "shown_column"),
        width: args.width,
      }),
  },
  {
    permission: PERMISSION.notesEdit,
    writes: true,
    spec: {
      name: "update_table_column",
      description:
        "Cambia una columna de una tabla que esta persona puede editar: su nombre, su tipo (las celdas se convierten como en la tabla; lo que no encaja se vacía), sus opciones, si lleva varios valores, su fórmula, su ancho o, en una relación, la tabla y la columna que se muestra. Lo que no se escribe se queda como estaba. Si la tabla es de solo lectura, no cambia nada.",
      parameters: {
        type: "object",
        properties: {
          table: { type: "string", description: "Id o título de la tabla" },
          column: { type: "string", description: "Nombre o id de la columna que se cambia" },
          new_name: { type: "string", description: "Nombre nuevo; vacío para dejarlo" },
          type: { type: "string", description: "Tipo nuevo; vacío para dejarlo" },
          choices: {
            type: "string",
            description:
              "Opciones de una selección, separadas por comas; sustituyen a las que había",
          },
          multiple: {
            type: "string",
            description: "sí o no: si cada celda lleva varios valores; con no, se queda el primero",
          },
          formula: { type: "string", description: "Fórmula nueva de una columna formula" },
          related_table: {
            type: "string",
            description: "En una relación, id o título de la otra tabla",
          },
          shown_column: {
            type: "string",
            description: "En una relación, la columna de la otra tabla que se muestra",
          },
          width: { type: "number", description: "Ancho en píxeles (60 a 1200)" },
        },
        required: ["table", "column"],
      },
    },
    run: async (vault, args) => {
      if (!text(args, "column").trim())
        return {
          result: { error: "Indica la columna que se cambia (column)." },
          event: { label: "No cambió la columna", ok: false },
        };
      return vault.saveTableColumn({
        ref: text(args, "table"),
        column: text(args, "column"),
        name: text(args, "new_name"),
        type: text(args, "type"),
        choices: text(args, "choices"),
        multiple: args.multiple,
        formula: text(args, "formula"),
        relatedRef: text(args, "related_table"),
        shownColumn: text(args, "shown_column"),
        width: args.width,
      });
    },
  },
  {
    permission: PERMISSION.notesEdit,
    writes: true,
    spec: {
      name: "link_tables",
      description:
        "Relaciona una tabla con otra de la misma bóveda: crea en table una columna de relación (o cambia la que se llame como column) cuyas celdas eligen filas de related_table y muestran la columna shown_column de esas filas. Si la tabla es de solo lectura, no cambia nada.",
      parameters: {
        type: "object",
        properties: {
          table: { type: "string", description: "Id o título de la tabla que lleva la relación" },
          related_table: {
            type: "string",
            description: "Id o título de la tabla cuyas filas se eligen",
          },
          column: {
            type: "string",
            description:
              "Nombre de la columna de relación; si ya existe, se cambia. Vacío: el título de la otra tabla",
          },
          shown_column: {
            type: "string",
            description:
              "Columna de related_table que se muestra en las celdas; vacío para su primera de texto",
          },
          multiple: {
            type: "string",
            description: "sí: cada celda elige varias filas (lo de siempre); no: una sola",
          },
        },
        required: ["table", "related_table"],
      },
    },
    run: (vault, args) =>
      vault.linkTables({
        ref: text(args, "table"),
        relatedRef: text(args, "related_table"),
        column: text(args, "column"),
        shownColumn: text(args, "shown_column"),
        multiple: args.multiple,
      }),
  },
  {
    permission: PERMISSION.notesEdit,
    writes: true,
    destructive: true,
    spec: {
      name: "delete_table_column",
      description:
        "Borra una columna de una tabla que esta persona puede editar, con sus valores en todas las filas; no se puede deshacer. Antes dile a la persona qué columna es y espera a que confirme; luego repite su nombre en confirm.",
      parameters: {
        type: "object",
        properties: {
          table: { type: "string", description: "Id o título de la tabla" },
          column: { type: "string", description: "Nombre o id de la columna" },
          confirm: {
            type: "string",
            description: "El nombre de la columna, una vez que la persona lo confirmó",
          },
        },
        required: ["table", "column", "confirm"],
      },
    },
    run: (vault, args) =>
      vault.deleteTableColumn(text(args, "table"), text(args, "column"), text(args, "confirm")),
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
  {
    permission: PERMISSION.notesEdit,
    writes: true,
    spec: {
      name: "move_table_column",
      description:
        "Mueve una columna de una tabla que esta persona puede editar: indica before o after (el nombre de otra columna) o position (desde 1). Cambia el orden para todos los que abren la tabla. Si la tabla es de solo lectura, no cambia nada.",
      parameters: {
        type: "object",
        properties: {
          table: { type: "string", description: "Id o título de la tabla" },
          column: { type: "string", description: "Nombre o id de la columna que se mueve" },
          before: { type: "string", description: "Columna delante de la que queda" },
          after: { type: "string", description: "Columna detrás de la que queda" },
          position: { type: "number", description: "Posición desde 1, si no hay before ni after" },
        },
        required: ["table", "column"],
      },
    },
    run: (vault, args) =>
      vault.moveTableColumn(text(args, "table"), {
        column: text(args, "column"),
        before: text(args, "before"),
        after: text(args, "after"),
        position: args.position,
      }),
  },
  {
    permission: PERMISSION.notesRead,
    spec: {
      name: "list_table_charts",
      description:
        "Gráficos del panel de una tabla (.tabla) que esta persona puede abrir, en su orden: id, título, tipo, columnas que usa, cálculo y tamaño.",
      parameters: {
        type: "object",
        properties: { table: { type: "string", description: "Id o título de la tabla" } },
        required: ["table"],
      },
    },
    run: (vault, args) => vault.tableCharts(text(args, "table")),
  },
  {
    permission: PERMISSION.notesEdit,
    writes: true,
    spec: {
      name: "save_table_chart",
      description:
        "Añade un gráfico al panel de una tabla que esta persona puede editar o, con chart, cambia uno: lo que no se escribe se queda como estaba. También cambia su tamaño. Si la tabla es de solo lectura, no cambia nada.",
      parameters: {
        type: "object",
        properties: {
          table: { type: "string", description: "Id o título de la tabla" },
          chart: {
            type: "string",
            description: "Id, título o posición del gráfico que se cambia; vacío para añadir uno",
          },
          title: { type: "string", description: "Título; vacío para el que sale de sus columnas" },
          kind: { type: "string", description: `Tipo: ${WIDGET_KINDS.join(", ")}. Vacío: bars` },
          group_by: {
            type: "string",
            description:
              "Columna por la que se agrupan las filas (una fecha en line, area y kpi; números en scatter)",
          },
          split_by: {
            type: "string",
            description:
              "Segunda columna, que separa en series o en columnas; ninguna para quitarla",
          },
          value: {
            type: "string",
            description: "Columna de números que se calcula; no hace falta para contar",
          },
          calculate: {
            type: "string",
            description:
              "Cálculo: count, sum, avg, min o max. Vacío: suma si hay value, y si no cuenta",
          },
          dates: {
            type: "string",
            description: "Cómo se agrupan las fechas: day, month, quarter o year",
          },
          goal: { type: "number", description: "Meta: gauge la necesita y kpi puede llevarla" },
          width: { type: "number", description: "Ancho en columnas, de 1 a 4" },
          height: {
            type: "number",
            description: "Alto en pasos de 64 píxeles, de 2 a 14; 0 para el que pida su contenido",
          },
        },
        required: ["table"],
      },
    },
    run: (vault, args) =>
      vault.saveTableChart(text(args, "table"), {
        chart: text(args, "chart"),
        title: text(args, "title"),
        kind: text(args, "kind"),
        groupBy: text(args, "group_by"),
        splitBy: text(args, "split_by"),
        value: text(args, "value"),
        calculate: text(args, "calculate"),
        dates: text(args, "dates"),
        goal: args.goal,
        width: args.width,
        height: args.height,
      }),
  },
  {
    permission: PERMISSION.notesEdit,
    writes: true,
    spec: {
      name: "create_table_dashboard",
      description:
        "Hace el panel de una tabla que esta persona puede editar de una vez: con charts, los gráficos que se digan; sin charts, los que piden sus columnas (totales, evolución por fecha y reparto por categorías). Si alguno está mal, no añade ninguno.",
      parameters: {
        type: "object",
        properties: {
          table: { type: "string", description: "Id o título de la tabla" },
          charts: {
            type: "string",
            description:
              'JSON: lista de gráficos en orden, con los campos de save_table_chart, por ejemplo [{"kind":"number","value":"Importe"},{"kind":"columns","group_by":"Zona","value":"Importe","width":2}]. Vacío para que los proponga Grafito',
          },
          replace: {
            type: "boolean",
            description: "true: quita antes los gráficos que tenía; si no, van detrás de ellos",
          },
        },
        required: ["table"],
      },
    },
    run: (vault, args) =>
      vault.createTableDashboard(text(args, "table"), {
        charts: args.charts,
        replace: args.replace === true || args.replace === "true",
      }),
  },
  {
    permission: PERMISSION.notesEdit,
    writes: true,
    spec: {
      name: "move_table_chart",
      description:
        "Mueve un gráfico del panel de una tabla que esta persona puede editar a otra posición (desde 1).",
      parameters: {
        type: "object",
        properties: {
          table: { type: "string", description: "Id o título de la tabla" },
          chart: { type: "string", description: "Id, título o posición del gráfico" },
          position: { type: "number", description: "Posición nueva, desde 1" },
        },
        required: ["table", "chart", "position"],
      },
    },
    run: (vault, args) =>
      vault.moveTableChart(text(args, "table"), text(args, "chart"), Number(args.position) || 1),
  },
  {
    permission: PERMISSION.notesEdit,
    writes: true,
    spec: {
      name: "remove_table_chart",
      description:
        "Quita un gráfico del panel de una tabla que esta persona puede editar. No borra ningún dato de la tabla.",
      parameters: {
        type: "object",
        properties: {
          table: { type: "string", description: "Id o título de la tabla" },
          chart: { type: "string", description: "Id, título o posición del gráfico" },
        },
        required: ["table", "chart"],
      },
    },
    run: (vault, args) => vault.removeTableChart(text(args, "table"), text(args, "chart")),
  },
];
