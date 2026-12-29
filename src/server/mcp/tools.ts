import type { Sql } from "@/lib/db";
import { PERMISSION } from "@/domain/permissions";
import type { UserProfile } from "@/server/profile";
import { VaultError } from "@/server/vault";
import { openCorpus } from "./corpus.ts";
import type { VaultCaps } from "./access.ts";
import { accountTools } from "./tools/account.ts";
import { noteTools } from "./tools/notes.ts";
import { organizeTools } from "./tools/organize.ts";
import { appTools } from "./tools/apps.ts";
import { tableTools } from "./tools/tables.ts";
import { latexTools } from "./tools/latex.ts";
import { graphTools } from "./tools/graph.ts";
import { calendarTools } from "./tools/calendar.ts";
import { sharingTools } from "./tools/sharing.ts";
import { mailMoreTools, mailTools } from "./tools/mail.ts";
import { projectTools } from "./tools/projects.ts";
import { projectCalendarTools } from "./tools/projects-calendar.ts";
import { projectMemberTools } from "./tools/projects-members.ts";
import { projectPlanTools } from "./tools/projects-plan.ts";
import { projectWriteTools } from "./tools/projects-write.ts";
import { extensionActive } from "@/server/extensions";
import type { Tool } from "./tools/tool.ts";
import type { ToolCall, ToolSpec } from "./types.ts";
import { localizeResult, localizeSpec, markedFrom } from "./localize.ts";
import { translate, type Locale } from "@/domain/i18n";

/**
 * The tools the MCP endpoint offers. The caller's role filters which ones exist; corpus.ts
 * enforces document access and write authorization on every call. Search uses server/index.
 */

export const ALL_TOOLS: Tool[] = [
  ...accountTools,
  ...noteTools,
  ...organizeTools,
  ...tableTools,
  ...latexTools,
  ...appTools,
  ...graphTools,
  ...mailTools,
  ...mailMoreTools,
  ...calendarTools,
  ...sharingTools,
  ...projectTools,
  ...projectWriteTools,
  ...projectPlanTools,
  ...projectCalendarTools,
  ...projectMemberTools,
];

/** The extensions some tools need that are on now: give it to `vaultTools` as `extensions`. */
export async function activeExtensions(sql: Sql): Promise<Set<string>> {
  const needed = [...new Set(ALL_TOOLS.flatMap((tool) => tool.extension ?? []))];
  const on = await Promise.all(needed.map((id) => extensionActive(sql, id)));
  return new Set(needed.filter((_, index) => on[index]));
}

function capsFor(profile: UserProfile): VaultCaps {
  const allows = (key: string) => profile.isAdmin || profile.permissions.includes(key);
  return {
    readOnly: false,
    editNotes: allows(PERMISSION.notesEdit),
    createNotes: allows(PERMISSION.notesCreate),
    managePortfolios: allows(PERMISSION.portfoliosManage),
  };
}

/** One call for the audit: which tool and which document, never its text or the query. */
export type CallNote = { tool: string; target: string; outcome: "ok" | "denied" | "error" };

function targetOf(event: { docId?: string }, result: unknown): string {
  if (event.docId) return event.docId;
  const id = result && typeof result === "object" ? (result as { id?: unknown }).id : undefined;
  return typeof id === "string" ? id : "";
}

export type ToolOutcome = { text: string; isError: boolean };

export function vaultTools(
  sql: Sql,
  userId: string,
  profile: UserProfile,
  locale: Locale = "es",
  token: {
    readOnly?: boolean;
    note?: (call: CallNote) => void;
    /** Somebody of another instance: only these tools, and all they give is marked as of here. */
    visitor?: { host: string; tools: readonly string[] };
    /** Those on (`activeExtensions`); a tool of one that is not here is not offered. */
    extensions?: ReadonlySet<string>;
  } = {},
): {
  tools: { spec: ToolSpec; writes: boolean; destructive: boolean }[];
  run: (call: ToolCall) => Promise<ToolOutcome>;
} {
  const { visitor } = token;
  const actor = `${profile.displayName} (MCP)`;
  const corpus = openCorpus(sql, userId, capsFor(profile), actor, { calendar: !visitor });
  const allowed = ALL_TOOLS.filter(
    (tool) =>
      (profile.isAdmin || profile.permissions.includes(tool.permission)) &&
      !(token.readOnly && tool.writes) &&
      (!tool.extension || token.extensions?.has(tool.extension) === true) &&
      (!visitor || visitor.tools.includes(tool.spec.name)),
  );
  const context = { sql, userId, profile };
  return {
    tools: allowed.map((tool) => ({
      spec: localizeSpec(tool.spec, locale),
      writes: Boolean(tool.writes),
      destructive: Boolean(tool.destructive),
    })),
    run: async (call) => {
      const tool = allowed.find((item) => item.spec.name === call.name);
      if (!tool) {
        return {
          text: JSON.stringify({
            error: translate(locale, "Herramienta no disponible: {0}", { 0: call.name }),
          }),
          isError: true,
        };
      }
      try {
        const { result, event } = await tool.run(corpus, call.arguments, context);
        token.note?.({
          tool: call.name,
          target: targetOf(event, result),
          outcome: event.ok ? "ok" : "error",
        });
        const shown = localizeResult(result, locale);
        return {
          text: JSON.stringify(visitor ? markedFrom(shown, visitor.host, locale) : shown),
          isError: !event.ok,
        };
      } catch (error) {
        token.note?.({ tool: call.name, target: "", outcome: "error" });
        const message =
          error instanceof VaultError ? error.message : "Error al ejecutar la herramienta.";
        if (!(error instanceof VaultError)) {
          // The text of an error may carry what a visitor searched.
          const said = visitor ? (error instanceof Error ? error.name : "error") : error;
          console.error("[mcp]", call.name, said);
        }
        return { text: JSON.stringify({ error: translate(locale, message) }), isError: true };
      }
    },
  };
}
