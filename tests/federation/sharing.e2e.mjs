/**
 * Somebody of B shares with somebody of A who has never been in B, through a browser: the offer
 * goes sealed through the Hub, opens with the account of A, and stops when it is taken back. The
 * same bench as people.e2e.mjs:
 *
 *   docker compose -f tests/federation/compose.yml build hub-app
 *   FEDERATION_FILES=people.yml,sharing.yml E2E_PLAYWRIGHT=/path/to/node_modules/playwright/index.mjs \
 *   E2E_BROWSERS=chrome node --test tests/federation/sharing.e2e.mjs
 *
 * With FEDERATION_TEST_OLD_IMAGE, an image of before Phase 8, C is an instance that does not know
 * of offers.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { after, test as nodeTest } from "node:test";
import {
  account,
  compose,
  docker,
  ids,
  joined,
  pages,
  PASSWORD,
  project,
  query,
  until,
  visitor,
} from "./bench.mjs";

assert.equal(
  process.env.FEDERATION_FILES,
  "people.yml,sharing.yml",
  "run it with FEDERATION_FILES=people.yml,sharing.yml",
);
const old = Boolean(process.env.FEDERATION_TEST_OLD_IMAGE);

/** Each one goes on from where the one before left it. */
let broken = false;
const test = (name, run) =>
  nodeTest(name, async (context) => {
    if (broken) return context.skip("one before failed");
    broken = true;
    try {
      await run();
    } catch (error) {
      const open = contexts.flatMap((one) => one.pages());
      for (const [index, page] of open.entries()) await shot(page, `failed-${index}`);
      throw error;
    }
    broken = false;
  });

const URLS = Object.fromEntries(
  ["a", "b", "c"].map((site, index) => [site, `http://${site}.localhost:${28081 + index}`]),
);
/** Nobody but A and B may ever have it. */
const MARK = `marca${randomBytes(6).toString("hex")}`;
const LEVELS = ["public", "internal", "confidential", "restricted"];
const contexts = [];
after(() => Promise.all(contexts.map((context) => context.close())));
let owner;
let ana;
const anaLogin = `ana.${MARK}`;
let ownerPage;
let anaPage;
let guestPage;
const guestId = async () =>
  (await query("b", `select user_id from federation_guest where name like 'Ana%'`))[0]?.user_id;

async function shot(page, name) {
  if (process.env.FEDERATION_SHOTS)
    await page.screenshot({ path: join(process.env.FEDERATION_SHOTS, `sharing-${name}.png`) });
}
const peer = (site, name) => pages[site].locator(`[data-peer="${name}"]`);

