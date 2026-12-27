/**
 * What GitHub and GitLab say of a repository, read into one shape. Pure: whoever calls has checked
 * the signature, and still nothing here is trusted to have the shape it should.
 */

export type Provider = "github" | "gitlab";
export const PROVIDERS = ["github", "gitlab"] as const;
export type CodeKind = "branch" | "commit" | "change" | "issue" | "pipeline" | "release" | "deploy";

/** What a rule may wait for. */
export const CODE_EVENTS = [
  "branch",
  "commit",
  "opened",
  "approved",
  "merged",
  "closed",
  "failed",
  "passed",
  "release",
  "deployed",
  "issue-opened",
  "issue-closed",
] as const;
export type CodeEvent = (typeof CODE_EVENTS)[number];

export type CodeNews = {
  kind: CodeKind;
  key: string;
  title: string;
  url: string;
  state: string;
  /** The state is only for one that was not here: this says nothing new of it. */
  soft?: boolean;
  /** When it happened there; null, when it came. */
  at: number | null;
  /** Where the packages are named. */
  texts: string[];
  /** It goes also with the packages of this commit and of this branch. */
  sha?: string;
  branch?: string;
  /** The name of a release. */
  tag?: string;
};
export type CodeRead = { repo: { id: string; name: string }; news: CodeNews[] };

/** Commits of one push that are looked at, the last ones. */
export const MOST_COMMITS = 200;

/** What it means that something came to be in a state. */
export function eventOf(kind: CodeKind, state: string): CodeEvent | null {
  switch (kind) {
    case "branch":
      return state === "open" ? "branch" : null;
    case "commit":
      return "commit";
    case "change":
      return state === "open"
        ? "opened"
        : state === "approved" || state === "merged" || state === "closed"
          ? state
          : null;
    case "issue":
      return state === "open" ? "issue-opened" : state === "closed" ? "issue-closed" : null;
    case "pipeline":
      return state === "failed" || state === "passed" ? state : null;
    case "release":
      return "release";
    case "deploy":
      return state === "passed" ? "deployed" : null;
  }
}

type Bag = Record<string, unknown>;
const bag = (value: unknown): Bag =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Bag) : {};
const list = (value: unknown): Bag[] => (Array.isArray(value) ? value.map(bag) : []);
const text = (value: unknown): string =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
const line = (value: unknown): string => text(value).split("\n", 1)[0]!.trim().slice(0, 300);
/** GitHub writes ISO; GitLab also «2026-05-17 18:08:09 UTC» and «… +0200». */
function when(value: unknown): number | null {
  if (typeof value === "number") return value > 0 ? value * 1000 : null;
  const at = Date.parse(text(value));
  return Number.isFinite(at) ? at : null;
}
const branchOf = (ref: unknown): string =>
  text(ref).startsWith("refs/heads/") ? text(ref).slice("refs/heads/".length) : "";

const commits = (raw: unknown): CodeNews[] =>
  list(raw)
    .slice(-MOST_COMMITS)
    .filter((one) => /^[0-9a-f]{40,64}$/.test(text(one.id)))
    .map((one) => ({
      kind: "commit",
      key: text(one.id),
      title: line(one.message),
      url: text(one.url),
      state: "",
      at: when(one.timestamp),
      texts: [text(one.message)],
    }));

/** Which repository a delivery of GitHub is of; null, when it does not say. */
export function repoOf(raw: unknown): CodeRead["repo"] | null {
  const repository = bag(bag(raw).repository);
  const repo = { id: text(repository.id), name: text(repository.full_name) };
  return repo.id && repo.name ? repo : null;
}

/** Null: it does not say which repository it is of. `event` is what GitHub calls it. */
export function readGitHub(event: string, raw: unknown): CodeRead | null {
  const body = bag(raw);
  const repo = repoOf(raw);
  if (!repo) return null;
  return { repo, news: github(event, body, text(bag(body.repository).html_url)) };
}

