import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { Problem } from "@/domain/projects/fields";
import {
  answerByLink,
  askPortal,
  confirmPortal,
  openByLink,
  openConfirm,
  openPortal,
  rateByLink,
} from "@/server/desk/portal";
import { ProjectError } from "@/server/projects/access";
import type { Sql } from "@/lib/db";

/** The service desk for who asks, without an account (server/desk/portal). */

const slug = z.string().min(3).max(60);
const token = z.string().min(16).max(64);

type Failed = { ok: false; gone: boolean; error: string; fields: Problem[] };
const TOO_MANY = "Demasiadas consultas seguidas. Espera un minuto y vuelve a intentarlo.";

/** What anybody may call: limited by address, and what goes wrong says nothing of what is inside. */
async function open<Output extends object>(
  /** What is written has a limit of its own, by its page. */
  writes: string | null,
  run: (sql: Sql) => Promise<Output>,
): Promise<({ ok: true } & Output) | Failed> {
  const failed = (error: string, more: Partial<Failed> = {}): Failed => ({
    ok: false,
    gone: false,
    error,
    fields: [],
    ...more,
  });
  const { getRequest } = await import("@tanstack/react-start/server");
  const { allowPublicApp, allowPublicForm, clientAddress } = await import("@/server/form-limit");
  const request = getRequest();
  const address = request ? clientAddress(request.headers) : "desconocida";
  // The address first: the page is whatever the request says it is.
  if (!allowPublicApp(address) || (writes && !allowPublicForm("submit", `desk:${writes}`, address)))
    return failed(TOO_MANY);
  try {
    const { getSql } = await import("@/lib/db");
    return { ok: true, ...(await run(await getSql())) };
  } catch (error) {
    if (error instanceof ProjectError)
      return failed(error.message, { gone: error.code === "missing", fields: error.fields });
    console.error("[desk]", error);
    return failed("No se pudo completar.");
  }
}

const slugShape = z.object({ slug });
export const portalOpen = createServerFn({ method: "GET" })
  .validator((input: unknown) => slugShape.parse(input))
  .handler(({ data }) => open(null, (sql) => openPortal(sql, data.slug)));

const askShape = z.object({
  slug,
  name: z.string().max(120),
  email: z.string().max(254),
  title: z.string().max(300),
  description: z.string().max(20_000),
  fields: z.record(z.string().max(80), z.unknown()),
});
export const portalAsk = createServerFn({ method: "POST" })
  .validator((input: unknown) => askShape.parse(input))
  .handler(({ data }) =>
    open(data.slug, async (sql) => {
      await askPortal(sql, data.slug, data);
      return {};
    }),
  );

const tokenShape = z.object({ token });
export const portalPending = createServerFn({ method: "GET" })
  .validator((input: unknown) => tokenShape.parse(input))
  .handler(({ data }) => open(null, (sql) => openConfirm(sql, data.token)));

export const portalConfirm = createServerFn({ method: "POST" })
  .validator((input: unknown) => tokenShape.parse(input))
  .handler(({ data }) => open(data.token, (sql) => confirmPortal(sql, data.token)));

export const portalTicket = createServerFn({ method: "GET" })
  .validator((input: unknown) => tokenShape.parse(input))
  .handler(({ data }) =>
    open(null, async (sql) => ({ ticket: await openByLink(sql, data.token) })),
  );

const answerShape = tokenShape.extend({ body: z.string().min(1).max(20_000) });
export const portalAnswer = createServerFn({ method: "POST" })
  .validator((input: unknown) => answerShape.parse(input))
  .handler(({ data }) =>
    open(data.token, async (sql) => {
      await answerByLink(sql, data.token, data.body);
      return {};
    }),
  );

const rateShape = tokenShape.extend({
  rating: z.number().int().min(1).max(5),
  note: z.string().max(2000),
});
export const portalRate = createServerFn({ method: "POST" })
  .validator((input: unknown) => rateShape.parse(input))
  .handler(({ data }) =>
    open(data.token, async (sql) => {
      await rateByLink(sql, data.token, data);
      return {};
    }),
  );
