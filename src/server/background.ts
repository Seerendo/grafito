/**
 * The encryption-key check and the web app's background loops: email notices and file retention, Git sync, the content index,
 * the graph copy to Grafeno, the video calls, the rules of the projects and the federation (off unless FEDERATION_MODE). Each one starts at most once per process and does its own
 * locking across replicas. Those of a module wait until it is on (module-loops.ts).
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
  const [{ startNotifier }, { startContentIndex }, { startFederation }, { tendModules }] =
    await Promise.all([
      import("@/server/notify"),
      import("@/server/index/run"),
      import("@/server/federation/start"),
      import("@/server/module-loops"),
    ]);
  startNotifier();
  startContentIndex();
  await tendModules([
    { of: "git", start: async () => (await import("@/server/git/sync")).startGitSync() },
    { of: "grafo", start: async () => (await import("@/server/graph/sync")).startGraphSync() },
    {
      of: "videollamadas",
      start: async () => (await import("@/server/calls-loop")).startCalls(),
      // Whoever was in a call when it was turned off, and what was being recorded.
      left: async () => {
        const [row] = await sql`
          select 1 from call_room where ended_at is null union all
          select 1 from call_recording
          where state in ('starting', 'going', 'stopping', 'saving') limit 1`;
        return Boolean(row);
      },
    },
    {
      // The service desk needs them, and goes with them.
      of: "proyectos",
      start: async () => (await import("@/server/projects/rules-loop")).startRules(),
    },
  ]);
  await startFederation(sql);
}
