/**
 * The windows of the modules made after the registry. The desktop knows nothing of each one: a new
 * module adds its line here and in app/module-windows.ts, and its address is /<id>.
 */
export const MODULE_WINDOWS = ["stock", "clinic"] as const;
export type ModuleWindowId = (typeof MODULE_WINDOWS)[number];
export const isModuleWindow = (id: unknown): id is ModuleWindowId =>
  (MODULE_WINDOWS as readonly unknown[]).includes(id);
