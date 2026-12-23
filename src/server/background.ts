/**
 * The encryption-key check and the web app's background loops: email notices and file retention, Git sync, the content index,
 * the graph copy to Grafeno and the video calls. Each one starts at most once per process and does its own
 * locking across replicas.
 *
 * The global request middleware (src/start.ts) starts them on the first request of any kind.
 * They used to start with the first browser session (requireLease), so after a restart, MCP and
 * REST calls alone never copied new notes to the graph or the search index.
 */
export async function startBackgroundJobs(): Promise<void> {
  // Before the loops that read stored credentials.
  const [{ getSql }, { rotateSealedSecrets }] = await Promise.all([
    import("@/lib/db"),
    import("@/server/secret-rotation"),
  ]);
  await rotateSealedSecrets(await getSql());
  const [
    { startNotifier },
    { startGitSync },
    { startContentIndex },
    { startGraphSync },
    { startCalls },
  ] = await Promise.all([
    import("@/server/notify"),
    import("@/server/git/sync"),
    import("@/server/index/run"),
    import("@/server/graph/sync"),
    import("@/server/calls-loop"),
  ]);
  startNotifier();
  startGitSync();
  startContentIndex();
  startGraphSync();
  startCalls();
}