async function signIn(page, login) {
  await page.getByLabel("Usuario", { exact: true }).fill(login);
  await page.getByLabel("Contraseña", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
}
async function someone(site, who) {
  const page = await visitor();
  contexts.push(page.context());
  // It is asked over whatever is on the screen the first time.
  await page.addLocatorHandler(page.locator('[data-ui="chat-protect"]'), async (panel) => {
    await panel.getByRole("checkbox").check();
    await panel.getByRole("button", { name: "Continuar" }).click();
  });
  await page.goto(`${URLS[site]}/login`);
  await signIn(page, who.email.split("@")[0]);
  await until(() => page.evaluate(() => !document.querySelector("form")), `${who.email} in`);
  return page;
}

async function doc(id, title, folder, file = null) {
  await query(
    "b",
    `insert into vault_doc (user_id, id, title, kind, content, portfolio_id, file_name, file_mime,
       file_data, created_at, updated_at, rev)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 1, 1, 1)`,
    [
      owner.id,
      id,
      title,
      file ? "file" : "markdown",
      file ? "" : `Texto ${MARK}`,
      folder,
      file,
      file && "text/plain",
      file && `data:text/plain;base64,${Buffer.from(MARK).toString("base64")}`,
    ],
  );
}
const folder = (id, name, parent) =>
  query(
    "b",
    `insert into vault_portfolio (user_id, id, name, parent_id, rev) values ($1, $2, $3, $4, 1)`,
    [owner.id, id, name, parent],
  );

test("three instances, and what somebody of B has", async () => {
  for (const site of ["a", "b", "c"]) await joined(site, `Sede ${site.toUpperCase()}`);
  for (const site of ["a", "b", "c"]) await pages[site].locator('[name="people-on"]').click();
  const one = pages.hub.locator('[name="introduce-one"]');
  for (const from of ["Sede A", "Sede C"]) {
    await one.locator("option", { hasText: from }).waitFor({ state: "attached", timeout: 60_000 });
    await one.selectOption({ label: from });
    await pages.hub.locator('[name="introduce-other"]').selectOption({ label: "Sede B" });
    await pages.hub.getByRole("button", { name: "Presentar", exact: true }).click();
    await pages.hub.locator('[data-ui="introduction"]', { hasText: from }).waitFor();
  }
  for (const [site, name] of [
    ["a", "Sede A"],
    ["c", "Sede C"],
  ]) {
    await peer(site, "Sede B").waitFor({ timeout: 60_000 });
    await peer("b", name).waitFor({ timeout: 60_000 });
    await peer(site, "Sede B").locator('[name="outgoing"]').check();
    await peer(site, "Sede B").getByRole("button", { name: "Aceptar" }).click();
    await peer("b", name).locator('[name="incoming"]').check();
    await peer("b", name).getByRole("button", { name: "Aceptar" }).click();
    await until(
      async () =>
        (
          await query("b", `select incoming from federation_peer where instance_id = $1`, [
            ids[site],
          ])
        )[0]?.incoming,
      `B accepts ${name}`,
    );
  }
  for (const site of ["a", "c"]) {
    await query(site, `insert into app_role (id, name) values ('goes', 'Viaja')`);
    await query(
      site,
      `insert into app_role_permission (role_id, permission_key) values
          ('goes', 'notes.read'), ('goes', 'federation.travel')`,
    );
  }
  ana = await account("a", `Ana ${MARK}`, "goes");
  await query("a", `update app_user_role set login_name = $2 where user_id = $1`, [
    ana.id,
    anaLogin,
  ]);
  owner = await account("b", "Beatriz Soler", "miembro");
  await folder("obra", "Obra", null);
  for (const level of LEVELS) {
    await folder(level, `Carpeta ${level}`, "obra");
    await query(
      "b",
      `insert into folder_class (owner_id, portfolio_id, level) values ($1, $2, $3)`,
      [owner.id, level, level],
    );
    await doc(`note-${level}`, `Nota ${level}`, level);
    await doc(`file-${level}`, `Plano ${level}`, level, `plano-${level}.txt`);
  }
  await doc("contract", `Contrato ${MARK}`, null);
  await query(
    "b",
    `insert into vault_state (user_id, revision) values ($1, 2)
     on conflict (user_id) do update set revision = vault_state.revision + 1`,
    [owner.id],
  );
});

const dialog = () => ownerPage.getByRole("dialog");
/** From their own folder, as anybody does. */
async function openShare(key) {
  const icon = ownerPage.locator(`[data-ui="window"] [data-desktop-icon="${key}"]`).first();
  // After a reload the windows that were open come back by themselves.
  const shown = await icon.waitFor({ timeout: 4000 }).then(
    () => true,
    () => false,
  );
  if (!shown)
    await ownerPage
      .locator("[data-desktop-icon]", { hasText: "Carpeta Personal" })
      .first()
      .dblclick();
  await icon.click({ button: "right" });
  await ownerPage.getByRole("menuitem", { name: "Compartir…" }).click();
  await dialog().getByRole("radio", { name: "Compartida" }).click();
}

test("without the permission the dialog says nothing of other instances", async () => {
  ownerPage = await someone("b", owner);
  await openShare("doc:contract");
  await dialog().getByRole("checkbox").first().waitFor();
  await ownerPage.waitForTimeout(1500);
  assert.equal(await dialog().locator('[data-ui="share-outside"]').count(), 0);
  await dialog().getByRole("button", { name: "Cancelar" }).click();
  await query(
    "b",
    `insert into app_role_permission (role_id, permission_key) values ('miembro', 'federation.share')`,
  );
});

test("with it, they write who it is for, and A tells that person", async () => {
  await query("b", `update federation_peer set agents = true where name = 'Sede A'`);
  anaPage = await someone("a", ana);
  await until(
    async () => {
      await ownerPage.reload();
      await openShare("doc:contract");
      return dialog()
        .locator('[data-ui="share-outside"]')
        .waitFor({ timeout: 5000 })
        .then(
          () => true,
          () => false,
        );
    },
    "the permission counts",
    60_000,
  );
  const outside = dialog().locator('[data-ui="share-outside"]');
  await outside
    .getByText("Puede leerlo con un asistente (MCP) la gente de: Sede A.", { exact: true })
    .waitFor();
  if (old) await outside.getByText("Sede C tiene que actualizar Grafito").waitFor();
  else await outside.locator('[name="outside-instance"]').selectOption({ label: "Sede A" });
  await outside.locator('[name="outside-login"]').fill(anaLogin);
  await outside.getByRole("button", { name: "Añadir" }).click();
  await outside.scrollIntoViewIfNeeded();
  await shot(ownerPage, "dialog");
  await dialog().getByRole("button", { name: "Guardar", exact: true }).click();
  await dialog().waitFor({ state: "detached" });
  await openShare("doc:contract");
  await dialog().locator('[data-offer="sent"]').waitFor();
  await dialog().getByRole("button", { name: "Cancelar" }).click();

  await anaPage.locator('[data-ui="bell"] [data-ui="count"]').waitFor({ timeout: 60_000 });
  await anaPage.locator('[data-ui="bell"]').click();
  await anaPage.getByText(`Beatriz Soler · Sede B compartió contigo «Contrato ${MARK}»`).waitFor();
  await shot(anaPage, "bell");

  // On the desktop too, and in sight without scrolling.
  await anaPage.goto(`${URLS.a}/`);
  await anaPage.locator('[data-ui="start"]').click();
  await anaPage
    .locator('[data-ui="start-menu"]')
    .getByRole("menuitem", { name: "Compartidos conmigo" })
    .click();
  const listed = anaPage.locator('[data-instance="Sede B"]').getByRole("link").first();
  await listed.waitFor();
  const box = await listed.boundingBox();
  assert.ok(box.y + box.height < anaPage.viewportSize().height / 2, `at ${box.y}`);
  await shot(anaPage, "desktop-list");
  // A tab for each instance: with nothing shared here, it starts in the one that has something.
  const tab = (name) => anaPage.getByRole("tab", { name });
  assert.equal(await tab("Sede B").getAttribute("aria-selected"), "true");
  await tab("Esta instancia").click();
  await listed.waitFor({ state: "detached" });
  await anaPage.getByText("Nadie ha compartido nada contigo todavía.").waitFor();
  await tab("Sede B").click();
  await listed.waitFor();
});

/** From the list of A, in another tab. */
async function open(title) {
  const link = anaPage.locator('[data-instance="Sede B"]').getByRole("link", { name: title });
  await until(
    async () => {
      await anaPage.goto(`${URLS.a}/shared`);
      return link.waitFor({ timeout: 4000 }).then(
        () => true,
        () => false,
      );
    },
    `${title} in the list`,
    60_000,
  );
  const [page] = await Promise.all([anaPage.context().waitForEvent("page"), link.click()]);
  page.setDefaultTimeout(20_000);
  return page;
}

test("whoever is new is still approved by B, and then ends in the document", async () => {
  guestPage = await open(`Contrato ${MARK}`);
  await shot(anaPage, "list");
  await guestPage.getByRole("heading", { name: "Entrar en Sede B" }).waitFor();
  await guestPage.getByRole("button", { name: "Continuar" }).click();
  await guestPage.getByRole("heading", { name: "Falta la aprobación" }).waitFor();
  await guestPage.close();
  await pages.b
    .locator(`[data-guest="Ana ${MARK} · Sede A"]`)
    .getByRole("button", { name: "Aprobar" })
    .click({ timeout: 30_000 });
  await until(
    async () => (await query("b", `select state from federation_guest`))[0]?.state === "admitted",
    "admitted",
  );
  guestPage = await open(`Contrato ${MARK}`);
  const asked = [];
  guestPage.on("request", (request) => asked.push(request.url()));
  await guestPage.waitForURL(`${URLS.b}/shared/**`);
  await guestPage.getByText(`Texto ${MARK}`).first().waitFor();
  await shot(guestPage, "document");
  assert.ok(!asked.some((url) => url.split("#")[0].includes("id_token")));
  // The second time it goes straight to it.
  const again = await open(`Contrato ${MARK}`);
  await again.waitForURL(`${URLS.b}/shared/**`);
  await again.getByText(`Texto ${MARK}`).first().waitFor();
  // Who only visits is not given the sample of a new account.
  await again.goto(`${URLS.b}/`);
  await again.locator('[data-ui="start"]').click();
  await again
    .locator('[data-ui="start-menu"]')
    .getByRole("menuitem", { name: "Carpeta Personal" })
    .click();
  // Not the icons of the desktop behind: those of the window.
  const folder = again.locator('[data-ui="window"][data-focused="true"]');
  await folder.waitFor();
  await until(
    async () => (await folder.locator("[data-desktop-icon]").count()) === 0,
    "an empty folder",
  );
  await shot(again, "visitor-folder");
  await again.close();

  await ownerPage.locator('[data-ui="bell"] [data-ui="count"]').waitFor({ timeout: 30_000 });
  await ownerPage.locator('[data-ui="bell"]').click();
  await ownerPage.getByText(`Ana ${MARK} · Sede A ya puede abrir «Contrato ${MARK}»`).waitFor();
  await ownerPage.keyboard.press("Escape");
  await openShare("doc:contract");
  await dialog()
    .getByRole("checkbox", { name: `Ana ${MARK} · Sede A`, checked: true })
    .waitFor();
  await dialog().getByRole("button", { name: "Cancelar" }).click();
});

const seenByGuest = (path) =>
  guestPage.evaluate(async (to) => {
    const token = localStorage.getItem("grafito-auth.bearer-token");
    const response = await fetch(to, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      cache: "no-store",
    });
    return { status: response.status, text: await response.text() };
  }, path);

