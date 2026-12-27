/**
 * The encryption-key check and the web app's background loops: email notices and file retention, Git sync, the content index,
 * the graph copy to Grafeno, the video calls, the rules of the projects and the federation (off unless FEDERATION_MODE). Each one starts at most once per process and does its own
 * locking across replicas.
 *
 * The global request middleware (src/start.ts) starts them on the first request of any kind.
 * They used to start with the first browser session (requireLease), so after a restart, MCP and
 * REST calls alone never copied new notes to the graph or the search index.
 *
 * A light Hub has no documents: only the federation, and what tidies the accounts.
 */
export async function startBackgroundJobs(): Promise<void> {
  // Before the loops that read stored credentials.
  const [{ getSql }, { rotateSealedSecrets }] = await Promise.all([
    import("@/lib/db"),
    import("@/server/secret-rotation"),
  ]);
  const sql = await getSql();
  await rotateSealedSecrets(sql);
  const { isLightHub } = await import("@/domain/federation/light");
  if (isLightHub(process.env)) {
    const [{ startTidying }, { startFederation }] = await Promise.all([
      import("@/server/notify"),
      import("@/server/federation/start"),
    ]);
    startTidying();
    return startFederation(sql);
  }
  const [
    { startNotifier },
    { startGitSync },
    { startContentIndex },
    { startGraphSync },
    { startCalls },
    { startRules },
    { startFederation },
  ] = await Promise.all([
    import("@/server/notify"),
    import("@/server/git/sync"),
    import("@/server/index/run"),
    import("@/server/graph/sync"),
    import("@/server/calls-loop"),
    import("@/server/projects/rules-loop"),
    import("@/server/federation/start"),
  ]);
  startNotifier();
  startGitSync();
  startContentIndex();
  startGraphSync();
  startCalls();
  startRules();
  await startFederation(sql);
}
