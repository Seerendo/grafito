import assert from "node:assert/strict";
import { test } from "node:test";
import type { Field, FormField } from "../../../src/domain/projects/fields.ts";
import {
  type Actor,
  type Catalogue,
  type Category,
  checkFlow,
  checkMove,
  checkTransition,
  countVotes,
  type Facts,
  type Flow,
  flowDiff,
  lockedIn,
  lostStatuses,
  mayVote,
  movedStatus,
  neededFields,
  readFlow,
  transitionsFor,
} from "../../../src/domain/projects/flow.ts";

/** The example of docs/PROJECTS-ENGINE.md, with the steps it leaves out. */
const EXAMPLE = {
  start: "nuevo",
  statuses: ["nuevo", "en-progreso", "en-revision", "en-pruebas", "aprobado", "cerrado"],
  transitions: [
    { id: "empezar", name: "Empezar", from: ["nuevo"], to: "en-progreso" },
    {
      id: "a-revision",
      name: "Enviar a revisión",
      from: ["en-progreso"],
      to: "en-revision",
      roles: ["integrante"],
      people: ["assignee"],
      require: { fields: ["resolution_id"], comment: false, evidence: 0 },
    },
    { id: "a-pruebas", name: "Probar", from: ["en-revision"], to: "en-pruebas" },
    {
      id: "aprobar",
      name: "Aprobar",
      from: ["en-pruebas"],
      to: "aprobado",
      roles: ["calidad"],
      notBy: ["assignee"],
      require: { comment: true, evidence: 1, childrenClosed: true },
      approval: { votes: 1, roles: ["calidad"] },
    },
    { id: "cerrar", name: "Cerrar", from: ["aprobado"], to: "cerrado" },
    {
      id: "reabrir",
      name: "Reabrir",
      from: ["cerrado"],
      to: "en-progreso",
      require: { comment: true },
    },
  ],
  readOnly: { aprobado: ["title", "description", "fields.f-causa"] },
};
const status = (id: string, category: Category, archived = false) => ({ id, category, archived });
const CATALOGUE: Catalogue = {
  statuses: [
    status("nuevo", "open"),
    status("en-progreso", "active"),
    status("en-revision", "active"),
    status("en-pruebas", "active"),
    status("aprobado", "active"),
    status("cerrado", "done"),
    status("cancelado", "cancelled"),
    status("viejo", "open", true),
  ],
  roles: [
    { id: "direccion", level: 3, archived: false },
    { id: "integrante", level: 2, archived: false },
    { id: "calidad", level: 2, archived: false },
    { id: "lectura", level: 1, archived: false },
    { id: "antiguo", level: 2, archived: true },
  ],
  fields: new Set(["f-causa"]),
  given: new Set(["direccion", "integrante", "calidad", "lectura"]),
};

/** A flow from the example with something changed. */
function flowWith(change: (flow: Flow) => void = () => {}): Flow {
  const flow = readFlow(structuredClone(EXAMPLE));
  assert.ok(flow);
  change(flow);
  return flow;
}
const step = (flow: Flow, id: string) => flow.transitions.find((item) => item.id === id)!;
const actor = (level: number, roles: string[], people: Actor["people"] = []): Actor => ({
  level,
  roles,
  people,
});
const causa: Field = {
  id: "f-causa",
  name: "Causa",
  type: "long",
  multiple: false,
  options: {},
  archived: false,
};
const inForm = (field: Field, shownWhen: FormField["shownWhen"] = null): FormField => ({
  field,
  section: "",
  position: 0,
  required: false,
  shownWhen,
});
const facts = (more: Partial<Facts> = {}): Facts => ({
  form: [],
  draft: { columns: {}, fields: {} },
  comment: "",
  evidence: 0,
  openChildren: 0,
  ...more,
});
const stopsOf = (change: (flow: Flow) => void, catalogue = CATALOGUE) =>
  checkFlow(flowWith(change), catalogue).stops;

test("the example of the design is read and may be published", () => {
  const flow = flowWith();
  assert.deepEqual(step(flow, "empezar").require, {
    fields: [],
    comment: false,
    evidence: 0,
    childrenClosed: false,
  });
  assert.equal(step(flow, "empezar").approval, null);
  assert.deepEqual(checkFlow(flow, CATALOGUE), { stops: [], warns: [] });
  // What was filled in is read again the same.
  assert.deepEqual(readFlow(JSON.parse(JSON.stringify(flow))), flow);
});

