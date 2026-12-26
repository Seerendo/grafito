import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { DEFAULT_POLICY, LEVELS, parsePolicy } from "../../../src/domain/classification.ts";
import { guestRole } from "../../../src/domain/federation/guests.ts";
import { closeDatabase, loadFunctions, person, sql } from "../server-functions.ts";

/**
 * What leaves an instance for somebody of another one (docs/FEDERATION-SHARING-DESIGN.md, 6): the
 * level of each folder counts by every way that leads to a document, and nobody is added without
 * the permission for it.
 */

process.env.BETTER_AUTH_SECRET ||= "a-secret-only-for-these-tests-0123456789";
process.env.GRAFITO_SECRET_KEY ||= "a-secret-only-for-these-tests-0123456789";
process.env.FEDERATION_MODE = "node";
after(closeDatabase);

const load = async <T>(name: string) => (await loadFunctions(`${name}.ts`)) as unknown as T;
const share = await load<typeof import("../../../src/server/share.ts")>("share");
const classes =
  await load<typeof import("../../../src/server/classification.ts")>("classification");
const access =
  await load<typeof import("../../../src/server/federation/access.ts")>("federation/access");
const { guestRoleOf } =
  await load<typeof import("../../../src/server/federation/peers.ts")>("federation/peers");
const { itemsToSend, viewItems } =
  await load<typeof import("../../../src/server/chat-items.ts")>("chat-items");
const { planShared } = await load<typeof import("../../../src/server/export.ts")>("export");
const { uploadTarget } =
  await load<typeof import("../../../src/server/upload-target.ts")>("upload-target");
const { ringComment } = await load<typeof import("../../../src/server/notify.ts")>("notify");
const { signatureAudience } =
  await load<typeof import("../../../src/server/signature.ts")>("signature");
const { sharedTables } =
  await load<typeof import("../../../src/server/app-tables.ts")>("app-tables");
const { officeTokenStillGranted } =
  await load<typeof import("../../../src/server/office.ts")>("office");
const { openCorpus } = await load<typeof import("../../../src/server/mcp/corpus.ts")>("mcp/corpus");
const { createWorkspace, setWorkspaceDefault } =
  await load<typeof import("../../../src/server/workspace.ts")>("workspace");
const { setPermission } =
  await load<typeof import("../../../src/server/mcp/sharing.ts")>("mcp/sharing");
const { forgetRoleGrants } = await load<typeof import("../../../src/server/profile.ts")>("profile");
const forms = await loadFunctions("share.functions.ts");
const comments = await loadFunctions("comments.functions.ts");
const history = await loadFunctions("history.functions.ts");
const properties = await loadFunctions("properties.functions.ts");
const space = await loadFunctions("space.functions.ts");
const classForms = await loadFunctions("classification.functions.ts");

const origin = crypto.randomUUID();
const role = guestRole(origin);
const OPEN = ["public", "internal"];

/** A folder with one of each level inside, and in each one a note and a table. */
async function fill(owner: string, root: string) {
  await sql`
    insert into vault_state (user_id, revision) values (${owner}, 1)
    on conflict (user_id) do update set revision = vault_state.revision + 1
  `;
  for (const level of LEVELS) {
    await sql`
      insert into vault_portfolio (user_id, id, name, parent_id, rev)
      values (${owner}, ${`${owner}-${level}`}, ${level}, ${root}, 1)
    `;
    await sql`
      insert into folder_class (owner_id, portfolio_id, level)
      values (${owner}, ${`${owner}-${level}`}, ${level})
    `;
    for (const [kind, id, file] of [
      ["markdown", "note", null],
      ["file", "file", `${level}.tabla`],
    ] as const)
      await sql`
        insert into vault_doc (user_id, id, title, kind, content, portfolio_id, file_name, file_mime,
          file_data, created_at, updated_at, rev)
        values (${owner}, ${`${owner}-${level}-${id}`}, ${`Título ${level} ${id}`}, ${kind}, 'texto',
          ${`${owner}-${level}`}, ${file}, ${file && "application/json"}, ${file && "data:text/plain;base64,aG9sYQ=="},
          1, 1, 1)
      `;
  }
}

