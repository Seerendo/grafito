import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { LEVELS } from "@/domain/classification";
import { authMiddleware } from "@/lib/auth/middleware";
import { isGuest } from "@/server/guests";
import { notice } from "@/server/notices";
import {
  CATEGORIES,
  CHOICE_KINDS,
  COLORS,
  readCatalog,
  saveChoice,
  saveRole,
  saveRoleRights,
  setProjectOrgs,
} from "@/server/projects/catalog";
import { audit, configured, door, notePassing, noteReading } from "@/server/projects/door";
import { addMember, memberCandidates, peopleIn, setMember } from "@/server/projects/members";
import {
  archiveProject,
  createProject,
  deleteProject,
  listProjects,
  orgsForProjects,
  projectHistory,
  readProject,
  suggestCode,
  updateProject,
} from "@/server/projects/projects";
import {
  createTeam,
  listTeams,
  setTeamMember,
  teamCandidates,
  teamOrgs,
  updateTeam,
} from "@/server/projects/teams";

/**
 * Server functions of the projects. All of them come in through `door` (server/projects/door.ts): a live session, the
 * extension on and a role with projects.use. What the person may do in each project is asked again
 * in server/projects.
 */

const id = z.string().min(1).max(80);
const code = z.string().trim().toUpperCase().max(10);
const day = z.iso.date();

// ── Projects ─────────────────────────────────────────────────────────────────

const listShape = z.object({
  all: z.boolean().default(false),
  archived: z.boolean().default(false),
  templates: z.boolean().default(false),
  query: z.string().max(120).default(""),
});

export const projectsList = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => listShape.parse(input ?? {}))
  .handler(
    door(listShape, async ({ sql, actor }, ask) => ({
      ...(await listProjects(sql, actor, ask)),
      may: {
        create: actor.creates,
        configure: actor.configures,
        all: actor.passes,
        load: actor.seesLoad,
      },
      me: actor.id,
      teams: (await teamOrgs(sql, actor)).length > 0,
    })),
  );

const refShape = z.object({ ref: id });
export const projectState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => refShape.parse(input))
  .handler(
    door(refShape, async (context, { ref }) => {
      const project = await readProject(context.sql, context.actor, ref);
      if (project.passing) notePassing(context, project.id);
      return { project, me: context.actor.id };
    }),
  );

const historyShape = z.object({ id, before: z.number().int().positive().optional() });
export const projectChanges = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => historyShape.parse(input))
  .handler(
    door(historyShape, async (context, data) => {
      const found = await projectHistory(context.sql, context.actor, data.id, data.before);
      await noteReading(context, data.id);
      return found;
    }),
  );

const nothing = z.object({});
/** What a form of the projects chooses from. */
export const projectChoices = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => nothing.parse(input ?? {}))
  .handler(
    door(nothing, async ({ sql, actor }) => ({
      ...(await readCatalog(sql)),
      orgs: await orgsForProjects(sql, actor),
    })),
  );

const nameShape = z.object({ name: z.string().max(160) });
export const projectCode = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => nameShape.parse(input))
  .handler(door(nameShape, async ({ sql }, { name }) => ({ code: await suggestCode(sql, name) })));

const kind = z.enum(["portfolio", "program", "project"]);
const newShape = z.object({
  name: z.string().max(160),
  code,
  kind,
  orgId: id,
  parentId: id.nullable(),
  templateId: id.nullable(),
  template: z.boolean().default(false),
});
export const projectCreate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => newShape.parse(input))
  .handler(
    door(newShape, async (context, data) => {
      const project = await createProject(context.sql, context.actor, data);
      await audit(context, project, `Crea ${data.code}`);
      return { id: project };
    }),
  );

