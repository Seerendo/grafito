import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkFields,
  checkForm,
  checkOptions,
  checkValue,
  type Field,
  type FieldOptions,
  type FieldType,
  type FormRow,
  formOf,
  linkedIds,
  MAX_LINE,
  MAX_LONG,
  missingFields,
  shownFields,
  shownWhenSchema,
  withDefaults,
} from "../../../src/domain/projects/fields.ts";

const field = (
  id: string,
  type: FieldType,
  options: FieldOptions = {},
  more: Partial<Field> = {},
): Field => ({ id, name: id, type, multiple: false, options, archived: false, ...more });
const row = (fieldId: string, more: Partial<FormRow> = {}): FormRow => ({
  typeId: "error",
  projectId: null,
  fieldId,
  section: "",
  position: 0,
  required: false,
  hidden: false,
  shownWhen: null,
  ...more,
});
const ERROR = { typeId: "error", projectId: null };
const IN_P = { typeId: "error", projectId: "p" };
const ids = (form: { field: Field }[]) => form.map((item) => item.field.id);
const of = (type: FieldType, value: unknown, options: FieldOptions = {}) =>
  checkValue(field("f", type, options), value);
const messages = (problems: { field: string; message: string }[]) =>
  problems.map((item) => `${item.field}: ${item.message}`);

const env = field("env", "select", {
  choices: [
    { id: "prod", name: "Producción" },
    { id: "test", name: "Pruebas" },
    { id: "old", name: "Antiguo", archived: true },
  ],
});
const cause = field("cause", "long");
const steps = field("steps", "text");
const host = field("host", "text");

test("each type keeps its value as the database can filter it", () => {
  const good: [FieldType, unknown, unknown][] = [
    ["text", "  dos\n líneas ", "dos líneas"],
    ["long", " con\nsaltos ", " con\nsaltos "],
    ["integer", -3, -3],
    ["integer", -0, 0],
    ["decimal", 0.1, 0.1],
    ["money", 1234.56, 1234.56],
    ["percent", 100, 100],
    ["minutes", 90, 90],
    ["date", "2028-02-29", "2028-02-29"],
    ["datetime", "2026-12-27T10:00:00-05:00", "2026-12-27T15:00:00.000Z"],
    ["datetime", "2026-12-27T10:00Z", "2026-12-27T10:00:00.000Z"],
    ["boolean", false, false],
    ["user", "u-1", "u-1"],
    ["url", " https://grafito.test/a?b=1 ", "https://grafito.test/a?b=1"],
    ["email", "ana@example.org", "ana@example.org"],
  ];
  for (const [type, value, kept] of good) {
    const checked = of(type, value);
    assert.ok("value" in checked && Object.is(checked.value, kept), `${type} ${String(value)}`);
  }
  for (const empty of [null, undefined, "", "  ", []])
    assert.deepEqual(of("text", empty), { value: null });
});

test("a value of another type is refused, never guessed", () => {
  const bad: [FieldType, unknown][] = [
    ["text", 5],
    ["text", "x".repeat(MAX_LINE + 1)],
    ["long", "x".repeat(MAX_LONG + 1)],
    ["integer", "5"],
    ["integer", 1.5],
    ["integer", Number.NaN],
    ["integer", 2 ** 53],
    ["decimal", Number.POSITIVE_INFINITY],
    ["money", 1.234],
    ["percent", 101],
    ["percent", -1],
    ["minutes", -5],
    ["date", "2026-02-30"],
    ["date", "27/12/2026"],
    ["datetime", "2026-02-30T10:00:00Z"],
    ["datetime", "2026-12-27T10:00:00"],
    ["datetime", "2026-12-27T25:00:00Z"],
    ["boolean", "true"],
    ["user", "ana maría"],
    ["user", ["a"]],
    ["document", { id: "d" }],
    ["url", "javascript:alert(1)"],
    ["url", "https:// a"],
    ["url", "grafito.test"],
    ["email", "ana@example"],
  ];
  for (const [type, value] of bad)
    assert.ok("message" in of(type, value), `${type} ${String(value).slice(0, 40)}`);
});