let workspaceOwner = "";
let workspaceShare = "";

before(async () => {
  await access.addPermissions(sql, "node");
  await person("owner", "miembro");
  await person("far", "miembro");
  await person("mate", "miembro");
  await guestRoleOf(sql, { instance_id: origin, name: "Sede A" });
  for (const key of ["notes.edit", "chat.use", "graph.view", "files.upload", "notes.create"])
    await sql`insert into app_role_permission (role_id, permission_key) values (${role}, ${key})`;
  for (const id of ["guest", "another"]) {
    await person(id, role, { source: "federation" });
    await sql`
      insert into federation_guest (id, instance_id, sub, name, user_id, state, until)
      values (gen_random_uuid(), ${origin}, gen_random_uuid(), 'Leo', ${id}, 'admitted',
        now() + interval '1 hour')
    `;
  }
  await sql`insert into app_org (id, name) values ('org', 'Obra')`;
  for (const id of ["guest", "mate"])
    await sql`insert into app_org_member (org_id, user_id) values ('org', ${id})`;

  // Given to the person, and to their organization.
  for (const owner of ["owner", "far"]) {
    await sql`
      insert into vault_portfolio (user_id, id, name, parent_id, rev)
      values (${owner}, ${`${owner}-root`}, 'Raíz', null, 1)
    `;
    await fill(owner, `${owner}-root`);
    await sql`
      insert into share_item (id, owner_id, kind, target_id, title, visibility, access)
      values (${`s-${owner}`}, ${owner}, 'portfolio', ${`${owner}-root`}, 'Raíz', 'shared', 'edit')
    `;
  }
  for (const id of ["guest", "mate"])
    await sql`insert into share_grant (share_id, user_id, granted_at) values ('s-owner', ${id}, 1)`;
  await sql`insert into share_org_grant (share_id, org_id, granted_at) values ('s-far', 'org', 1)`;
  // And in a workspace.
  assert.deepEqual(await createWorkspace(sql, "org"), { ok: true });
  const [workspace] = await sql<{ owner_id: string; share_id: string; root_portfolio_id: string }>`
    select owner_id, share_id, root_portfolio_id from workspace
  `;
  workspaceOwner = workspace!.owner_id;
  workspaceShare = workspace!.share_id;
  await fill(workspaceOwner, workspace!.root_portfolio_id);
  await setWorkspaceDefault(
    sql,
    workspaceOwner,
    LEVELS.map((level) => `${workspaceOwner}-${level}`),
    "read",
    false,
  );
});

const ways = () =>
  [
    ["to the person", "owner", "s-owner"],
    ["to their organization", "far", "s-far"],
    ["in a workspace", workspaceOwner, workspaceShare],
  ] as const;

const caps = { readOnly: false, editNotes: true, createNotes: true, managePortfolios: true };

