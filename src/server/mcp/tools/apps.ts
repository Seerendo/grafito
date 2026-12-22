import { PERMISSION } from "@/domain/permissions";
import { WIDGET_KINDS } from "@/domain/vault/pivot";
import { text } from "./args.ts";
import type { Tool } from "./tool.ts";

/** Applications: pages of charts, lists and text on the rows of tables. */
export const appTools: Tool[] = [
  {
    permission: PERMISSION.filesUpload,
    writes: true,
    spec: {
      name: "create_app",
      description:
        "Crea una aplicación (.aplicacion) vacía: páginas navegables con gráficos, listas y filtros sobre los datos de las tablas. Después se le añaden páginas con save_app_page. Créala junto a sus tablas: quien la abra compartida solo ve las tablas que también tenga compartidas. Si el sitio es de solo lectura, no la crea.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Título de la aplicación" },
          portfolio_id: {
            type: "string",
            description: "Id, nombre o ruta del portafolio; vacío para la Carpeta Personal",
          },
        },
        required: ["title"],
      },
    },
    run: (vault, args) =>
      vault.createApplication({
        title: text(args, "title"),
        portfolio: text(args, "portfolio_id") || text(args, "portfolio"),
      }),
  },
  {
    permission: PERMISSION.notesRead,
    spec: {
      name: "read_app",
      description:
        "Páginas de una aplicación (.aplicacion) que esta persona puede abrir: sus filtros y sus tarjetas, con las tablas y columnas que usan. Los datos se leen con query_table.",
      parameters: {
        type: "object",
        properties: { app: { type: "string", description: "Id o título de la aplicación" } },
        required: ["app"],
      },
    },
    run: (vault, args) => vault.readApplication(text(args, "app")),
  },
  {
    permission: PERMISSION.notesEdit,
    writes: true,
    spec: {
      name: "save_app_page",
      description:
        "Añade una página a una aplicación que esta persona puede editar o, si ya hay una con ese nombre, la cambia. cards y filters sustituyen a los que tenía; si no se escriben, se quedan. Si la aplicación es de solo lectura, no cambia nada.",
      parameters: {
        type: "object",
        properties: {
          app: { type: "string", description: "Id o título de la aplicación" },
          page: { type: "string", description: "Nombre, id o posición de la página" },
          name: { type: "string", description: "Nombre nuevo, para cambiárselo" },
          position: { type: "number", description: "Posición desde 1; vacío para no moverla" },
          cards: {
            type: "string",
            description: `JSON: lista de tarjetas en orden. Gráfico: {"type":"chart","table":"Ventas","kind":"columns","group_by":"Zona","split_by":"","value":"Importe","calculate":"sum","dates":"month","title":""}; kind es ${WIDGET_KINDS.join(", ")}. Lista de filas: {"type":"list","table":"Ventas","columns":["Zona","Importe"]}. Texto: {"type":"text","text":"# Título"}. Botón a otra página que ya existe: {"type":"button","page":"Detalle","title":""}. Todas admiten width (1 a 4) y height (2 a 14, en pasos de 64 píxeles)`,
          },
          filters: {
            type: "string",
            description:
              'JSON: columnas por las que quien la abre puede filtrar, por ejemplo [{"table":"Ventas","column":"Zona"}]. También filtran las otras tablas con una columna del mismo nombre y tipo',
          },
        },
        required: ["app", "page"],
      },
    },
    run: (vault, args) =>
      vault.saveApplicationPage(text(args, "app"), {
        page: text(args, "page"),
        name: text(args, "name"),
        position: args.position,
        cards: args.cards,
        filters: args.filters,
      }),
  },
  {
    permission: PERMISSION.notesEdit,
    writes: true,
    destructive: true,
    spec: {
      name: "remove_app_page",
      description:
        "Quita una página de una aplicación que esta persona puede editar. Las tablas no cambian. No se puede deshacer.",
      parameters: {
        type: "object",
        properties: {
          app: { type: "string", description: "Id o título de la aplicación" },
          page: { type: "string", description: "Nombre, id o posición de la página" },
        },
        required: ["app", "page"],
      },
    },
    run: (vault, args) => vault.removeApplicationPage(text(args, "app"), text(args, "page")),
  },
];