test("anything outside the closed list is not a flow", () => {
  const [first] = EXAMPLE.transitions;
  for (const bad of [
    null,
    {},
    { ...EXAMPLE, script: "x" },
    { ...EXAMPLE, transitions: [{ ...first, when: "level > 2" }] },
    { ...EXAMPLE, transitions: [{ ...first, people: ["watcher"] }] },
    { ...EXAMPLE, transitions: [{ ...first, from: [] }] },
    { ...EXAMPLE, transitions: [{ ...first, name: "  " }] },
    { ...EXAMPLE, transitions: [{ ...first, approval: { votes: 0 } }] },
    { ...EXAMPLE, transitions: [{ ...first, require: { evidence: -1 } }] },
  ])
    assert.equal(readFlow(bad), null, JSON.stringify(bad)?.slice(0, 60));
});

test("each mistake that would leave a package stuck stops the publication", () => {
  const cases: [string, (flow: Flow) => void, object][] = [
    [
      "Elige el estado inicial del flujo.",
      (flow) => {
        flow.start = "";
      },
      {},
    ],
    ["Hay un estado repetido en el flujo.", (flow) => flow.statuses.push("nuevo"), {}],
    [
      "La transición usa un estado que no está en el flujo.",
      (flow) => step(flow, "cerrar").from.push("marte"),
      { transition: "cerrar" },
    ],
    [
      "Hay dos transiciones con el mismo identificador.",
      (flow) => flow.transitions.push({ ...step(flow, "cerrar") }),
      { transition: "cerrar" },
    ],
    [
      "El rol «{role}» no existe o está archivado.",
      (flow) => step(flow, "cerrar").roles.push("integrante", "antiguo"),
      { transition: "cerrar", vars: { role: "antiguo" } },
    ],
    [
      "El rol «{role}» no existe o está archivado.",
      (flow) => step(flow, "cerrar").notBy.push("nadie"),
      { transition: "cerrar", vars: { role: "nadie" } },
    ],
    [
      "Pide el campo «{field}», que no tiene ningún tipo de este flujo.",
      (flow) => step(flow, "cerrar").require.fields.push("fields.f-causa", "fields.nada"),
      { transition: "cerrar", vars: { field: "fields.nada" } },
    ],
    [
      "Pide el campo «{field}», que no tiene ningún tipo de este flujo.",
      (flow) => step(flow, "cerrar").require.fields.push("version"),
      { transition: "cerrar", vars: { field: "version" } },
    ],
    [
      "Nadie podría hacer esta transición.",
      (flow) => step(flow, "aprobar").notBy.push("calidad"),
      { transition: "aprobar" },
    ],
    [
      "Nadie podría hacer esta transición.",
      (flow) => step(flow, "cerrar").roles.push("lectura"),
      { transition: "cerrar" },
    ],
    [
      "Nadie podría aprobar esta transición.",
      (flow) => {
        step(flow, "aprobar").approval = { votes: 1, roles: [], people: ["assignee"] };
      },
      { transition: "aprobar" },
    ],
    [
      "Una aprobación pide como máximo {max} votos.",
      (flow) => {
        step(flow, "aprobar").approval!.votes = 11;
      },
      { transition: "aprobar", vars: { max: 10 } },
    ],
    [
      "Protege campos en un estado que no está en el flujo.",
      (flow) => {
        flow.readOnly.marte = ["title"];
      },
      { status: "marte" },
    ],
    [
      "Protege el campo «{field}», que no tiene ningún tipo de este flujo.",
      (flow) => flow.readOnly.aprobado.push("titulo"),
      { status: "aprobado", vars: { field: "titulo" } },
    ],
  ];
  for (const [message, change, where] of cases)
    assert.ok(
      stopsOf(change).some((item) => {
        try {
          assert.deepEqual(item, { ...where, message });
          return true;
        } catch {
          return false;
        }
      }),
      `${message} ${JSON.stringify(stopsOf(change))}`,
    );
  // Those that do not break anything else say only their own.
  assert.equal(stopsOf((flow) => step(flow, "aprobar").notBy.push("calidad")).length, 2);
});

test("a state nobody reaches or nobody leaves stops it, circles included", () => {
  assert.deepEqual(
    stopsOf((flow) => flow.statuses.push("cancelado")),
    [{ status: "cancelado", message: "No se puede llegar a este estado desde el inicial." }],
  );
  // Without closing, the rest go round for ever between review and progress.
  const round = stopsOf((flow) => {
    flow.transitions = flow.transitions.filter((item) => item.id !== "a-pruebas");
    flow.transitions.push({ ...step(flow, "empezar"), id: "volver", from: ["en-revision"] });
    flow.statuses = ["nuevo", "en-progreso", "en-revision", "cerrado"];
    flow.transitions = flow.transitions.filter((item) => !["aprobar", "cerrar"].includes(item.id));
    flow.readOnly = {};
  });
  const stuck = "Desde este estado no se puede llegar a ninguno cerrado.";
  assert.deepEqual(
    round.filter((item) => item.message === stuck).map((item) => item.status),
    ["nuevo", "en-progreso", "en-revision"],
  );
  assert.deepEqual(
    round.filter((item) => item.message !== stuck).map((item) => item.status),
    ["cerrado"],
  );
  const open = {
    ...CATALOGUE,
    statuses: CATALOGUE.statuses.map((s) => ({ ...s, category: "open" as const })),
  };
  assert.deepEqual(
    stopsOf(() => {}, open),
    [{ message: "El flujo no tiene ningún estado cerrado." }],
  );
  const archived = {
    ...CATALOGUE,
    statuses: CATALOGUE.statuses.map((s) => ({ ...s, archived: s.id === "aprobado" })),
  };
  assert.deepEqual(
    stopsOf(() => {}, archived),
    [{ status: "aprobado", message: "Ese estado no existe o está archivado." }],
  );
});