const patchShape = z.object({
  id,
  version: z.number().int().positive(),
  patch: z
    .strictObject({
      name: z.string().max(160),
      code,
      kind,
      orgId: id,
      parentId: id.nullable(),
      description: z.string().max(50_000),
      goals: z.string().max(50_000),
      scope: z.string().max(50_000),
      stateId: id,
      priorityId: id.nullable(),
      leadId: id.nullable(),
      visibility: z.enum(["members", "org"]),
      classification: z.enum(LEVELS),
      startDate: day.nullable(),
      endDate: day.nullable(),
      labels: z.array(z.string().max(80)).max(50),
      progressMethod: z.enum(["packages", "weighted", "effort", "deliverables", "manual"]),
      approvesTime: z.boolean(),
    })
    .partial(),
});
/** Those that change who sees it, or how it is treated: the administration hears of them. */
const WATCHED = new Set(["code", "orgId", "visibility", "classification"]);
export const projectUpdate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => patchShape.parse(input))
  .handler(
    door(patchShape, async (context, data) => {
      const done = await updateProject(
        context.sql,
        context.actor,
        data.id,
        data.version,
        data.patch,
      );
      const watched = done.changes.filter((change) => WATCHED.has(change.field));
      if (watched.length)
        await audit(context, data.id, `Cambia ${watched.map((one) => one.field).join(", ")}`);
      return { version: done.version };
    }),
  );

const archiveShape = z.object({ id, archived: z.boolean() });
export const projectArchive = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => archiveShape.parse(input))
  .handler(
    door(archiveShape, async (context, data) => {
      await archiveProject(context.sql, context.actor, data.id, data.archived);
      await audit(context, data.id, data.archived ? "Archiva" : "Recupera");
      return {};
    }),
  );

const deleteShape = z.object({ id, code: z.string().max(20) });
export const projectDelete = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => deleteShape.parse(input))
  .handler(
    door(deleteShape, async (context, data) => {
      const gone = await deleteProject(context.sql, context.actor, data.id, data.code);
      await audit(context, data.id, `Elimina ${gone.code}`);
      return {};
    }),
  );

// ── Who is in it ─────────────────────────────────────────────────────────────

const memberKind = z.enum(["user", "team", "org"]);
const candidatesShape = z.object({ id, kind: memberKind, query: z.string().max(120) });
export const projectCandidates = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => candidatesShape.parse(input))
  .handler(
    door(candidatesShape, async ({ sql, actor }, data) => ({
      found: await memberCandidates(sql, actor, data.id, data.kind, data.query),
    })),
  );

const idShape = z.object({ id });
export const projectPeople = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => idShape.parse(input))
  .handler(
    door(idShape, async (context, data) => {
      const people = await peopleIn(context.sql, context.actor, data.id);
      await noteReading(context, data.id);
      return { people };
    }),
  );

const addShape = z.object({ id, kind: memberKind, subjectId: id, roleId: id });
export const projectMemberAdd = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => addShape.parse(input))
  .handler(
    door(addShape, async (context, data) => {
      const { sql, actor } = context;
      const added = await addMember(sql, actor, data.id, data);
      await audit(context, data.id, `Añade a ${added.name} como ${added.role}`);
      // Whoever is of another instance could not open it from here.
      if (data.kind === "user" && !(await isGuest(sql, data.subjectId))) {
        const rows = await sql<{ name: string }>`select name from project where id = ${data.id}`;
        await notice(sql, {
          kind: "project",
          actorId: actor.id,
          actor: actor.name,
          title: rows[0]?.name ?? "",
          people: [data.subjectId],
          target: { view: { kind: "projects", project: data.id } },
        });
      }
      return {};
    }),
  );

const memberShape = z.object({ id, memberId: id, roleId: id.nullable() });
export const projectMemberSet = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => memberShape.parse(input))
  .handler(
    door(memberShape, async (context, data) => {
      const done = await setMember(context.sql, context.actor, data.id, data.memberId, data.roleId);
      await audit(
        context,
        data.id,
        done.to ? `${done.name} pasa de ${done.from} a ${done.to}` : `Saca a ${done.name}`,
      );
      return {};
    }),
  );

// ── Teams ────────────────────────────────────────────────────────────────────

