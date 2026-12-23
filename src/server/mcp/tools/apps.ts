import { PERMISSION } from "@/domain/permissions";
import { CANVAS_COLORS, CANVAS_COLUMNS, CANVAS_PATTERNS } from "@/domain/vault/app-canvas";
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
    permission: PERMISSION.filesUpload,
    writes: true,
    spec: {
      name: "create_app_from_tables",
      description:
        "Crea una aplicación (.aplicacion) ya hecha a partir de una o varias tablas: una página por tabla con un buscador, selectores, los gráficos que piden sus columnas y la lista de filas. Queda junto a la primera tabla. Después se cambia con save_app_page y save_app_card. Las tablas no cambian.",
      parameters: {
        type: "object",
        properties: {
          tables: {
            type: "string",
            description: 'JSON: lista de ids o títulos de tablas, por ejemplo ["Ventas","Metas"]',
          },
          title: {
            type: "string",
            description: "Título de la aplicación; vacío para el de la primera tabla",
          },
          portfolio_id: {
            type: "string",
            description: "Id, nombre o ruta del portafolio; vacío para el de la primera tabla",
          },
        },
        required: ["tables"],
      },
    },
    run: (vault, args) =>
      vault.createApplicationFrom({
        title: text(args, "title"),
        tables: args.tables,
        portfolio: text(args, "portfolio_id"),
      }),
  },
  {
    permission: PERMISSION.notesRead,
    spec: {
      name: "read_app",
      description:
        "Páginas de una aplicación (.aplicacion) que esta persona puede abrir: su lienzo, sus filtros y sus componentes, con las tablas y columnas que usan y dónde está cada uno. Los datos se leen con query_table.",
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
            description: `JSON: lista de tarjetas en orden. Gráfico: {"type":"chart","table":"Ventas","kind":"columns","group_by":"Zona","split_by":"","value":"Importe","calculate":"sum","dates":"month","title":""}; kind es ${WIDGET_KINDS.join(", ")}; gauge necesita goal, la meta, y kpi puede llevarla. Lista de filas: {"type":"list","table":"Ventas","columns":["Zona","Importe"],"look":"table"}; look es table o cards, una ficha por fila. Segmentación, un filtro a la vista: {"type":"slicer","table":"Ventas","column":"Zona","look":"list"}; look es list, buttons o menu, que dejan elegir varios; one o tabs, uno solo; y period, para una fecha: hoy, semana, mes y año. Buscador, que deja las filas que dicen lo escrito: {"type":"search","title":""}. Botón que limpia los filtros: {"type":"reset"}. Enlace a una dirección web: {"type":"web","url":"https://…","title":""}. Texto: {"type":"text","text":"# Título"}. Forma: {"type":"shape","shape":"box","color":1,"text":""}; shape es box, circle o line y color va de 0 (gris) a 8. Botón a otra página que ya existe: {"type":"button","page":"Detalle","title":""}. En una página con lienzo, x, y, w y h dicen dónde está y qué tamaño tiene: x y w de 0 a ${CANVAS_COLUMNS} columnas, y y h en filas de 16 píxeles; sin ellos se le busca sitio. Sin lienzo van una tras otra, con width (1 a 4) y height (2 a 14, en pasos de 64 píxeles). Con el id de una que ya estaba, se conserva lo que no se diga`,
          },
          filters: {
            type: "string",
            description:
              'JSON: columnas por las que quien la abre puede filtrar, por ejemplo [{"table":"Ventas","column":"Zona"}]. También filtran las otras tablas con una columna del mismo nombre y tipo',
          },
          canvas: {
            type: "string",
            description: `JSON del lienzo, el fondo sobre el que los componentes van donde se quiera: {"background":"blue","pattern":"dots"}; background es ${CANVAS_COLORS.join(", ")}; pattern es ${CANVAS_PATTERNS.join(", ")}. «none» lo quita y los componentes vuelven a ir uno tras otro; vacío lo deja como está`,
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
        canvas: args.canvas,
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
  {
    permission: PERMISSION.notesEdit,
    writes: true,
    spec: {
      name: "set_app_tables",
      description:
        "Elige las tablas de las que una aplicación saca sus datos: pueden ser varias. Quien la diseña a mano las tiene así a mano. Las que ya usa alguna página se quedan, se digan o no.",
      parameters: {
        type: "object",
        properties: {
          app: { type: "string", description: "Id o título de la aplicación" },
          tables: {
            type: "string",
            description: 'JSON: lista de ids o títulos de tablas, por ejemplo ["Ventas","Metas"]',
          },
        },
        required: ["app", "tables"],
      },
    },
    run: (vault, args) => vault.chooseApplicationTables(text(args, "app"), args.tables),
  },
  {
    permission: PERMISSION.notesEdit,
    writes: true,
    spec: {
      name: "save_app_card",
      description:
        "Añade un componente a una página de una aplicación o cambia uno: lo mueve, le da otro tamaño o cambia lo que muestra, sin tocar los demás. De lo que no se diga, se queda lo que tenía.",
      parameters: {
        type: "object",
        properties: {
          app: { type: "string", description: "Id o título de la aplicación" },
          page: { type: "string", description: "Nombre, id o posición de la página" },
          card: {
            type: "string",
            description:
              "Id, título o posición del componente que se cambia; vacío para añadir uno",
          },
          content: {
            type: "string",
            description:
              'JSON del componente, como los de cards en save_app_page, por ejemplo {"x":24,"y":0,"w":24,"h":20} para moverlo o {"kind":"donut"} para cambiar el gráfico. En una página sin lienzo, darle x, y, w o h se lo pone',
          },
          position: {
            type: "number",
            description:
              "Su orden desde 1; en un lienzo, el que va después se dibuja encima. Vacío para no cambiarlo",
          },
        },
        required: ["app", "page"],
      },
    },
    run: (vault, args) =>
      vault.saveApplicationCard(text(args, "app"), {
        page: text(args, "page"),
        card: text(args, "card"),
        content: args.content,
        position: args.position,
      }),
  },
  {
    permission: PERMISSION.notesEdit,
    writes: true,
    destructive: true,
    spec: {
      name: "remove_app_card",
      description:
        "Quita un componente de una página de una aplicación que esta persona puede editar. Las tablas no cambian. No se puede deshacer.",
      parameters: {
        type: "object",
        properties: {
          app: { type: "string", description: "Id o título de la aplicación" },
          page: { type: "string", description: "Nombre, id o posición de la página" },
          card: { type: "string", description: "Id, título o posición del componente" },
        },
        required: ["app", "page", "card"],
      },
    },
    run: (vault, args) =>
      vault.removeApplicationCard(text(args, "app"), {
        page: text(args, "page"),
        card: text(args, "card"),
      }),
  },
];
