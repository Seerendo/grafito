import assert from "node:assert/strict";
import { test } from "node:test";
import { addDays, instant, isDate, isTimeZone, local } from "../../../src/domain/calendar/time.ts";

test("una hora se guarda y se lee igual en cualquier zona, todo el año", () => {
  for (const zone of ["UTC", "America/Santiago", "Europe/Madrid", "Asia/Kolkata", "Pacific/Apia"])
    for (let day = 0; day < 366; day += 1)
      for (const minute of [0, 9 * 60, 13 * 60 + 45, 23 * 60 + 59]) {
        const date = addDays("2026-01-01", day);
        const back = local(instant(date, minute, zone), zone);
        // The hour a change of clocks skips does not exist: it moves forward.
        if (back.date !== date || back.minute !== minute)
          assert.equal(back.minute - minute, 60, `${zone} ${date} ${minute}`);
      }
});

test("al cambiar la hora: la que no existe avanza, la repetida es la primera", () => {
  assert.equal(
    new Date(instant("2026-03-29", 150, "Europe/Madrid")).toISOString(),
    "2026-03-29T01:30:00.000Z",
  );
  assert.equal(
    new Date(instant("2026-10-25", 150, "Europe/Madrid")).toISOString(),
    "2026-10-25T00:30:00.000Z",
  );
  assert.equal(
    new Date(instant("2026-07-01", 540, "Europe/Madrid")).toISOString(),
    "2026-07-01T07:00:00.000Z",
  );
});

test("solo fechas y zonas de verdad", () => {
  assert.ok(isDate("2028-02-29"));
  for (const value of ["2026-02-29", "2026-13-01", "1800-01-01", "2026-1-1", "", null, 5])
    assert.ok(!isDate(value), String(value));
  assert.ok(isTimeZone("America/Santiago"));
  for (const value of ["", "Marte/Olimpo", null, "x".repeat(100)]) assert.ok(!isTimeZone(value));
});
