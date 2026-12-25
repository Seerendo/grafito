/**
 * What the Spanish of Excalidraw 0.18 does not have and was shown in English. Only what is
 * missing there: its own words are kept. Its links to other services are left out, because
 * Grafito does not show them. `vite.config.ts` adds these to Excalidraw's file of Spanish.
 */
type Words = { [key: string]: string | Words };

export const excalidrawSpanish: Words = {
  labels: {
    changeStroke: "Cambiar el color del trazo",
    changeBackground: "Cambiar el color de fondo",
    arrowhead_crowfoot_many: "Pata de gallo (muchos)",
    arrowhead_crowfoot_one: "Pata de gallo (uno)",
    arrowhead_crowfoot_one_or_many: "Pata de gallo (uno o muchos)",
    more_options: "Más opciones",
    arrowtypes: "Tipo de flecha",
    arrowtype_sharp: "Flecha recta",
    arrowtype_round: "Flecha curva",
    arrowtype_elbowed: "Flecha en ángulo",
    clearCanvas: "Limpiar el lienzo",
    toggleGrid: "Mostrar u ocultar la cuadrícula",
    loadScene: "Cargar una escena desde un archivo",
    showFonts: "Mostrar el selector de fuentes",
    theme: "Tema",
    link: {
      hint: "Escribe o pega aquí el enlace",
      goToElement: "Ir al elemento de destino",
    },
    lineEditor: { editArrow: "Editar la flecha" },
    zoomToFitViewport: "Ajustar el zoom a la ventana",
    zoomToFitSelection: "Ajustar el zoom a la selección",
    zoomToFit: "Ajustar el zoom a todos los elementos",
    autoResize: "Ajustar el tamaño al texto",
    imageCropping: "Recorte de imagen",
    unCroppedDimension: "Tamaño sin recortar",
    copyElementLink: "Copiar el enlace al objeto",
    linkToElement: "Enlazar con un objeto",
    wrapSelectionInFrame: "Meter la selección en un marco",
  },
  elementLink: {
    title: "Enlazar con un objeto",
    desc: "Haz clic en una forma del lienzo o pega un enlace.",
    notFound: "El objeto enlazado no está en el lienzo.",
  },
  search: {
    title: "Buscar en el lienzo",
    noMatch: "Sin resultados…",
    singleResult: "resultado",
    multipleResults: "resultados",
    placeholder: "Buscar texto en el lienzo…",
  },
  buttons: {
    copyLink: "Copiar el enlace",
    systemMode: "Como el sistema",
    embed: "Activar o desactivar la inserción",
  },
  errors: {
    saveLibraryError:
      "No se pudo guardar la biblioteca. Guárdala en un archivo de tu equipo para no perder los cambios.",
    imageToolNotSupported: "Las imágenes están desactivadas.",
    libraryElementTypeError: {
      embeddable: "Los elementos insertados no se pueden añadir a la biblioteca.",
      image: "Todavía no se pueden añadir imágenes a la biblioteca.",
    },
  },
  toolBar: { frame: "Herramienta de marco" },
  element: {
    rectangle: "Rectángulo",
    diamond: "Rombo",
    ellipse: "Elipse",
    arrow: "Flecha",
    line: "Línea",
    freedraw: "Dibujo a mano",
    text: "Texto",
    image: "Imagen",
    group: "Grupo",
    frame: "Marco",
    magicframe: "De boceto a código",
    embeddable: "Página insertada",
    selection: "Selección",
    iframe: "IFrame",
  },
  hints: {
    dismissSearch: "Escape para cerrar la búsqueda",
    arrowTool:
      "Haz clic para empezar varios puntos o arrastra para una sola línea. Pulsa {{arrowShortcut}} otra vez para cambiar el tipo de flecha.",
    createFlowchart: "Mantén CtrlOrCmd y pulsa una flecha para crear un diagrama de flujo",
    enterCropEditor: "Haz doble clic en la imagen o pulsa ENTER para recortarla",
    leaveCropEditor: "Haz clic fuera de la imagen o pulsa ENTER o ESCAPE para terminar el recorte",
  },
  shareDialog: { or: "O" },
  helpDialog: {
    createFlowchart: "Crear un diagrama de flujo a partir de un elemento",
    navigateFlowchart: "Moverse por un diagrama de flujo",
    cropStart: "Recortar la imagen",
    cropFinish: "Terminar el recorte de la imagen",
  },
  imageExportDialog: {
    tooltip: {
      embedScene:
        "Los datos de la escena se guardan en el PNG o SVG exportado, para poder recuperarla desde él.\nEl archivo ocupa más.",
    },
  },
  stats: {
    shapes: "Formas",
    fullTitle: "Propiedades del lienzo y de las formas",
    generalStats: "General",
    elementProperties: "Propiedades de la forma",
  },
  toast: {
    copyToClipboardAsSvg:
      "{{exportSelection}} copiado al portapapeles como SVG\n({{exportColorScheme}})",
    unableToEmbed: "Esa dirección no se puede insertar.",
    unrecognizedLinkFormat:
      "El enlace no tiene el formato esperado. Pega el código para insertar que da la página de origen.",
    elementLinkCopied: "Enlace copiado al portapapeles",
  },
  colorPicker: {
    shades: "Tonos",
    noShades: "Este color no tiene tonos",
  },
  overwriteConfirm: {
    action: {
      exportToImage: {
        description: "Exporta la escena como una imagen desde la que podrás importarla después.",
      },
    },
    modal: {
      loadFromFile: {
        description:
          "Cargar un archivo <bold>sustituirá lo que tienes</bold>.<br></br>Antes puedes guardar una copia del dibujo con una de estas opciones.",
      },
    },
  },
  quickSearch: { placeholder: "Búsqueda rápida" },
  fontList: {
    badge: { old: "antigua" },
    sceneFonts: "En esta escena",
    availableFonts: "Fuentes disponibles",
    empty: "No hay fuentes",
  },
  userList: {
    empty: "No hay nadie",
    hint: {
      text: "Haz clic en una persona para seguirla",
      followStatus: "Estás siguiendo a esta persona",
      inCall: "Está en una llamada de voz",
      micMuted: "Tiene el micrófono silenciado",
      isSpeaking: "Está hablando",
    },
  },
  commandPalette: {
    title: "Paleta de comandos",
    shortcuts: { select: "Elegir", confirm: "Confirmar", close: "Cerrar" },
    recents: "Usados hace poco",
    search: {
      placeholder: "Busca menús y comandos",
      noMatch: "Ningún comando coincide…",
    },
    itemNotAvailable: "El comando no está disponible…",
    shortcutHint: "Para la paleta de comandos, usa {{shortcut}}",
  },
};

export function isExcalidrawSpanish(id: string): boolean {
  return /@excalidraw[\\/]excalidraw[\\/]dist[\\/]\w+[\\/]locales[\\/]es-ES-[^\\/]+\.js/.test(id);
}

/** Excalidraw's file of Spanish, with what it lacks. What it already says is not changed. */
export function completeSpanish(code: string): string {
  const name = /([\w$]+) as default\b/.exec(code)?.[1];
  // A new version may be written in another way: the build has to say so.
  if (!name) throw new Error("Excalidraw's Spanish has no default export to complete");
  return `${code}
;(function complete(into, from) {
  for (const key in from) {
    if (typeof from[key] === "string") into[key] ||= from[key];
    else complete((into[key] ||= {}), from[key]);
  }
})(${name}, ${JSON.stringify(excalidrawSpanish)});
`;
}
