import assert from "node:assert/strict";
import { test } from "node:test";
import type { ScheduleRule } from "@lulu/runtime/schedule";
import {
  clock, draftFor, parseClock, ruleFormMode, triggerFor,
} from "../ui/management/schedules/schedule-form";

test("schedule drafts round-trip once, interval, daily and cron triggers", () => {
  assert.equal(parseClock("23:59"), 1439);
  assert.equal(parseClock("24:00"), undefined);
  assert.equal(clock(1439), "23:59");
  const once = draftFor({ id: "r1", title: "A", prompt: "P", origin: "user", enabled: true, state: "active",
    trigger: { kind: "once", runAt: "2030-01-02T03:04:00.000Z" }, executionPolicy: "check_only" } as ScheduleRule);
  assert.equal(once.kind, "once");
  assert.deepEqual(triggerFor({ ...once, kind: "once", timing: "2030-01-02 11:04" }),
    { kind: "once", runAt: new Date("2030-01-02T11:04:00").toISOString() });
  const daily = draftFor({ id: "r2", title: "B", prompt: "P", origin: "user", enabled: true, state: "active",
    trigger: { kind: "cron", expr: "30 8 * * *" }, executionPolicy: "authorized_action" } as ScheduleRule);
  assert.equal(daily.kind, "daily");
  assert.equal(daily.timing, "08:30");
  assert.deepEqual(triggerFor({ ...daily, timing: "09:15" }), { kind: "cron", expr: "15 9 * * *" });
  assert.deepEqual(triggerFor({ ...daily, kind: "interval", timing: "15" }), { kind: "interval", everySeconds: 900 });
  assert.deepEqual(triggerFor({ ...daily, kind: "cron", timing: "0 8 * * 1-5" }), { kind: "cron", expr: "0 8 * * 1-5" });
  assert.throws(() => triggerFor({ ...daily, kind: "interval", timing: "0.1" }), /@lulu:scheduleInvalidInterval/);
  assert.throws(() => triggerFor({ ...daily, timing: "25:00" }), /@lulu:scheduleInvalidTimeHHMM/);
});

test("rule form mode hides cron and policy until advanced, but keeps existing complex rules open", () => {
  assert.deepEqual(ruleFormMode({ advanced: false, draft: { kind: "daily", policy: "check_only" }, policyLocked: false }), {
    showAdvanced: false, kinds: ["once", "daily", "interval"], showPolicy: false, lockedOpen: false,
  });
  const advanced = ruleFormMode({ advanced: true, draft: { kind: "daily", policy: "authorized_action" }, policyLocked: false });
  assert.equal(advanced.showAdvanced, true);
  assert.equal(advanced.showPolicy, true);
  assert.deepEqual(advanced.kinds, ["once", "daily", "interval", "cron"]);
  const cron = ruleFormMode({ advanced: false, draft: { kind: "cron", policy: "check_only" }, policyLocked: false });
  assert.equal(cron.showAdvanced, true);
  assert.equal(cron.lockedOpen, true);
  assert.equal(cron.showPolicy, true);
  const locked = ruleFormMode({ advanced: false, draft: { kind: "daily", policy: "authorized_action" }, policyLocked: true });
  assert.equal(locked.lockedOpen, true);
  assert.equal(locked.showPolicy, true);
});