let shareId;
let fileUrl;
test("of a folder they get what each level lets out, now that they are known", async () => {
  await openShare("port:obra");
  const search = dialog().getByPlaceholder("Buscar usuario u organización");
  await search.fill("Ana");
  await dialog()
    .getByRole("checkbox", { name: `Ana ${MARK} · Sede A` })
    .click();
  await dialog().getByRole("button", { name: "Guardar", exact: true }).click();
  await dialog().waitFor({ state: "detached" });
  [{ id: shareId }] = await query("b", `select id from share_item where target_id = 'obra'`);
  // Nobody sent anything by hand: it is told by itself.
  const folderPage = await open("Obra");
  await folderPage.waitForURL(`${URLS.b}/shared/${shareId}`);
  await folderPage.getByText("Carpeta public").first().waitFor();
  await folderPage.getByText("Carpeta internal").first().waitFor();
  assert.equal(await folderPage.getByText(/confidential|restricted/).count(), 0);
  await shot(folderPage, "folder");
  await folderPage.close();
  const tree = await seenByGuest(`/api/shared/${shareId}/tree?fresh=1`);
  assert.equal(tree.status, 200);
  for (const level of LEVELS)
    assert.equal(
      tree.text.includes(`Nota ${level}`),
      ["public", "internal"].includes(level),
      level,
    );
  fileUrl = tree.text.match(/\/api\/files\/file-public\?[^"\\]+/)[0];
  const file = await seenByGuest(fileUrl);
  assert.deepEqual([file.status, file.text], [200, MARK]);
});

test("what the Hub keeps and writes has no mark of it, with 500 shares on their way", async () => {
  const guest = await guestId();
  docker("pause", `${project}-a-app-1`);
  try {
    await query(
      "b",
      `with made as (
         insert into vault_doc (user_id, id, title, kind, content, created_at, updated_at, rev)
         select $1, 'many-' || n, '${MARK} ' || n, 'markdown', '${MARK}', 1, 1, 1
         from generate_series(1, 500) n returning id, title
       ), shares as (
         insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
         select 's-' || id, $1, 'document', id, title, 'shared', 'read' from made returning id
       ) select count(*) from shares`,
      [owner.id],
    );
    await query(
      "b",
      `insert into share_grant (share_id, user_id, granted_at)
       select id, $1, 1 from share_item where id like 's-many-%'`,
      [guest],
    );
    const waiting = await until(
      async () => {
        const [{ n }] = await query("hub", `select count(*)::int n from federation_post`);
        return n >= 100 && n;
      },
      "letters at the Hub",
      90_000,
    );
    assert.ok(waiting >= 100);
    const dump = docker("exec", `${project}-hub-db-1`, "pg_dump", "-U", "grafito", "grafito");
    assert.ok(dump.includes("federation_post"));
    const log = compose("logs", "hub-app", "hub-gateway", "hub-tls");
    const words = [MARK, "Beatriz", "Contrato", "Nota public", anaLogin, ana.id];
    for (const [where, text] of [
      ["the database", dump],
      ["the logs", log],
    ])
      for (const word of words) {
        assert.ok(!text.includes(word), `${word} in ${where}`);
        assert.ok(!text.includes(Buffer.from(word).toString("base64").slice(0, -4)), where);
      }
    // Nor inside what is signed, that anybody can read.
    const letters = await query("hub", `select token from federation_post`);
    for (const { token } of letters) {
      const said = Buffer.from(token.split(".")[1], "base64url").toString("utf8");
      assert.ok(!said.includes(MARK));
      const { sealed } = JSON.parse(said);
      if (sealed)
        for (const part of sealed.split("."))
          assert.ok(!Buffer.from(part, "base64url").toString("utf8").includes(MARK));
    }
  } finally {
    docker("unpause", `${project}-a-app-1`);
  }
  // A keeps twenty that nobody opened, and its own dump has the title and not the text.
  await until(
    async () =>
      (
        await query(
          "a",
          `select count(*)::int n from federation_remote_reference where title like $1 and opened_at is null`,
          [`${MARK}%`],
        )
      )[0].n === 20,
    "twenty at A",
    90_000,
  );
  const home = docker("exec", `${project}-a-db-1`, "pg_dump", "-U", "grafito", "grafito");
  assert.ok(home.includes(`Contrato ${MARK}`));
  assert.ok(!home.includes(`Texto ${MARK}`));
});

test("classified, and with the Hub stopped, the next read is refused", async () => {
  compose("stop", "hub-app");
  const still = await seenByGuest(fileUrl);
  assert.equal(still.status, 200);
  const page = await open("Obra");
  await page.waitForURL(`${URLS.b}/shared/${shareId}`);
  await page.close();
  await query(
    "b",
    `update folder_class set level = 'restricted' where owner_id = $1 and portfolio_id = 'public'`,
    [owner.id],
  );
  const closed = await seenByGuest(fileUrl);
  assert.notEqual(closed.status, 200);
  assert.ok(!closed.text.includes(MARK));
  assert.ok(
    !(await seenByGuest(`/api/shared/${shareId}/tree?fresh=1`)).text.includes("Nota public"),
  );
  await query(
    "b",
    `update folder_class set level = 'public' where owner_id = $1 and portfolio_id = 'public'`,
    [owner.id],
  );
  assert.equal((await seenByGuest(fileUrl)).status, 200);
});

test("taken back by its owner, the next read is refused and it goes from the list", async () => {
  await openShare("port:obra");
  await dialog()
    .locator("li", { hasText: `Ana ${MARK}` })
    .getByRole("button", { name: "Revocar" })
    .click();
  await until(
    async () => (await seenByGuest(`/api/shared/${shareId}/tree?fresh=1`)).status === 404,
    "the tree",
    5000,
  );
  assert.notEqual((await seenByGuest(fileUrl)).status, 200);
  // The reference is still at A, that has not heard, and opens nothing.
  const page = await open("Obra");
  await page.getByText("Eso ya no está compartido contigo.").waitFor();
  await page.close();
  compose("start", "hub-app");
  await until(
    async () =>
      (
        await query(
          "a",
          `select 1 from federation_remote_reference where title = 'Obra' and gone_at is null`,
        )
      ).length === 0,
    "A hears of it",
    120_000,
  );
  await anaPage.goto(`${URLS.a}/shared`);
  await anaPage.locator('[data-instance="Sede B"]').waitFor();
  assert.equal(await anaPage.getByRole("link", { name: "Obra" }).count(), 0);
  await anaPage.setViewportSize({ width: 390, height: 780 });
  await shot(anaPage, "list-390");
  assert.ok(
    await anaPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  );
  await anaPage.setViewportSize({ width: 1280, height: 900 });
});

test("one that nobody took is withdrawn from the dialog", async () => {
  await ownerPage.reload();
  await openShare("port:obra");
  const outside = dialog().locator('[data-ui="share-outside"]');
  if (!old) await outside.locator('[name="outside-instance"]').selectOption({ label: "Sede A" });
  await outside.locator('[name="outside-login"]').fill("no.existe");
  // Written and not added: saving counts it.
  await dialog().getByRole("button", { name: "Guardar", exact: true }).click();
  await dialog().waitFor({ state: "detached" });
  await openShare("port:obra");
  const sent = dialog().locator('[data-offer="sent"]');
  await sent.getByText("no.existe · Sede A").waitFor();
  await until(
    async () =>
      (
        await query(
          "b",
          `select 1 from federation_letter l join federation_offer o on o.id = l.offer_id
           where o.login = 'no.existe'`,
        )
      ).length === 0,
    "A answers the same",
    60_000,
  );
  assert.equal(await sent.count(), 1);
  await sent.getByRole("button", { name: "Retirar" }).click();
  await sent.waitFor({ state: "detached" });
  await dialog().getByRole("button", { name: "Cancelar" }).click();
});

test("an instance of before, or any other one, goes on signing in", async () => {
  const eva = await account("c", "Eva Viaja", "goes");
  const page = await visitor();
  contexts.push(page.context());
  await page.goto(`${URLS.b}/login`);
  await page.locator('[data-ui="guest-homes"]').getByRole("button", { name: "Sede C" }).click();
  await page.waitForURL(`${URLS.c}/federation/go**`);
  await signIn(page, eva.email.split("@")[0]);
  await page.getByRole("button", { name: "Continuar" }).click();
  await page.getByRole("heading", { name: "Falta la aprobación" }).waitFor();
  const has = await query("b", `select seal_key from federation_peer where instance_id = $1`, [
    ids.c,
  ]);
  assert.equal(has[0].seal_key === null, old);
});

test("the administration of B sees how much is shared, and not what", async () => {
  const page = pages.b;
  await page.reload();
  await page.getByRole("button", { name: "Federación" }).first().click();
  await peer("b", "Sede A").getByText("501 elementos compartidos con su gente").waitFor();
  assert.equal(await page.getByText(`Contrato ${MARK}`).count(), 0);
  await peer("b", "Sede A").scrollIntoViewIfNeeded();
  await shot(page, "administration");
});

test("allowed to edit with the note open, both write at once, and taken back it closes", async () => {
  const title = `Contrato ${MARK}`;
  const stored = async () =>
    (await query("b", `select content from vault_doc where id = 'contract'`))[0].content;
  const edit = (page) => page.getByRole("button", { name: "Editar", exact: true });
  await guestPage.getByText(`Texto ${MARK}`).first().waitFor();
  assert.equal(await edit(guestPage).count(), 0);
  await openShare("doc:contract");
  await dialog().getByRole("radio", { name: "Puede editar" }).click();
  await dialog().getByRole("button", { name: "Guardar", exact: true }).click();
  await dialog().waitFor({ state: "detached" });
  // Their role in B only reads at first, and then nothing offers what would not be saved.
  await guestPage.waitForTimeout(6000);
  assert.equal(await edit(guestPage).count(), 0);
  await query(
    "b",
    `insert into app_role_permission (role_id, permission_key)
     select role_id, 'notes.edit' from app_user_role where user_id = $1`,
    [await guestId()],
  );
  await until(
    async () => {
      await guestPage.reload();
      return edit(guestPage)
        .waitFor({ timeout: 5000 })
        .then(
          () => true,
          () => false,
        );
    },
    "the role edits",
    60_000,
  );
  await edit(guestPage).click();
  const theirs = guestPage.getByLabel(`Editar ${title}`);
  await ownerPage
    .locator('[data-ui="window"] [data-desktop-icon="doc:contract"]')
    .first()
    .dblclick();
  await edit(ownerPage).click();
  const mine = ownerPage.getByLabel("Contenido de la nota");
  await mine.press("Control+Home");
  await theirs.press("Control+End");
  const [a, b] = ["Beatriz escribe al principio. ", " Ana escribe al final."];
  await Promise.all([
    ownerPage.keyboard.type(a, { delay: 60 }),
    guestPage.keyboard.type(b, { delay: 60 }),
  ]);
  const whole = `${a}Texto ${MARK}${b}`;
  await until(async () => (await stored()) === whole, "both parts", 30_000);
  await until(async () => (await theirs.inputValue()) === whole, "at the guest", 30_000);
  await shot(guestPage, "both");

  // Its window would cover the folder.
  await ownerPage
    .locator('[data-ui="window"][data-kind="document"] [data-ui="window-close"]')
    .first()
    .click();
  await openShare("doc:contract");
  await dialog()
    .locator("li", { hasText: `Ana ${MARK}` })
    .getByRole("button", { name: "Revocar" })
    .click();
  await theirs.waitFor({ state: "detached", timeout: 30_000 });
  await shot(guestPage, "taken-back");
  assert.equal(await stored(), whole);
  await dialog().getByRole("button", { name: "Cancelar" }).click();
});