test("what works but looks odd is only warned about", () => {
  const { stops, warns } = checkFlow(
    flowWith((flow) => {
      flow.transitions = flow.transitions.filter((item) => item.id !== "reabrir");
    }),
    { ...CATALOGUE, given: new Set(["integrante"]) },
  );
  assert.deepEqual(stops, []);
  assert.deepEqual(warns, [
    {
      transition: "aprobar",
      message: "Nadie tiene todavía el rol «{role}» en ningún proyecto.",
      vars: { role: "calidad" },
    },
    { status: "cerrado", message: "Lo que llegue a este estado no se podrá reabrir." },
  ]);
});

test("roles and people widen, notBy always wins, and managing skips nothing", () => {
  const flow = flowWith();
  const may = (from: string, who: Actor) => transitionsFor(flow, from, who).map((item) => item.id);
  assert.deepEqual(may("en-progreso", actor(2, ["integrante"])), ["a-revision"]);
  assert.deepEqual(may("en-progreso", actor(2, ["calidad"], ["assignee"])), ["a-revision"]);
  assert.deepEqual(may("en-progreso", actor(2, ["calidad"], ["author"])), []);
  assert.deepEqual(may("en-pruebas", actor(2, ["calidad"])), ["aprobar"]);
  assert.deepEqual(may("en-pruebas", actor(2, ["calidad"], ["assignee"])), []);
  assert.deepEqual(may("en-pruebas", actor(3, ["direccion"])), []);
  // Taking the role is how whoever manages does it.
  assert.deepEqual(may("en-pruebas", actor(3, ["direccion", "calidad"])), ["aprobar"]);
  // With no list, whoever works; reading is not enough, even for the assignee.
  assert.deepEqual(may("nuevo", actor(2, ["otro"])), ["empezar"]);
  assert.deepEqual(may("en-progreso", actor(1, ["lectura"], ["assignee"])), []);
  assert.deepEqual(may("marte", actor(3, ["calidad"])), []);
  step(flow, "empezar").notBy.push("calidad");
  assert.deepEqual(may("nuevo", actor(2, ["integrante", "calidad"])), []);
  // The system's administrator needs no role, and still does not pass what they did themselves.
  const admin = (...people: Actor["people"]) => ({ ...actor(3, [], [...people]), passes: true });
  assert.deepEqual(may("en-pruebas", admin()), ["aprobar"]);
  assert.deepEqual(may("en-pruebas", admin("assignee")), []);
});

test("a transition says everything it lacks at once, and then lets through", () => {
  const flow = flowWith();
  const quality = actor(2, ["calidad"]);
  const lacks = checkTransition(
    flow,
    "aprobar",
    "en-pruebas",
    quality,
    facts({ comment: "  ", openChildren: 2 }),
  );
  assert.deepEqual(lacks, {
    kind: "missing",
    missing: [
      { field: "comment", message: "Escribe un comentario." },
      {
        field: "evidence",
        message: "Faltan evidencias: {have} de {need}.",
        vars: { have: 0, need: 1 },
      },
      { field: "children", message: "Quedan subtareas abiertas: {n}.", vars: { n: 2 } },
    ],
  });
  const full = facts({ comment: "Probado", evidence: 1 });
  assert.deepEqual(checkTransition(flow, "aprobar", "en-pruebas", quality, full), {
    kind: "ready",
    to: "aprobado",
    approval: { votes: 1, roles: ["calidad"], people: [] },
  });
});

test("a refusal says whether it is the transition, the state or the person", () => {
  const flow = flowWith();
  const reason = (id: string, from: string, who: Actor) => {
    const out = checkTransition(flow, id, from, who, facts());
    return out.kind === "refused" ? out.reason : out.kind;
  };
  assert.equal(reason("borrar", "nuevo", actor(3, [])), "unknown");
  assert.equal(reason("empezar", "cerrado", actor(3, [])), "state");
  // Nobody without permission learns what is missing.
  assert.equal(reason("aprobar", "en-pruebas", actor(3, ["direccion"])), "person");
  assert.equal(reason("empezar", "nuevo", actor(2, [])), "ready");
});