function github(event: string, body: Bag, home: string): CodeNews[] {
  const action = text(body.action);
  if (event === "push") {
    const branch = branchOf(body.ref);
    if (!branch) return [];
    return [
      ...commits(body.commits),
      {
        kind: "branch",
        key: branch,
        title: branch,
        url: `${home}/tree/${branch.split("/").map(encodeURIComponent).join("/")}`,
        state: body.deleted === true ? "gone" : "open",
        at: when(bag(body.repository).pushed_at),
        texts: [branch],
      },
    ];
  }
  if (event === "pull_request" || event === "pull_request_review") {
    const pull = bag(body.pull_request);
    const branch = text(bag(pull.head).ref);
    const review = event === "pull_request_review";
    if (!text(pull.number)) return [];
    if (review && (action !== "submitted" || text(bag(body.review).state) !== "approved"))
      return [];
    const state = review
      ? "approved"
      : pull.merged === true
        ? "merged"
        : text(pull.state) === "closed"
          ? "closed"
          : pull.draft === true
            ? "draft"
            : "open";
    return [
      {
        kind: "change",
        key: text(pull.number),
        title: line(pull.title),
        url: text(pull.html_url),
        state,
        soft:
          !review &&
          !["opened", "reopened", "closed", "ready_for_review", "converted_to_draft"].includes(
            action,
          ),
        at: when(review ? bag(body.review).submitted_at : pull.updated_at),
        texts: [text(pull.title), branch, text(pull.body)],
        branch,
      },
    ];
  }
  if (event === "issues") {
    const issue = bag(body.issue);
    if (!text(issue.number)) return [];
    return [
      {
        kind: "issue",
        key: text(issue.number),
        title: line(issue.title),
        url: text(issue.html_url),
        state: text(issue.state) === "closed" ? "closed" : "open",
        soft: !["opened", "reopened", "closed"].includes(action),
        at: when(issue.updated_at),
        texts: [text(issue.title), text(issue.body)],
      },
    ];
  }
  if (event === "workflow_run") {
    const run = bag(body.workflow_run);
    const ended = text(run.conclusion);
    const state = /^(failure|timed_out|startup_failure)$/.test(ended)
      ? "failed"
      : ended === "success"
        ? "passed"
        : "";
    if (action !== "completed" || !state || !text(run.workflow_id)) return [];
    const branch = text(run.head_branch);
    return [
      {
        kind: "pipeline",
        // The last one of each branch, so that a failure is told once and not at every try.
        key: `${text(run.workflow_id)}:${branch}`,
        title: [line(run.name), branch].filter(Boolean).join(" · "),
        url: text(run.html_url),
        state,
        at: when(run.updated_at),
        texts: [branch, text(bag(run.head_commit).message)],
        sha: text(run.head_sha),
        branch,
      },
    ];
  }
  if (event === "release") {
    const release = bag(body.release);
    if (action !== "published" || !text(release.tag_name)) return [];
    return [
      released(
        release.tag_name,
        release.name,
        release.body,
        release.html_url,
        release.published_at,
      ),
    ];
  }
  if (event === "deployment_status") {
    const status = bag(body.deployment_status);
    const deployment = bag(body.deployment);
    return deployed({
      id: text(deployment.id),
      place: text(status.environment) || text(deployment.environment),
      state: text(status.state),
      url: text(status.log_url),
      at: when(status.created_at),
      ref: text(deployment.ref),
      sha: text(deployment.sha),
    });
  }
  return [];
}

const released = (
  tag: unknown,
  name: unknown,
  notes: unknown,
  url: unknown,
  at: unknown,
): CodeNews => ({
  kind: "release",
  key: text(tag).slice(0, 200),
  title: line(name) || line(tag),
  url: text(url),
  state: "released",
  at: when(at),
  texts: [text(name), text(notes)],
  tag: text(tag).slice(0, 200),
});

function deployed(one: {
  id: string;
  place: string;
  state: string;
  url: string;
  at: number | null;
  ref: string;
  sha: string;
}): CodeNews[] {
  const state =
    one.state === "success"
      ? "passed"
      : one.state === "failure" || one.state === "failed" || one.state === "error"
        ? "failed"
        : "";
  if (!one.id || !state) return [];
  return [
    {
      kind: "deploy",
      key: one.id,
      title: line(one.place),
      url: one.url,
      state,
      at: one.at,
      texts: [one.ref],
      sha: one.sha,
      branch: one.ref,
    },
  ];
}

