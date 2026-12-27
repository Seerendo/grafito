import { type CodeEvent, type CodeKind, type Provider } from "@/domain/projects/code";

/** How the code of a package is said. */

export const PROVIDER_NAME: Record<Provider, string> = { github: "GitHub", gitlab: "GitLab" };

export const CODE_EVENT: Record<CodeEvent, string> = {
  branch: "Se crea una rama",
  commit: "Llega un commit",
  opened: "Se abre una petición de cambios",
  approved: "Se aprueba una petición de cambios",
  merged: "Se integra una petición de cambios",
  closed: "Se cierra una petición de cambios sin integrarla",
  failed: "Falla la integración continua",
  passed: "Pasa la integración continua",
  release: "Se publica una versión",
  deployed: "Se despliega",
  "issue-opened": "Se abre una incidencia en el repositorio",
  "issue-closed": "Se cierra una incidencia en el repositorio",
};

export const CODE_KIND: Record<CodeKind, string> = {
  branch: "Rama",
  commit: "Commit",
  change: "Petición de cambios",
  issue: "Incidencia",
  pipeline: "Integración continua",
  release: "Versión publicada",
  deploy: "Despliegue",
};

const STATE: Partial<Record<CodeKind, Record<string, string>>> = {
  branch: { gone: "Eliminada" },
  change: {
    open: "Abierta",
    draft: "Borrador",
    approved: "Aprobada",
    merged: "Integrada",
    closed: "Cerrada",
  },
  issue: { open: "Abierta", closed: "Cerrada" },
  pipeline: { passed: "Pasó", failed: "Falló" },
  deploy: { passed: "Hecho", failed: "Falló" },
};
export const codeState = (kind: CodeKind, state: string): string => STATE[kind]?.[state] ?? "";

/** The number of a pull request or the start of a commit, as each one is called over there. */
export function codeName(kind: CodeKind, key: string, provider: Provider): string {
  if (kind === "commit") return key.slice(0, 8);
  if (kind === "issue") return `#${key}`;
  if (kind === "change") return `${provider === "gitlab" ? "!" : "#"}${key}`;
  return "";
}
