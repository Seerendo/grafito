/** Vault permission keys must match app_permission migrations. Roles are configured in administration. */
export const PERMISSION = {
  notesRead: "notes.read",
  notesCreate: "notes.create",
  notesEdit: "notes.edit",
  notesDelete: "notes.delete",
  notesExport: "notes.export",
  notesShare: "notes.share",
  filesUpload: "files.upload",
  filesDownload: "files.download",
  filesDelete: "files.delete",
  portfoliosManage: "portfolios.manage",
  gitSync: "git.sync",
  linksManage: "links.manage",
  graphView: "graph.view",
  apiUse: "api.use",
  mcpUse: "mcp.use",
  webdavUse: "webdav.use",
  tablesUse: "tables.use",
  appsUse: "apps.use",
  officeUse: "office.use",
  signaturesUse: "signatures.use",
  drawingsUse: "drawings.use",
  latexUse: "latex.use",
  discoveryUse: "discovery.use",
  mailboxUse: "mailbox.use",
  calendarUse: "calendar.use",
  chatUse: "chat.use",
  callsUse: "calls.use",
  callsRecord: "calls.record",
  projectsUse: "projects.use",
  projectsCreate: "projects.create",
  projectsAdmin: "projects.admin",
  resourcesView: "resources.view",
  resourcesManage: "resources.manage",
  stockUse: "stock.use",
  stockMove: "stock.move",
  stockManage: "stock.manage",
  clinicUse: "clinic.use",
  clinicRegister: "clinic.register",
  clinicAppoint: "clinic.appoint",
  clinicNurse: "clinic.nurse",
  clinicPractise: "clinic.practise",
  clinicManage: "clinic.manage",
  clinicSupervise: "clinic.supervise",
  /** Only while the federation is on (server/federation/access.ts). */
  federationShare: "federation.share",
} as const;

export type PermissionKey = (typeof PERMISSION)[keyof typeof PERMISSION];

/** Required deletion permission by document kind. */
export function deletePermission(kind: "markdown" | "file"): PermissionKey {
  return kind === "file" ? PERMISSION.filesDelete : PERMISSION.notesDelete;
}

/** Required download/export permission by document kind. */
export function exportPermission(kind: "markdown" | "file"): PermissionKey {
  return kind === "file" ? PERMISSION.filesDownload : PERMISSION.notesExport;
}