test("limits of a number are its own, and decimals are counted without noise", () => {
  assert.deepEqual(of("integer", 11, { max: 10 }), {
    message: "El máximo es {max}.",
    vars: { max: 10 },
  });
  assert.ok("value" in of("percent", 150, { max: 200 }));
  for (const value of [0.07, 1.005, 4.35, 1e-7 + 0.1 - 1e-7])
    assert.ok("value" in of("decimal", Number(value.toFixed(3)), { decimals: 3 }), `${value}`);
  assert.ok("message" in of("money", 10.5, { decimals: 0 }));
});

test("a text the database would refuse is cleaned", () => {
  assert.deepEqual(of("long", "a\u0000b\ud83d"), { value: "ab\ufffd" });
});

test("an archived choice stays where it was and cannot be chosen again", () => {
  assert.ok("message" in checkValue(env, "old"));
  assert.deepEqual(checkValue(env, "old", "old"), { value: "old" });
  const many = { ...env, multiple: true };
  assert.deepEqual(checkValue(many, ["old", "prod", "prod"], ["old"]), { value: ["old", "prod"] });
  assert.ok("message" in checkValue(many, ["old", "prod"], ["test"]));
  assert.ok("message" in checkValue(many, "prod"));
  assert.ok("message" in checkValue({ ...env, options: {} }, "prod"));
});

test("the options of a field are checked before it is saved", () => {
  const good: [FieldType, boolean, unknown][] = [
    ["text", false, {}],
    ["integer", false, { min: 1, max: 5, default: 3 }],
    ["money", false, { currency: "COP" }],
    ["date", false, { default: "today" }],
    ["user", true, { default: "me" }],
    ["select", true, { choices: env.options.choices, default: ["prod"] }],
  ];
  for (const [type, many, options] of good)
    assert.ok("options" in checkOptions(type, many, options), type);
  const bad: [FieldType, boolean, unknown][] = [
    ["text", false, { script: "alert(1)" }],
    ["text", true, {}],
    ["integer", false, { min: 5, max: 1 }],
    ["integer", false, { max: 5, default: 6 }],
    ["money", false, {}],
    ["text", false, null],
    ["date", false, { default: "tomorrow" }],
    ["select", false, { choices: [] }],
    ["select", false, { choices: [{ id: "a", name: "A", archived: true }] }],
    [
      "select",
      false,
      {
        choices: [
          { id: "a", name: "A" },
          { id: "a", name: "B" },
        ],
      },
    ],
    [
      "select",
      false,
      {
        choices: [
          { id: "a", name: "Alta" },
          { id: "b", name: "alta" },
        ],
      },
    ],
    ["select", false, { choices: env.options.choices, default: "old" }],
  ];
  for (const [type, many, options] of bad)
    assert.ok("message" in checkOptions(type, many, options), `${type} ${JSON.stringify(options)}`);
});

test("a project adds, requires, hides and orders over the form of the type", () => {
  const fields = [env, cause, steps, host, field("gone", "text", {}, { archived: true })];
  const rows = [
    row("env", { position: 1 }),
    row("cause", { position: 2 }),
    row("steps", { position: 3 }),
    row("gone"),
    row("host", { typeId: "tarea" }),
    row("cause", { projectId: "p", position: 0, required: true, section: "Análisis" }),
    row("steps", { projectId: "p", hidden: true }),
    row("host", { projectId: "p", position: 9 }),
    row("host", { projectId: "q", hidden: true }),
  ];
  assert.deepEqual(ids(formOf(fields, rows, ERROR)), ["env", "cause", "steps"]);
  const form = formOf(fields, rows, IN_P);
  assert.deepEqual(ids(form), ["cause", "env", "host"]);
  assert.equal(form[0].required, true);
  assert.equal(form[0].section, "Análisis");
  assert.deepEqual(checkForm(fields, rows, IN_P), []);
});

