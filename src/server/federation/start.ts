import type { Sql } from "@/lib/db";
import { federationMode } from "../../domain/federation/mode.ts";
import { addPermissions } from "./access.ts";

/**
 * Prepares the federation once the server runs, and in a node starts the loop that calls its Hub,
 * if it has one, or in a Hub the one that watches its nodes. In standalone it does nothing at all, and whatever fails here never stops Grafito from working.
 */
export async function startFederation(sql: Sql): Promise<void> {
  try {
    const mode = federationMode(process.env.FEDERATION_MODE);
    if (mode === "standalone") return;
    const [{ ensureIdentity }, { sweepNonces }] = await Promise.all([
      import("./identity.ts"),
      import("./signing.ts"),
    ]);
    await sweepNonces(sql);
    await addPermissions(sql, mode);
    if (mode === "hub") await (await import("./hub.ts")).sweepInvites(sql);
    let identity = await ensureIdentity(sql);
    if (mode === "hub") {
      await (await import("./recovery.ts")).lookOnce(sql);
      identity = await ensureIdentity(sql);
    }
    const { startHubLoop, startNodeLoop, startPolling } = await import("./loop.ts");
    if (mode === "node") {
      startNodeLoop();
      startPolling();
    } else startHubLoop();
    if (identity.state === "ready")
      console.info(`[federation] ${mode} ${identity.instanceId}, key ${identity.key.id}`);
    else
      console.error(
        `[federation] La clave de la instancia ${identity.instanceId} no está en la carpeta de ` +
          "secretos o es otra: esta copia no puede actuar como ella. El resto de Grafito funciona.",
      );
  } catch (error) {
    console.error("[federation]", error instanceof Error ? error.message : "error");
  }
}
