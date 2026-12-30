/**
 * What a new installation starts with, chosen when its first administrator is made; everything can
 * be turned on or off afterwards. One that updates never goes through here.
 */
export const STARTS = [
  { id: "nucleo", name: "Núcleo", modules: [] },
  {
    id: "colaboracion",
    name: "Colaboración",
    modules: [
      "calendario",
      "chat",
      "videollamadas",
      "tablas",
      "office",
      "firmas",
      "vinculos",
      "mermaid",
    ],
  },
  /** Every module there is. */
  { id: "completo", name: "Completo", modules: null },
] as const satisfies readonly { id: string; name: string; modules: readonly string[] | null }[];

export type StartId = (typeof STARTS)[number]["id"];
export const START_IDS = STARTS.map((start) => start.id) as [StartId, ...StartId[]];
export const FIRST_START: StartId = "nucleo";