test("a project cannot make optional what the type requires, not even with an old row", () => {
  const base = row("cause", { required: true });
  for (const weaker of [
    { required: false },
    { required: true, hidden: true },
    { required: true, shownWhen: [{ field: "fields.env", in: ["prod"] }] },
  ]) {
    const rows = [row("env"), base, row("cause", { projectId: "p", ...weaker })];
    const [cause_] = formOf([env, cause], rows, IN_P).filter((item) => item.field.id === "cause");
    assert.deepEqual([cause_.required, cause_.shownWhen], [true, null]);
    assert.equal(checkForm([env, cause], rows, IN_P).length, 1, JSON.stringify(weaker));
  }
});

test("a project cannot hide what the flow asks for", () => {
  const rows = [row("cause"), row("cause", { projectId: "p", hidden: true })];
  const asked = { ...IN_P, needed: new Set(["cause"]) };
  assert.deepEqual(ids(formOf([cause], rows, IN_P)), []);
  const [kept] = formOf([cause], rows, asked);
  assert.deepEqual([kept.field.id, kept.required], ["cause", false]);
  assert.deepEqual(messages(checkForm([cause], rows, asked)), [
    "fields.cause: El flujo pide este campo: el proyecto no puede ocultarlo.",
  ]);
  const stricter = [row("cause"), row("cause", { projectId: "p", required: true })];
  assert.equal(formOf([cause], stricter, asked)[0].required, true);
  assert.deepEqual(checkForm([cause], stricter, asked), []);
});

test("a field is shown only while all its conditions hold, and a hidden one counts as empty", () => {
  const rows = [
    row("env", { shownWhen: [{ field: "severity_id", in: ["alta", "crítica"] }] }),
    row("host", { shownWhen: [{ field: "fields.env", in: ["prod"] }] }),
    row("steps", { shownWhen: [{ field: "fields.env", filled: false }] }),
  ];
  const form = formOf([env, host, steps], rows, ERROR);
  const shown = (severity_id: string | null, value?: string) =>
    ids(shownFields(form, { columns: { severity_id }, fields: value ? { env: value } : {} }))
      .sort()
      .join();
  assert.equal(shown("alta", "prod"), "env,host");
  assert.equal(shown("alta", "test"), "env");
  assert.equal(shown("alta"), "env,steps");
  // Its value is still there, but with this severity nobody sees it.
  assert.equal(shown("baja", "prod"), "steps");
});

test("conditions are data: another shape is refused", () => {
  assert.ok(shownWhenSchema.safeParse([{ field: "level", in: ["public"] }]).success);
  for (const bad of [
    [],
    "level = 1",
    [{ field: "level", matches: ".*" }],
    [{ field: "level", in: [] }],
  ])
    assert.ok(!shownWhenSchema.safeParse(bad).success);
});

test("a form that contradicts itself is not saved", () => {
  const on = (name: string, value = "prod") => ({ shownWhen: [{ field: name, in: [value] }] });
  const say = (fields: Field[], rows: FormRow[]) => messages(checkForm(fields, rows, ERROR));
  assert.deepEqual(say([env], [row("env"), row("env")]), [
    "fields.env: Ese campo está dos veces en el formulario.",
  ]);
  assert.deepEqual(say([], [row("nada")]), ["fields.nada: Ese campo no existe o está archivado."]);
  for (const name of ["fields.env", "created_by", "fields.constructor"])
    assert.deepEqual(say([host], [row("host", on(name))]), [
      "fields.host: Su condición depende de un campo que no está en el formulario.",
    ]);
  assert.deepEqual(say([env, host], [row("env"), row("host", on("fields.env", "marte"))]), [
    "fields.host: Su condición pide un valor que ese campo no puede tener.",
  ]);
  assert.deepEqual(say([env, host], [row("env"), row("host", on("fields.env", "old"))]), []);
  const circle = [row("host", on("fields.steps", "x")), row("steps", on("fields.host", "x"))];
  assert.equal(say([host, steps], circle).length, 2);
  assert.deepEqual(
    ids(
      shownFields(formOf([host, steps], circle, ERROR), {
        columns: {},
        fields: { host: "x", steps: "x" },
      }),
    ),
    ["host", "steps"],
  );
});

