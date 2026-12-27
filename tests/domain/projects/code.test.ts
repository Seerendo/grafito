import assert from "node:assert/strict";
import { test } from "node:test";
import {
  eventOf,
  readGitHub,
  readGitLab,
  readRepoUrl,
  sameVersion,
} from "../../../src/domain/projects/code.ts";

const repository = { id: 7, full_name: "casa/taller", html_url: "https://github.com/casa/taller" };
const project = {
  id: 9,
  path_with_namespace: "casa/taller",
  web_url: "https://gitlab.com/casa/taller",
};
const SHA = "a".repeat(40);
const github = (event: string, body: object) => readGitHub(event, { repository, ...body })!.news;
const gitlab = (body: object) => readGitLab({ project, ...body })!.news;

test("a push brings its commits and its branch; a tag and what has no shape, nothing", () => {
  const news = github("push", {
    ref: "refs/heads/fix/MPI-42",
    deleted: false,
    commits: [
      {
        id: SHA,
        message: "MPI-0042: buscar\n\nmás",
        timestamp: "2026-12-01T10:00:00Z",
        url: "https://github.com/casa/taller/commit/a",
      },
      { id: "no es", message: "x" },
      null,
    ],
  });
  assert.deepEqual(
    news.map((one) => [one.kind, one.key, one.title, one.state]),
    [
      ["commit", SHA, "MPI-0042: buscar", ""],
      ["branch", "fix/MPI-42", "fix/MPI-42", "open"],
    ],
  );
  assert.equal(news[1]!.url, "https://github.com/casa/taller/tree/fix/MPI-42");
  assert.deepEqual(github("push", { ref: "refs/tags/v1" }), []);
  assert.deepEqual(github("star", {}), []);
  for (const bad of [null, 3, "x", [], {}, { repository: 3 }]) {
    assert.equal(readGitHub("push", bad), null);
    assert.equal(readGitLab(bad), null);
  }
});

test("the state of a pull request, and what says nothing new of it", () => {
  const pull = (action: string, more: object = {}) =>
    github("pull_request", {
      action,
      pull_request: {
        number: 5,
        title: "MPI-1",
        state: "open",
        head: { ref: "x" },
        updated_at: "2026-12-01T10:00:00Z",
        ...more,
      },
    })[0]!;
  assert.deepEqual(
    [
      pull("opened"),
      pull("opened", { draft: true }),
      pull("closed", { state: "closed", merged: false }),
      pull("closed", { state: "closed", merged: true }),
    ].map((one) => [one.state, one.soft]),
    [
      ["open", false],
      ["draft", false],
      ["closed", false],
      ["merged", false],
    ],
  );
  for (const action of ["edited", "synchronize", "labeled"]) assert.equal(pull(action).soft, true);
  const review = (state: string) =>
    github("pull_request_review", {
      action: "submitted",
      review: { state, submitted_at: "2026-12-01T10:00:00Z" },
      pull_request: { number: 5, title: "MPI-1", head: { ref: "x" } },
    });
  assert.equal(review("approved")[0]!.state, "approved");
  assert.deepEqual(review("commented"), []);
});

test("one pipeline for each workflow and branch; what was cancelled is not a failure", () => {
  const run = (conclusion: string, id: number) =>
    github("workflow_run", {
      action: "completed",
      workflow_run: {
        id,
        workflow_id: 3,
        name: "CI",
        head_branch: "main",
        head_sha: SHA,
        conclusion,
        updated_at: "2026-12-01T10:00:00Z",
      },
    });
  assert.equal(run("failure", 1)[0]!.key, run("success", 2)[0]!.key);
  assert.equal(run("failure", 1)[0]!.state, "failed");
  assert.deepEqual(run("cancelled", 1), []);
});

test("the same from GitLab, with its dates", () => {
  const merge = (action: string, more: object = {}) =>
    gitlab({
      object_kind: "merge_request",
      object_attributes: {
        iid: 4,
        title: "MPI-1",
        state: "opened",
        action,
        source_branch: "x",
        updated_at: "2026-12-01 10:00:00 UTC",
        ...more,
      },
    })[0]!;
  assert.equal(merge("open").state, "open");
  assert.equal(merge("open").at, Date.UTC(2026, 11, 1, 10));
  assert.equal(merge("approved").state, "approved");
  assert.equal(merge("merge", { state: "merged" }).state, "merged");
  assert.equal(merge("update").soft, true);
  const [branch] = gitlab({
    object_kind: "push",
    ref: "refs/heads/x",
    after: "0".repeat(40),
    commits: [],
  });
  assert.equal(branch!.state, "gone");
  const [pipeline] = gitlab({
    object_kind: "pipeline",
    object_attributes: {
      id: 8,
      ref: "refs/merge-requests/4/head",
      status: "failed",
      sha: SHA,
      finished_at: "2026-12-01 10:00:00 +0200",
    },
    merge_request: { source_branch: "x" },
  });
  assert.deepEqual(
    [pipeline!.branch, pipeline!.state, pipeline!.url],
    ["x", "failed", "https://gitlab.com/casa/taller/-/pipelines/8"],
  );
  const [release] = gitlab({
    object_kind: "release",
    action: "create",
    tag: "v1.2",
    name: "Uno",
    released_at: "2026-12-01 10:00:00 UTC",
  });
  assert.equal(release!.tag, "v1.2");
  const [deploy] = gitlab({
    object_kind: "deployment",
    status: "success",
    deployment_id: 3,
    environment: "producción",
    short_sha: "aaaaaaaa",
    ref: "main",
  });
  assert.equal(eventOf("deploy", deploy!.state), "deployed");
});

test("the address of a repository, as it is copied", () => {
  assert.deepEqual(readRepoUrl(" https://github.com/casa/taller.git "), {
    baseUrl: "https://github.com",
    repo: "casa/taller",
  });
  assert.deepEqual(readRepoUrl("https://git.casa.test:8443/a/b/c/"), {
    baseUrl: "https://git.casa.test:8443",
    repo: "a/b/c",
  });
  for (const bad of [
    "github.com/a/b",
    "https://github.com/a",
    "https://u:p@github.com/a/b",
    "ssh://git@github.com/a/b",
    "https://github.com/a/b?x=1",
    "https://github.com/a/<b>",
  ])
    assert.equal(readRepoUrl(bad), null, bad);
});

test("a tag names a version with or without its v", () => {
  assert.ok(sameVersion("v1.2.0", "1.2.0"));
  assert.ok(sameVersion("V2", "v2 "));
  assert.ok(!sameVersion("v1.2.0", "1.2"));
  assert.ok(!sameVersion("verde", "erde"));
});