/** By each way to a document, whether this person gets there. */
async function reached(who: string, owner: string, shareId: string, level: string) {
  const [folder, note, file] = [
    `${owner}-${level}`,
    `${owner}-${level}-note`,
    `${owner}-${level}-file`,
  ];
  const found = await share.shareForUser(sql, who, shareId);
  assert.ok(found, "the shared folder itself is open");
  const as = { as: who };
  const ofNote = { shareId, docId: note };
  const body = (await share.sharedTreeForUser(sql, who, shareId, true, true))!.body();
  const plan = await planShared(
    sql,
    who,
    shareId,
    { portfolios: [`${owner}-root`, folder], documents: [note, file] },
    { notes: true, files: true },
  );
  const views = await viewItems(sql, who, [
    { kind: "document", ownerId: owner, id: note },
    { kind: "portfolio", ownerId: owner, id: folder },
  ]);
  const corpus = openCorpus(sql, who, caps, "x");
  const listed = JSON.stringify(await corpus.listNotes({}));
  return {
    tree: body.includes(`Título ${level} note`),
    folder: body.includes(`"${folder}"`),
    fileLink: body.includes(`/api/files/${file}?`),
    text: (await share.sharedDocText(sql, { userId: who, shareId }, note)) !== null,
    owner: (await share.grantedDocOwner(sql, who, shareId, file)) !== null,
    search: (await share.readableShared(sql, who)).get(owner)?.(note) != null,
    readRule: await share.mayReadDocument(sql, found, who, note),
    readFolder: await share.mayReadInPortfolio(sql, found, who, folder),
    folderAccess: (await share.portfolioAccess(sql, owner, folder, who)) !== null,
    download: JSON.stringify(plan.entries).includes(level),
    card: views[0] !== null,
    folderCard: views[1] !== null,
    table: (await sharedTables(sql, who)).some((table) => table.id === file),
    office: await officeTokenStillGranted(sql, {
      u: who,
      s: shareId,
      d: file,
      o: owner,
    } as never),
    mcp: listed.includes(`Título ${level} note`),
    size:
      (await properties.sharedProperties!({
        ...as,
        data: { shareId, kind: "document", id: note },
      })) !== null,
    comments: JSON.stringify(
      await comments.docComments!({ ...as, data: ofNote }).catch(() => ({ ok: false })),
    ).includes('"ok":true'),
    viewers: (await history.docViewers!({ ...as, data: { ...ofNote, editing: false, here: true } }))
      .ok,
    folderSpace: (await space.portfolioSpace!({ ...as, data: { shareId, portfolioId: folder } }))
      .ok,
  };
}

test("of a shared folder, somebody of another instance gets what each level lets out", async () => {
  for (const [how, owner, shareId] of ways())
    for (const level of LEVELS) {
      const expected = OPEN.includes(level);
      const by = await reached("guest", owner, shareId, level);
      for (const [way, got] of Object.entries(by)) {
        assert.equal(
          got,
          way === "download" && level === "restricted" ? false : expected,
          `${how}, ${level}, ${way}`,
        );
      }
      // Whoever is of here sees what they saw.
      const mate = await reached("mate", owner, shareId, level);
      for (const [way, got] of Object.entries(mate))
        assert.equal(
          got,
          !(level === "restricted" && ["download", "mcp"].includes(way)),
          `of here, ${how}, ${level}, ${way}`,
        );
    }
});

test("nor do they write, move, delete or link what they may not see", async () => {
  const found = (await share.shareForUser(sql, "guest", "s-owner"))!;
  const write = async (level: string) => ({
    edit: (await share.editableTarget(sql, "guest", "s-owner", `owner-${level}-note`)) !== null,
    rule: await share.mayWriteDocument(sql, found, "guest", `owner-${level}-note`),
    folder: await share.mayWriteInPortfolio(sql, found, "guest", `owner-${level}`),
    branch: await share.mayWriteBranch(sql, found, "guest", [`owner-${level}`]),
    upload:
      typeof (await uploadTarget(sql, "guest", {
        shareId: "s-owner",
        portfolioId: `owner-${level}`,
      })) !== "string",
  });
  for (const level of LEVELS)
    for (const [way, got] of Object.entries(await write(level)))
      assert.equal(got, OPEN.includes(level), `${level}, ${way}`);
  // A folder with something closed inside is not theirs to delete.
  const all = LEVELS.map((level) => `owner-${level}`);
  assert.equal(await share.mayWriteBranch(sql, found, "guest", ["owner-root", ...all]), false);
  assert.equal(await share.mayWriteBranch(sql, found, "mate", ["owner-root", ...all]), true);
});

