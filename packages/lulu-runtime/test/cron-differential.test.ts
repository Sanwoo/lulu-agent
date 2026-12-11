import assert from "node:assert/strict";
import test from "node:test";
import { Cron } from "croner";
import { nextCronOccurrence, previewCronOccurrences } from "../src/schedule/cron.js";

// Fixed-offset zone keeps this differential test focused on calendar semantics.
// DST transitions remain covered by cron.test.ts.
process.env.TZ = "Asia/Shanghai";

const timezone = "Asia/Shanghai";

const expressions = [
  "* * * * *",
  "*/5 * * * *",
  "0 * * * *",
  "30 9 * * *",
  "0 0 * * *",
  "15 14 1 * *",
  "0 9 * * 1",
  "0 9 * * 5",
  "0 9 1 * *",
  "0 0 29 2 *",
  "0 22 * * 1-5",
  "5,35 * * * *",
  "0 0 1,15 * *",
  "23 0-20/2 * * *",
  "0 0 * * 0",
  "0 12 1 1,7 *",
  "59 23 31 12 *",
  "0 0 * 1,4,7,10 1",
];

const starts = [
  "2026-01-01T00:00:00+08:00",
  "2026-02-27T23:59:00+08:00",
  "2026-06-15T12:34:00+08:00",
  "2026-12-31T23:59:00+08:00",
  "2027-03-01T00:00:00+08:00",
  "2028-02-28T12:00:00+08:00",
];

function oracle(expression: string): Cron {
  return new Cron(expression, { timezone, mode: "5-part", paused: true });
}

test("next occurrence matches croner across calendar boundaries", () => {
  for (const expression of expressions) {
    for (const start of starts) {
      const after = new Date(start);
      const expected = oracle(expression).nextRun(after);
      assert.ok(expected, `croner found no occurrence for ${expression} after ${start}`);
      const actual = nextCronOccurrence(expression, after);
      assert.equal(
        actual.toISOString(),
        expected.toISOString(),
        `${expression} after ${start}`,
      );
    }
  }
});

test("preview matches croner for consecutive occurrences", () => {
  for (const expression of expressions) {
    for (const start of starts) {
      const after = new Date(start);
      const expected = oracle(expression).nextRuns(3, after).map((date) => date.toISOString());
      const actual = previewCronOccurrences(expression, 3, after).map((date) => date.toISOString());
      assert.deepEqual(actual, expected, `${expression} after ${start}`);
    }
  }
});

test("unreachable calendar expressions fail on both sides", () => {
  assert.equal(oracle("0 0 31 4 *").nextRun(new Date("2026-01-01T00:00:00+08:00")), null);
  assert.throws(
    () => nextCronOccurrence("0 0 31 4 *", new Date("2026-01-01T00:00:00+08:00")),
    (error: unknown) => error instanceof Error
      && (error as { code?: string }).code === "ERR_CRON_UNREACHABLE_DATE",
  );
});
