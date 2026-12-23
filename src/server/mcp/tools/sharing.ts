import { PERMISSION } from "@/domain/permissions";
import {
  describeSharing,
  ownSharing,
  publishApplication,
  setOrgMemberPermission,
  setPermission,
  setVisibility,
} from "../sharing.ts";
import { accessWord, kindWord, text, visibilityWord, yesNo } from "./args.ts";
import type { Tool, ToolContext } from "./tool.ts";

/** Who sees a document or folder: permissions of people and organizations, and public links. */

const ITEM = {
  item: { type: "string", description: "Id, título, nombre o ruta del documento o portafolio" },
  kind: {
    type: "string",
    description: "document o portfolio, si hay un documento y un portafolio con ese nombre",
  },
} as const;

function refusal(label: string, error: string) {
  return { result: { error }, event: { label, ok: false } };
}

const ctxOf = (context: ToolContext) => ({
  sql: context.sql,
  userId: context.userId,
  actorName: context.profile.displayName || context.profile.loginName || "Alguien",
});

export const sharingTools: Tool[] = [
  {
    permission: PERMISSION.notesShare,
    spec: {
      name: "list_shares",
      description:
        "Quién ve un documento o portafolio: personas y organizaciones con su permiso, su enlace público y las carpetas públicas que lo muestran. Sin item, lo que comparte la persona.",
      parameters: { type: "object", properties: { ...ITEM }, required: [] },
    },
    run: async (vault, args, context) => {
      if (!text(args, "item").trim()) return ownSharing(ctxOf(context));
      const kind = kindWord(args.kind);
      if (kind === undefined) return refusal("No leyó quién lo ve", "kind: document o portfolio.");
      const picked = await vault.shareTarget(text(args, "item"), kind);
      if (!("target" in picked)) return picked;
      return describeSharing(ctxOf(context), picked.target);
    },
  },
  {
    permission: PERMISSION.notesShare,
    writes: true,
    spec: {
      name: "set_permission",
      description:
        "Da, cambia o quita a una persona u organización su permiso en un documento o portafolio propio (o de un espacio de trabajo que la persona administra). access: read (lectura), edit (edición), admin (solo portafolios) o none para quitarlo. Ejemplo: «quita a Ana el permiso de edición» es access read; «quítale el acceso», none.",
      parameters: {
        type: "object",
        properties: {
          ...ITEM,
          to: {
            type: "string",
            description: "Nombre o usuario de la persona, o nombre de la organización",
          },
          to_type: {
            type: "string",
            description: "person u organization, si hay de los dos con ese nombre",
          },
          access: { type: "string", description: "read, edit, admin o none" },
        },
        required: ["item", "to", "access"],
      },
    },
    run: async (vault, args, context) => {
      const label = "No cambió el permiso";
      const access = accessWord(args.access);
      if (!access) return refusal(label, "access: read, edit, admin o none.");
      const kind = kindWord(args.kind);
      if (kind === undefined) return refusal(label, "kind: document o portfolio.");
      const type = text(args, "to_type").trim().toLowerCase();
      const only = ["person", "persona", "user", "usuario"].includes(type)
        ? ("user" as const)
        : ["organization", "organización", "organizacion", "org"].includes(type)
          ? ("org" as const)
          : null;
      const picked = await vault.shareTarget(text(args, "item"), kind);
      if (!("target" in picked)) return picked;
      const done = await setPermission(ctxOf(context), picked.target, {
        to: text(args, "to"),
        only,
        access,
      });
      vault.invalidate();
      return done;
    },
  },
  {
    permission: PERMISSION.notesShare,
    writes: true,
    spec: {
      name: "set_visibility",
      description:
        "Hace público (con enlace que cualquiera abre) o privado un documento o portafolio propio o de un espacio de trabajo que la persona administra. Privado quita también a quienes lo tenían compartido y lo saca de las carpetas públicas que lo mostraban. replicate (portafolios públicos): cada subportafolio y archivo con su propio enlace público.",
      parameters: {
        type: "object",
        properties: {
          ...ITEM,
          visibility: { type: "string", description: "public o private" },
          replicate: {
            type: "string",
            description: "sí para dar enlace propio a todo lo de dentro",
          },
        },
        required: ["item", "visibility"],
      },
    },
    run: async (vault, args, context) => {
      const label = "No cambió la visibilidad";
      const visibility = visibilityWord(args.visibility);
      if (!visibility) return refusal(label, "visibility: public o private.");
      const kind = kindWord(args.kind);
      if (kind === undefined) return refusal(label, "kind: document o portfolio.");
      const picked = await vault.shareTarget(text(args, "item"), kind);
      if (!("target" in picked)) return picked;
      const done = await setVisibility(ctxOf(context), picked.target, {
        visibility,
        replicate: yesNo(args.replicate) === true,
      });
      vault.invalidate();
      return done;
    },
  },
  {
    permission: PERMISSION.notesShare,
    writes: true,
    spec: {
      name: "publish_app",
      description:
        "Publica una aplicación propia, o de un espacio de trabajo que la persona administra, con un enlace que cualquiera abre sin cuenta para recorrer sus páginas y filtrar, sin cambiar nada. Quien tenga el enlace ve todas las filas de las columnas que usan sus páginas: dilo antes de publicarla. Los cambios de diseño posteriores no salen hasta publicarla otra vez, con el mismo enlace. publish no la retira, y ese enlace ya no vuelve.",
      parameters: {
        type: "object",
        properties: {
          app: { type: "string", description: "Id o título de la aplicación" },
          publish: { type: "string", description: "sí para publicarla, no para retirarla" },
          expires: {
            type: "string",
            description:
              "Último día del enlace (AAAA-MM-DD) o never; vacío para no cambiarlo o, si es nuevo, sin caducidad",
          },
        },
        required: ["app", "publish"],
      },
    },
    run: async (vault, args, context) => {
      const publish = yesNo(args.publish);
      if (typeof publish !== "boolean")
        return refusal("No publicó la aplicación", "publish: sí o no.");
      const picked = await vault.shareTarget(text(args, "app"), "document");
      if (!("target" in picked)) return picked;
      return publishApplication(ctxOf(context), picked.target, {
        publish,
        expires: text(args, "expires").trim(),
      });
    },
  },
  {
    permission: PERMISSION.notesShare,
    writes: true,
    spec: {
      name: "set_org_member_permission",
      description:
        "Para quien administra una organización: reparte entre su gente algo compartido con ella, sin dar más de lo que recibió (si recibió lectura, nadie puede tener edición). person vacío o «toda la organización» cambia lo de todos; access none deja fuera; vacío vuelve a lo de la organización.",
      parameters: {
        type: "object",
        properties: {
          share: {
            type: "string",
            description: "Título o share_id de lo compartido con la organización",
          },
          organization: { type: "string", description: "Nombre de la organización, si hay varias" },
          person: {
            type: "string",
            description: "Nombre o usuario; vacío para toda la organización",
          },
          access: { type: "string", description: "read, edit, admin, none, o vacío para heredar" },
        },
        required: ["share"],
      },
    },
    run: async (_vault, args, context) => {
      const raw = text(args, "access").trim();
      const access = raw ? accessWord(raw) : null;
      if (access === undefined)
        return refusal("No repartió el permiso", "access: read, edit, admin, none o vacío.");
      return setOrgMemberPermission(ctxOf(context), {
        share: text(args, "share"),
        org: text(args, "organization"),
        person: text(args, "person"),
        access,
      });
    },
  },
];
