import type { BatchOp } from "@grafenodb/client";
import type { Sql } from "@/lib/db";
import { grafeno, namespacePrefix } from "./grafeno.ts";
import { chunkOps, nodeId } from "./model.ts";

/**
 * Who is whose in Salud, in a namespace of its own of Grafeno, for the family tree of a patient.
 * Only ids go there: no name, no document, nothing of a record (docs/HIS-DESIGN.md). PostgreSQL
 * says it (`clinic_kin`) and writes down what changes in `clinic_graph_queue`; if the engine loses
 * it, all of it is copied again.
 */
const QUEUE = 500;
const TURNS = 8;
const LABEL = "ClinicPerson";

/** Those of the vaults are the prefix and an id, which never starts with a dot. */
export const clinicNamespace = () => `${namespacePrefix()}.clinic`;
export const clinicNode = (id: string) => nodeId(`clinic:person:${id}`);

type Kin = { person: string; kind: string; relative: string };
const upsert = (id: string): BatchOp => ({
  op: "upsert_node",
  node: { id: clinicNode(id), labels: [LABEL], props: { gid: id } },
});
/** Somebody and who is theirs, in place of what there was. */
export const kinOps = (person: string, kin: readonly Kin[]): BatchOp[] => [
  upsert(person),
  { op: "delete_edges_from", from: clinicNode(person) },
  ...kin.flatMap(({ kind, relative }): BatchOp[] => [
    upsert(relative),
    {
      op: "create_edge",
      edge: { from: clinicNode(person), label: kind, to: clinicNode(relative), props: {} },
    },
  ]),
];

/** The engine has nothing of them: everybody who has a family is written again. */
export async function lostClinicGraph(sql: Sql): Promise<void> {
  await sql`
    insert into clinic_graph_queue (person_id)
    select distinct person_id from clinic_kin
    where not exists (select 1 from clinic_graph_queue)`;
}

/** One pass, with the engine answering and nobody else copying. */
export async function clinicGraphPass(sql: Sql): Promise<void> {
  for (let turn = 0; turn < TURNS; turn += 1) {
    const rows = await sql<{ id: unknown; person: string }>`
      select id, person_id as person from clinic_graph_queue order by id limit ${QUEUE}`;
    if (!rows.length) return;
    const people = [...new Set(rows.map((row) => row.person))];
    const kin = await sql<Kin>`
      select person_id as person, kind, relative_id as relative from clinic_kin
      where person_id = any(string_to_array(${people.join("\n")}, E'\\n')) order by kind`;
    const space = grafeno()!.namespace(clinicNamespace());
    for (const batch of chunkOps(
      people.map((id) =>
        kinOps(
          id,
          kin.filter((one) => one.person === id),
        ),
      ),
    ))
      await space.batch(batch);
    // Those that were read, and no other: one that came meanwhile stays for the next pass.
    const done = rows.map((row) => String(row.id)).join();
    await sql`delete from clinic_graph_queue where id = any(string_to_array(${done}, ',')::bigint[])`;
    if (rows.length < QUEUE) return;
  }
}
