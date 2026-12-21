import assert from "node:assert/strict";
import { test } from "node:test";
import { parseIcs, toIcs, type IcsEvent } from "../../../src/domain/calendar/ics.ts";

const event = (change: Partial<IcsEvent>): IcsEvent => ({
  uid: "uno@grafito",
  kind: "event",
  title: "Reunión; con, comas \\ y\nsalto",
  description: "ñandú ".repeat(40),
  location: "Sala 1",
  allDay: false,
  start: Date.parse("2026-03-02T09:00Z"),
  end: Date.parse("2026-03-02T10:30Z"),
  startDate: "2026-03-02",
  endDate: "2026-03-03",
  timeZone: "UTC",
  rule: null,
  excluded: "",
  alertMinutes: null,
  ...change,
});
const wrap = (...lines: string[]) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:x",
    ...lines,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

test("lo que sale vuelve a entrar igual", () => {
  const events = [
    event({}),
    event({ uid: "dos", kind: "reminder", end: Date.parse("2026-03-02T09:00Z"), alertMinutes: 15 }),
    event({ uid: "tres", title: "Vacaciones", allDay: true, endDate: "2026-03-09" }),
    event({
      uid: "cuatro",
      timeZone: "America/Santiago",
      start: Date.parse("2026-03-02T12:00Z"),
      end: Date.parse("2026-03-02T13:00Z"),
      rule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20261231",
      excluded: "2026-03-04,2026-04-13",
    }),
    event({ uid: "cinco", allDay: true, rule: "FREQ=YEARLY", excluded: "2028-03-02" }),
    event({ uid: "seis", rule: "FREQ=MONTHLY;BYDAY=1MO;COUNT=5" }),
  ];
  const text = toIcs("Mío", events);
  for (const line of text.split("\r\n"))
    assert.ok(new TextEncoder().encode(line).length <= 75, line);
  const back = parseIcs(text, "UTC")!;
  assert.equal(back.name, "Mío");
  assert.equal(back.skipped, 0);
  // An all-day event is its dates; its hours are worked out when it is kept.
  const dated = (one: IcsEvent) => (one.allDay ? { ...one, start: 0, end: 0 } : one);
  assert.deepEqual(back.events.map(dated), events.map(dated));
});

test("zonas de otros programas, y sin zona", () => {
  const zone = [
    "BEGIN:VTIMEZONE",
    "TZID:Hora rara",
    "BEGIN:STANDARD",
    "DTSTART:19700101T000000",
    "TZOFFSETFROM:-0300",
    "TZOFFSETTO:-0300",
    "END:STANDARD",
    "END:VTIMEZONE",
  ];
  const text = wrap("DTSTART;TZID=Hora rara:20260302T090000", "SUMMARY:A").replace(
    "BEGIN:VEVENT",
    [...zone, "BEGIN:VEVENT"].join("\r\n"),
  );
  assert.equal(parseIcs(text, "UTC")!.events[0]!.start, Date.parse("2026-03-02T12:00Z"));
  const loose = parseIcs(wrap("DTSTART:20260302T090000", "SUMMARY:B"), "Europe/Madrid")!.events[0]!;
  assert.equal(loose.start, Date.parse("2026-03-02T08:00Z"));
});

test("una repetición que no se sabe hacer entra día por día", () => {
  const found = parseIcs(
    wrap(
      "DTSTART:20260302T090000Z",
      "DTEND:20260302T100000Z",
      "SUMMARY:Laborables",
      "RRULE:FREQ=MONTHLY;BYDAY=MO,WE;COUNT=6",
      "EXDATE:20260304T090000Z",
    ),
    "UTC",
  )!;
  assert.deepEqual(
    found.events.map((one) => one.startDate),
    ["2026-03-02", "2026-03-09", "2026-03-11", "2026-03-16", "2026-03-18"],
  );
  assert.ok(found.events.every((one) => one.rule === null));
});

test("un día cambiado de una serie sale de ella y queda suelto", () => {
  const text = wrap("DTSTART:20260302T090000Z", "SUMMARY:S", "RRULE:FREQ=DAILY;COUNT=3").replace(
    "END:VCALENDAR",
    [
      "BEGIN:VEVENT",
      "UID:x",
      "RECURRENCE-ID:20260303T090000Z",
      "DTSTART:20260303T150000Z",
      "SUMMARY:Cambiado",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n"),
  );
  const { events } = parseIcs(text, "UTC")!;
  assert.deepEqual(
    events.map((one) => [one.title, one.rule, one.excluded]),
    [
      ["S", "FREQ=DAILY;COUNT=3", "2026-03-03"],
      ["Cambiado", null, ""],
    ],
  );
});

test("lo que no es un calendario, o está roto, no rompe nada", () => {
  for (const text of ["", "hola", "BEGIN:VCALENDAR", "<html></html>", "BEGIN:VCARD\r\nEND:VCARD"])
    assert.equal(parseIcs(text, "UTC"), null, text);
  const found = parseIcs(wrap("SUMMARY:sin fecha"), "UTC")!;
  assert.deepEqual([found.events.length, found.skipped], [0, 1]);
});
