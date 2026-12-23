import test from "node:test";
import assert from "node:assert/strict";
import { SleepController, fixedSchedule } from "../src/behavior/sleep.js";
import { BehaviorArchitecture } from "../src/behavior/index.js";
import { bodyContext } from "../src/live/body-context.js";

const schedule = fixedSchedule({ timeZone: "Asia/Tokyo", bedtime: "23:00", wakeTime: "07:00" });
test("Tokyo sleep spans midnight, changes voice instructions and ends without user input", () => {
    let now = Date.parse("2026-12-01T22:59:59+09:00");
    const changes = [];
    const sleep = new SleepController(schedule, { clock: () => now, onChange: s => changes.push(s.state) });
    const voice = () => bodyContext({ ...new BehaviorArchitecture().snapshot(), sleep: sleep.snapshot() }, {});
    assert.match(voice().style, /覚醒中/);
    now += 1000;
    assert.match(voice().style, /眠そうに/);
    now += 3600000;
    assert.equal(sleep.snapshot().state, "sleeping");
    now += 7 * 3600000;
    assert.match(voice().style, /覚醒中/);
    assert.deepEqual(changes, ["sleeping", "awake"]);
});

test("temporary wake expires after 30 minutes, resets on restart and ends at morning", () => {
    let now = Date.parse("2026-12-02T01:00:00+09:00");
    const create = () => new SleepController(schedule, { clock: () => now });
    const sleep = create();
    assert.equal(sleep.wake().state, "awake");
    assert.equal(create().snapshot().state, "sleeping");
    now += 1799999;
    assert.equal(sleep.snapshot().state, "awake");
    now++;
    assert.equal(sleep.snapshot().state, "sleeping");
    now = Date.parse("2026-12-02T06:59:59+09:00");
    assert.equal(sleep.wake().until, now + 1000);
    now += 1000;
    assert.equal(sleep.snapshot().until, null);
    assert.equal(sleep.snapshot().state, "awake");
});