test("they are not told of what they may not read, nor asked to sign it", async () => {
  for (const level of LEVELS) {
    await sql`delete from notice`;
    await sql`
      insert into doc_comment (id, owner_id, doc_id, author_id, author_name, body, created_at)
      values (${`c-${level}`}, 'owner', ${`owner-${level}-note`}, 'guest', 'Leo', 'x', 1)
    `;
    await ringComment(sql, {
      ownerId: "owner",
      docId: `owner-${level}-note`,
      actorId: "mate",
      actor: "mate",
    });
    const told = await sql<{ user_id: string }>`select user_id from notice`;
    assert.equal(
      told.some((row) => row.user_id === "guest"),
      OPEN.includes(level),
      level,
    );
    const signers = await signatureAudience(sql, "owner", `owner-${level}-file`, "owner");
    assert.equal(
      signers.some((one) => one.id === "guest"),
      OPEN.includes(level),
      level,
    );
    assert.ok(signers.some((one) => one.id === "mate"));
  }
});

test("classifying, moving or changing what a level allows counts at once", async () => {
  const sees = async (id = "owner-public-note") =>
    (await share.grantedDocOwner(sql, "guest", "s-owner", id)) !== null;
  assert.equal(await sees(), true);
  await classes.classifyFolder(sql, {
    ownerId: "owner",
    portfolioId: "owner-root",
    level: "confidential",
    actorId: "owner",
  });
  // The strictest above counts, and the share itself is no longer there for them.
  assert.equal(await sees(), false);
  assert.ok(!(await share.sharedWith(sql, "guest")).some((one) => one.id === "s-owner"));
  assert.equal(await share.sharedTreeForUser(sql, "guest", "s-owner", true), null);
  assert.ok((await share.sharedWith(sql, "mate")).some((one) => one.id === "s-owner"));

  const policy = structuredClone(DEFAULT_POLICY);
  policy.confidential.outside = true;
  policy.restricted.outside = true;
  await person("root", "admin");
  // The hidden box of the restricted level says nothing, sent by hand or written in the table.
  const saved = await classForms.saveClassPolicy!({ as: "root", data: policy });
  assert.equal(saved.ok, true, String(saved.error));
  assert.equal((await classes.readPolicy(sql)).restricted.outside, false);
  await sql`update app_setting set value = ${JSON.stringify(policy)} where key = 'classification_policy'`;
  assert.equal((await classes.readPolicy(sql)).restricted.outside, false);
  assert.deepEqual([await sees(), await sees("owner-restricted-note")], [true, false]);

  // A policy of the Hub closes it again.
  await sql`
    insert into app_setting (key, value)
    values ('policy_floor', ${JSON.stringify({ forbid: ["confidential.outside"] })})
  `;
  assert.equal(await sees(), false);
  await sql`delete from app_setting where key in ('policy_floor', 'classification_policy')`;
  await classes.classifyFolder(sql, {
    ownerId: "owner",
    portfolioId: "owner-root",
    level: null,
    actorId: "owner",
  });
  assert.equal(await sees(), true);
});

test("a setting from before keeps all it said", () => {
  const before = JSON.parse(JSON.stringify(DEFAULT_POLICY)) as Record<
    string,
    Record<string, boolean>
  >;
  for (const level of LEVELS) delete before[level]!.outside;
  before.public!.mcp = false;
  before.confidential!.publicLink = true;
  const read = parsePolicy(before)!;
  assert.equal(read.public.mcp, false);
  assert.equal(read.confidential.publicLink, true);
  assert.deepEqual(
    LEVELS.map((level) => read[level].outside),
    [true, true, false, false],
  );
});

