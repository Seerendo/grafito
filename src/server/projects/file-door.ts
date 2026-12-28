import { apiError } from "../api.ts";
import { ProjectError, type ProjectFault } from "./access.ts";
import { openProjects } from "./door.ts";
import { keepWorkFile, mayPutFile, type PackageFile } from "./files.ts";
import { tellWork } from "./package-news.ts";

/** The door of the files put in a package, for the routes that upload them. */

const STATUS: Record<ProjectFault, number> = {
  missing: 404,
  forbidden: 403,
  invalid: 400,
  conflict: 409,
};
const answered = (error: unknown): never => {
  throw error instanceof ProjectError ? apiError(STATUS[error.code], error.message) : error;
};

/** Refuse before the bytes are sent, and again before they are kept. */
export async function workFileDoor(userId: string, packageId: string, talk = false): Promise<void> {
  try {
    const { sql, actor } = await openProjects(userId);
    await mayPutFile(sql, actor, packageId, talk);
  } catch (error) {
    answered(error);
  }
}

export async function keepFor(
  userId: string,
  file: Parameters<typeof keepWorkFile>[2],
): Promise<PackageFile> {
  try {
    const { sql, actor } = await openProjects(userId);
    const kept = await keepWorkFile(sql, actor, file);
    tellWork(kept.projectId, file.packageId);
    return kept.file;
  } catch (error) {
    return answered(error);
  }
}