/** Every event of GitLab says what it is in its body. */
export function readGitLab(raw: unknown): CodeRead | null {
  const body = bag(raw);
  const project = bag(body.project);
  const repo = { id: text(project.id), name: text(project.path_with_namespace) };
  if (!repo.id || !repo.name) return null;
  return { repo, news: gitlab(body, text(project.web_url)) };
}

function gitlab(body: Bag, home: string): CodeNews[] {
  const it = bag(body.object_attributes);
  switch (text(body.object_kind)) {
    case "push": {
      const branch = branchOf(body.ref);
      if (!branch) return [];
      return [
        ...commits(body.commits),
        {
          kind: "branch",
          key: branch,
          title: branch,
          url: `${home}/-/tree/${branch.split("/").map(encodeURIComponent).join("/")}`,
          state: /^0+$/.test(text(body.after)) ? "gone" : "open",
          at: null,
          texts: [branch],
        },
      ];
    }
    case "merge_request": {
      if (!text(it.iid)) return [];
      const action = text(it.action);
      const raw = text(it.state);
      const branch = text(it.source_branch);
      return [
        {
          kind: "change",
          key: text(it.iid),
          title: line(it.title),
          url: text(it.url),
          state:
            raw === "merged" || raw === "closed"
              ? raw
              : action === "approved"
                ? "approved"
                : it.draft === true
                  ? "draft"
                  : "open",
          // `update` goes with every edit; that it is no longer a draft comes in what changed.
          soft: action === "update" ? !("draft" in bag(body.changes)) : !GITLAB_MOVES.has(action),
          at: when(it.updated_at),
          texts: [text(it.title), branch, text(it.description)],
          branch,
        },
      ];
    }
    case "issue":
      if (!text(it.iid)) return [];
      return [
        {
          kind: "issue",
          key: text(it.iid),
          title: line(it.title),
          url: text(it.url),
          state: text(it.state) === "closed" ? "closed" : "open",
          soft: !["open", "reopen", "close"].includes(text(it.action)),
          at: when(it.updated_at),
          texts: [text(it.title), text(it.description)],
        },
      ];
    case "pipeline": {
      const ended = text(it.status);
      const state = ended === "failed" ? "failed" : ended === "success" ? "passed" : "";
      if (!state || !text(it.id)) return [];
      const branch = text(bag(body.merge_request).source_branch) || text(it.ref);
      return [
        {
          kind: "pipeline",
          key: `pipeline:${branch}`,
          title: branch,
          url: text(it.url) || `${home}/-/pipelines/${text(it.id)}`,
          state,
          at: when(it.finished_at),
          texts: [branch, text(bag(body.commit).message)],
          sha: text(it.sha),
          branch,
        },
      ];
    }
    case "release":
      if (text(body.action) !== "create" || !text(body.tag)) return [];
      return [released(body.tag, body.name, body.description, body.url, body.released_at)];
    case "deployment":
      return deployed({
        id: text(body.deployment_id),
        place: text(body.environment),
        state: text(body.status),
        url: text(body.deployable_url),
        at: when(body.status_changed_at),
        ref: text(body.ref),
        sha: text(body.short_sha),
      });
    default:
      return [];
  }
}
const GITLAB_MOVES = new Set(["open", "reopen", "close", "merge", "approved"]);

/** The repository that an address leads to; null if it is not one. */
export function readRepoUrl(raw: string): { baseUrl: string; repo: string } | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search) return null;
  const path = url.pathname
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .slice(1);
  if (path.length > 300 || !/^[\w.-]+(\/[\w.-]+)+$/.test(path)) return null;
  return { baseUrl: url.origin, repo: path };
}

/** `v1.2.0` is the version «1.2.0». */
export const sameVersion = (tag: string, name: string): boolean => {
  const bare = (one: string) =>
    one
      .trim()
      .toLowerCase()
      .replace(/^v(?=\d)/, "");
  return bare(tag) === bare(name);
};
