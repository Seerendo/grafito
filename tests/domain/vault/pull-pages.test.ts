import assert from "node:assert/strict";
import test from "node:test";
import {
  collectPull,
  firstPull,
  type PullCursor,
  type PullPage,
} from "../../../src/domain/vault/pull-pages.ts";

const empty = { docs: [], deletedDocs: [], portfolios: [], deletedPortfolios: [] };
const page = (props: Partial<PullPage>): PullPage => ({
  ...empty,
  revision: 5,
  next: null,
  ...props,
});

test("accumulates both keysets, without advancing the first observed revision", async () => {
  const later = { docs: "d1", portfolios: false } as const;
  const calls: PullCursor[] = [];
  const result = await collectPull(
    async (cursor) => {
      calls.push(cursor);
      return cursor.docs === null
        ? page({ next: later, deletedDocs: ["d1"], deletedPortfolios: ["p1"] })
        : page({ revision: 6, deletedDocs: ["d2"] });
    },
    () => true,
  );
  assert.deepEqual(calls, [firstPull, later]);
  assert.deepEqual(result, {
    ...empty,
    revision: 5,
    deletedDocs: ["d1", "d2"],
    deletedPortfolios: ["p1"],
  });
});

test("errors and session changes do not yield partial results", async () => {
  const later = { docs: "d1", portfolios: false } as const;
  await assert.rejects(
    collectPull(
      async (cursor) => {
        if (cursor.docs !== null) throw new Error("offline");
        return page({ next: later });
      },
      () => true,
    ),
    /offline/,
  );
  let active = true;
  assert.equal(
    await collectPull(
      async () => {
        active = false;
        return page({ next: later });
      },
      () => active,
    ),
    null,
  );
});

test("repeated cursors, rollback and protocol changes fail closed; old full response still works", async () => {
  await assert.rejects(
    collectPull(
      async () => page({ next: firstPull }),
      () => true,
    ),
    /cursor/,
  );
  const later = { docs: "d1", portfolios: false } as const;
  await assert.rejects(
    collectPull(
      async (c) => (c.docs === null ? page({ next: later }) : page({ revision: 4 })),
      () => true,
    ),
    /backwards/,
  );
  await assert.rejects(
    collectPull(
      async (c) => (c.docs === null ? page({ next: later }) : page({ next: undefined })),
      () => true,
    ),
    /protocol/,
  );
  const old = { ...empty, revision: 9 };
  assert.deepEqual(
    await collectPull(
      async () => old,
      () => true,
    ),
    old,
  );
});
