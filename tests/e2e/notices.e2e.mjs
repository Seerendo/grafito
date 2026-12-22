/**
 * The bell of the taskbar, against the local test stack (project grafito-e2e): what is shared,
 * commented or said while a person is away is there when they come in, editing tells nobody, and
 * what is no longer shared does not open. Not part of `npm test`.
 *
 *   E2E_BASE_URL=http://127.0.0.1:18080 node --test tests/e2e/notices.e2e.mjs
 */
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { base, engines, member, playwright, query, signIn, until } from "./vault-harness.mjs";

const stamp = Date.now().toString(36);
const FAST = 8000;

async function tool(who, name, args) {
  const response = await fetch(`${base}/api/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${who.token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const { result, error } = await response.json();
  assert.ok(result && !result.isError, `${name}: ${JSON.stringify(error ?? result)}`);
}

for (const engine of engines) {
  describe(`notificaciones (${engine})`, () => {
    let browser;
    let ana;
    let luis;
    const doc = `aviso-${stamp}`;
    const org = `e2enotices-${stamp}`;
    const bell = (page) => page.locator('[data-ui="bell"]');
    const count = (page, ui) => page.locator(`[data-ui="${ui}"]`).getAttribute("data-unread");
    const shows = async (page, ui, expected) => {
      let now;
      await until(
        async () => (now = await count(page, ui)) === String(expected),
        `${ui}: ${expected}`,
        FAST,
      ).catch(() => assert.fail(`${ui}: ${now}, y no ${expected}`));
    };

    before(async () => {
      ana = await member("e2enotices-ana");
      luis = await member("e2enotices-luis");
      for (const [who, name] of [
        [ana, `Ana ${stamp}`],
        [luis, `Luis ${stamp}`],
      ]) {
        who.name = name;
        who.token = `gft_${randomBytes(32).toString("base64url")}`;
        await query(`update "user" set name = $1 where id = $2`, [name, who.userId]);
        await query(
          `insert into api_token (id, user_id, name, prefix, token_hash) values ($1, $2, 'e2e', $3, $4)`,
          [
            randomUUID(),
            who.userId,
            who.token.slice(0, 10),
            createHash("sha256").update(who.token).digest("hex"),
          ],
        );
      }
      const [{ revision }] = await query(
        `update vault_state set revision = revision + 1 where user_id = $1 returning revision`,
        [ana.userId],
      );
      await query(
        `insert into vault_doc (user_id, id, title, kind, content, portfolio_id, created_at,
           updated_at, created_by, updated_by, rev)
         values ($1, $2, $3, 'markdown', 'texto', null, $4, $4, 'e2e', 'e2e', $5)`,
        [ana.userId, doc, `Acta ${stamp}`, Date.now(), Number(revision)],
      );
      browser = await playwright.chromium.launch(engine === "chrome" ? { channel: "chrome" } : {});
    });
    after(() => browser?.close());

    test("lo que pasó antes de entrar por primera vez está al entrar", async () => {
      // Shared, edited and said before Luis ever opened Grafito.
      await tool(ana, "set_permission", { item: doc, to: luis.name, access: "read" });
      await tool(ana, "update_note", { id: doc, content: "otro texto" });
      const chat = randomUUID();
      const now = Date.now();
      await query(`insert into app_org (id, name) values ($1, $2)`, [org, `Obras ${stamp}`]);
      await query(
        `insert into chat_conversation (id, kind, org_id, last_at, created_at) values ($1, 'space', $2, $3, $3)`,
        [chat, org, now],
      );
      const say = (text) =>
        query(
          `with c as (update chat_conversation set last_seq = last_seq + 1 where id = $1 returning last_seq)
           insert into chat_message (conversation_id, seq, id, author_id, author_name, body, created_at)
           select $1, last_seq, $2, $3, 'Ana', $4, $5 from c`,
          [chat, randomUUID(), ana.userId, text, Date.now()],
        );
      await say("antes de que entrara");
      await query(`insert into app_org_member (org_id, user_id) values ($1, $2)`, [
        org,
        luis.userId,
      ]);
      await say("bienvenido");
      await say("¿lo viste?");
      ({ page: luis.page } = await signIn(browser, luis));
      luis.page.setDefaultTimeout(FAST);
      await shows(luis.page, "bell", 1);
      await shows(luis.page, "chat-button", 2);
      await luis.page
        .locator('[data-desktop-icon="place:chat"] [data-ui="count"]')
        .getByText("2")
        .waitFor();
      await query(`update chat_conversation set last_seq = last_seq + 200 where id = $1`, [chat]);
      await luis.page.reload();
      await luis.page
        .locator('[data-ui="chat-button"] [data-ui="count"]')
        .getByText("+99")
        .waitFor();
    });

    test("la campana lo cuenta, se lee al abrirla y lleva a ello", async () => {
      const { page } = luis;
      await bell(page).click();
      const panel = page.locator('[data-ui="notices"]');
      const shared = panel.getByRole("button", { name: `compartió contigo «Acta ${stamp}»` });
      await shared.waitFor();
      assert.equal(await panel.locator("li").count(), 1, "editar no avisa");
      await shows(page, "bell", 0);
      await shared.click();
      await page.locator('[data-ui="window"]').getByText(`Acta ${stamp}`).first().waitFor();
    });

    test("un comentario avisa al momento a su dueña, y no a quien lo escribe", async () => {
      ({ page: ana.page } = await signIn(browser, ana));
      ana.page.setDefaultTimeout(FAST);
      const listening = ana.page.waitForResponse("**/api/chat/stream", { timeout: 20_000 });
      await ana.page.reload();
      await listening;
      await tool(luis, "add_comment", { id: doc, body: "¿y esto?" });
      await ana.page
        .locator('[data-ui="fresh-notices"]')
        .getByText(`${luis.name} (MCP) comentó en «Acta ${stamp}»`)
        .waitFor();
      await shows(ana.page, "bell", 1);
      await shows(luis.page, "bell", 0);
      // And whoever commented is told of the answer.
      await tool(ana, "add_comment", { id: doc, body: "Ahora lo miro" });
      await shows(luis.page, "bell", 1);
    });

    test("lo que ya no está compartido no se abre, y la lista se vacía", async () => {
      const { page } = luis;
      await tool(ana, "set_permission", { item: doc, to: luis.name, access: "none" });
      await bell(page).click();
      const panel = page.locator('[data-ui="notices"]');
      await panel.getByRole("button", { name: "comentó en" }).click();
      await page.getByText("Eso ya no está compartido contigo.").waitFor();
      await bell(page).click();
      await panel.getByRole("button", { name: "Borrar todas" }).click();
      await panel.getByText("No hay notificaciones.").waitFor();
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
    });

    test("sin el chat también hay campana", async () => {
      const role = `e2enotices-${stamp}`;
      await query(`insert into app_role (id, name) values ($1, $1)`, [role]);
      await query(
        `insert into app_role_permission (role_id, permission_key)
         select $1, permission_key from app_role_permission where role_id = 'miembro' and permission_key <> 'chat.use'`,
        [role],
      );
      await query(`update app_user_role set role_id = $1 where user_id = $2`, [role, luis.userId]);
      const { page } = luis;
      const listening = page.waitForResponse("**/api/chat/stream", { timeout: 20_000 });
      await page.reload();
      assert.equal((await listening).status(), 200);
      assert.equal(await page.locator('[data-ui="chat-button"]').count(), 0);
      await tool(ana, "set_permission", { item: doc, to: luis.name, access: "read" });
      await shows(page, "bell", 1);
    });
  });
}