test("a change touches only its own fields and says what to write", () => {
  const form = formOf([env, cause, host], [row("env"), row("cause"), row("host")], ERROR);
  const stored = { columns: { title: "A" }, fields: { env: "old", cause: "x", other: "kept" } };
  const checked = checkFields(form, stored, {
    columns: { title: "B" },
    fields: { env: "old", cause: "", host: " srv ", steps: undefined },
  });
  assert.deepEqual(checked, {
    set: { host: "srv" },
    removed: ["cause"],
    after: { columns: { title: "B" }, fields: { env: "old", other: "kept", host: "srv" } },
    problems: [],
  });
  assert.equal(stored.fields.cause, "x");
});

test("an unknown field is an error, whatever its name", () => {
  const form = formOf([env], [row("env")], ERROR);
  const fields = JSON.parse('{"nada": 1, "__proto__": "x", "constructor": null}');
  const checked = checkFields(form, null, { fields });
  assert.equal(checked.problems.length, 3);
  assert.deepEqual([checked.set, checked.removed], [{}, []]);
});

test("a new package needs its required fields; an old one only those the change leaves empty", () => {
  const rows = [
    row("env", { required: true }),
    row("host", { required: true, shownWhen: [{ field: "fields.env", in: ["prod"] }] }),
  ];
  const form = formOf([env, host], rows, ERROR);
  const said = (stored: Parameters<typeof checkFields>[1], fields: Record<string, unknown>) =>
    checkFields(form, stored, { fields }).problems.map((item) => item.field);
  assert.deepEqual(said(null, {}), ["fields.env"]);
  assert.deepEqual(said(null, { env: "prod" }), ["fields.host"]);
  assert.deepEqual(said(null, { env: "prod", host: "srv" }), []);
  // A wrong value is told once, not also as missing.
  assert.deepEqual(said(null, { env: "marte" }), ["fields.env"]);
  assert.deepEqual(said({ columns: {}, fields: {} }, {}), []);
  assert.deepEqual(said({ columns: {}, fields: { env: "test" } }, { env: null }), ["fields.env"]);
  assert.deepEqual(said({ columns: {}, fields: { env: "test" } }, { env: "prod" }), [
    "fields.host",
  ]);
  // One that does not apply is neither asked for nor written.
  assert.deepEqual(said({ columns: {}, fields: { env: "test" } }, { host: "srv" }), [
    "fields.host",
  ]);
  assert.deepEqual(missingFields(form, { columns: {}, fields: { env: "prod" } }), ["host"]);
});

test("initial values fill only what applies and was not sent", () => {
  const day = field("day", "date", { default: "today" });
  const who = field("who", "user", { default: "me" }, { multiple: true });
  const only = field("only", "text", { default: "x" });
  const rows = [
    row("day"),
    row("who"),
    row("only", { shownWhen: [{ field: "level", in: ["public"] }] }),
    row("host"),
  ];
  const form = formOf([day, who, only, host], rows, ERROR);
  const now = { today: "2026-12-27", now: "2026-12-27T10:00:00Z", me: "ana" };
  assert.deepEqual(withDefaults(form, {}, now).fields, { day: "2026-12-27", who: ["ana"] });
  // Emptied on purpose stays empty.
  const sent = withDefaults(form, { columns: { level: "public" }, fields: { day: null } }, now);
  assert.deepEqual(sent.fields, { day: null, who: ["ana"], only: "x" });
  assert.deepEqual(checkFields(form, null, sent).set, { who: ["ana"], only: "x" });
});

test("the ids inside the values come out for the server to check", () => {
  const who = field("who", "user", {}, { multiple: true });
  const doc = field("doc", "document");
  const form = formOf([who, doc, host], [row("who"), row("doc"), row("host")], ERROR);
  assert.deepEqual(linkedIds(form, { who: ["a", "b"], doc: "d", host: "srv" }), [
    { field: "fields.doc", type: "document", id: "d" },
    { field: "fields.who", type: "user", id: "a" },
    { field: "fields.who", type: "user", id: "b" },
  ]);
});