test("without the permission nobody of another instance is added, by any way", async () => {
  const target = { kind: "portfolio" as const, targetId: "owner-public" };
  const give = (ids: string[]) =>
    forms.setShare!({
      as: "owner",
      data: { ...target, title: "public", visibility: "shared", userIds: ids },
    });
  const listed = async () => {
    const people = (await forms.shareUsers!({
      as: "owner",
      data: { query: "" },
    })) as unknown as { id: string }[];
    const named = (await forms.shareUsers!({
      as: "owner",
      data: { query: "anoth" },
    })) as unknown as { id: string }[];
    return [people, named].map((list) => list.some((one) => one.id === "another"));
  };
  const byMcp = async () => {
    const answer = await setPermission(
      { sql, userId: "owner", actorName: "owner" },
      { ...target, ownerId: "owner", shareId: null, title: "public", place: "" } as never,
      { to: "another", only: null, access: "read" },
    );
    return !JSON.stringify(answer.result).includes("error");
  };
  const has = async (who: string) =>
    (
      await sql`
        select 1 from share_grant g join share_item s on s.id = g.share_id
        where s.target_id = 'owner-public' and g.user_id = ${who}
      `
    ).length === 1;

  const allow = async (on: boolean) => {
    await sql`
      delete from app_role_permission where role_id = 'miembro' and permission_key = 'federation.share'
    `;
    if (on)
      await sql`
        insert into app_role_permission (role_id, permission_key)
        values ('miembro', 'federation.share')
      `;
    forgetRoleGrants();
  };
  assert.deepEqual(await listed(), [false, false]);
  // Their id, written by hand.
  const refused = await give(["mate", "another"]);
  assert.match(refused.error ?? "", /otras instancias/);
  assert.deepEqual([await has("mate"), await has("another"), await byMcp()], [false, false, false]);
  assert.equal((await give(["mate"])).ok, true);

  await allow(true);
  assert.deepEqual(await listed(), [true, true]);
  const given = (await give(["mate", "another"])) as unknown as { notice: { mailOff: boolean } };
  assert.equal(await has("another"), true);
  // They are told at home: that there is no mail here is not said of them.
  assert.equal(given.notice.mailOff, false);
  // Without it again: what was given stays, can be kept while changing the rest, and taken away.
  await allow(false);
  assert.equal((await give(["another", "far"])).ok, true);
  assert.equal(await has("another"), true);
  assert.equal((await give(["far"])).ok, true);
  assert.equal(await has("another"), false);

  // With it, but what is closed does not go out.
  await allow(true);
  const closed = await forms.setShare!({
    as: "owner",
    data: {
      kind: "document",
      targetId: "owner-confidential-note",
      title: "x",
      visibility: "shared",
      userIds: ["another"],
    },
  });
  assert.match(closed.error ?? "", /clasificación/);
  assert.equal(await byMcp(), true);

  // Sent in a conversation with them, and with somebody of here.
  await sql`
    insert into chat_conversation (id, kind, last_at, created_at) values ('talk', 'group', 1, 1)
  `;
  for (const who of ["owner", "mate", "another"])
    await sql`
      insert into chat_member (conversation_id, user_id, joined_at) values ('talk', ${who}, 1)
    `;
  const bySending = async (level: string, may: boolean) => {
    await allow(may);
    const doc = `owner-${level}-file`;
    await itemsToSend(
      sql,
      "owner",
      { id: "talk", orgId: null } as never,
      [{ kind: "document", id: doc }] as never,
      true,
      { isAdmin: false, permissions: ["notes.share"] },
    );
    const rows = await sql<{ user_id: string }>`
      select g.user_id from share_grant g join share_item s on s.id = g.share_id
      where s.target_id = ${doc} order by 1
    `;
    return rows.map((row) => row.user_id);
  };
  assert.deepEqual(await bySending("internal", false), ["mate"]);
  assert.deepEqual(await bySending("confidential", true), ["mate"]);
  assert.deepEqual(await bySending("internal", true), ["another", "mate"]);

  // And with the federation off, it is as if nobody had it.
  process.env.FEDERATION_MODE = "standalone";
  assert.deepEqual(await listed(), [false, false]);
  process.env.FEDERATION_MODE = "node";
});

