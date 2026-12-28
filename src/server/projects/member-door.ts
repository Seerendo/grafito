import { isGuest } from "@/server/guests";
import { notice } from "@/server/notices";
import { audit, type Context } from "./door.ts";
import { addMember, setMember, type MemberKind } from "./members.ts";

/** What goes with a change of who is in a project, from the interface or from an assistant. */

export async function enterMember(
  context: Context,
  projectId: string,
  input: { kind: MemberKind; subjectId: string; roleId: string },
): Promise<void> {
  const { sql, actor } = context;
  const added = await addMember(sql, actor, projectId, input);
  await audit(context, projectId, `Añade a ${added.name} como ${added.role}`);
  // Whoever is of another instance could not open it from here.
  if (input.kind === "user" && !(await isGuest(sql, input.subjectId))) {
    const rows = await sql<{ name: string }>`select name from project where id = ${projectId}`;
    await notice(sql, {
      kind: "project",
      actorId: actor.id,
      actor: actor.name,
      title: rows[0]?.name ?? "",
      people: [input.subjectId],
      target: { view: { kind: "projects", project: projectId } },
    });
  }
}

/** Another role, or none: out of it. */
export async function changeMember(
  context: Context,
  projectId: string,
  memberId: string,
  roleId: string | null,
): Promise<void> {
  const done = await setMember(context.sql, context.actor, projectId, memberId, roleId);
  await audit(
    context,
    projectId,
    done.to ? `${done.name} pasa de ${done.from} a ${done.to}` : `Saca a ${done.name}`,
  );
}
