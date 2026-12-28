/** The parts of the configuration; both the window of the projects and Administración show them. */
export const CONFIG_PARTS = [
  { id: "papeles", label: "Papeles" },
  {
    id: "tipos",
    label: "Tipos y formularios",
  },
  { id: "campos", label: "Campos propios" },
  {
    id: "flujos",
    label: "Estados y flujos",
  },
  {
    id: "listas",
    label: "Prioridades y listas",
  },
  { id: "calendario", label: "Calendario laboral" },
  { id: "organizaciones", label: "Organizaciones" },
  { id: "webhooks", label: "Webhooks" },
] as const;
export type ConfigPart = (typeof CONFIG_PARTS)[number]["id"];
export const isConfigPart = (id: string | null | undefined): id is ConfigPart =>
  CONFIG_PARTS.some((one) => one.id === id);