test("somebody who was never here is offered it from the same dialog", async () => {
  const { sealKeyOf } =
    await load<typeof import("../../../src/server/federation/sealing.ts")>("federation/sealing");
  const { keyFromSeed } =
    await load<typeof import("../../../src/server/federation/instance-key.ts")>(
      "federation/instance-key",
    );
  const { tendOffers } =
    await load<typeof import("../../../src/server/federation/offers.ts")>("federation/offers");
  const { peopleEffects } = await load<typeof import("../../../src/server/visits.ts")>("visits");
  const key = keyFromSeed(new Uint8Array(32).fill(3));
  await sql`
    insert into federation_self (instance_id, name, key_id, public_key, people)
    values (${crypto.randomUUID()}, 'Sede B', ${key.id}, ${key.publicKey}, true)
    on conflict do nothing
  `;
  await sql`update federation_self set people = true`;
  await sql`
    insert into federation_peer
      (instance_id, name, url, card_key, public_key, incoming, seal_key)
    values (${origin}, 'Sede A', 'https://a.test', ${key.publicKey}, ${key.publicKey}, true,
      ${sealKeyOf(key)})
  `;
  const target = { kind: "document", targetId: "owner-public-note" };
  const set = (more: Record<string, unknown> = {}, as = "owner") =>
    forms.setShare!({
      as,
      data: {
        ...target,
        title: "Nota",
        visibility: "shared",
        userIds: [],
        offers: [{ instanceId: origin, login: "Leo.Ruiz" }],
        ...more,
      },
    });
  const outside = async () =>
    (await forms.shareOutside!({ as: "owner", data: target })) as unknown as {
      places: unknown[];
      offers: { id: string; login: string; state: string }[];
      arrived: string[];
    };
  const role = (on: boolean) =>
    on
      ? sql`
          insert into app_role_permission (role_id, permission_key)
          values ('miembro', 'federation.share') on conflict do nothing
        `
      : sql`
          delete from app_role_permission
          where role_id = 'miembro' and permission_key = 'federation.share'
        `;

  await role(false);
  forgetRoleGrants();
  assert.match((await set()).error ?? "", /Tu rol/);
  assert.deepEqual((await outside()).places, []);
  await role(true);
  forgetRoleGrants();
  assert.match((await set({ targetId: "owner-confidential-note" })).error ?? "", /clasificación/);
  assert.match((await set({ offers: [] })).error ?? "", /Elige al menos/);
  // Refused, nothing was written.
  assert.equal(
    (await sql`select 1 from share_item where target_id like '%-note' and owner_id = 'owner'`)
      .length,
    0,
  );
  const saved = await set();
  assert.equal(saved.ok, true, String(saved.error));
  const shown = await outside();
  assert.deepEqual(shown.places, [{ id: origin, name: "Sede A", ready: true, agents: false }]);
  assert.deepEqual(
    shown.offers.map(({ login, state }) => [login, state]),
    [["leo.ruiz", "sent"]],
  );
  // With one waiting, the share is there with nobody in it, and can be saved so.
  assert.equal((await set({ offers: [], access: "edit" })).ok, true);
  // It is not somebody else's to see or take back.
  const byMate = await forms.withdrawShareOffer!({
    as: "mate",
    data: { ...target, offerId: shown.offers[0]!.id },
  });
  assert.equal(byMate.ok, false);

  // With the levels as they are: classified, nobody takes it any more.
  await tendOffers(sql, peopleEffects);
  assert.equal((await outside()).offers[0]?.state, "sent");
  await classes.classifyFolder(sql, {
    ownerId: "owner",
    portfolioId: "owner-public",
    level: "restricted",
    actorId: "owner",
  });
  await tendOffers(sql, peopleEffects);
  assert.equal((await outside()).offers[0]?.state, "ended");
  await classes.classifyFolder(sql, {
    ownerId: "owner",
    portfolioId: "owner-public",
    level: "public",
    actorId: "owner",
  });
  const gone = await forms.withdrawShareOffer!({
    as: "owner",
    data: { ...target, offerId: shown.offers[0]!.id },
  });
  assert.deepEqual([gone.ok, (await outside()).offers], [true, []]);

  // Somebody comes in while the dialog of the owner is open: saving it does not take them out.
  assert.equal((await set()).ok, true);
  const [coming] = (await outside()).offers;
  await sql`
    update federation_offer set state = 'taken', login = '',
      guest_id = (select id from federation_guest where user_id = 'guest')
    where id = ${coming!.id}
  `;
  await sql`
    insert into share_grant (share_id, user_id, granted_at)
    select share_id, 'guest', 1 from federation_offer where id = ${coming!.id}
  `;
  const has = async () =>
    (
      await sql`
        select 1 from share_grant g join federation_offer o on o.share_id = g.share_id
        where o.id = ${coming!.id} and g.user_id = 'guest'
      `
    ).length === 1;
  assert.deepEqual((await outside()).arrived, ["guest"]);
  assert.equal((await set({ offers: [], known: [] })).ok, true);
  assert.equal(await has(), true);
  assert.equal((await set({ offers: [], userIds: ["mate"], known: [] })).ok, true);
  assert.equal(await has(), true);
  // Seen, and taken out on purpose.
  assert.equal((await set({ offers: [], userIds: ["mate"], known: ["guest"] })).ok, true);
  assert.equal(await has(), false);

  // Sent again and taken back by whoever sent it, even without the permission.
  assert.equal((await set()).ok, true);
  await role(false);
  forgetRoleGrants();
  const [again] = (await outside()).offers;
  const back = await forms.withdrawShareOffer!({
    as: "owner",
    data: { ...target, offerId: again!.id },
  });
  assert.equal(back.ok, true);
  assert.equal(
    (
      await sql`
        select 1 from federation_letter where kind = 'withdrawal'
          and offer_id in (${shown.offers[0]!.id}, ${again!.id})
      `
    ).length,
    2,
    "both are told",
  );
  // The public link of something is not taken away by offers that cannot go with it.
  assert.equal((await set({ visibility: "public" })).ok, true);
  assert.deepEqual((await outside()).offers, []);
});