export const teamsState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => nothing.parse(input ?? {}))
  .handler(
    door(nothing, async ({ sql, actor }) => ({
      teams: await listTeams(sql, actor),
      orgs: await teamOrgs(sql, actor),
    })),
  );

const newTeam = z.object({ orgId: id, name: z.string().max(80) });
export const teamCreate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => newTeam.parse(input))
  .handler(
    door(newTeam, async (context, data) => {
      const team = await createTeam(context.sql, context.actor, data);
      await configured(context, `Crea el equipo ${data.name.trim()}`);
      return { id: team };
    }),
  );

const teamShape = z.object({
  id,
  name: z.string().max(80).optional(),
  leadId: id.nullable().optional(),
  archived: z.boolean().optional(),
});
export const teamUpdate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => teamShape.parse(input))
  .handler(
    door(teamShape, async (context, { id: team, ...patch }) => {
      const name = await updateTeam(context.sql, context.actor, team, patch);
      await configured(context, `Cambia el equipo ${name}`);
      return {};
    }),
  );

const teamMember = z.object({ id, userId: id, member: z.boolean() });
export const teamMemberSet = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => teamMember.parse(input))
  .handler(
    door(teamMember, async (context, data) => {
      const { team, person } = await setTeamMember(
        context.sql,
        context.actor,
        data.id,
        data.userId,
        data.member,
      );
      await configured(
        context,
        data.member
          ? `Pone a ${person} en el equipo ${team}`
          : `Saca a ${person} del equipo ${team}`,
      );
      return {};
    }),
  );

const teamSearch = z.object({ id, query: z.string().max(120) });
export const teamPeople = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => teamSearch.parse(input))
  .handler(
    door(teamSearch, async ({ sql, actor }, data) => ({
      people: await teamCandidates(sql, actor, data.id, data.query),
    })),
  );

// ── What is common to all ────────────────────────────────────────────────────

const roleShape = z.object({
  id: id.optional(),
  name: z.string().max(60),
  level: z.number().int().min(1).max(3),
  archived: z.boolean().default(false),
});
export const projectRoleSave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => roleShape.parse(input))
  .handler(
    door(roleShape, async (context, data) => {
      const role = await saveRole(context.sql, context.actor, data);
      await configured(context, `Papel ${data.name.trim()}: nivel ${data.level}`);
      return { id: role };
    }),
  );

const rightsShape = z.object({
  roleId: id,
  rights: z
    .array(
      z.object({
        typeId: id,
        sees: z.number().int().min(0).max(1),
        edits: z.number().int().min(0).max(2),
        creates: z.boolean(),
        comments: z.boolean(),
        deletes: z.boolean(),
      }),
    )
    .max(500),
});
export const projectRoleRightsSave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => rightsShape.parse(input))
  .handler(
    door(rightsShape, async (context, data) => {
      const name = await saveRoleRights(context.sql, context.actor, data.roleId, data.rights);
      await configured(context, `Papel ${name}: permisos por tipo`);
      return {};
    }),
  );

const choiceShape = z.object({
  id: id.optional(),
  kind: z.enum(CHOICE_KINDS),
  name: z.string().max(60),
  color: z.enum(COLORS),
  category: z.enum(CATEGORIES).nullable(),
  archived: z.boolean().default(false),
});
export const projectChoiceSave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => choiceShape.parse(input))
  .handler(
    door(choiceShape, async (context, data) => {
      const choice = await saveChoice(context.sql, context.actor, data);
      await configured(context, `Lista de proyectos: ${data.name.trim()}`);
      return { id: choice };
    }),
  );

const orgsShape = z.object({ ids: z.array(id).max(10_000) });
export const projectOrgsSave = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => orgsShape.parse(input))
  .handler(
    door(orgsShape, async (context, { ids }) => {
      await setProjectOrgs(context.sql, context.actor, ids);
      await configured(
        context,
        ids.length ? `Proyectos en ${ids.length} organizaciones` : "Proyectos en todas",
      );
      return {};
    }),
  );