test("a field is asked for only where the type has it and it applies", () => {
  const flow = flowWith((item) =>
    step(item, "cerrar").require.fields.push("resolution_id", "fields.f-causa"),
  );
  const missing = (more: Partial<Facts>) => {
    const out = checkTransition(flow, "cerrar", "aprobado", actor(2, []), facts(more));
    return out.kind === "missing" ? out.missing.map((item) => item.field) : [];
  };
  const form = [inForm(causa)];
  assert.deepEqual(missing({ form }), ["resolution_id", "fields.f-causa"]);
  assert.deepEqual(missing({ form: [] }), ["resolution_id"]);
  assert.deepEqual(missing({ form: [inForm(causa, [{ field: "level", in: ["public"] }])] }), [
    "resolution_id",
  ]);
  const draft = { columns: { resolution_id: "hecho" }, fields: { "f-causa": "Un índice" } };
  assert.deepEqual(missing({ form, draft }), []);
  assert.deepEqual([...neededFields(flow)], ["f-causa"]);
});

test("votes count once by account and one rejection ends it", () => {
  const approval = { votes: 2, roles: [], people: [] };
  const yes = (userId: string) => ({ userId, approves: true });
  assert.deepEqual(countVotes(approval, []), { state: "waiting", left: 2 });
  assert.deepEqual(countVotes(approval, [yes("a"), yes("a")]), { state: "waiting", left: 1 });
  assert.deepEqual(countVotes(approval, [yes("a"), yes("b")]), { state: "approved", left: 0 });
  assert.equal(
    countVotes(approval, [yes("a"), yes("b"), { userId: "c", approves: false }]).state,
    "rejected",
  );
  const flow = flowWith();
  assert.ok(mayVote(step(flow, "aprobar"), actor(2, ["calidad"])));
  assert.ok(!mayVote(step(flow, "aprobar"), actor(2, ["calidad"], ["assignee"])));
  assert.ok(!mayVote(step(flow, "aprobar"), actor(3, ["direccion"])));
  assert.ok(!mayVote(step(flow, "empezar"), actor(3, [])));
});

test("what a state protects is not edited, except by the transition that asks for it", () => {
  const flow = flowWith((item) => step(item, "cerrar").require.fields.push("fields.f-causa"));
  const touched = ["title", "fields.f-causa", "assignee_id"];
  assert.deepEqual(lockedIn(flow, "aprobado", touched), ["title", "fields.f-causa"]);
  assert.deepEqual(lockedIn(flow, "aprobado", touched, step(flow, "cerrar")), ["title"]);
  assert.deepEqual(lockedIn(flow, "nuevo", touched), []);
  assert.deepEqual(lockedIn(flow, "constructor", touched), []);
});

test("moving to another version asks where the packages of each lost state go", () => {
  const next = flowWith((flow) => {
    flow.statuses = ["nuevo", "en-progreso", "cerrado"];
  });
  const counts = new Map([
    ["nuevo", 3],
    ["en-revision", 5],
    ["en-pruebas", 0],
    ["aprobado", 1],
  ]);
  assert.deepEqual(lostStatuses(counts, next), [
    { status: "en-revision", count: 5 },
    { status: "aprobado", count: 1 },
  ]);
  const said = (map: Record<string, string>) =>
    checkMove(counts, next, map).map((item) => `${item.status}: ${item.message}`);
  assert.deepEqual(said({ "en-revision": "en-pruebas" }), [
    "aprobado: Elige a qué estado pasan sus paquetes.",
    "en-revision: El estado de destino no está en la versión nueva.",
  ]);
  const map = { "en-revision": "en-progreso", aprobado: "cerrado" };
  assert.deepEqual(said({ ...map, nuevo: "cerrado" }), [
    "nuevo: Ese estado sigue en el flujo: sus paquetes no se mueven.",
  ]);
  assert.deepEqual(said(map), []);
  assert.equal(movedStatus("en-revision", next, map), "en-progreso");
  assert.equal(movedStatus("nuevo", next, { nuevo: "cerrado" }), "nuevo");
  assert.throws(() => movedStatus("en-pruebas", next, map));
});

test("what changed between two versions, for the audit", () => {
  const flow = readFlow(EXAMPLE)!;
  const was = flowDiff(null, flow);
  assert.equal(was.states.added.length, flow.statuses.length);
  const next = structuredClone(flow);
  next.statuses = next.statuses.filter((status) => status !== "en-pruebas");
  next.transitions[0]!.name = "Otro nombre";
  const gone = next.transitions.pop()!;
  const now = flowDiff(flow, next);
  assert.deepEqual(now.states, { added: [], removed: ["en-pruebas"] });
  assert.deepEqual(now.transitions, { added: [], removed: [gone.name], changed: ["Otro nombre"] });
  assert.equal(now.protects, false);
});