test("what is shared from outside is only for whoever may go, and goes in their copy", async () => {
  const visits = await loadFunctions("visits.functions.ts");
  const offer = crypto.randomUUID();
  await sql`update federation_peer set outgoing = true`;
  await sql`
    insert into federation_remote_reference (instance_id, offer_id, user_id, kind, title, shared_by)
    values (${origin}, ${offer}, 'mate', 'document', 'Acta', 'Beatriz')
  `;
  const seen = async (as: string) =>
    (await visits.sharedFromOutside!({ as })) as unknown as { items: { title: string }[] }[];
  assert.deepEqual(await seen("mate"), []);
  await sql`
    insert into app_role_permission (role_id, permission_key) values ('miembro', 'federation.travel')
    on conflict do nothing
  `;
  forgetRoleGrants();
  assert.equal((await seen("mate"))[0]?.items[0]?.title, "Acta");
  assert.deepEqual(await seen("owner"), []);
  const { planPersonalData } =
    await load<typeof import("../../../src/server/personal-data.ts")>("personal-data");
  const copy = async (id: string) => {
    const entries = await planPersonalData(sql, id, { notes: false, files: false });
    const found = entries.find((entry) => entry.path.includes("compartido-entre-instancias"))!;
    return Buffer.from((await found.read()) as Uint8Array).toString("utf8");
  };
  assert.match(await copy("mate"), /"title": "Acta",\s+"by": "Beatriz"/);
  assert.match(await copy("owner"), /"offered by you"/);
  await visits.hideFromOutside!({ as: "owner", data: { instance: origin, offer } });
  assert.equal((await seen("mate")).length, 1);
  await visits.stopFromOutside!({ as: "mate", data: { instance: origin, stop: true } });
  await visits.hideFromOutside!({ as: "mate", data: { instance: origin, offer } });
  assert.deepEqual(
    (await seen("mate")).map((place) => place.items),
    [[]],
  );
  // Somebody of here is told that it is not for this account.
  const there = await visits.openOffered!({ as: "mate", data: { offer } });
  assert.deepEqual(there, { open: null, guest: false, as: "mate" });
  process.env.FEDERATION_MODE = "standalone";
  assert.deepEqual(await seen("mate"), []);
  assert.equal(
    ((await visits.openOffered!({ as: "mate", data: { offer } })) as unknown as { guest: boolean })
      .guest,
    true,
  );
  process.env.FEDERATION_MODE = "node";
});
